import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import { SupabaseProfileRepository } from '@/lib/repositories/supabase/SupabaseProfileRepository';
import { PostAdapter, PlatformType } from '@/lib/ai/PostAdapter';
import { optimizeMediaForPlatform } from '@/lib/media/ImageOptimizer';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { logger } from '@/lib/logger';
import { sanitizeVideoCoverOptions } from '@/lib/platforms/videoCoverOptions';
import { sanitizeYouTubeOptions } from '@/lib/platforms/youtube/options';
import { sanitizeInstagramFirstComment } from '@/lib/platforms/instagram/firstComment';
import { sanitizePinterestOptions } from '@/lib/platforms/pinterest/options';
import { sanitizeRedditOptions } from '@/lib/platforms/reddit/options';
import { normalizeHashtags } from '@/lib/platforms/hashtags';
import { sanitizeStudioDraftSnapshot } from '@/lib/composer/studioDraftState';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { sanitizeUserFacingError } from '@/lib/errors/operationalErrorGuard';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';

const postRepository = new SupabasePostRepository();
const profileRepository = new SupabaseProfileRepository();

export async function POST(request: NextRequest) {
  const traceId = crypto.randomUUID();

  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { workspaceId, userId } = auth;
    const body = await request.json();
    const {
      postId,
      content,
      mode = 'ai',
      drafts = [],
      mediaItems = [],
      selectedPlatforms = [],
      selectedTargets = [],
      videoCover,
      youtubeOptions,
      pinterestOptions,
      redditOptions,
      instagramFirstComment,
      studioState,
    } = body;
    const sanitizedVideoCover = sanitizeVideoCoverOptions(videoCover);
    const sanitizedYouTubeOptions = sanitizeYouTubeOptions(youtubeOptions);
    const sanitizedPinterestOptions = sanitizePinterestOptions(pinterestOptions);
    const sanitizedRedditOptions = sanitizeRedditOptions(redditOptions);
    const sanitizedStudioState = sanitizeStudioDraftSnapshot(studioState);
    const hasIgFirstCommentField = instagramFirstComment !== undefined;
    const sanitizedIgFirstComment = sanitizeInstagramFirstComment(instagramFirstComment);

    const buildVariantMeta = (
      platform: string,
      existingMeta?: Record<string, unknown> | null,
      draftOverrides?: Record<string, any>
    ): Record<string, unknown> | undefined => {
      const next: Record<string, unknown> = { ...(existingMeta || {}) };
      if (platform === 'instagram' || platform === 'facebook') {
        const vc = sanitizeVideoCoverOptions(draftOverrides?.videoCover) ?? sanitizedVideoCover;
        if (vc) next.videoCover = vc;
      }
      if (platform === 'youtube') {
        const yt = sanitizeYouTubeOptions(draftOverrides?.youtubeOptions) ?? sanitizedYouTubeOptions;
        if (yt) next.youtube = yt;
      }
      if (platform === 'pinterest') {
        const pin = sanitizePinterestOptions(draftOverrides?.pinterestOptions) ?? sanitizedPinterestOptions;
        if (pin) next.pinterest = pin;
      }
      if (platform === 'reddit') {
        const rd = sanitizeRedditOptions(draftOverrides?.redditOptions) ?? sanitizedRedditOptions;
        if (rd) next.reddit = rd;
      }
      if (sanitizedStudioState) {
        next.studioState = sanitizedStudioState;
      }
      return Object.keys(next).length > 0 ? next : undefined;
    };

    const trimmedContent = typeof content === 'string' ? content.trim() : '';

    // Normalize media items
    const normalizedMedia = (mediaItems || [])
      .map((m: any) => {
        if (typeof m === 'string') return { url: m, type: 'image' as const };
        return { url: m.url as string, type: (m.type || 'image') as 'image' | 'video' | 'document' };
      })
      .filter((m: any) => Boolean(m.url));

    let activePostId = postId;

    if (activePostId) {
      // Verify workspace ownership
      const existing = await postRepository.findById(activePostId);
      if (!existing || existing.workspaceId !== workspaceId) {
        return NextResponse.json({ error: 'Draft not found or forbidden' }, { status: 404 });
      }

      // Update post record
      await postRepository.update(activePostId, {
        content: trimmedContent || existing.content,
        status: 'draft',
      });

      // Update or create variants
      const existingVariants = await postRepository.findVariantsByPostId(activePostId);

      if (Array.isArray(drafts) && drafts.length > 0) {
        const matchedVariantIds = new Set<string>();
        for (const d of drafts) {
          if (!d.platform) continue;
          const targetVariant = existingVariants.find(v => {
            if (matchedVariantIds.has(v.id)) return false;
            if (d.variantId && v.id === d.variantId) return true;
            if (d.platformConnectionId && v.platformConnectionId === d.platformConnectionId) return true;
            return !d.platformConnectionId && !v.platformConnectionId && v.platform === d.platform;
          });
          if (targetVariant) matchedVariantIds.add(targetVariant.id);

          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, d.platform as PlatformType);

          if (targetVariant) {
            const mergedMetadata = buildVariantMeta(d.platform, targetVariant.platformMetadata, d);
            const draftAutoFirstComment =
              d.platform === 'instagram'
                ? d.autoFirstComment !== undefined
                  ? (sanitizeInstagramFirstComment(d.autoFirstComment) ?? null)
                  : hasIgFirstCommentField
                    ? (sanitizedIgFirstComment ?? null)
                    : undefined
                : undefined;
            await postRepository.updateVariant(targetVariant.id, {
              status: 'draft',
              platformConnectionId: d.platformConnectionId ?? targetVariant.platformConnectionId ?? null,
              adaptedContent: d.content ?? targetVariant.adaptedContent,
              characterCount: (d.content ?? targetVariant.adaptedContent).length,
              hashtagStrategy:
                d.hashtags !== undefined
                  ? normalizeHashtags(d.hashtags, { includeHash: true })
                  : targetVariant.hashtagStrategy,
              firstCommentHint: d.firstCommentHint || targetVariant.firstCommentHint,
              ...(draftAutoFirstComment !== undefined ? { autoFirstComment: draftAutoFirstComment } : {}),
              mediaUrls: platformMedia.length > 0 ? platformMedia : targetVariant.mediaUrls,
              ...(mergedMetadata ? { platformMetadata: mergedMetadata } : {}),
            });
          } else {
            const createdMeta = buildVariantMeta(d.platform, undefined, d);
            const draftAutoFirstComment =
              d.platform === 'instagram'
                ? d.autoFirstComment !== undefined
                  ? (sanitizeInstagramFirstComment(d.autoFirstComment) ?? null)
                  : hasIgFirstCommentField
                    ? (sanitizedIgFirstComment ?? null)
                    : null
                : null;
            await postRepository.createVariant({
              postId: activePostId,
              platform: d.platform,
              platformConnectionId: d.platformConnectionId ?? null,
              adaptedContent: d.content || trimmedContent,
              characterCount: (d.content || trimmedContent).length,
              hashtagStrategy: normalizeHashtags(d.hashtags ?? [], { includeHash: true }),
              firstCommentHint: d.firstCommentHint || undefined,
              autoFirstComment: draftAutoFirstComment,
              mediaUrls: platformMedia,
              status: 'draft',
              ...(createdMeta ? { platformMetadata: createdMeta } : {}),
            });
          }
        }
        // Remove stale draft variants that were deselected by the user
        const staleDraftIds = existingVariants
          .filter((v) => v.status === 'draft' && !matchedVariantIds.has(v.id))
          .map((v) => v.id);
        if (staleDraftIds.length > 0) {
          await supabaseAdmin.from('post_variants').delete().in('id', staleDraftIds);
        }
      } else if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
        const matchedVariantIds = new Set<string>();
        for (const t of selectedTargets) {
          if (!t?.platform) continue;
          const targetVariant = existingVariants.find(v => {
            if (matchedVariantIds.has(v.id)) return false;
            return t.platformConnectionId
              ? v.platformConnectionId === t.platformConnectionId
              : v.platform === t.platform;
          });
          if (targetVariant) matchedVariantIds.add(targetVariant.id);
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, t.platform as PlatformType);
          if (targetVariant) {
            const mergedMeta = buildVariantMeta(t.platform, targetVariant.platformMetadata);
            await postRepository.updateVariant(targetVariant.id, {
              status: 'draft',
              platformConnectionId: t.platformConnectionId ?? targetVariant.platformConnectionId ?? null,
              adaptedContent: trimmedContent || targetVariant.adaptedContent,
              characterCount: (trimmedContent || targetVariant.adaptedContent).length,
              ...(t.platform === 'instagram' && hasIgFirstCommentField
                ? { autoFirstComment: sanitizedIgFirstComment ?? null }
                : {}),
              mediaUrls: platformMedia.length > 0 ? platformMedia : targetVariant.mediaUrls,
              ...(mergedMeta ? { platformMetadata: mergedMeta } : {}),
            });
          } else {
            const createdMeta = buildVariantMeta(t.platform);
            await postRepository.createVariant({
              postId: activePostId,
              platform: t.platform,
              platformConnectionId: t.platformConnectionId ?? null,
              adaptedContent: trimmedContent,
              characterCount: trimmedContent.length,
              hashtagStrategy: [],
              autoFirstComment: t.platform === 'instagram' ? (sanitizedIgFirstComment ?? null) : null,
              mediaUrls: platformMedia,
              status: 'draft',
              ...(createdMeta ? { platformMetadata: createdMeta } : {}),
            });
          }
        }
        const staleDraftIds = existingVariants
          .filter((v) => v.status === 'draft' && !matchedVariantIds.has(v.id))
          .map((v) => v.id);
        if (staleDraftIds.length > 0) {
          await supabaseAdmin.from('post_variants').delete().in('id', staleDraftIds);
        }
      } else if (Array.isArray(selectedPlatforms) && selectedPlatforms.length > 0) {
        for (const p of selectedPlatforms) {
          const targetVariant = existingVariants.find(v => v.platform === p);
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, p as PlatformType);

          if (targetVariant) {
            const mergedMeta = buildVariantMeta(p, targetVariant.platformMetadata);
            await postRepository.updateVariant(targetVariant.id, {
              status: 'draft',
              adaptedContent: trimmedContent || targetVariant.adaptedContent,
              characterCount: (trimmedContent || targetVariant.adaptedContent).length,
              ...(p === 'instagram' && hasIgFirstCommentField
                ? { autoFirstComment: sanitizedIgFirstComment ?? null }
                : {}),
              mediaUrls: platformMedia.length > 0 ? platformMedia : targetVariant.mediaUrls,
              ...(mergedMeta ? { platformMetadata: mergedMeta } : {}),
            });
          } else {
            const createdMeta = buildVariantMeta(p);
            await postRepository.createVariant({
              postId: activePostId,
              platform: p,
              adaptedContent: trimmedContent,
              characterCount: trimmedContent.length,
              hashtagStrategy: [],
              autoFirstComment: p === 'instagram' ? (sanitizedIgFirstComment ?? null) : null,
              mediaUrls: platformMedia,
              status: 'draft',
              ...(createdMeta ? { platformMetadata: createdMeta } : {}),
            });
          }
        }
      }
    } else {
      // Create new draft post
      const workspaceProfile = await profileRepository.findByWorkspaceId(workspaceId);

      const newPost = await postRepository.create({
        profileId: workspaceProfile?.id || '',
        workspaceId,
        content: trimmedContent,
        adaptationPromptVersion: mode === 'quick' ? 'direct-broadcast' : PostAdapter['PROMPT_VERSION'],
      });

      activePostId = newPost.id;

      if (Array.isArray(drafts) && drafts.length > 0) {
        for (const d of drafts) {
          if (!d.platform) continue;
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, d.platform as PlatformType);
          const newMeta = buildVariantMeta(d.platform, undefined, d);
          await postRepository.createVariant({
            postId: activePostId,
            platform: d.platform,
            platformConnectionId: d.platformConnectionId ?? null,
            adaptedContent: d.content || trimmedContent,
            characterCount: (d.content || trimmedContent).length,
            hashtagStrategy: normalizeHashtags(d.hashtags ?? [], { includeHash: true }),
            firstCommentHint: d.firstCommentHint || undefined,
            autoFirstComment:
              d.platform === 'instagram'
                ? d.autoFirstComment !== undefined
                  ? (sanitizeInstagramFirstComment(d.autoFirstComment) ?? null)
                  : (sanitizedIgFirstComment ?? null)
                : null,
            mediaUrls: platformMedia,
            status: 'draft',
            ...(newMeta ? { platformMetadata: newMeta } : {}),
          });
        }
      } else if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
        for (const t of selectedTargets) {
          if (!t?.platform) continue;
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, t.platform as PlatformType);
          const newMeta = buildVariantMeta(t.platform);
          await postRepository.createVariant({
            postId: activePostId,
            platform: t.platform,
            platformConnectionId: t.platformConnectionId ?? null,
            adaptedContent: trimmedContent,
            characterCount: trimmedContent.length,
            hashtagStrategy: [],
            autoFirstComment: t.platform === 'instagram' ? (sanitizedIgFirstComment ?? null) : null,
            mediaUrls: platformMedia,
            status: 'draft',
            ...(newMeta ? { platformMetadata: newMeta } : {}),
          });
        }
      } else if (Array.isArray(selectedPlatforms) && selectedPlatforms.length > 0) {
        for (const p of selectedPlatforms) {
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, p as PlatformType);
          const newMeta = buildVariantMeta(p);
          await postRepository.createVariant({
            postId: activePostId,
            platform: p,
            adaptedContent: trimmedContent,
            characterCount: trimmedContent.length,
            hashtagStrategy: [],
            autoFirstComment: p === 'instagram' ? (sanitizedIgFirstComment ?? null) : null,
            mediaUrls: platformMedia,
            status: 'draft',
            ...(newMeta ? { platformMetadata: newMeta } : {}),
          });
        }
      }
    }

    logger.info('Post saved as draft successfully', { traceId, postId: activePostId, workspaceId });
    return NextResponse.json({ success: true, postId: activePostId });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Failed to save post as draft', { traceId, error: err });
    void reportOperationalErrorToAdminAudit({
      service: 'composer_save_draft',
      rawError: err,
    });
    return NextResponse.json(
      {
        error: 'Failed to save draft',
        details: sanitizeUserFacingError(err.message, { surface: 'general' }),
      },
      { status: 500 }
    );
  }
}
