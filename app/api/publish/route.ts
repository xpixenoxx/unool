import { NextRequest, NextResponse } from 'next/server';
import { publishService } from '@/lib/services/PublishService';
import { logger } from '@/lib/logger';
import { planEnforcement } from '@/lib/middleware/plan-enforcement-middleware';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';

import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import { config } from '@/lib/config/schema';
import { sanitizePinterestOptions } from '@/lib/platforms/pinterest/options';
import { sanitizeVideoCoverOptions } from '@/lib/platforms/videoCoverOptions';
import { sanitizeYouTubeOptions } from '@/lib/platforms/youtube/options';
import { sanitizeRedditOptions } from '@/lib/platforms/reddit/options';
import { sanitizeInstagramFirstComment } from '@/lib/platforms/instagram/firstComment';
import { normalizeHashtags } from '@/lib/platforms/hashtags';

export const maxDuration = 300; // 5 minutes (max allowed on Vercel Pro/Hobby for long-running publish tasks)

const postRepository = new SupabasePostRepository();

export async function POST(request: NextRequest) {
  return planEnforcement.createPost(request, async (request) => {
    try {
      const auth = await getCurrentAuth(request);
      if (!auth) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      const body = await request.json();
      const { postId, workspaceId, drafts, mediaItems, automationRule, brandMaterialsSlug, pinterestOptions, videoCover, youtubeOptions, redditOptions, instagramFirstComment } = body;
      const sanitizedBrandMaterialsSlug =
        typeof brandMaterialsSlug === 'string' && brandMaterialsSlug.trim()
          ? brandMaterialsSlug.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '') || undefined
          : undefined;
      const defaultPinterestOptions = sanitizePinterestOptions(pinterestOptions);
      const defaultVideoCover = sanitizeVideoCoverOptions(videoCover);
      const defaultYouTubeOptions = sanitizeYouTubeOptions(youtubeOptions);
      const defaultRedditOptions = sanitizeRedditOptions(redditOptions);
      const hasIgFirstCommentField = instagramFirstComment !== undefined;
      const defaultIgFirstComment = sanitizeInstagramFirstComment(instagramFirstComment);

      if (!postId) {
        return NextResponse.json(
          { error: 'postId is required' },
          { status: 400 }
        );
      }

      // Look up post to get the guaranteed correct workspaceId
      const post = await postRepository.findById(postId);
      if (!post) {
        return NextResponse.json(
          { error: 'Post not found' },
          { status: 404 }
        );
      }

      const resolvedWorkspaceId = post.workspaceId || workspaceId;
      if (!resolvedWorkspaceId) {
        return NextResponse.json(
          { error: 'Could not resolve workspaceId for post' },
          { status: 400 }
        );
      }

      // SECURITY: Prevent cross-tenant IDOR & enforce editor+ RBAC (viewers cannot publish)
      if (typeof requireWorkspaceRole === 'function') {
        const roleCheck = await requireWorkspaceRole(auth.userId, resolvedWorkspaceId, ['owner', 'admin', 'editor']);
        if (!roleCheck.allowed) {
          return NextResponse.json(
            {
              error:
                roleCheck.reason === 'insufficient_role'
                  ? 'Viewer role cannot publish posts. Ask a workspace admin for Editor permissions.'
                  : 'Forbidden',
            },
            { status: 403 }
          );
        }
      } else if (resolvedWorkspaceId !== auth.workspaceId) {
        const hasAccess = await verifyWorkspaceAccess(auth.userId, resolvedWorkspaceId);
        if (!hasAccess) {
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
      }

      const existingVariants = await postRepository.findVariantsByPostId(postId);

      // If media items are provided and variants have missing or outdated media, optimize and associate
      if (Array.isArray(mediaItems) && mediaItems.length > 0) {
        const { optimizeMediaForPlatform } = await import('@/lib/media/ImageOptimizer');
        const normalizedMedia = mediaItems.map((m: any) => {
          if (typeof m === 'string') return { url: m, type: 'image' as const };
          return { url: m.url as string, type: (m.type || 'image') as 'image' | 'video' };
        }).filter((m: any) => Boolean(m.url));

        for (const variant of existingVariants) {
          const existingMediaArr = Array.isArray(variant.mediaUrls) ? variant.mediaUrls : [];
          const incomingUrls = normalizedMedia.map((m: any) => m.url).join('|');
          const existingUrls = existingMediaArr
            .map((m: any) => (typeof m === 'string' ? m : m?.url || ''))
            .join('|');
          const mediaChanged =
            existingMediaArr.length === 0 ||
            (variant.status !== 'published' && incomingUrls !== existingUrls);

          if (mediaChanged) {
            try {
              const optimized = await optimizeMediaForPlatform(normalizedMedia, variant.platform);
              await postRepository.updateVariant(variant.id, {
                mediaUrls: optimized,
              });
            } catch (optErr) {
              logger.warn('Failed to optimize media for variant in publish route', { variantId: variant.id, platform: variant.platform, error: optErr });
            }
          }
        }
      }

      // Transition post status to 'publishing' immediately and refresh timestamps so it appears at top
      const primaryDraftContent = Array.isArray(drafts) && drafts.length > 0 ? drafts[0]?.content : null;
      await postRepository.updateStatus(postId, 'publishing');

      // Optional Studio Auto-Attach SignalDM Rule (saved before publish, bound on IG platformPostId)
      if (automationRule && typeof automationRule === 'object' && automationRule.enabled && automationRule.dmMessage) {
        try {
          const { saveStudioAutomationRule } = await import('@/lib/services/automation/studioAutoAttach');
          await saveStudioAutomationRule({
            workspaceId: resolvedWorkspaceId,
            postId,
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
          logger.warn('Failed to persist Studio automation rule on publish (non-blocking)', { postId, error: ruleErr });
        }
      }
      if (primaryDraftContent) {
        try {
          await postRepository.update(postId, { content: primaryDraftContent });
        } catch {
          // non-blocking
        }
      }

      // If edited drafts were provided from the composer, sync updates (matching by variantId/platformConnectionId) before publishing
      if (Array.isArray(drafts) && drafts.length > 0) {
        const matchedVariantIds = new Set<string>();
        const { supabaseAdmin } = await import('@/lib/supabase/admin');

        for (const d of drafts) {
          if (!d.platform || typeof d.content !== 'string') continue;

          const targetVariant = existingVariants.find(v => {
            if (matchedVariantIds.has(v.id)) return false;
            if (d.variantId && v.id === d.variantId) return true;
            if (d.platformConnectionId && v.platformConnectionId === d.platformConnectionId) return true;
            return !d.platformConnectionId && v.platform === d.platform;
          });

          const draftPinterestOptions =
            d.platform === 'pinterest'
              ? sanitizePinterestOptions(d.pinterestOptions) ?? defaultPinterestOptions
              : undefined;
          const draftVideoCover =
            d.platform === 'instagram' || d.platform === 'facebook'
              ? sanitizeVideoCoverOptions(d.videoCover) ?? defaultVideoCover
              : undefined;
          const draftYouTubeOptions =
            d.platform === 'youtube'
              ? sanitizeYouTubeOptions(d.youtubeOptions) ?? defaultYouTubeOptions
              : undefined;
          const draftRedditOptions =
            d.platform === 'reddit'
              ? sanitizeRedditOptions(d.redditOptions) ?? defaultRedditOptions
              : undefined;
          const draftIgAutoFirstComment =
            d.platform === 'instagram'
              ? d.autoFirstComment !== undefined
                ? (sanitizeInstagramFirstComment(d.autoFirstComment) ?? null)
                : hasIgFirstCommentField
                  ? (defaultIgFirstComment ?? null)
                  : undefined
              : undefined;

          const draftBrandSlug =
            d.platform === 'instagram' || d.platform === 'facebook' || d.platform === 'threads'
              ? (typeof d.brandMaterialsSlug === 'string' && d.brandMaterialsSlug.trim()
                  ? d.brandMaterialsSlug.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '') || undefined
                  : sanitizedBrandMaterialsSlug)
              : undefined;

          if (targetVariant) {
            matchedVariantIds.add(targetVariant.id);
            const mergedMetadata =
              draftPinterestOptions || draftVideoCover || draftYouTubeOptions || draftRedditOptions || draftBrandSlug
                ? {
                    ...(targetVariant.platformMetadata || {}),
                    ...(draftPinterestOptions ? { pinterest: draftPinterestOptions } : {}),
                    ...(draftVideoCover ? { videoCover: draftVideoCover } : {}),
                    ...(draftYouTubeOptions ? { youtube: draftYouTubeOptions } : {}),
                    ...(draftRedditOptions ? { reddit: draftRedditOptions } : {}),
                    ...(draftBrandSlug ? { brandMaterialsSlug: draftBrandSlug } : {}),
                  }
                : undefined;
            await postRepository.updateVariant(targetVariant.id, {
              status: 'publishing',
              error: null,
              platformConnectionId: d.platformConnectionId ?? targetVariant.platformConnectionId ?? null,
              adaptedContent: d.content,
              characterCount: d.content.length,
              hashtagStrategy:
                d.hashtags !== undefined
                  ? normalizeHashtags(d.hashtags, { includeHash: true })
                  : targetVariant.hashtagStrategy,
              ...(draftIgAutoFirstComment !== undefined ? { autoFirstComment: draftIgAutoFirstComment } : {}),
              ...(mergedMetadata ? { platformMetadata: mergedMetadata } : {}),
            });
          } else {
            const templateVariant = existingVariants.find(v => v.platform === d.platform);
            const createdMetadata = {
              ...(draftPinterestOptions ? { pinterest: draftPinterestOptions } : {}),
              ...(draftVideoCover ? { videoCover: draftVideoCover } : {}),
              ...(draftYouTubeOptions ? { youtube: draftYouTubeOptions } : {}),
              ...(draftRedditOptions ? { reddit: draftRedditOptions } : {}),
              ...(draftBrandSlug ? { brandMaterialsSlug: draftBrandSlug } : {}),
            };
            await postRepository.createVariant({
              postId,
              platform: d.platform,
              platformConnectionId: d.platformConnectionId ?? null,
              adaptedContent: d.content,
              mediaUrls: templateVariant?.mediaUrls || [],
              characterCount: d.content.length,
              hashtagStrategy: normalizeHashtags(d.hashtags ?? templateVariant?.hashtagStrategy ?? [], { includeHash: true }),
              firstCommentHint: d.firstCommentHint || templateVariant?.firstCommentHint || undefined,
              autoFirstComment:
                d.platform === 'instagram'
                  ? (draftIgAutoFirstComment ?? templateVariant?.autoFirstComment ?? null)
                  : null,
              status: 'publishing',
              ...(Object.keys(createdMetadata).length > 0 ? { platformMetadata: createdMetadata } : {}),
            });
          }
        }

        // Remove unselected draft variants so unchecked accounts are not published
        const unselectedVariantIds = existingVariants
          .filter(v => !matchedVariantIds.has(v.id) && v.status === 'draft')
          .map(v => v.id);
        if (unselectedVariantIds.length > 0) {
          await supabaseAdmin.from('post_variants').delete().in('id', unselectedVariantIds);
        }
      } else {
        for (const v of existingVariants) {
          if (v.status === 'published') continue;
          const variantVideoCover =
            (v.platform === 'instagram' || v.platform === 'facebook') && defaultVideoCover
              ? defaultVideoCover
              : undefined;
          const variantYouTubeOptions =
            v.platform === 'youtube' && defaultYouTubeOptions
              ? defaultYouTubeOptions
              : undefined;
          const variantRedditOptions =
            v.platform === 'reddit' && defaultRedditOptions
              ? defaultRedditOptions
              : undefined;
          const variantBrandSlug =
            (v.platform === 'instagram' || v.platform === 'facebook' || v.platform === 'threads') &&
            sanitizedBrandMaterialsSlug
              ? sanitizedBrandMaterialsSlug
              : undefined;
          const mergedMetadata =
            (v.platform === 'pinterest' && defaultPinterestOptions) || variantVideoCover || variantYouTubeOptions || variantRedditOptions || variantBrandSlug
              ? {
                  ...(v.platformMetadata || {}),
                  ...(v.platform === 'pinterest' && defaultPinterestOptions
                    ? { pinterest: defaultPinterestOptions }
                    : {}),
                  ...(variantVideoCover ? { videoCover: variantVideoCover } : {}),
                  ...(variantYouTubeOptions ? { youtube: variantYouTubeOptions } : {}),
                  ...(variantRedditOptions ? { reddit: variantRedditOptions } : {}),
                  ...(variantBrandSlug ? { brandMaterialsSlug: variantBrandSlug } : {}),
                }
              : undefined;
          await postRepository.updateVariant(v.id, {
            status: 'publishing',
            error: null,
            ...(v.platform === 'instagram' && hasIgFirstCommentField
              ? { autoFirstComment: defaultIgFirstComment ?? null }
              : {}),
            ...(mergedMetadata ? { platformMetadata: mergedMetadata } : {}),
          });
        }
      }

      // Fan out one isolated QStash job per publishing channel variant
      let enqueued = false;
      if (config.QSTASH_TOKEN) {
        try {
          const currentVariants = await postRepository.findVariantsByPostId(postId);
          const publishingVariantIds = currentVariants
            .filter((v) => v.status === 'publishing')
            .map((v) => v.id);
          const { queueService } = await import('@/lib/services/QueueService');
          if (publishingVariantIds.length > 0) {
            const batch = await queueService.enqueuePublishVariantsBatch(
              postId,
              resolvedWorkspaceId,
              publishingVariantIds
            );
            if (batch.enqueuedIds.length > 0 && batch.failedVariantIds.length === 0) {
              enqueued = true;
            }
          } else {
            const messageId = await queueService.enqueuePublishTask(postId, resolvedWorkspaceId);
            if (messageId) {
              enqueued = true;
            }
          }
        } catch (queueErr) {
          logger.warn('Failed to enqueue publish task to QStash, using fallback', { postId, error: queueErr });
        }
      }

      // If QStash was not configured or failed to enqueue, use Next.js background execution
      if (!enqueued) {
        logger.info('Publishing via background execution (QStash not active)', { postId, workspaceId: resolvedWorkspaceId });
        try {
          const { after } = await import('next/server');
          if (typeof after === 'function') {
            after(async () => {
              try {
                logger.info('Background publish running via after()', { postId, workspaceId: resolvedWorkspaceId });
                await publishService.publishToAllPlatforms(postId, resolvedWorkspaceId);
              } catch (bgError) {
                const bgErr = bgError instanceof Error ? bgError : new Error(String(bgError));
                logger.error('Background publish failed', { postId, workspaceId: resolvedWorkspaceId, error: bgErr });
              }
            });
          } else {
            publishService.publishToAllPlatforms(postId, resolvedWorkspaceId).catch(err => {
              const e = err instanceof Error ? err : new Error(String(err));
              logger.error('Direct background publish failed', { postId, workspaceId: resolvedWorkspaceId, error: e });
            });
          }
        } catch {
          publishService.publishToAllPlatforms(postId, resolvedWorkspaceId).catch(err => {
            const e = err instanceof Error ? err : new Error(String(err));
            logger.error('Direct background publish failed', { postId, workspaceId: resolvedWorkspaceId, error: e });
          });
        }
      }

      return NextResponse.json({
        success: true,
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Publish API error', { error: err });
      return NextResponse.json(
        { error: 'Failed to publish post' },
        { status: 500 }
      );
    }
  });
}