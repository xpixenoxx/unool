import { NextRequest, NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';



interface UnifiedFlaggedItem {
  id: string;
  item_type: 'comment' | 'dm';
  comment_id: string;
  media_id?: string;
  comment_text: string;
  commenter_username: string;
  classification: string;
  suggested_reply: string;
  reasoning: string;
  status: string;
  lead_score: number;
  priority: string;
  owner_reply?: string;
  created_at: string;
  window_status?: 'open' | 'expiring_soon' | 'expired';
  window_hours_left?: number;
}

// GET /api/instagram/flagged?workspaceId=xxx&status=pending&type=all|comments|dms
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const params = request.nextUrl.searchParams;
    const workspaceId = params.get('workspaceId');
    const status = params.get('status') || 'pending';
    const type = params.get('type') || 'all'; // 'all' | 'comments' | 'dms'
    const page = parseInt(params.get('page') || '1', 10);
    const limit = Math.min(parseInt(params.get('limit') || '20', 10), 100);

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const items: UnifiedFlaggedItem[] = [];
    const statusCounts = { pending: 0, approved: 0, rejected: 0, replied: 0 };

    // 1. Fetch flagged comments (unless type === 'dms')
    if (type !== 'dms') {
      let commentQuery = supabaseAdmin
        .from('instagram_flagged_comments')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('lead_score', { ascending: false })
        .order('created_at', { ascending: false });

      if (status !== 'all') {
        commentQuery = commentQuery.eq('status', status);
      }

      const { data: comments, error: commentErr } = await commentQuery;
      if (commentErr) {
        logger.warn('Failed to fetch flagged comments', { error: commentErr, workspaceId });
      } else if (comments) {
        for (const row of comments) {
          const isUrgent = row.classification === 'negative' || row.classification === 'harmful';
          items.push({
            id: row.id,
            item_type: 'comment',
            comment_id: row.comment_id,
            media_id: row.media_id,
            comment_text: row.comment_text,
            commenter_username: row.commenter_username,
            classification: row.classification,
            suggested_reply: row.suggested_reply,
            reasoning: row.reasoning,
            status: row.status,
            lead_score: row.lead_score || 0,
            priority: (row.priority === 'high' || isUrgent || (row.lead_score || 0) >= 2) ? 'high' : 'normal',
            owner_reply: row.owner_reply,
            created_at: row.created_at,
          });
        }
      }

      // Reconcile: auto-heal any flagged_for_review rows from comment_logs not yet in flagged_comments
      try {
        const { data: orphanedLogs } = await supabaseAdmin
          .from('instagram_comment_logs')
          .select('*')
          .eq('workspace_id', workspaceId)
          .eq('flagged_for_review', true)
          .eq('auto_replied', false)
          .not('comment_id', 'like', 'test_%');

        if (orphanedLogs && orphanedLogs.length > 0) {
          const existingIds = new Set(items.map(i => i.comment_id));
          for (const orphan of orphanedLogs) {
            if (!existingIds.has(orphan.comment_id)) {
              await supabaseAdmin.from('instagram_flagged_comments').upsert({
                workspace_id: workspaceId,
                comment_id: orphan.comment_id,
                media_id: orphan.media_id || '',
                comment_text: orphan.comment_text,
                commenter_username: orphan.commenter_username || 'instagram_user',
                classification: orphan.classification || 'question',
                suggested_reply: orphan.suggested_reply || '',
                reasoning: orphan.reasoning || 'Flagged for review',
                status: 'pending',
                priority: (orphan.lead_score && orphan.lead_score >= 2) ? 'high' : 'normal',
                lead_score: orphan.lead_score || 0,
              }, { onConflict: 'comment_id', ignoreDuplicates: true });

              if (status === 'all' || status === 'pending') {
                items.push({
                  id: orphan.id,
                  item_type: 'comment',
                  comment_id: orphan.comment_id,
                  media_id: orphan.media_id,
                  comment_text: orphan.comment_text,
                  commenter_username: orphan.commenter_username || 'instagram_user',
                  classification: orphan.classification || 'question',
                  suggested_reply: orphan.suggested_reply || '',
                  reasoning: orphan.reasoning || 'Flagged for review',
                  status: 'pending',
                  lead_score: orphan.lead_score || 0,
                  priority: (orphan.lead_score && orphan.lead_score >= 2) ? 'high' : 'normal',
                  owner_reply: undefined,
                  created_at: orphan.created_at,
                });
                statusCounts.pending++;
              }
            }
          }
        }
      } catch (reconcileErr) {
        logger.debug('Comment reconciliation error in flagged queue', { error: reconcileErr });
      }

      // Counts for comments
      const { data: commentCounts } = await supabaseAdmin
        .from('instagram_flagged_comments')
        .select('status')
        .eq('workspace_id', workspaceId);

      for (const row of commentCounts || []) {
        if (row.status in statusCounts) {
          statusCounts[row.status as keyof typeof statusCounts]++;
        }
      }
    }

    // 2. Fetch flagged DMs (unless type === 'comments')
    if (type !== 'comments') {
      try {
        let humanAgentTagApproved = false;
        try {
          const { data: wsCfg } = await supabaseAdmin
            .from('instagram_automation_config')
            .select('human_agent_tag_approved')
            .eq('workspace_id', workspaceId)
            .maybeSingle();
          humanAgentTagApproved = Boolean(wsCfg?.human_agent_tag_approved);
        } catch {
          humanAgentTagApproved = false;
        }
        const windowLimitHours = humanAgentTagApproved ? 168 : 24;

        let dmQuery = supabaseAdmin
          .from('instagram_flagged_dms')
          .select('*')
          .eq('workspace_id', workspaceId)
          .order('lead_score', { ascending: false })
          .order('created_at', { ascending: false });

        if (status !== 'all') {
          // Note: for DMs, status can be 'pending', 'replied', 'dismissed' (normalize dismissed -> rejected)
          const dbStatus = status === 'rejected' ? 'dismissed' : status;
          dmQuery = dmQuery.eq('status', dbStatus);
        }

        const { data: dms, error: dmErr } = await dmQuery;
        if (!dmErr && dms) {
          for (const row of dms) {
            const normalizedStatus = row.status === 'dismissed' ? 'rejected' : row.status;
            const isUrgent = row.classification === 'negative' || row.classification === 'harmful';
            const ageHours = (Date.now() - Date.parse(row.created_at)) / (1000 * 60 * 60);
            const hoursLeft = Math.max(0, Math.round((windowLimitHours - ageHours) * 10) / 10);
            const windowStatus: 'open' | 'expiring_soon' | 'expired' =
              hoursLeft <= 0 ? 'expired' : hoursLeft <= 6 ? 'expiring_soon' : 'open';
            items.push({
              id: row.id,
              item_type: 'dm',
              comment_id: row.message_id,
              comment_text: row.message_text,
              commenter_username: row.sender_username || row.sender_id,
              classification: row.classification,
              suggested_reply: row.ai_suggested_reply || '',
              reasoning: row.reasoning,
              status: normalizedStatus,
              lead_score: row.lead_score || 0,
              priority: (isUrgent || (row.lead_score || 0) >= 2) ? 'high' : 'normal',
              owner_reply: row.owner_reply,
              created_at: row.created_at,
              window_status: windowStatus,
              window_hours_left: hoursLeft,
            });
          }
        }

        // Counts for DMs
        const { data: dmCounts } = await supabaseAdmin
          .from('instagram_flagged_dms')
          .select('status')
          .eq('workspace_id', workspaceId);

        for (const row of dmCounts || []) {
          const s = row.status === 'dismissed' ? 'rejected' : row.status;
          if (s in statusCounts) {
            statusCounts[s as keyof typeof statusCounts]++;
          }
        }
      } catch (dmFetchErr) {
        // Table might not exist yet if migration hasn't been applied
        logger.debug('instagram_flagged_dms table query skipped or failed', { error: dmFetchErr });
      }
    }

    // Sort unified items: high priority first (negative/harmful & high-intent leads),
    // then newest first so urgent DMs/comments are never buried behind older items.
    items.sort((a, b) => {
      const aHigh = a.priority === 'high' ? 1 : 0;
      const bHigh = b.priority === 'high' ? 1 : 0;
      if (bHigh !== aHigh) {
        return bHigh - aHigh;
      }
      const timeDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      if (timeDiff !== 0) {
        return timeDiff;
      }
      return b.lead_score - a.lead_score;
    });

    const total = items.length;
    const offset = (page - 1) * limit;
    const paginatedItems = items.slice(offset, offset + limit);

    return NextResponse.json({
      flagged: paginatedItems,
      statusCounts,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/instagram/flagged error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
