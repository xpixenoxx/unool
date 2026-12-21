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
      instagramFirstComment,
    } = body;
    const sanitizedVideoCover = sanitizeVideoCoverOptions(videoCover);
    const sanitizedYouTubeOptions = sanitizeYouTubeOptions(youtubeOptions);
    const hasIgFirstCommentField = instagramFirstComment !== undefined;
    const sanitizedIgFirstComment = sanitizeInstagramFirstComment(instagramFirstComment);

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
            const draftVideoCover =
              d.platform === 'instagram' || d.platform === 'facebook'
                ? sanitizeVideoCoverOptions(d.videoCover) ?? sanitizedVideoCover
                : undefined;
            const draftYouTubeOptions =
              d.platform === 'youtube'
                ? sanitizeYouTubeOptions(d.youtubeOptions) ?? sanitizedYouTubeOptions
                : undefined;
            const mergedMetadata =
              draftVideoCover || draftYouTubeOptions
                ? {
                    ...(targetVariant.platformMetadata || {}),
                    ...(draftVideoCover ? { videoCover: draftVideoCover } : {}),
                    ...(draftYouTubeOptions ? { youtube: draftYouTubeOptions } : {}),
                  }
                : undefined;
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
              hashtagStrategy: d.hashtags || targetVariant.hashtagStrategy,
              firstCommentHint: d.firstCommentHint || targetVariant.firstCommentHint,
              ...(draftAutoFirstComment !== undefined ? { autoFirstComment: draftAutoFirstComment } : {}),
              mediaUrls: platformMedia.length > 0 ? platformMedia : targetVariant.mediaUrls,
              ...(mergedMetadata ? { platformMetadata: mergedMetadata } : {}),
            });
          } else {
            const draftVideoCover =
              d.platform === 'instagram' || d.platform === 'facebook'
                ? sanitizeVideoCoverOptions(d.videoCover) ?? sanitizedVideoCover
                : undefined;
            const draftYouTubeOptions =
              d.platform === 'youtube'
                ? sanitizeYouTubeOptions(d.youtubeOptions) ?? sanitizedYouTubeOptions
                : undefined;
            const createdMeta = {
              ...(draftVideoCover ? { videoCover: draftVideoCover } : {}),
              ...(draftYouTubeOptions ? { youtube: draftYouTubeOptions } : {}),
            };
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
              hashtagStrategy: d.hashtags || [],
              firstCommentHint: d.firstCommentHint || undefined,
              autoFirstComment: draftAutoFirstComment,
              mediaUrls: platformMedia,
              status: 'draft',
              ...(Object.keys(createdMeta).length > 0 ? { platformMetadata: createdMeta } : {}),
            });
          }
        }
      } else if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
        for (const t of selectedTargets) {
          if (!t?.platform) continue;
          const targetVariant = existingVariants.find(v =>
            t.platformConnectionId
              ? v.platformConnectionId === t.platformConnectionId
              : v.platform === t.platform
          );
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, t.platform as PlatformType);
          if (targetVariant) {
            await postRepository.updateVariant(targetVariant.id, {
              status: 'draft',
              platformConnectionId: t.platformConnectionId ?? targetVariant.platformConnectionId ?? null,
              adaptedContent: trimmedContent || targetVariant.adaptedContent,
              characterCount: (trimmedContent || targetVariant.adaptedContent).length,
              ...(t.platform === 'instagram' && hasIgFirstCommentField
                ? { autoFirstComment: sanitizedIgFirstComment ?? null }
                : {}),
              mediaUrls: platformMedia.length > 0 ? platformMedia : targetVariant.mediaUrls,
            });
          } else {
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
            });
          }
        }
      } else if (Array.isArray(selectedPlatforms) && selectedPlatforms.length > 0) {
        for (const p of selectedPlatforms) {
          const targetVariant = existingVariants.find(v => v.platform === p);
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, p as PlatformType);

          if (targetVariant) {
            await postRepository.updateVariant(targetVariant.id, {
              status: 'draft',
              adaptedContent: trimmedContent || targetVariant.adaptedContent,
              characterCount: (trimmedContent || targetVariant.adaptedContent).length,
              ...(p === 'instagram' && hasIgFirstCommentField
                ? { autoFirstComment: sanitizedIgFirstComment ?? null }
                : {}),
              mediaUrls: platformMedia.length > 0 ? platformMedia : targetVariant.mediaUrls,
            });
          } else {
            await postRepository.createVariant({
              postId: activePostId,
              platform: p,
              adaptedContent: trimmedContent,
              characterCount: trimmedContent.length,
              hashtagStrategy: [],
              autoFirstComment: p === 'instagram' ? (sanitizedIgFirstComment ?? null) : null,
              mediaUrls: platformMedia,
              status: 'draft',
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
          const draftVideoCover =
            d.platform === 'instagram' || d.platform === 'facebook'
              ? sanitizeVideoCoverOptions(d.videoCover) ?? sanitizedVideoCover
              : undefined;
          const draftYouTubeOptions =
            d.platform === 'youtube'
              ? sanitizeYouTubeOptions(d.youtubeOptions) ?? sanitizedYouTubeOptions
              : undefined;
          const newMeta = {
            ...(draftVideoCover ? { videoCover: draftVideoCover } : {}),
            ...(draftYouTubeOptions ? { youtube: draftYouTubeOptions } : {}),
          };
          await postRepository.createVariant({
            postId: activePostId,
            platform: d.platform,
            platformConnectionId: d.platformConnectionId ?? null,
            adaptedContent: d.content || trimmedContent,
            characterCount: (d.content || trimmedContent).length,
            hashtagStrategy: d.hashtags || [],
            firstCommentHint: d.firstCommentHint || undefined,
            autoFirstComment:
              d.platform === 'instagram'
                ? d.autoFirstComment !== undefined
                  ? (sanitizeInstagramFirstComment(d.autoFirstComment) ?? null)
                  : (sanitizedIgFirstComment ?? null)
                : null,
            mediaUrls: platformMedia,
            status: 'draft',
            ...(Object.keys(newMeta).length > 0 ? { platformMetadata: newMeta } : {}),
          });
        }
      } else if (Array.isArray(selectedTargets) && selectedTargets.length > 0) {
        for (const t of selectedTargets) {
          if (!t?.platform) continue;
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, t.platform as PlatformType);
          const targetVideoCover =
            t.platform === 'instagram' || t.platform === 'facebook'
              ? sanitizedVideoCover
              : undefined;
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
            ...(targetVideoCover ? { platformMetadata: { videoCover: targetVideoCover } } : {}),
            ...(t.platform === 'youtube' && sanitizedYouTubeOptions
              ? { platformMetadata: { youtube: sanitizedYouTubeOptions } }
              : {}),
          });
        }
      } else if (Array.isArray(selectedPlatforms) && selectedPlatforms.length > 0) {
        for (const p of selectedPlatforms) {
          const platformMedia = await optimizeMediaForPlatform(normalizedMedia, p as PlatformType);
          const platVideoCover =
            p === 'instagram' || p === 'facebook' ? sanitizedVideoCover : undefined;
          await postRepository.createVariant({
            postId: activePostId,
            platform: p,
            adaptedContent: trimmedContent,
            characterCount: trimmedContent.length,
            hashtagStrategy: [],
            autoFirstComment: p === 'instagram' ? (sanitizedIgFirstComment ?? null) : null,
            mediaUrls: platformMedia,
            status: 'draft',
            ...(platVideoCover ? { platformMetadata: { videoCover: platVideoCover } } : {}),
            ...(p === 'youtube' && sanitizedYouTubeOptions
              ? { platformMetadata: { youtube: sanitizedYouTubeOptions } }
              : {}),
          });
        }
      }
    }

    logger.info('Post saved as draft successfully', { traceId, postId: activePostId, workspaceId });
    return NextResponse.json({ success: true, postId: activePostId });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Failed to save post as draft', { traceId, error: err });
    return NextResponse.json({ error: 'Failed to save draft', details: err.message }, { status: 500 });
  }
}
