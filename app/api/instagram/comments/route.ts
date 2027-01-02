import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';
import { sanitizeUserFacingError } from '@/lib/errors/operationalErrorGuard';

export const dynamic = 'force-dynamic';

function isMissingRelationOrColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  const msg = String(e.message || '');
  return (
    e.code === '42P01' ||
    e.code === 'PGRST205' ||
    e.code === 'PGRST204' ||
    e.code === '42703' ||
    /does not exist|schema cache|column/i.test(msg)
  );
}

// GET /api/instagram/comments?workspaceId=xxx&page=1&limit=25&classification=all&type=all|comments|dms
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const params = request.nextUrl.searchParams;
    const workspaceId = params.get('workspaceId');
    const page = Math.max(1, parseInt(params.get('page') || '1', 10) || 1);
    const limit = Math.min(Math.max(1, parseInt(params.get('limit') || '25', 10) || 25), 100);
    const classification = params.get('classification');
    const search = params.get('search');
    const rawType = params.get('type') || 'all';
    const type: 'all' | 'comments' | 'dms' =
      rawType === 'comments' || rawType === 'dms' ? rawType : 'all';

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    // Verify user has access to this workspace
    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const offset = (page - 1) * limit;
    const fetchWindowEnd = Math.max(offset + limit - 1, limit - 1);
    const sanitizedSearch =
      search && search.trim() ? search.trim().replace(/[%_,()*"]/g, ' ').trim() : '';

    // Build queries - exclude simulation test artifacts so ledger displays real Instagram interactions
    const commentQueryPromise =
      type === 'dms'
        ? Promise.resolve({ data: [], error: null, count: 0 })
        : (() => {
            let query = supabaseAdmin
              .from('instagram_comment_logs')
              .select('*', { count: 'exact' })
              .eq('workspace_id', workspaceId)
              .not('comment_id', 'like', 'test_%')
              .order('created_at', { ascending: false })
              .range(0, fetchWindowEnd);

            if (classification && classification !== 'all') {
              query = query.eq('classification', classification);
            }

            if (sanitizedSearch) {
              query = query.or(
                `comment_text.ilike.%${sanitizedSearch}%,commenter_username.ilike.%${sanitizedSearch}%,suggested_reply.ilike.%${sanitizedSearch}%`
              );
            }

            return query;
          })();

    const dmQueryPromise =
      type === 'comments'
        ? Promise.resolve({ data: [], error: null, count: 0 })
        : (() => {
            let query = supabaseAdmin
              .from('instagram_dm_logs')
              .select('*', { count: 'exact' })
              .eq('workspace_id', workspaceId)
              .not('message_id', 'like', 'test_%')
              .order('created_at', { ascending: false })
              .range(0, fetchWindowEnd);

            if (classification && classification !== 'all') {
              query = query.eq('classification', classification);
            }

            if (sanitizedSearch) {
              query = query.or(
                `message_text.ilike.%${sanitizedSearch}%,sender_username.ilike.%${sanitizedSearch}%,sender_id.ilike.%${sanitizedSearch}%,ai_reply.ilike.%${sanitizedSearch}%`
              );
            }

            return query;
          })();

    const commentStatsPromise = supabaseAdmin
      .from('instagram_comment_logs')
      .select('classification, auto_replied, dm_sent, flagged_for_review, lead_score')
      .eq('workspace_id', workspaceId)
      .not('comment_id', 'like', 'test_%');

    const dmStatsPromise = supabaseAdmin
      .from('instagram_dm_logs')
      .select('classification, auto_replied, escalated, lead_score')
      .eq('workspace_id', workspaceId)
      .not('message_id', 'like', 'test_%');

    const [commentRes, dmRes, commentStatsRes, dmStatsRes] = await Promise.all([
      commentQueryPromise,
      dmQueryPromise,
      commentStatsPromise,
      dmStatsPromise,
    ]);

    if (commentRes.error) {
      logger.error('Failed to fetch comment logs', { error: commentRes.error, workspaceId });
      return NextResponse.json({ error: 'Failed to fetch comments' }, { status: 500 });
    }

    let dmRows: Array<Record<string, unknown>> = [];
    let dmFilteredCount = 0;
    if (dmRes.error) {
      if (isMissingRelationOrColumnError(dmRes.error)) {
        logger.debug('instagram_dm_logs unavailable, returning comment logs only', {
          workspaceId,
          error: dmRes.error,
        });
      } else {
        logger.warn('Failed to fetch Instagram DM logs', { error: dmRes.error, workspaceId });
      }
    } else {
      dmRows = (dmRes.data || []) as Array<Record<string, unknown>>;
      dmFilteredCount = dmRes.count ?? dmRows.length;
    }

    const commentItems = ((commentRes.data || []) as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      item_type: 'comment' as const,
      reasoning: row.reasoning
        ? sanitizeTriageRationale(String(row.reasoning), {
            channel: 'comment',
            classification: typeof row.classification === 'string' ? row.classification : null,
          })
        : row.reasoning,
      last_error: row.last_error
        ? sanitizeUserFacingError(String(row.last_error), {
            surface: 'automation',
            platform: 'instagram',
          })
        : row.last_error,
    }));

    const dmItems = dmRows.map((row) => ({
      ...row,
      item_type: 'dm' as const,
      comment_id: String(row.message_id || row.id || ''),
      comment_text: String(row.message_text || ''),
      commenter_username:
        (typeof row.sender_username === 'string' && row.sender_username.trim()) ||
        (typeof row.sender_id === 'string' && row.sender_id.trim()) ||
        'instagram_user',
      suggested_reply: typeof row.ai_reply === 'string' ? row.ai_reply : '',
      auto_replied: Boolean(row.auto_replied),
      dm_sent: Boolean(row.auto_replied),
      flagged_for_review: Boolean(row.escalated),
      lead_score: typeof row.lead_score === 'number' ? row.lead_score : 0,
      reasoning: row.reasoning
        ? sanitizeTriageRationale(String(row.reasoning), {
            channel: 'dm',
            classification: typeof row.classification === 'string' ? row.classification : null,
          })
        : row.reasoning,
      last_error: row.last_error
        ? sanitizeUserFacingError(String(row.last_error), {
            surface: 'automation',
            platform: 'instagram',
          })
        : row.last_error,
      created_at: String(row.created_at || ''),
    }));

    const merged = [...commentItems, ...dmItems].sort((a, b) => {
      const bMs = Date.parse(String((b as Record<string, unknown>).created_at || ''));
      const aMs = Date.parse(String((a as Record<string, unknown>).created_at || ''));
      return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
    });

    const pagedItems = merged.slice(offset, offset + limit);
    const totalFiltered =
      (type === 'dms' ? 0 : commentRes.count ?? commentItems.length) +
      (type === 'comments' ? 0 : dmFilteredCount);

    const commentStatsData = (commentStatsRes.data || []) as Array<Record<string, unknown>>;
    const dmStatsData = dmStatsRes.error
      ? []
      : ((dmStatsRes.data || []) as Array<Record<string, unknown>>);

    const stats = {
      total: commentStatsData.length + dmStatsData.length,
      commentsCount: commentStatsData.length,
      dmsCount: dmStatsData.length,
      byClassification: {
        positive: 0,
        question: 0,
        link_request: 0,
        purchase_intent: 0,
        support: 0,
        negative: 0,
        spam: 0,
        harmful: 0,
        unrelated: 0,
      } as Record<string, number>,
      autoReplied: 0,
      dmsSent: 0,
      flagged: 0,
      hotLeads: 0,
      comments: {
        total: commentStatsData.length,
        autoReplied: 0,
        dmsSent: 0,
        flagged: 0,
      },
      dms: {
        total: dmStatsData.length,
        autoReplied: 0,
        escalated: 0,
        hotLeads: 0,
      },
    };

    for (const row of commentStatsData) {
      const cls = typeof row.classification === 'string' ? row.classification : '';
      if (cls in stats.byClassification) {
        stats.byClassification[cls]++;
      }
      if (row.auto_replied) {
        stats.autoReplied++;
        stats.comments.autoReplied++;
      }
      if (row.dm_sent) {
        stats.dmsSent++;
        stats.comments.dmsSent++;
      }
      if (row.flagged_for_review) {
        stats.flagged++;
        stats.comments.flagged++;
      }
      if (Number(row.lead_score || 0) >= 2) {
        stats.hotLeads++;
      }
    }

    for (const row of dmStatsData) {
      const cls = typeof row.classification === 'string' ? row.classification : '';
      if (cls in stats.byClassification) {
        stats.byClassification[cls]++;
      }
      if (row.auto_replied) {
        stats.autoReplied++;
        stats.dmsSent++;
        stats.dms.autoReplied++;
      }
      if (row.escalated) {
        stats.flagged++;
        stats.dms.escalated++;
      }
      if (Number(row.lead_score || 0) >= 2) {
        stats.hotLeads++;
        stats.dms.hotLeads++;
      }
    }

    return NextResponse.json(
      {
        comments: pagedItems,
        stats,
        pagination: {
          page,
          limit,
          total: totalFiltered,
          totalPages: Math.ceil(totalFiltered / limit),
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      }
    );
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/instagram/comments error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
