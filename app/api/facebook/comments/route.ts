import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

interface UnifiedFacebookLogItem {
  id: string;
  item_type: 'comment' | 'dm';
  comment_id: string;
  post_id: string | null;
  page_id?: string | null;
  comment_text: string;
  commenter_name?: string | null;
  sender_id?: string | null;
  classification?: string | null;
  confidence?: number | null;
  suggested_reply?: string | null;
  auto_replied: boolean;
  delivery_status?: string | null;
  flagged_for_review: boolean;
  reasoning?: string | null;
  dm_sent?: boolean;
  created_at: string;
}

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

// GET /api/facebook/comments?workspaceId=xxx&page=1&limit=25&classification=all&type=all|comments|dms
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
    const flagged = params.get('flagged') === 'true';
    const rawType = params.get('type') || 'all';
    const type = rawType === 'comments' || rawType === 'dms' ? rawType : 'all';

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const offset = (page - 1) * limit;
    const fetchWindowEnd = Math.max(offset + limit - 1, limit - 1);

    const commentQueryPromise =
      type === 'dms'
        ? Promise.resolve({ data: [], error: null, count: 0 })
        : (() => {
            let q = supabaseAdmin
              .from('facebook_comment_logs')
              .select('*', { count: 'exact' })
              .eq('workspace_id', workspaceId)
              .not('comment_id', 'like', 'test_%')
              .order('created_at', { ascending: false })
              .range(0, fetchWindowEnd);
            if (classification && classification !== 'all') q = q.eq('classification', classification);
            if (search) q = q.ilike('comment_text', `%${search}%`);
            if (flagged) q = q.eq('flagged_for_review', true);
            return q;
          })();

    const dmQueryPromise =
      type === 'comments'
        ? Promise.resolve({ data: [], error: null, count: 0 })
        : (() => {
            let q = supabaseAdmin
              .from('facebook_dm_logs')
              .select('*', { count: 'exact' })
              .eq('workspace_id', workspaceId)
              .not('message_id', 'like', 'test_%')
              .order('created_at', { ascending: false })
              .range(0, fetchWindowEnd);
            if (classification && classification !== 'all') q = q.eq('classification', classification);
            if (search) q = q.ilike('message_text', `%${search}%`);
            if (flagged) q = q.eq('escalated', true);
            return q;
          })();

    const commentStatsPromise = supabaseAdmin
      .from('facebook_comment_logs')
      .select('classification, auto_replied, flagged_for_review')
      .eq('workspace_id', workspaceId)
      .not('comment_id', 'like', 'test_%');

    const dmStatsPromise = supabaseAdmin
      .from('facebook_dm_logs')
      .select('classification, auto_replied, escalated')
      .eq('workspace_id', workspaceId)
      .not('message_id', 'like', 'test_%');

    const [commentRes, dmRes, commentStatsRes, dmStatsRes] = await Promise.all([
      commentQueryPromise,
      dmQueryPromise,
      commentStatsPromise,
      dmStatsPromise,
    ]);

    if (commentRes.error) {
      logger.error('Failed to fetch Facebook comment logs', { error: commentRes.error, workspaceId });
      return NextResponse.json({ error: 'Failed to fetch comments' }, { status: 500 });
    }

    let dmRows: Array<Record<string, any>> = [];
    let dmFilteredCount = 0;
    if (dmRes.error) {
      if (isMissingRelationOrColumnError(dmRes.error)) {
        logger.debug('facebook_dm_logs unavailable, returning comment logs only', {
          workspaceId,
          error: dmRes.error,
        });
      } else {
        logger.warn('Failed to fetch Facebook DM logs', { error: dmRes.error, workspaceId });
      }
    } else {
      dmRows = (dmRes.data || []) as Array<Record<string, any>>;
      dmFilteredCount = dmRes.count ?? dmRows.length;
    }

    const commentItems: UnifiedFacebookLogItem[] = ((commentRes.data || []) as Array<Record<string, any>>).map(
      (row) => ({
        ...(row as Record<string, any>),
        id: String(row.id),
        item_type: 'comment',
        comment_id: String(row.comment_id),
        post_id: row.post_id ?? null,
        comment_text: String(row.comment_text || ''),
        auto_replied: Boolean(row.auto_replied),
        flagged_for_review: Boolean(row.flagged_for_review),
        created_at: String(row.created_at),
      })
    );

    const dmItems: UnifiedFacebookLogItem[] = dmRows.map((row) => ({
      id: String(row.id),
      item_type: 'dm',
      comment_id: String(row.message_id),
      post_id: null,
      page_id: row.page_id ?? null,
      comment_text: String(row.message_text || ''),
      commenter_name:
        (typeof row.sender_name === 'string' && row.sender_name.trim()) ||
        (typeof row.sender_id === 'string' && row.sender_id.trim()
          ? `Messenger User (${row.sender_id.trim().slice(-6)})`
          : 'Messenger User'),
      sender_id: row.sender_id ?? null,
      classification: row.classification ?? null,
      confidence: row.confidence ?? null,
      suggested_reply: row.ai_reply ?? null,
      auto_replied: Boolean(row.auto_replied),
      delivery_status: row.delivery_status ?? null,
      flagged_for_review: Boolean(row.escalated),
      reasoning: row.reasoning ?? null,
      dm_sent: Boolean(row.auto_replied),
      created_at: String(row.created_at),
    }));

    const merged = [...commentItems, ...dmItems].sort((a, b) => {
      const bMs = Date.parse(b.created_at);
      const aMs = Date.parse(a.created_at);
      return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
    });

    const pagedItems = merged.slice(offset, offset + limit);
    const totalFiltered = (commentRes.count ?? commentItems.length) + dmFilteredCount;

    const commentStatsData = (commentStatsRes.data || []) as Array<Record<string, any>>;
    const dmStatsData = dmStatsRes.error ? [] : ((dmStatsRes.data || []) as Array<Record<string, any>>);

    const stats = {
      total: commentStatsData.length + dmStatsData.length,
      commentsCount: commentStatsData.length,
      dmsCount: dmStatsData.length,
      byClassification: {
        positive: 0,
        question: 0,
        link_request: 0,
        purchase_intent: 0,
        greeting: 0,
        support: 0,
        negative: 0,
        spam: 0,
        harmful: 0,
        unrelated: 0,
      } as Record<string, number>,
      autoReplied: 0,
      flagged: 0,
    };

    for (const row of commentStatsData) {
      const cls = String(row.classification || 'unrelated').toLowerCase();
      if (cls in stats.byClassification) {
        stats.byClassification[cls]++;
      }
      if (row.auto_replied) stats.autoReplied++;
      if (row.flagged_for_review) stats.flagged++;
    }

    for (const row of dmStatsData) {
      const cls = String(row.classification || 'unrelated').toLowerCase();
      if (cls in stats.byClassification) {
        stats.byClassification[cls]++;
      }
      if (row.auto_replied) stats.autoReplied++;
      if (row.escalated) stats.flagged++;
    }

    return NextResponse.json({
      comments: pagedItems,
      stats,
      page,
      limit,
      total: totalFiltered,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/facebook/comments error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
