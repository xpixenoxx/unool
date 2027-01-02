import { NextRequest, NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';
import { sanitizeUserFacingError } from '@/lib/errors/operationalErrorGuard';

export const dynamic = 'force-dynamic';

// GET /api/instagram/comments?workspaceId=xxx&page=1&limit=20&classification=positive
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const params = request.nextUrl.searchParams;
    const workspaceId = params.get('workspaceId');
    const page = parseInt(params.get('page') || '1', 10);
    const limit = Math.min(parseInt(params.get('limit') || '20', 10), 100);
    const classification = params.get('classification');
    const search = params.get('search');

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    // Verify user has access to this workspace
    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const offset = (page - 1) * limit;

    // Build query - exclude simulation test artifacts so feed displays real Instagram comments
    let query = supabaseAdmin
      .from('instagram_comment_logs')
      .select('*', { count: 'exact' })
      .eq('workspace_id', workspaceId)
      .not('comment_id', 'like', 'test_%')
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (classification && classification !== 'all') {
      query = query.eq('classification', classification);
    }

    if (search && search.trim()) {
      const sanitizedSearch = search.trim().replace(/[%_,()]/g, ' ').trim();
      if (sanitizedSearch) {
        query = query.or(
          `comment_text.ilike.%${sanitizedSearch}%,commenter_username.ilike.%${sanitizedSearch}%,suggested_reply.ilike.%${sanitizedSearch}%`
        );
      }
    }

    const { data: comments, error, count } = await query;

    if (error) {
      logger.error('Failed to fetch comment logs', { error, workspaceId });
      return NextResponse.json({ error: 'Failed to fetch comments' }, { status: 500 });
    }

    // Aggregate stats - exclude simulation test artifacts
    const { data: statsData } = await supabaseAdmin
      .from('instagram_comment_logs')
      .select('classification, auto_replied, dm_sent, flagged_for_review')
      .eq('workspace_id', workspaceId)
      .not('comment_id', 'like', 'test_%');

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
      dmsSent: 0,
      flagged: 0,
    };

    for (const row of statsData || []) {
      if (row.classification in stats.byClassification) {
        stats.byClassification[row.classification]++;
      }
      if (row.auto_replied) stats.autoReplied++;
      if (row.dm_sent) stats.dmsSent++;
      if (row.flagged_for_review) stats.flagged++;
    }

    const safeComments = (comments || []).map((row: Record<string, unknown>) => ({
      ...row,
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

    return NextResponse.json(
      {
        comments: safeComments,
        stats,
        pagination: {
          page,
          limit,
          total: count || 0,
          totalPages: Math.ceil((count || 0) / limit),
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
