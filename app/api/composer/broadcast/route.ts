import { NextRequest, NextResponse } from 'next/server';
import { PlatformType } from '@/lib/ai/PostAdapter';
import { logger } from '@/lib/logger';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import { SupabaseProfileRepository } from '@/lib/repositories/supabase/SupabaseProfileRepository';
import { getCurrentAuth } from '@/lib/auth/server';
import { planEnforcement } from '@/lib/middleware/plan-enforcement-middleware';
import { publishService } from '@/lib/services/PublishService';
import { optimizeMediaForPlatform } from '@/lib/media/ImageOptimizer';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { config } from '@/lib/config/schema';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { sanitizePinterestOptions } from '@/lib/platforms/pinterest/options';
import { sanitizeVideoCoverOptions } from '@/lib/platforms/videoCoverOptions';
import { sanitizeYouTubeOptions } from '@/lib/platforms/youtube/options';
import { sanitizeRedditOptions } from '@/lib/platforms/reddit/options';
import { sanitizeInstagramFirstComment } from '@/lib/platforms/instagram/firstComment';
import { sanitizeUserFacingError } from '@/lib/errors/operationalErrorGuard';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';

const postRepository = new SupabasePostRepository();
const profileRepository = new SupabaseProfileRepository();

export const maxDuration = 300; // 5 mins max duration

export async function POST(request: NextRequest) {
  // Use createPost plan enforcement instead of useAI
  return planEnforcement.createPost(request, async (request) => {
    const traceId = crypto.randomUUID();

    try {
      const auth = await getCurrentAuth(request);

      if (!auth) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      const { userId, workspaceId } = auth;

      const body = await request.json();
      const { content, profileId, mediaItems, selectedPlatforms, selectedTargets, studioProfile: clientStudioProfile, postId: incomingPostId, automationRule, brandMaterialsSlug, pinterestOptions, videoCover, youtubeOptions, redditOptions, instagramFirstComment } = body;
      const sanitizedBrandMaterialsSlug =
        typeof brandMaterialsSlug === 'string' && brandMaterialsSlug.trim()
          ? brandMaterialsSlug.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '') || undefined
          : undefined;
      const sanitizedPinterestOptions = sanitizePinterestOptions(pinterestOptions);
      const sanitizedVideoCover = sanitizeVideoCoverOptions(videoCover);
      const sanitizedYouTubeOptions = sanitizeYouTubeOptions(youtubeOptions);
      const sanitizedRedditOptions = sanitizeRedditOptions(redditOptions);
      const sanitizedIgFirstComment = sanitizeInstagramFirstComment(instagramFirstComment);

      const normalizedMedia = (Array.isArray(mediaItems) ? mediaItems : [])
        .map((m: any) => {
          if (typeof m === 'string') {
            return { url: m.trim(), type: 'image' as const };
          }
          return {
            url: typeof m?.url === 'string' ? m.url.trim() : '',
            type: (m?.type === 'video' ? 'video' : 'image') as 'image' | 'video',
          };
        })
        .filter((m: { url: string; type: 'image' | 'video' }) => Boolean(m.url));
      const hasValidMedia = normalizedMedia.length > 0;
      const safeContentInput = typeof content === 'string' ? content : '';

      if (!safeContentInput.trim() && !hasValidMedia) {
        return NextResponse.json({ error: 'Content or media is required' }, { status: 400 });
      }

      // ─── ContentGuard: validate & sanitize before storing/broadcasting ────
      // NOTE: Quick Broadcast has NO AI — use validateForBroadcast (safety-only).
      // This skips AI quality gates (min length, word count) that don't apply here.
      // Captionless image/video posts are permitted when valid media is attached.
      const guard = ContentGuard.validateForBroadcast(safeContentInput, {
        route: 'composer/broadcast',
        allowEmpty: hasValidMedia,
      });
      if (!guard.safe) {
        logger.warn('ContentGuard blocked broadcast input', {
          code: guard.violation.code,
          internal: guard.violation.internal,
          workspaceId,
          traceId,
        });
        return NextResponse.json(ContentGuard.blockedResponse(guard.violation), { status: 400 });
      }

      let workspaceProfile = await profileRepository.findByWorkspaceId(workspaceId);
      if (profileId && (!workspaceProfile || profileId !== workspaceProfile.id)) {
        return NextResponse.json(
          { error: 'Forbidden: profile does not belong to this workspace' },
          { status: 403 }
        );
      }

      if (!workspaceProfile) {
        const tempSubdomain = `user-${userId.substring(0, 8)}-${Date.now().toString(36)}`;
        workspaceProfile = await profileRepository.create({
          workspaceId,
          userId,
          subdomain: tempSubdomain,
          name: 'Creator',
        });
      }

      const resolvedProfileId = workspaceProfile.id;

      const effectiveStudioProfile = clientStudioProfile || workspaceProfile?.studioProfile || null;

      const { SupabasePlatformRepository } = await import('@/lib/repositories/supabase/SupabasePlatformRepository');
      const platformRepo = new SupabasePlatformRepository();
      const workspaceConnections = await platformRepo.findByWorkspaceId(workspaceId);
      const validConnectionById = new Map(
        workspaceConnections.filter(c => c.status === 'connected').map(c => [c.id, c])
      );

      interface BroadcastTarget {
        platform: PlatformType;
        platformConnectionId?: string | null;
      }

      let activeTargets: BroadcastTarget[] = [];

      if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
        for (const t of selectedTargets) {
          if (!t || !t.platform) continue;
          if (t.platformConnectionId) {
            const conn = validConnectionById.get(t.platformConnectionId);
            if (!conn || conn.platform !== t.platform) continue;
            activeTargets.push({ platform: t.platform as PlatformType, platformConnectionId: conn.id });
          } else {
            activeTargets.push({ platform: t.platform as PlatformType, platformConnectionId: null });
          }
        }
      } else if (selectedPlatforms && Array.isArray(selectedPlatforms) && selectedPlatforms.length > 0) {
        activeTargets = (selectedPlatforms as PlatformType[]).map((platform) => {
          const defaultConn = workspaceConnections.find(c => c.status === 'connected' && c.platform === platform);
          return { platform, platformConnectionId: defaultConn?.id ?? null };
        });
      } else {
        activeTargets = workspaceConnections
          .filter(c => c.status === 'connected')
          .map(c => ({ platform: c.platform as PlatformType, platformConnectionId: c.id }));
      }

      const activePlatforms = activeTargets.map(t => t.platform);

      if (activeTargets.length === 0) {
        return NextResponse.json(
          { error: 'No active platform connections found' },
          { status: 400 }
        );
      }

      logger.info('Direct broadcast requested', {
        traceId,
        workspaceId,
        contentLength: safeContentInput.length,
        mediaCount: normalizedMedia.length,
        activePlatforms,
        targetCount: activeTargets.length,
        personaRole: effectiveStudioProfile?.role,
        personaStage: effectiveStudioProfile?.businessStage,
        personaDomain: effectiveStudioProfile?.businessDomain || effectiveStudioProfile?.doing,
      });

      const rawContent = guard.sanitizedContent;

      // Create or reuse post in database with 'publishing' status
      let post;
      if (incomingPostId) {
        const existing = await postRepository.findById(incomingPostId);
        if (existing && existing.workspaceId === workspaceId) {
          post = await postRepository.update(existing.id, {
            content: rawContent,
            status: 'publishing',
            adaptationPromptVersion: 'direct-broadcast',
          });
          await postRepository.updateStatus(existing.id, 'publishing');

          await supabaseAdmin.from('post_variants').delete().eq('post_id', existing.id);
        }
      }

      if (!post) {
        post = await postRepository.create({
          profileId: resolvedProfileId,
          workspaceId,
          content: rawContent,
          adaptationPromptVersion: 'direct-broadcast', // Special marker indicating no AI
        });
        await postRepository.updateStatus(post.id, 'publishing');
      }

      // Optional Studio Auto-Attach SignalDM Rule (saved before publish, bound live when IG publishes)
      if (automationRule && typeof automationRule === 'object' && automationRule.enabled && automationRule.dmMessage) {
        try {
          const { saveStudioAutomationRule } = await import('@/lib/services/automation/studioAutoAttach');
          await saveStudioAutomationRule({
            workspaceId,
            postId: post.id,
            keywords: Array.isArray(automationRule.keywords)
              ? automationRule.keywords
              : String(automationRule.keywords || '').split(',').map((s: string) => s.trim()).filter(Boolean),
            dmMessage: String(automationRule.dmMessage),
            dmCtaUrl: automationRule.dmCtaUrl || null,
            dmCtaTitle: automationRule.dmCtaTitle || null,
            publicReplies: Array.isArray(automationRule.publicReplies) ? automationRule.publicReplies : [],
            requireFollow: Boolean(automationRule.requireFollow),
            captureEmail: Boolean(automationRule.captureEmail),
            capturePhone: Boolean(automationRule.capturePhone),
          });
        } catch (ruleErr) {
          logger.warn('Failed to persist Studio automation rule on broadcast (non-blocking)', { postId: post.id, error: ruleErr });
        }
      }

      // Create identical variants for each selected target account with 'publishing' status
      const publishingVariantIds: string[] = [];
      for (const target of activeTargets) {
        const { platform, platformConnectionId } = target;

        // Media & text validation
        let status: 'draft' | 'failed' | 'published' | 'publishing' = 'publishing';
        let errorObj: any = null;

        const hasVideo = normalizedMedia.some((m) => m.type === 'video');
        const hasImage = normalizedMedia.some((m) => m.type === 'image');

        if (platform === 'pinterest' && !hasImage && !hasVideo) {
          status = 'failed';
          errorObj = { code: 'MEDIA_REQUIRED', message: 'Pinterest requires at least one image or video to create a Pin.' };
        } else if (platform === 'dribbble' && !hasImage) {
          status = 'failed';
          errorObj = { code: 'MEDIA_REQUIRED', message: 'Dribbble requires an image to publish a Shot.' };
        } else if (platform === 'reddit' && (hasImage || hasVideo)) {
          status = 'failed';
          errorObj = {
            code: 'UNSUPPORTED_MEDIA',
            message:
              'Reddit image and video uploads are currently disabled because Reddit does not publish a documented external commercial Data API upload endpoint for organic posts.',
          };
        } else if (!rawContent.trim() && (platform === 'devto' || platform === 'hashnode' || platform === 'reddit')) {
          status = 'failed';
          errorObj = {
            code: 'CONTENT_REQUIRED',
            message: `${platform} requires post text to publish.`,
          };
        }

        const finalMedia = await optimizeMediaForPlatform(normalizedMedia, platform);

        const variantMetadata: Record<string, unknown> = {
          ...(platform === 'pinterest' && sanitizedPinterestOptions ? { pinterest: sanitizedPinterestOptions } : {}),
          ...((platform === 'instagram' || platform === 'facebook') && sanitizedVideoCover ? { videoCover: sanitizedVideoCover } : {}),
          ...((platform === 'instagram' || platform === 'facebook' || platform === 'threads') && sanitizedBrandMaterialsSlug
            ? { brandMaterialsSlug: sanitizedBrandMaterialsSlug }
            : {}),
          ...(platform === 'youtube' && sanitizedYouTubeOptions ? { youtube: sanitizedYouTubeOptions } : {}),
          ...(platform === 'reddit' && sanitizedRedditOptions ? { reddit: sanitizedRedditOptions } : {}),
        };

        const createdVariant = await postRepository.createVariant({
          postId: post.id,
          platform,
          platformConnectionId: platformConnectionId ?? null,
          adaptedContent: rawContent,
          mediaUrls: finalMedia,
          characterCount: rawContent.length,
          hashtagStrategy: [],
          firstCommentHint: undefined,
          autoFirstComment: platform === 'instagram' ? (sanitizedIgFirstComment ?? null) : null,
          status,
          error: errorObj,
          ...(Object.keys(variantMetadata).length > 0 ? { platformMetadata: variantMetadata } : {}),
        });
        if (status === 'publishing' && createdVariant?.id) {
          publishingVariantIds.push(createdVariant.id);
        }
      }

      logger.info('Broadcast variants created, triggering publish', {
        traceId,
        postId: post.id,
      });

      // Fan out one isolated QStash job per publishing channel variant
      let enqueued = false;
      if (config.QSTASH_TOKEN) {
        try {
          const { queueService } = await import('@/lib/services/QueueService');
          if (publishingVariantIds.length > 0) {
            const batch = await queueService.enqueuePublishVariantsBatch(
              post.id,
              workspaceId,
              publishingVariantIds
            );
            if (batch.enqueuedIds.length > 0 && batch.failedVariantIds.length === 0) {
              enqueued = true;
            }
          } else {
            const messageId = await queueService.enqueuePublishTask(post.id, workspaceId);
            if (messageId) {
              enqueued = true;
            }
          }
        } catch (queueErr) {
          logger.warn('Failed to enqueue broadcast task to QStash, using fallback', { postId: post.id, error: queueErr });
        }
      }

      // If QStash was not configured or failed to enqueue, use Next.js background execution
      if (!enqueued) {
        logger.info('Publishing broadcast via background execution (QStash not active)', { postId: post.id, workspaceId });
        try {
          const { after } = await import('next/server');
          if (typeof after === 'function') {
            after(async () => {
              try {
                logger.info('Background broadcast publish running via after()', { traceId, postId: post.id });
                await publishService.publishToAllPlatforms(post.id, workspaceId);
              } catch (bgError) {
                const bgErr = bgError instanceof Error ? bgError : new Error(String(bgError));
                logger.error('Broadcast background publish failed', { traceId, postId: post.id, error: bgErr });
              }
            });
          } else {
            publishService.publishToAllPlatforms(post.id, workspaceId).catch(err => {
              const e = err instanceof Error ? err : new Error(String(err));
              logger.error('Direct broadcast publish failed', { postId: post.id, error: e });
            });
          }
        } catch {
          publishService.publishToAllPlatforms(post.id, workspaceId).catch(err => {
            const e = err instanceof Error ? err : new Error(String(err));
            logger.error('Direct broadcast publish failed', { postId: post.id, error: e });
          });
        }
      }

      return NextResponse.json({
        success: true,
        postId: post.id,
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Broadcast API error', { traceId, error: err });
      void reportOperationalErrorToAdminAudit({
        service: 'composer_broadcast',
        rawError: err,
      });
      return NextResponse.json(
        {
          error: 'Broadcast failed',
          details: sanitizeUserFacingError(err.message, { surface: 'publish' }),
        },
        { status: 500 }
      );
    }
  });
}
