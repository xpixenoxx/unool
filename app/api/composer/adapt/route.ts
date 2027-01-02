import { NextRequest, NextResponse } from 'next/server';
import { PostAdapter, PlatformType, AdaptedPost, AdaptationContext } from '@/lib/ai/PostAdapter';
import { buildCreatorIdentityContext } from '@/lib/ai/studioContext';
import { resolveAiPersonalization } from '@/lib/ai/resolvePersonalization';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { trackAiUsage, planEnforcement } from '@/lib/entitlements';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import { SupabaseProfileRepository } from '@/lib/repositories/supabase/SupabaseProfileRepository';
import { getCurrentAuth } from '@/lib/auth/server';
import { optimizeMediaForPlatform } from '@/lib/media/ImageOptimizer';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { sanitizePinterestOptions } from '@/lib/platforms/pinterest/options';
import { sanitizeVideoCoverOptions } from '@/lib/platforms/videoCoverOptions';
import { sanitizeYouTubeOptions } from '@/lib/platforms/youtube/options';
import { sanitizeRedditOptions } from '@/lib/platforms/reddit/options';
import { sanitizeInstagramFirstComment } from '@/lib/platforms/instagram/firstComment';
import {
  ensureBrandLinksInText,
  sanitizeStudioDraftSnapshot,
} from '@/lib/composer/studioDraftState';
import { sanitizeUserFacingError } from '@/lib/errors/operationalErrorGuard';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';


const postRepository = new SupabasePostRepository();
const profileRepository = new SupabaseProfileRepository();

export const maxDuration = 300; // 5 minutes max execution duration

export async function POST(request: NextRequest) {
  return planEnforcement.useAI(request, async (request) => {
    const traceId = crypto.randomUUID();

    try {
      const auth = await getCurrentAuth(request);

      if (!auth) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      const { userId, workspaceId } = auth;

      const body = await request.json();
      const { content, profileId, mediaItems, selectedPlatforms, selectedTargets, postId: existingPostId, pinterestOptions, videoCover, youtubeOptions, redditOptions, instagramFirstComment, studioState, requiredBrandLinkUrl } = body;
      const sanitizedPinterestOptions = sanitizePinterestOptions(pinterestOptions);
      const sanitizedVideoCover = sanitizeVideoCoverOptions(videoCover);
      const sanitizedYouTubeOptions = sanitizeYouTubeOptions(youtubeOptions);
      const sanitizedRedditOptions = sanitizeRedditOptions(redditOptions);
      const sanitizedIgFirstComment = sanitizeInstagramFirstComment(instagramFirstComment);
      const sanitizedStudioState = sanitizeStudioDraftSnapshot(studioState);

      if (!content || typeof content !== 'string' || !content.trim()) {
        return NextResponse.json({ error: 'Content is required' }, { status: 400 });
      }

      // ─── ContentGuard: validate input before any AI call ───────────────
      const guard = ContentGuard.validateInput(content, { route: 'composer/adapt' });
      if (!guard.safe) {
        logger.warn('ContentGuard blocked composer input', {
          code: guard.violation.code,
          internal: guard.violation.internal,
          workspaceId,
          traceId,
        });
        return NextResponse.json(ContentGuard.blockedResponse(guard.violation), { status: 400 });
      }
      const safeContent = guard.sanitizedContent;

      // Load profile strictly server-side from authenticated workspace
      let targetProfile = await profileRepository.findByWorkspaceId(workspaceId);

      // Reject cross-workspace profileId spoofing if client specified a mismatched profileId
      if (profileId && targetProfile && profileId !== targetProfile.id) {
        return NextResponse.json({ error: 'Forbidden: profile does not belong to this workspace' }, { status: 403 });
      }
      if (profileId && !targetProfile) {
        return NextResponse.json({ error: 'Forbidden: profile does not belong to this workspace' }, { status: 403 });
      }

      // Auto-provision an initial workspace profile row if none exists yet so adaptation never hard-blocks
      if (!targetProfile) {
        const tempSubdomain = `user-${userId.substring(0, 8)}-${Date.now().toString(36)}`;
        targetProfile = await profileRepository.create({
          workspaceId,
          userId,
          subdomain: tempSubdomain,
          name: 'Creator',
        });
      }

      const resolvedProfileId = targetProfile.id;
      const profileContext: AdaptationContext = {
        profileName: targetProfile.name || undefined,
        profileHeadline: targetProfile.headline || undefined,
      };

      // Check if personalization is toggled off in request or Settings > AI & Brand Voice
      const personalization = await resolveAiPersonalization({
        userId,
        workspaceId,
        disablePersonalization: Boolean(body.disablePersonalization),
        bodyStudioProfile: body.studioProfile,
        profileStudioProfile: targetProfile.studioProfile as Record<string, any> | null,
        profileOnboardingAnswers: targetProfile.onboardingAnswers as Record<string, any> | null,
      });

      let profileApplied = false;

      if (personalization.enabled) {
        const effectiveStudio = personalization.studioProfile;
        const creatorContext = buildCreatorIdentityContext({
          profile: targetProfile,
          studioProfile: effectiveStudio,
        });
        if (creatorContext) {
          profileContext.studioProfile = effectiveStudio;
          profileContext.studioContext = creatorContext;
          profileApplied = true;
        }
      } else {
        profileContext.disablePersonalization = true;
      }

      // Server-side only logging (Zero personal text)
      logger.info('Composer adaptation studio profile applied', {
        workspaceId,
        applied: profileApplied,
      });

      const { PLATFORM_SPECS } = await import('@/lib/ai/PostAdapter');
      const { SupabasePlatformRepository } = await import('@/lib/repositories/supabase/SupabasePlatformRepository');
      const platformRepo = new SupabasePlatformRepository();
      const workspaceConnections = await platformRepo.findByWorkspaceId(workspaceId);
      const validConnectionById = new Map(
        workspaceConnections.filter(c => c.status === 'connected').map(c => [c.id, c])
      );

      interface AdaptTarget {
        platform: PlatformType;
        platformConnectionId?: string | null;
      }

      let rawTargets: AdaptTarget[] = [];

      if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
        for (const t of selectedTargets) {
          if (!t || !t.platform) continue;
          if (t.platformConnectionId) {
            const conn = validConnectionById.get(t.platformConnectionId);
            if (!conn || conn.platform !== t.platform) continue;
            rawTargets.push({ platform: t.platform as PlatformType, platformConnectionId: conn.id });
          } else {
            rawTargets.push({ platform: t.platform as PlatformType, platformConnectionId: null });
          }
        }
      } else if (selectedPlatforms && Array.isArray(selectedPlatforms) && selectedPlatforms.length > 0) {
        rawTargets = (selectedPlatforms as PlatformType[]).map((platform) => {
          const defaultConn = workspaceConnections.find(c => c.status === 'connected' && c.platform === platform);
          return { platform, platformConnectionId: defaultConn?.id ?? null };
        });
      } else {
        rawTargets = workspaceConnections
          .filter(c => c.status === 'connected')
          .map(c => ({ platform: c.platform as PlatformType, platformConnectionId: c.id }));
      }

      if (rawTargets.length === 0) {
        return NextResponse.json(
          { error: 'No active platform connections found' },
          { status: 400 }
        );
      }

      // Strip platforms that have no AI adaptation spec (e.g. 'manual') to avoid crashes
      const activeTargets = rawTargets.filter(t => t.platform in PLATFORM_SPECS);
      const activePlatforms: PlatformType[] = Array.from(new Set(activeTargets.map(t => t.platform)));

      if (activePlatforms.length === 0) {
        return NextResponse.json(
          { error: 'None of the connected platforms support AI adaptation' },
          { status: 400 }
        );
      }

      logger.info('Composer adaptation requested', { traceId, workspaceId, contentLength: content.length, activePlatforms });

      // Adapt content for all connected platforms
      const results = await PostAdapter.adaptForPlatforms(safeContent, activePlatforms, profileContext);

      const variants: Record<PlatformType, AdaptedPost> = {} as Record<PlatformType, AdaptedPost>;
      let totalTokensIn = 0;
      let totalTokensOut = 0;
      const failedPlatforms: string[] = [];

      for (const platform of activePlatforms) {
        const result = results[platform];
        if (!result.ok) {
          logger.error('Adaptation failed for platform', { platform, error: result.error });
          failedPlatforms.push(platform);
          continue;
        }
        const preservedContent = ensureBrandLinksInText(
          result.value.content,
          safeContent,
          typeof requiredBrandLinkUrl === 'string' ? requiredBrandLinkUrl : undefined
        );
        variants[platform] = {
          ...result.value,
          content: preservedContent,
          characterCount: preservedContent.length,
        };
        totalTokensIn += content.length + JSON.stringify(profileContext).length;
        totalTokensOut += preservedContent.length;
      }

      // Only fail if ALL platforms failed
      if (Object.keys(variants).length === 0) {
        return NextResponse.json(
          { error: `Failed to adapt for all platforms: ${failedPlatforms.join(', ')}` },
          { status: 500 }
        );
      }

      // Create post with variants in database (reuse existing postId if provided on retries)
      let activePostId = existingPostId;
      if (activePostId) {
        const existingPost = await postRepository.findById(activePostId);
        if (!existingPost || existingPost.workspaceId !== workspaceId) {
          return NextResponse.json({ error: 'Forbidden: post does not belong to this workspace' }, { status: 403 });
        }
        // Post is being re-adapted/edited: update content and reset status to 'draft'
        await postRepository.update(activePostId, {
          content: content.trim(),
          status: 'draft',
        });
        // Clear previous variants for this post so duplicate variants are never created
        await supabaseAdmin.from('post_variants').delete().eq('post_id', activePostId);
      } else {
        const post = await postRepository.create({
          profileId: resolvedProfileId || '',
          workspaceId,
          content: content.trim(),
          adaptationPromptVersion: PostAdapter['PROMPT_VERSION'],
        });
        activePostId = post.id;
      }

      // Create variants for each target account whose platform was successfully adapted
      const createdTargetVariants: Array<{
        variantId: string;
        platform: string;
        platformConnectionId: string | null;
        content: string;
        characterCount: number;
        hashtags: string[];
        firstCommentHint?: string;
      }> = [];

      const normalizedMedia = (mediaItems || []).map((m: any) => {
        if (typeof m === 'string') {
          return { url: m, type: 'image' as const };
        }
        return { url: m.url as string, type: (m.type || 'image') as 'image' | 'video' };
      }).filter((m: any) => Boolean(m.url));

      for (const target of activeTargets) {
        const adapted = variants[target.platform];
        if (!adapted) continue;

        let status: 'draft' | 'failed' | 'published' = 'draft';
        let errorObj: any = null;
        const hasVideo = normalizedMedia.some((m: any) => m.type === 'video');
        const hasImage = normalizedMedia.some((m: any) => m.type === 'image');

        if (target.platform === 'pinterest' && !hasImage && !hasVideo) {
          status = 'failed';
          errorObj = { code: 'MEDIA_REQUIRED', message: 'Pinterest requires at least one image or video to create a Pin.' };
        } else if (target.platform === 'dribbble' && !hasImage) {
          status = 'failed';
          errorObj = { code: 'MEDIA_REQUIRED', message: 'Dribbble requires an image to create a Shot.' };
        }

        const finalMedia = await optimizeMediaForPlatform(normalizedMedia, target.platform);

        const variantMeta: Record<string, unknown> = {
          ...(target.platform === 'pinterest' && sanitizedPinterestOptions ? { pinterest: sanitizedPinterestOptions } : {}),
          ...((target.platform === 'instagram' || target.platform === 'facebook') && sanitizedVideoCover ? { videoCover: sanitizedVideoCover } : {}),
          ...(target.platform === 'youtube' && sanitizedYouTubeOptions ? { youtube: sanitizedYouTubeOptions } : {}),
          ...(target.platform === 'reddit' && sanitizedRedditOptions ? { reddit: sanitizedRedditOptions } : {}),
          ...(sanitizedStudioState ? { studioState: sanitizedStudioState } : {}),
        };

        const created = await postRepository.createVariant({
          postId: activePostId,
          platform: target.platform,
          platformConnectionId: target.platformConnectionId ?? null,
          adaptedContent: adapted.content,
          mediaUrls: finalMedia,
          characterCount: adapted.characterCount,
          hashtagStrategy: adapted.hashtags,
          firstCommentHint: adapted.firstCommentHint || undefined,
          autoFirstComment: target.platform === 'instagram' ? sanitizedIgFirstComment ?? null : null,
          status,
          error: errorObj,
          ...(Object.keys(variantMeta).length > 0 ? { platformMetadata: variantMeta } : {}),
        });

        createdTargetVariants.push({
          variantId: created.id,
          platform: target.platform,
          platformConnectionId: created.platformConnectionId ?? target.platformConnectionId ?? null,
          content: adapted.content,
          characterCount: adapted.characterCount,
          hashtags: adapted.hashtags,
          firstCommentHint: adapted.firstCommentHint ?? undefined,
        });
      }

      // Track AI usage (approximate)
      await trackAiUsage(
        workspaceId,
        userId,
        Math.ceil(totalTokensIn / 4),
        Math.ceil(totalTokensOut / 4),
        'post-adaptation',
        config.AI_DEFAULT_MODEL
      );

      logger.info('Composer adaptation completed', {
        traceId,
        postId: activePostId,
        platforms: Object.keys(variants),
        targetVariantCount: createdTargetVariants.length,
      });

      // Build dynamic response with all variants
      const responseVariants: Record<string, { content: string; characterCount: number; hashtags: string[]; firstCommentHint?: string }> = {};
      for (const [platform, adapted] of Object.entries(variants)) {
        responseVariants[platform] = {
          content: adapted.content,
          characterCount: adapted.characterCount,
          hashtags: adapted.hashtags,
          firstCommentHint: adapted.firstCommentHint ?? undefined,
        };
      }

      return NextResponse.json({
        postId: activePostId,
        variants: responseVariants,
        targetVariants: createdTargetVariants,
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Composer adaptation API error', { traceId, error: err, errorString: error });
      void reportOperationalErrorToAdminAudit({
        service: 'composer_adapt',
        rawError: err,
      });
      return NextResponse.json(
        {
          error: 'Adaptation failed',
          details: sanitizeUserFacingError(err.message, { surface: 'ai' }),
        },
        { status: 500 }
      );
    }
  });
}
