import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { decryptToken } from '@/lib/crypto/encryption';
import { discordAdapter, type DiscordActionResult } from '@/lib/platforms/DiscordAdapter';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const ALLOWED_ACTIONS = new Set(['pin', 'unpin', 'delete', 'react', 'unreact']);

// POST /api/discord/messages/actions
// { workspaceId, connectionId, messageId, action: 'pin'|'unpin'|'delete'|'react'|'unreact', emoji? }
export async function POST(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
    }

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON request body' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
    const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : '';
    const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : '';
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : '';

    if (!workspaceId || !connectionId || !messageId || !ALLOWED_ACTIONS.has(action)) {
      return NextResponse.json(
        {
          ok: false,
          error: 'workspaceId, connectionId, messageId, and a valid action (pin, unpin, delete, react, unreact) are required',
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if ((action === 'react' || action === 'unreact') && !emoji) {
      return NextResponse.json(
        { ok: false, error: 'emoji is required for react and unreact actions' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const { data: conn, error: connError } = await supabaseAdmin
      .from('platform_connections')
      .select('id, platform_user_id, metadata, access_token_encrypted')
      .eq('id', connectionId)
      .eq('workspace_id', workspaceId)
      .eq('platform', 'discord')
      .maybeSingle();

    if (connError) {
      logger.error('Failed to look up Discord connection for message action', {
        connectionId,
        workspaceId,
        error: connError.message,
      });
      return NextResponse.json(
        { ok: false, error: 'Failed to load Discord connection' },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    if (!conn) {
      return NextResponse.json(
        { ok: false, error: 'Discord connection not found in this workspace' },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const meta = ((conn.metadata as Record<string, unknown> | null) || {}) as Record<string, unknown>;
    let channelId = typeof meta.channel_id === 'string' ? meta.channel_id : undefined;

    const puid = typeof conn.platform_user_id === 'string' ? conn.platform_user_id : '';
    if (!channelId && puid.includes(':')) {
      const [gPart, cPart] = puid.split(':');
      if (gPart === 'channel' && cPart) channelId = cPart;
      else if (gPart && cPart) channelId = cPart;
    }

    if (!channelId && conn.access_token_encrypted) {
      try {
        const decrypted = await decryptToken(conn.access_token_encrypted as string);
        const parsed = JSON.parse(decrypted) as { channelId?: string };
        if (parsed.channelId) channelId = parsed.channelId;
      } catch {
        // Non-fatal fallback
      }
    }

    if (!channelId) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Discord channel ID is missing for this connection. Please reconnect Discord.',
          missingPermissions: true,
          status: 400,
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    let result: DiscordActionResult;
    switch (action) {
      case 'pin':
        result = await discordAdapter.pinChannelMessage(channelId, messageId);
        break;
      case 'unpin':
        result = await discordAdapter.unpinChannelMessage(channelId, messageId);
        break;
      case 'delete':
        result = await discordAdapter.deleteChannelMessage(channelId, messageId);
        break;
      case 'react':
        result = await discordAdapter.toggleMessageReaction(channelId, messageId, emoji, 'add');
        break;
      case 'unreact':
        result = await discordAdapter.toggleMessageReaction(channelId, messageId, emoji, 'remove');
        break;
      default:
        return NextResponse.json({ ok: false, error: 'Unsupported action' }, { status: 400, headers: NO_STORE_HEADERS });
    }

    if (!result.ok) {
      if (result.missingPermissions || result.missingBotToken) {
        return NextResponse.json(
          {
            ok: false,
            error: result.error,
            missingPermissions: Boolean(result.missingPermissions),
            missingBotToken: Boolean(result.missingBotToken),
            status: result.status,
          },
          { status: 200, headers: NO_STORE_HEADERS }
        );
      }
      const httpStatus = result.status === 400 ? 400 : result.rateLimited ? 429 : 502;
      return NextResponse.json(
        { ok: false, error: result.error, status: result.status },
        { status: httpStatus, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        action,
        messageId,
        ...(emoji ? { emoji } : {}),
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logger.error('Unexpected error in POST /api/discord/messages/actions', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { ok: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
