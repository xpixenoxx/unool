import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { verifyGuildBelongsToWorkspace } from '@/lib/services/discord-ai/guildAccess';
import { draftModerationReply, reviewModerationEvent } from '@/lib/services/discord-ai/moderationEngine';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

// GET /api/discord/ai/moderation?workspaceId=...&guildId=...&channelId=...&severity=...&status=...&from=...&to=...
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const p = request.nextUrl.searchParams;
    const workspaceId = (p.get('workspaceId') || '').trim();
    const guildId = (p.get('guildId') || '').trim();
    if (!workspaceId || !guildId) {
      return NextResponse.json({ ok: false, error: 'workspaceId and guildId are required' }, { status: 400, headers: NO_STORE });
    }

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    let query = supabaseAdmin
      .from('discord_moderation_events')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('guild_id', guildId)
      .order('created_at', { ascending: false })
      .limit(100);

    const channelId = (p.get('channelId') || '').trim();
    const severity = (p.get('severity') || '').trim();
    const status = (p.get('status') || '').trim();
    const from = (p.get('from') || '').trim();
    const to = (p.get('to') || '').trim();

    if (channelId && channelId !== 'all') query = query.eq('channel_id', channelId);
    if (severity && severity !== 'all') query = query.eq('severity', severity);
    if (status && status !== 'all') query = query.eq('review_status', status);
    if (from && !Number.isNaN(Date.parse(from))) query = query.gte('created_at', new Date(from).toISOString());
    if (to && !Number.isNaN(Date.parse(to))) query = query.lte('created_at', new Date(to).toISOString());

    const [{ data: events, error }, { data: allStats }] = await Promise.all([
      query,
      supabaseAdmin
        .from('discord_moderation_events')
        .select('review_status, violation_category, severity, suggested_action')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId),
    ]);

    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: NO_STORE });

    const statsRows = allStats || [];
    const byCategory: Record<string, number> = {};
    for (const r of statsRows) {
      const cat = String(r.violation_category || 'other');
      byCategory[cat] = (byCategory[cat] || 0) + 1;
    }

    return NextResponse.json(
      {
        ok: true,
        events: events || [],
        stats: {
          totalFlagged: statsRows.length,
          pendingReviews: statsRows.filter((r: any) => r.review_status === 'pending').length,
          autoDeletedCount: statsRows.filter(
            (r: any) => r.suggested_action === 'auto_deleted' || r.review_status === 'approved_deleted'
          ).length,
          resolvedCases: statsRows.filter((r: any) => r.review_status !== 'pending').length,
          byCategory,
        },
      },
      { status: 200, headers: NO_STORE }
    );
  } catch (err) {
    logger.error('GET /api/discord/ai/moderation error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/discord/ai/moderation  { workspaceId, guildId, eventId, action, note? }
export async function POST(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId.trim() : '';
    const guildId = typeof body?.guildId === 'string' ? body.guildId.trim() : '';
    const eventId = typeof body?.eventId === 'string' ? body.eventId.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 400) : undefined;
    const replyText = typeof body?.replyText === 'string' ? body.replyText.trim().slice(0, 1800) : undefined;

    if (
      !workspaceId ||
      !guildId ||
      !eventId ||
      !['approve_delete', 'reject', 'dismiss', 'resolve', 'unblock', 'unblock_and_reply', 'draft_reply'].includes(action)
    ) {
      return NextResponse.json({ ok: false, error: 'Invalid request parameters' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    if (action === 'draft_reply') {
      const draftRes = await draftModerationReply({ workspaceId, guildId, eventId });
      if (!draftRes.ok) {
        return NextResponse.json({ ok: false, error: draftRes.error }, { status: 400, headers: NO_STORE });
      }
      return NextResponse.json({ ok: true, draft: draftRes.draft }, { status: 200, headers: NO_STORE });
    }

    const result = await reviewModerationEvent({
      workspaceId,
      guildId,
      eventId,
      action: action as 'approve_delete' | 'reject' | 'dismiss' | 'resolve' | 'unblock' | 'unblock_and_reply',
      reviewerUserId: user.id,
      note,
      ...(replyText !== undefined ? { replyText } : {}),
    });

    if (!result.ok) {
      return NextResponse.json({ ok: false, error: result.error }, { status: 400, headers: NO_STORE });
    }
    return NextResponse.json(
      {
        ok: true,
        deleted: Boolean(result.deleted),
        ...(result.replied ? { replied: true, publishedMessageId: result.publishedMessageId } : {}),
      },
      { status: 200, headers: NO_STORE }
    );
  } catch (err) {
    logger.error('POST /api/discord/ai/moderation error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}
