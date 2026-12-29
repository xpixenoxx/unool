import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { discordAdapter } from '@/lib/platforms/DiscordAdapter';
import { verifyGuildBelongsToWorkspace } from '@/lib/services/discord-ai/guildAccess';
import { validateResponseSafety } from '@/lib/services/discord-ai/safetyLayer';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

// GET /api/discord/ai/responses?workspaceId=...&guildId=...&status=...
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
    const status = (p.get('status') || '').trim();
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
      .from('discord_ai_responses')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('guild_id', guildId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (status && status !== 'all') {
      query = query.eq('approval_status', status);
    }

    const { data, error } = await query;
    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: NO_STORE });
    return NextResponse.json({ ok: true, responses: data || [] }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logger.error('GET /api/discord/ai/responses error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/discord/ai/responses  { workspaceId, guildId, responseId, action: 'approve'|'edit_and_publish'|'reject'|'dismiss', editedText? }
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
    const responseId = typeof body?.responseId === 'string' ? body.responseId.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    const editedText = typeof body?.editedText === 'string' ? body.editedText.trim() : '';

    if (!workspaceId || !guildId || !responseId || !['approve', 'edit_and_publish', 'reject', 'dismiss'].includes(action)) {
      return NextResponse.json({ ok: false, error: 'Invalid request parameters' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    const { data: row, error } = await supabaseAdmin
      .from('discord_ai_responses')
      .select('*')
      .eq('id', responseId)
      .eq('workspace_id', workspaceId)
      .eq('guild_id', guildId)
      .maybeSingle();

    if (error || !row) {
      return NextResponse.json({ ok: false, error: 'AI response not found' }, { status: 404, headers: NO_STORE });
    }

    if (action === 'reject' || action === 'dismiss') {
      const nextStatus = action === 'reject' ? 'rejected' : 'dismissed';
      const nowIso = new Date().toISOString();
      await supabaseAdmin
        .from('discord_ai_responses')
        .update({
          approval_status: nextStatus,
          reviewed_by: user.id,
          reviewed_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', responseId)
        .eq('workspace_id', workspaceId);
      await supabaseAdmin
        .from('discord_ai_processing_logs')
        .update({ selected_action: nextStatus, updated_at: nowIso })
        .eq('workspace_id', workspaceId)
        .eq('discord_message_id', String(row.discord_message_id));
      return NextResponse.json({ ok: true, status: nextStatus }, { status: 200, headers: NO_STORE });
    }

    const textToSend = action === 'edit_and_publish' && editedText ? editedText : String(row.generated_response || '');
    const safety = validateResponseSafety(textToSend);
    if (!safety.safe) {
      return NextResponse.json({ ok: false, error: `Message blocked by safety check: ${safety.flags.join(', ')}` }, { status: 400, headers: NO_STORE });
    }

    const sendRes = await discordAdapter.sendChannelMessage(String(row.channel_id), {
      content: safety.sanitizedText,
      replyToMessageId: row.response_type === 'onboarding_welcome' ? undefined : String(row.discord_message_id),
      guildId,
    });

    if (!sendRes.ok) {
      await supabaseAdmin
        .from('discord_ai_responses')
        .update({ error_message: sendRes.error, updated_at: new Date().toISOString() })
        .eq('id', responseId)
        .eq('workspace_id', workspaceId);
      return NextResponse.json({ ok: false, error: sendRes.error }, { status: 502, headers: NO_STORE });
    }

    const nowIso = new Date().toISOString();
    await supabaseAdmin
      .from('discord_ai_responses')
      .update({
        approval_status: 'approved_published',
        edited_response: action === 'edit_and_publish' ? safety.sanitizedText : null,
        published_message_id: sendRes.message.id,
        reviewed_by: user.id,
        reviewed_at: nowIso,
        error_message: null,
        updated_at: nowIso,
      })
      .eq('id', responseId)
      .eq('workspace_id', workspaceId);

    // Keep Recent AI Activity log in sync with the approved response status
    await supabaseAdmin
      .from('discord_ai_processing_logs')
      .update({ selected_action: 'approved_published', updated_at: nowIso })
      .eq('workspace_id', workspaceId)
      .eq('discord_message_id', String(row.discord_message_id));

    // Mark matching unanswered question as answered_by_ai
    await supabaseAdmin
      .from('discord_unanswered_questions')
      .update({ status: 'answered_by_ai', updated_at: nowIso })
      .eq('workspace_id', workspaceId)
      .eq('discord_message_id', String(row.discord_message_id));

    return NextResponse.json({ ok: true, status: 'approved_published', message: sendRes.message }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logger.error('POST /api/discord/ai/responses error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}
