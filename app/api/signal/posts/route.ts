import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { extractExtendedEngagement } from '@/lib/services/analytics/normalize';
import { syncWorkspaceEngagement } from '@/lib/services/analytics/syncEngagement';
import { deleteRemotePlatformPosts, type RemoteDeleteSummary } from '@/lib/services/posts/deleteRemotePlatformPosts';
import { scheduleService } from '@/lib/services/ScheduleService';
import { extractPostTelemetry } from '@/lib/analytics/postTelemetry';
import { getPlatformCapability } from '@/lib/analytics/platformCapabilities';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { queryInChunks, selectPrimaryPlatformPost } from '@/lib/supabase/chunkedQuery';
import { logger } from '@/lib/logger';
import {
  sanitizeUserFacingError,
  sanitizeVariantErrorForUser,
} from '@/lib/errors/operationalErrorGuard';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = await getCurrentAuth(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { workspaceId } = auth;
  const shouldSync = request.nextUrl.searchParams.get('sync') === 'true';
  const filterPostId = request.nextUrl.searchParams.get('postId');

  // Self-heal: process any scheduled posts that have become due in background without blocking GET
  try {
    const { after } = await import('next/server');
    if (typeof after === 'function') {
      after(async () => {
        try {
          await scheduleService.processDueScheduledPosts(workspaceId);
          await syncWorkspaceEngagement(workspaceId, { maxPosts: 35, forceRefresh: false });
        } catch {
          // Non-blocking self-healing error
        }
      });
    } else {
      scheduleService.processDueScheduledPosts(workspaceId).catch(() => { });
    }
  } catch {
    scheduleService.processDueScheduledPosts(workspaceId).catch(() => { });
  }

  let syncResult = null;
  if (shouldSync) {
    try {
      syncResult = await syncWorkspaceEngagement(workspaceId, {
        maxPosts: 50,
        forceRefresh: true,
        ...(filterPostId ? { postIds: [filterPostId] } : {}),
      });
    } catch {
      // Non-blocking sync error
    }
  }

  // Fetch posts (optionally filtered to a single postId for quick fallback detail refresh)
  let postsQuery = supabaseAdmin
    .from('posts')
    .select('*')
    .eq('workspace_id', workspaceId)
    .in('status', ['published', 'scheduled', 'draft', 'failed', 'publishing']);

  if (filterPostId) {
    postsQuery = postsQuery.eq('id', filterPostId).limit(1);
  } else {
    postsQuery = postsQuery
      .order('updated_at', { ascending: false, nullsFirst: false })
      .limit(100);
  }

  const { data: posts, error: postsError } = await postsQuery;

  if (postsError) {
    return NextResponse.json({ error: 'Failed to fetch posts' }, { status: 500 });
  }

  if (!posts || posts.length === 0) {
    return NextResponse.json({ posts: [], syncResult });
  }

  const postIds = posts.map((p: any) => p.id);

  // Fetch all variants for these posts in bounded chunks
  const { data: rawVariants, error: variantsError } = await queryInChunks(
    postIds,
    60,
    (chunk) =>
      supabaseAdmin
        .from('post_variants')
        .select('*')
        .in('post_id', chunk)
        .order('created_at', { ascending: true }),
    { concurrency: 3 }
  );

  if (variantsError) {
    return NextResponse.json({ error: 'Failed to fetch variants' }, { status: 500 });
  }

  const variants = [...rawVariants].sort((a: any, b: any) => {
    const aMs = a?.created_at ? Date.parse(String(a.created_at)) : 0;
    const bMs = b?.created_at ? Date.parse(String(b.created_at)) : 0;
    return (Number.isFinite(aMs) ? aMs : 0) - (Number.isFinite(bMs) ? bMs : 0);
  });

  // Fetch real platform_posts records containing live engagement & sync provenance
  const variantIds = variants.map((v: any) => v.id);
  const platformPostsByVariant: Record<string, any[]> = {};
  if (variantIds.length > 0) {
    const { data: pPosts, error: ppError } = await queryInChunks(
      variantIds,
      80,
      (chunk) =>
        supabaseAdmin
          .from('platform_posts')
          .select('*')
          .in('post_variant_id', chunk),
      { concurrency: 4 }
    );

    if (ppError) {
      logger.error('Failed to fetch platform_posts in GET /api/signal/posts', {
        workspaceId,
        variantCount: variantIds.length,
        error: ppError.message || 'Unknown error',
      });
    }

    for (const pp of pPosts) {
      if (!platformPostsByVariant[pp.post_variant_id]) platformPostsByVariant[pp.post_variant_id] = [];
      platformPostsByVariant[pp.post_variant_id].push(pp);
    }
  }

  const signalConnIds = Array.from(
    new Set(
      [
        ...variants.map((v: any) => v.platform_connection_id),
        ...Object.values(platformPostsByVariant)
          .flat()
          .map((pp: any) => pp.platform_connection_id),
      ].filter((id): id is string => Boolean(id))
    )
  );
  const connectionMetaById: Record<string, { username?: string | null; displayName?: string | null }> = {};
  if (signalConnIds.length > 0) {
    const { data: connRows, error: connError } = await queryInChunks(
      signalConnIds,
      80,
      (chunk) =>
        supabaseAdmin
          .from('platform_connections')
          .select('id, username, display_name')
          .in('id', chunk),
      { concurrency: 3 }
    );
    if (connError) {
      logger.error('Failed to fetch platform_connections in GET /api/signal/posts', {
        workspaceId,
        connectionCount: signalConnIds.length,
        error: connError.message || 'Unknown error',
      });
    }
    for (const row of connRows) {
      connectionMetaById[row.id] = {
        username: row.username ?? null,
        displayName: row.display_name ?? null,
      };
    }
  }

  // Group variants by post_id and attach real engagement + honest capability flags
  const variantsByPost: Record<string, any[]> = {};
  const variantMediaByPost: Record<string, unknown[]> = {};
  for (const v of variants || []) {
    if (!variantsByPost[v.post_id]) variantsByPost[v.post_id] = [];
    if (!variantMediaByPost[v.post_id]) variantMediaByPost[v.post_id] = [];
    if (Array.isArray(v.media_urls)) {
      variantMediaByPost[v.post_id].push(v.media_urls);
    }

    const ppList = platformPostsByVariant[v.id] || [];
    const primaryPp = selectPrimaryPlatformPost(ppList);
    const normalizedEngagement = extractExtendedEngagement(primaryPp?.engagement);
    const resolvedConnId = v.platform_connection_id || primaryPp?.platform_connection_id || null;
    const connMeta = resolvedConnId ? connectionMetaById[resolvedConnId] : undefined;
    const cap = getPlatformCapability(v.platform);

    variantsByPost[v.post_id].push({
      id: v.id,
      platform: v.platform,
      platformConnectionId: resolvedConnId,
      accountUsername: connMeta?.username ?? null,
      accountDisplayName: connMeta?.displayName ?? null,
      status: v.status,
      adaptedContent: v.adapted_content ?? null,
      platformUrl: primaryPp?.platform_url || v.platform_url || null,
      platformPostId: primaryPp?.platform_post_id || v.platform_post_id || null,
      characterCount: v.character_count,
      scheduledAt: v.scheduled_at ?? null,
      publishedAt: v.published_at ?? null,
      error: sanitizeVariantErrorForUser(v.error, v.platform),
      createdAt: v.created_at,
      updatedAt: v.updated_at,
      syncStatus: cap.telemetryTier === 'publish_only'
        ? 'unsupported'
        : primaryPp?.sync_status || (primaryPp?.engagement?._syncError ? 'error' : primaryPp?.engagement?.syncedAt ? 'synced' : 'pending'),
      syncError: (() => {
        const rawSyncErr = primaryPp?.sync_error ?? primaryPp?.engagement?._syncError ?? null;
        return rawSyncErr
          ? sanitizeUserFacingError(String(rawSyncErr), { surface: 'sync', platform: v.platform })
          : null;
      })(),
      lastSyncedAt: primaryPp?.last_synced_at ?? primaryPp?.engagement?._lastSyncedAt ?? primaryPp?.engagement?.syncedAt ?? null,
      engagement: {
        ...normalizedEngagement,
        views: cap.supportedMetrics.views ? normalizedEngagement.views : null,
      },
    });
  }

  const result = posts.map((p: any) => {
    const pVariants = variantsByPost[p.id] || [];
    const telemetry = extractPostTelemetry({
      content: p.content || '',
      variantMediaUrls: variantMediaByPost[p.id] || [],
      platforms: pVariants.map((v: any) => v.platform),
      existingHookType: p.hook_type,
      existingHookFormulaId: p.hook_formula_id,
      existingHookScore: p.hook_score,
      existingWordCount: p.word_count,
      existingHasMedia: p.has_media,
      existingMediaCount: p.media_count,
      existingFormat: p.content_format,
    });

    let postLikes = 0;
    let postComments = 0;
    let postShares = 0;
    let postSaves = 0;
    let postClicks = 0;
    let postViews = 0;
    let hasRealData = false;

    for (const v of pVariants) {
      if (v.engagement) {
        postLikes += v.engagement.likes || 0;
        postComments += v.engagement.comments || 0;
        postShares += v.engagement.shares || 0;
        postSaves += v.engagement.saves || 0;
        postClicks += v.engagement.clicks || 0;
        if (typeof v.engagement.views === 'number') {
          postViews += v.engagement.views;
        }
        if (v.engagement.hasRealData) hasRealData = true;
      }
    }

    const totalInteractions = postLikes + postComments + postShares + postSaves + postClicks;

    const isFlightPlan = Boolean(p.arc_id || p.adaptation_prompt_version === 'schedule-engine-v1' || p.adaptation_prompt_version === 'flightplan-legacy-v1');
    const isQuickBroadcast = p.adaptation_prompt_version === 'direct-broadcast';
    const origin: 'flightplan' | 'quick-broadcast' | 'ai-composer' = isFlightPlan
      ? 'flightplan'
      : isQuickBroadcast
        ? 'quick-broadcast'
        : 'ai-composer';

    return {
      id: p.id,
      content: p.content,
      status: p.status,
      hookType: telemetry.hookType,
      hookFormulaId: telemetry.hookFormulaId,
      hookScore: telemetry.hookScore,
      wordCount: telemetry.wordCount,
      hasMedia: telemetry.hasMedia,
      mediaCount: telemetry.mediaCount,
      contentFormat: telemetry.contentFormat,
      createdAt: p.created_at,
      updatedAt: p.updated_at || p.created_at,
      publishedAt: p.published_at || null,
      scheduledAt: p.scheduled_at || null,
      adaptationPromptVersion: p.adaptation_prompt_version || null,
      arcId: p.arc_id || null,
      origin,
      variants: pVariants,
      engagement: {
        likes: postLikes,
        comments: postComments,
        shares: postShares,
        saves: postSaves,
        clicks: postClicks,
        views: postViews,
        total: totalInteractions,
        hasRealData,
      },
    };
  });

  // Sort posts: active publishing posts always on top, then by most recent publishedAt/updatedAt/createdAt
  result.sort((a, b) => {
    const aPublishing = a.status === 'publishing' || a.variants.some((v: any) => v.status === 'publishing' || v.status === 'pending');
    const bPublishing = b.status === 'publishing' || b.variants.some((v: any) => v.status === 'publishing' || v.status === 'pending');
    if (aPublishing && !bPublishing) return -1;
    if (!aPublishing && bPublishing) return 1;

    const timeA = new Date(a.publishedAt || a.updatedAt || a.createdAt).getTime();
    const timeB = new Date(b.publishedAt || b.updatedAt || b.createdAt).getTime();
    return timeB - timeA;
  });

  return NextResponse.json({ posts: result, syncResult });
}

export async function DELETE(request: NextRequest) {
  const auth = await getCurrentAuth(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { searchParams } = new URL(request.url);
  let bodyData: { postId?: string; variantId?: string; deleteFromPlatform?: boolean } = {};
  try {
    bodyData = await request.json();
  } catch { }

  const postId = searchParams.get('postId') || bodyData.postId || null;
  const variantId = searchParams.get('variantId') || bodyData.variantId || null;
  const deleteFromPlatform =
    searchParams.get('deleteFromPlatform') === 'true' || bodyData.deleteFromPlatform === true;

  if (!postId) {
    return NextResponse.json({ error: 'Missing postId' }, { status: 400 });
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

  // Verify workspace ownership
  const { data: post } = await supabaseAdmin
    .from('posts')
    .select('id, workspace_id, qstash_message_id')
    .eq('id', postId)
    .eq('workspace_id', auth.workspaceId)
    .single();

  if (!post) {
    return NextResponse.json({ error: 'Post not found' }, { status: 404 });
  }

  // Find variants for this post
  const { data: variants } = await supabaseAdmin
    .from('post_variants')
    .select('id, platform, platform_connection_id, qstash_message_id')
    .eq('post_id', postId);

  const allVariants = (variants || []) as Array<{
    id: string;
    platform?: string | null;
    platform_connection_id?: string | null;
    qstash_message_id?: string | null;
  }>;

  // Targeted single-variant deletion (e.g. "Delete from Threads" inside Post Inspector)
  if (variantId) {
    const targetVariant = allVariants.find((v) => v.id === variantId);
    if (!targetVariant) {
      return NextResponse.json({ error: 'Post variant not found' }, { status: 404 });
    }

    let remoteResults: RemoteDeleteSummary | null = null;
    if (deleteFromPlatform) {
      remoteResults = await deleteRemotePlatformPosts(auth.workspaceId, [targetVariant]);
      if (remoteResults.failed.length > 0) {
        return NextResponse.json(
          { error: remoteResults.failed[0].error, remoteResults },
          { status: 502 }
        );
      }
      if (remoteResults.unsupported.length > 0 && remoteResults.deleted.length === 0) {
        return NextResponse.json(
          { error: remoteResults.unsupported[0].reason, remoteResults },
          { status: 400 }
        );
      }
      if (remoteResults.deleted.length === 0) {
        return NextResponse.json(
          { error: 'No published platform post found to delete remotely', remoteResults },
          { status: 404 }
        );
      }
    }

    if (typeof targetVariant.qstash_message_id === 'string' && targetVariant.qstash_message_id.trim()) {
      try {
        const { queueService } = await import('@/lib/services/QueueService');
        await queueService.cancelScheduledTask(targetVariant.qstash_message_id);
      } catch {
        // Non-fatal QStash cancellation warning
      }
    }

    await supabaseAdmin.from('platform_posts').delete().eq('post_variant_id', variantId);
    await supabaseAdmin.from('post_variants').delete().eq('id', variantId);

    const postDeleted = allVariants.length <= 1;
    if (postDeleted) {
      await supabaseAdmin
        .from('posts')
        .delete()
        .eq('id', postId)
        .eq('workspace_id', auth.workspaceId);
    }

    return NextResponse.json({
      success: true,
      postDeleted,
      message: deleteFromPlatform
        ? `Deleted live post from ${targetVariant.platform || 'platform'}`
        : 'Variant removed successfully',
      remoteResults,
    });
  }

  let remoteResults: RemoteDeleteSummary | null = null;
  if (deleteFromPlatform && allVariants.length > 0) {
    remoteResults = await deleteRemotePlatformPosts(auth.workspaceId, allVariants);
  }

  // Clean up scheduled QStash timers, variants, & platform posts
  const qstashIdsToCancel = Array.from(
    new Set(
      [
        (post as any).qstash_message_id,
        ...allVariants.map((v) => v.qstash_message_id),
      ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    )
  );
  if (qstashIdsToCancel.length > 0) {
    try {
      const { queueService } = await import('@/lib/services/QueueService');
      await Promise.allSettled(
        qstashIdsToCancel.map(msgId => queueService.cancelScheduledTask(msgId))
      );
    } catch {
      // Non-fatal QStash cancellation warning
    }
  }

  const variantIds = allVariants.map((v) => v.id);
  if (variantIds.length > 0) {
    await supabaseAdmin.from('platform_posts').delete().in('post_variant_id', variantIds);
    await supabaseAdmin.from('post_variants').delete().in('id', variantIds);
  }

  const { error: deleteError } = await supabaseAdmin
    .from('posts')
    .delete()
    .eq('id', postId)
    .eq('workspace_id', auth.workspaceId);

  if (deleteError) {
    return NextResponse.json({ error: 'Failed to delete post' }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    postDeleted: true,
    message: deleteFromPlatform ? 'Post removed and live deletion processed' : 'Post removed successfully',
    remoteResults,
  });
}
