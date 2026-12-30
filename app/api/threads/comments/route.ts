import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { isAutomationEnabledServer } from '@/lib/feature-flags-server';
import { queryInChunks } from '@/lib/supabase/chunkedQuery';
import { decryptToken } from '@/lib/crypto/encryption';
import { threadsAdapter } from '@/lib/platforms/ThreadsAdapter';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';

function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed);
}

export const dynamic = 'force-dynamic';

// GET /api/threads/comments?workspaceId=xxx&page=1&limit=25&classification=all
export async function GET(request: NextRequest) {
  try {
    if (!(await isAutomationEnabledServer())) {
      return NextResponse.json({ error: 'Automation is currently disabled' }, { status: 503 });
    }
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const params = request.nextUrl.searchParams;
    const workspaceId = params.get('workspaceId');
    const page = parseInt(params.get('page') || '1', 10);
    const limit = Math.min(parseInt(params.get('limit') || '25', 10), 100);
    const classification = params.get('classification');
    const search = params.get('search');
    const flagged = params.get('flagged') === 'true';

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const offset = (page - 1) * limit;

    let query = supabaseAdmin
      .from('threads_reply_logs')
      .select('*', { count: 'exact' })
      .eq('workspace_id', workspaceId)
      .not('reply_id', 'like', 'test_%')
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (classification && classification !== 'all') {
      query = query.eq('classification', classification);
    }

    if (search) {
      query = query.ilike('reply_text', `%${search}%`);
    }

    if (flagged) {
      query = query.eq('flagged_for_review', true);
    }

    const { data: replies, error, count } = await query;

    if (error) {
      logger.error('Failed to fetch Threads reply logs', { error, workspaceId });
      return NextResponse.json({ error: 'Failed to fetch replies' }, { status: 500 });
    }

    // Aggregate stats
    const { data: statsData } = await supabaseAdmin
      .from('threads_reply_logs')
      .select('classification, auto_replied, event_type, flagged_for_review')
      .eq('workspace_id', workspaceId)
      .not('reply_id', 'like', 'test_%');

    const stats = {
      total: count || 0,
      byClassification: {
        positive: 0,
        question: 0,
        link_request: 0,
        purchase_intent: 0,
        negative: 0,
        spam: 0,
        harmful: 0,
        unrelated: 0,
      } as Record<string, number>,
      autoReplied: 0,
      repliesCount: 0,
      mentionsCount: 0,
      flagged: 0,
    };

    for (const row of statsData || []) {
      const cls = (row.classification || 'unrelated').toLowerCase();
      if (cls in stats.byClassification) {
        stats.byClassification[cls]++;
      }
      if (row.auto_replied) stats.autoReplied++;
      if (row.flagged_for_review) stats.flagged++;
      if (row.event_type === 'mention') {
        stats.mentionsCount++;
      } else {
        stats.repliesCount++;
      }
    }

    const replyRows = replies || [];
    const postIds = Array.from(
      new Set(
        replyRows
          .map((r: { post_id?: string | null }) => (typeof r.post_id === 'string' ? r.post_id.trim() : ''))
          .filter((id): id is string => id.length > 0)
      )
    );

    // 1. Resolve canonical Threads permalinks from platform_posts (instant DB lookup)
    const permalinkByPostId = new Map<string, string>();
    if (postIds.length > 0) {
      try {
        const { data: platformPostRows } = await queryInChunks(
          postIds,
          80,
          (chunk) =>
            supabaseAdmin
              .from('platform_posts')
              .select('platform_post_id, platform_url')
              .in('platform_post_id', chunk)
              .not('platform_url', 'is', null),
          { concurrency: 3 }
        );
        for (const row of platformPostRows) {
          if (
            typeof row.platform_post_id === 'string' &&
            isSafeHttpUrl(row.platform_url) &&
            !permalinkByPostId.has(row.platform_post_id)
          ) {
            permalinkByPostId.set(row.platform_post_id, row.platform_url.trim());
          }
        }
      } catch (lookupErr) {
        logger.debug('Failed to resolve Threads permalinks from platform_posts', {
          workspaceId,
          error: lookupErr instanceof Error ? lookupErr.message : String(lookupErr),
        });
      }
    }

    // 2. Fallback to Threads Graph API for up to 5 missing items (prioritizing flagged triage rows)
    const permalinkByItemId = new Map<string, string>();
    const usernameByItemId = new Map<string, string>();
    const missingItems = replyRows
      .filter((r: { post_id?: string | null }) => {
        const pid = typeof r.post_id === 'string' ? r.post_id.trim() : '';
        return !pid || !permalinkByPostId.has(pid);
      })
      .sort(
        (
          a: { flagged_for_review?: boolean | null },
          b: { flagged_for_review?: boolean | null }
        ) => Number(Boolean(b.flagged_for_review)) - Number(Boolean(a.flagged_for_review))
      )
      .slice(0, 5);

    if (missingItems.length > 0) {
      try {
        const { data: conn } = await supabaseAdmin
          .from('platform_connections')
          .select('access_token_encrypted')
          .eq('workspace_id', workspaceId)
          .eq('platform', 'threads')
          .eq('status', 'connected')
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (conn?.access_token_encrypted) {
          let accessToken: string | null = null;
          try {
            accessToken = await decryptToken(conn.access_token_encrypted);
          } catch {
            accessToken = null;
          }

          if (accessToken) {
            await Promise.all(
              missingItems.map(
                async (item: { id: string; reply_id?: string | null; post_id?: string | null }) => {
                  try {
                    const replyId = typeof item.reply_id === 'string' ? item.reply_id.trim() : '';
                    const postId = typeof item.post_id === 'string' ? item.post_id.trim() : '';

                    if (replyId) {
                      const replyCtx = await threadsAdapter.getMediaContext(accessToken!, replyId);
                      if (typeof replyCtx?.username === 'string' && replyCtx.username.trim()) {
                        usernameByItemId.set(item.id, replyCtx.username.trim().replace(/^@/, ''));
                      }
                      if (isSafeHttpUrl(replyCtx?.permalink)) {
                        permalinkByItemId.set(item.id, replyCtx.permalink.trim());
                        return;
                      }
                    }

                    if (postId && postId !== replyId) {
                      const postCtx = await threadsAdapter.getMediaContext(accessToken!, postId);
                      if (isSafeHttpUrl(postCtx?.permalink)) {
                        permalinkByItemId.set(item.id, postCtx.permalink.trim());
                      }
                    }
                  } catch {
                    // Best-effort permalink lookup — never fail the comments list
                  }
                }
              )
            );
          }
        }
      } catch (apiErr) {
        logger.debug('Threads API permalink fallback failed', {
          workspaceId,
          error: apiErr instanceof Error ? apiErr.message : String(apiErr),
        });
      }
    }

    const enrichedReplies = replyRows.map((r: { id: string; post_id?: string | null; replier_id?: string | null; reasoning?: string | null; classification?: string | null }) => {
      const pid = typeof r.post_id === 'string' ? r.post_id.trim() : '';
      const permalink =
        permalinkByItemId.get(r.id) || (pid ? permalinkByPostId.get(pid) : undefined) || null;
      const rawReplier = typeof r.replier_id === 'string' ? r.replier_id.trim().replace(/^@/, '') : '';
      const replier_username =
        usernameByItemId.get(r.id) || (rawReplier && !/^\d+$/.test(rawReplier) ? rawReplier : null);
      return {
        ...r,
        reasoning: r.reasoning
          ? sanitizeTriageRationale(r.reasoning, {
              channel: 'threads',
              classification: r.classification,
            })
          : r.reasoning,
        permalink,
        replier_username,
      };
    });

    return NextResponse.json({
      comments: enrichedReplies,
      stats,
      page,
      limit,
      total: count || 0,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/threads/comments error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

