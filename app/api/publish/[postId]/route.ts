import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import { logger } from '@/lib/logger';
import { config } from '@/lib/config/schema';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  reconcileStalePublishingVariants,
  STALE_PUBLISHING_TIMEOUT_MS,
} from '@/lib/services/PublishService';
import { sanitizeVariantErrorForUser } from '@/lib/errors/operationalErrorGuard';

const postRepository = new SupabasePostRepository();

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ postId: string }> }
) {
  const traceId = crypto.randomUUID();
  const { postId } = await params;

  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const post = await postRepository.findById(postId);
    if (!post) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }

    // Verify workspace ownership
    if (post.workspaceId !== auth.workspaceId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { SupabasePlatformRepository } = await import('@/lib/repositories/supabase/SupabasePlatformRepository');
    const platformRepo = new SupabasePlatformRepository();
    const connections = await platformRepo.findByWorkspaceId(auth.workspaceId);
    const connectedPlatforms = new Set(connections.filter(c => c.status === 'connected').map(c => c.platform));

    let currentPost = post;
    let allVariants = await postRepository.findVariantsByPostId(postId);

    const hasStalePublishing = allVariants.some(
      (v) =>
        v.status === 'publishing' &&
        Date.now() - v.updatedAt.getTime() >= STALE_PUBLISHING_TIMEOUT_MS
    );
    if (hasStalePublishing) {
      try {
        const rec = await reconcileStalePublishingVariants({ postIds: [postId] });
        if (rec.failedVariantIds.length > 0) {
          const [refreshedPost, refreshedVariants] = await Promise.all([
            postRepository.findById(postId),
            postRepository.findVariantsByPostId(postId),
          ]);
          if (refreshedPost) currentPost = refreshedPost;
          allVariants = refreshedVariants;
        }
      } catch (recErr) {
        logger.warn('Failed to reconcile stale publishing variants on GET /api/publish/[postId]', {
          traceId,
          postId,
          error: recErr,
        });
      }
    }

    // Look up platform_posts for each variant to get the live platformUrl
    const variantPlatformUrls: Record<string, string> = {};
    for (const v of allVariants) {
      if (v.status === 'published') {
        const platformPosts = await platformRepo.findPlatformPostsByVariant(v.id);
        if (platformPosts.length > 0 && platformPosts[0].platformUrl) {
          variantPlatformUrls[v.id] = platformPosts[0].platformUrl;
        }
      }
    }

    logger.info('Post with variants fetched', { traceId, postId, variantCount: allVariants.length });

    const isFlightPlan = Boolean(currentPost.arcId || currentPost.adaptationPromptVersion === 'schedule-engine-v1');
    const isQuickBroadcast = currentPost.adaptationPromptVersion === 'direct-broadcast';
    const origin: 'flightplan' | 'quick-broadcast' | 'ai-composer' = isFlightPlan
      ? 'flightplan'
      : isQuickBroadcast
        ? 'quick-broadcast'
        : 'ai-composer';

    const connectionIds = Array.from(
      new Set(allVariants.map(v => v.platformConnectionId).filter((id): id is string => Boolean(id)))
    );
    const connectionMetaById: Record<string, { username?: string | null; displayName?: string | null; avatarUrl?: string | null }> = {};
    if (connectionIds.length > 0) {
      const { data: connRows } = await supabaseAdmin
        .from('platform_connections')
        .select('id, username, display_name, avatar_url')
        .in('id', connectionIds);
      for (const row of connRows || []) {
        connectionMetaById[row.id] = {
          username: row.username ?? null,
          displayName: row.display_name ?? null,
          avatarUrl: row.avatar_url ?? null,
        };
      }
    }

    return NextResponse.json({
      post: {
        id: currentPost.id,
        profileId: currentPost.profileId,
        workspaceId: currentPost.workspaceId,
        content: currentPost.content,
        status: currentPost.status,
        scheduledAt: currentPost.scheduledAt?.toISOString() ?? null,
        scheduleStrategy: currentPost.scheduleStrategy,
        arcId: currentPost.arcId,
        adaptationPromptVersion: currentPost.adaptationPromptVersion ?? null,
        origin,
        createdAt: currentPost.createdAt.toISOString(),
        updatedAt: currentPost.updatedAt.toISOString(),
      },
      variants: allVariants.map((v) => {
        const connMeta = v.platformConnectionId ? connectionMetaById[v.platformConnectionId] : undefined;
        return {
          id: v.id,
          postId: v.postId,
          platform: v.platform,
          platformConnectionId: v.platformConnectionId ?? null,
          accountUsername: connMeta?.username ?? null,
          accountDisplayName: connMeta?.displayName ?? null,
          accountAvatarUrl: connMeta?.avatarUrl ?? null,
          adaptedContent: v.adaptedContent,
          mediaUrls: v.mediaUrls ?? [],
          characterCount: v.characterCount,
          hashtagStrategy: v.hashtagStrategy ?? [],
          firstCommentHint: v.firstCommentHint,
          scheduledAt: v.scheduledAt?.toISOString() ?? null,
          autoFirstComment: v.autoFirstComment,
          platformMetadata: v.platformMetadata ?? null,
          status: v.status,
          error: sanitizeVariantErrorForUser(v.error, v.platform),
          platformUrl: variantPlatformUrls[v.id] || null,
          createdAt: v.createdAt.toISOString(),
          updatedAt: v.updatedAt.toISOString(),
        };
      }),
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Failed to fetch post', { traceId, postId, error: err });
    return NextResponse.json({ error: 'Failed to fetch post' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ postId: string }> }
) {
  const traceId = crypto.randomUUID();
  const { postId } = await params;

  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const post = await postRepository.findById(postId);
    if (!post) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }

    // Verify workspace ownership & editor+ RBAC
    if (post.workspaceId !== auth.workspaceId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    if (typeof requireWorkspaceRole === 'function') {
      const roleCheck = await requireWorkspaceRole(auth.userId, auth.workspaceId, ['owner', 'admin', 'editor']);
      if (!roleCheck.allowed) {
        return NextResponse.json(
          { error: 'Insufficient workspace permissions to delete posts.' },
          { status: 403 }
        );
      }
    }



    // 1. Find all variants for this post
    const variants = await postRepository.findVariantsByPostId(postId);
    const variantIds = variants.map(v => v.id);

    // 1b. Cancel any scheduled QStash timers on the parent post or its variants so deleted posts never fire orphaned webhooks
    const qstashIdsToCancel = Array.from(
      new Set(
        [
          post.qstashMessageId,
          ...variants.map(v => v.qstashMessageId),
        ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      )
    );
    if (qstashIdsToCancel.length > 0) {
      try {
        const { queueService } = await import('@/lib/services/QueueService');
        await Promise.allSettled(
          qstashIdsToCancel.map(msgId => queueService.cancelScheduledTask(msgId))
        );
      } catch (cancelErr) {
        logger.warn('Non-fatal error cancelling QStash timers during post delete', {
          traceId,
          postId,
          qstashCount: qstashIdsToCancel.length,
          error: cancelErr,
        });
      }
    }

    // 1c. Preserve monthly publish quota accounting when a PUBLISHED post is deleted
    const wasPublished =
      post.status === 'published' ||
      variants.some((v) => v.status === 'published');
    if (wasPublished) {
      try {
        await supabaseAdmin.from('api_calls').insert({
          workspace_id: auth.workspaceId,
          endpoint: `published_post_deleted:${postId}`,
          created_at: post.createdAt.toISOString(),
        });
      } catch (quotaLedgerErr) {
        logger.warn('Failed to record deleted published post in quota ledger', {
          traceId,
          postId,
          error: quotaLedgerErr,
        });
      }
    }

    if (variantIds.length > 0) {
      // 2. Delete platform_posts if any exist
      await supabaseAdmin.from('platform_posts').delete().in('post_variant_id', variantIds);
      // 3. Delete post_variants
      await supabaseAdmin.from('post_variants').delete().in('id', variantIds);
    }

    // 4. Delete the post record
    const { error: deleteError } = await supabaseAdmin
      .from('posts')
      .delete()
      .eq('id', postId)
      .eq('workspace_id', auth.workspaceId);

    if (deleteError) {
      throw deleteError;
    }

    logger.info('Draft post removed successfully', { traceId, postId });
    return NextResponse.json({ success: true, message: 'Draft removed successfully' });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Failed to delete post', { traceId, postId, error: err });
    return NextResponse.json({ error: 'Failed to delete post' }, { status: 500 });
  }
}
