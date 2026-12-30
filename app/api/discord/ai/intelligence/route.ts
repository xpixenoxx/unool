import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { discordAdapter } from '@/lib/platforms/DiscordAdapter';
import { verifyGuildBelongsToWorkspace } from '@/lib/services/discord-ai/guildAccess';
import {
  generateChannelSummary,
  generateDailyDigest,
  generateModeratorReport,
  generateTrendingTopicsInsight,
} from '@/lib/services/discord-ai/intelligenceEngine';
import { validateResponseSafety } from '@/lib/services/discord-ai/safetyLayer';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

// GET /api/discord/ai/intelligence?workspaceId=...&guildId=...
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

    const [insightsRes, unansweredRes] = await Promise.all([
      supabaseAdmin
        .from('discord_community_insights')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .order('created_at', { ascending: false })
        .limit(40),
      supabaseAdmin
        .from('discord_unanswered_questions')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .order('asked_at', { ascending: false })
        .limit(50),
    ]);

    return NextResponse.json(
      { ok: true, insights: insightsRes.data || [], unansweredQuestions: unansweredRes.data || [] },
      { status: 200, headers: NO_STORE }
    );
  } catch (err) {
    logger.error('GET /api/discord/ai/intelligence error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/discord/ai/intelligence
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
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    if (!workspaceId || !guildId || !action) {
      return NextResponse.json({ ok: false, error: 'workspaceId, guildId, and action are required' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    const period = typeof body?.period === 'string' ? body.period : '24h';

    if (action === 'channel_summary') {
      const channelId = typeof body?.channelId === 'string' ? body.channelId.trim() : '';
      if (!channelId) return NextResponse.json({ ok: false, error: 'channelId required' }, { status: 400, headers: NO_STORE });
      const res = await generateChannelSummary({
        workspaceId,
        guildId,
        channelId,
        channelName: typeof body?.channelName === 'string' ? body.channelName : null,
        period,
        customStart: typeof body?.customStart === 'string' ? body.customStart : undefined,
        customEnd: typeof body?.customEnd === 'string' ? body.customEnd : undefined,
      });
      return NextResponse.json(res, { status: res.ok ? 200 : 400, headers: NO_STORE });
    }

    if (action === 'daily_digest') {
      const res = await generateDailyDigest({ workspaceId, guildId, period });
      return NextResponse.json(res, { status: 200, headers: NO_STORE });
    }

    if (action === 'trending') {
      const res = await generateTrendingTopicsInsight({ workspaceId, guildId, period });
      return NextResponse.json(res, { status: 200, headers: NO_STORE });
    }

    if (action === 'moderator_report') {
      const res = await generateModeratorReport({ workspaceId, guildId, period: period || '7d' });
      return NextResponse.json(res, { status: 200, headers: NO_STORE });
    }

    if (action === 'resolve_unanswered') {
      const questionId = typeof body?.questionId === 'string' ? body.questionId.trim() : '';
      const status = typeof body?.status === 'string' ? body.status : 'resolved';
      if (!questionId || !['resolved', 'escalated', 'answered_by_community'].includes(status)) {
        return NextResponse.json({ ok: false, error: 'Invalid questionId or status' }, { status: 400, headers: NO_STORE });
      }
      await supabaseAdmin
        .from('discord_unanswered_questions')
        .update({
          status,
          resolved_by_username: user.email || user.id,
          resolved_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', questionId)
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId);
      return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
    }

    if (action === 'publish_unanswered_suggestion') {
      const questionId = typeof body?.questionId === 'string' ? body.questionId.trim() : '';
      if (!questionId) return NextResponse.json({ ok: false, error: 'questionId required' }, { status: 400, headers: NO_STORE });
      const { data: q } = await supabaseAdmin
        .from('discord_unanswered_questions')
        .select('*')
        .eq('id', questionId)
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .maybeSingle();
      if (!q) return NextResponse.json({ ok: false, error: 'Question not found' }, { status: 404, headers: NO_STORE });
      const text = typeof body?.replyText === 'string' && body.replyText.trim()
        ? body.replyText.trim()
        : String(q.suggested_answer || '').trim();
      const safety = validateResponseSafety(text);
      if (!safety.safe) {
        return NextResponse.json({ ok: false, error: `Blocked by safety check: ${safety.flags.join(', ')}` }, { status: 400, headers: NO_STORE });
      }
      const sendRes = await discordAdapter.sendChannelMessage(String(q.channel_id), {
        content: safety.sanitizedText,
        replyToMessageId: String(q.discord_message_id),
        guildId,
      });
      if (!sendRes.ok) {
        return NextResponse.json({ ok: false, error: sendRes.error }, { status: 502, headers: NO_STORE });
      }
      await supabaseAdmin
        .from('discord_unanswered_questions')
        .update({
          status: 'answered_by_ai',
          resolved_by_message_id: sendRes.message.id,
          resolved_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', questionId)
        .eq('workspace_id', workspaceId);
      return NextResponse.json({ ok: true, message: sendRes.message }, { status: 200, headers: NO_STORE });
    }

    return NextResponse.json({ ok: false, error: 'Unsupported action' }, { status: 400, headers: NO_STORE });
  } catch (err) {
    logger.error('POST /api/discord/ai/intelligence error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}
