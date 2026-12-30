import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { decryptToken } from '@/lib/crypto/encryption';
import { discordAdapter } from '@/lib/platforms/DiscordAdapter';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

interface ResolvedDiscordConnection {
  connectionId: string;
  guildId?: string;
  channelId?: string;
  guildName?: string;
  channelName?: string;
  channelType?: number;
  metadata: Record<string, unknown>;
}

async function resolveWorkspaceDiscordConnection(
  workspaceId: string,
  connectionId: string
): Promise<
  | { ok: true; connection: ResolvedDiscordConnection }
  | { ok: false; status: number; error: string }
> {
  const { data: conn, error: connError } = await supabaseAdmin
    .from('platform_connections')
    .select('id, platform_user_id, username, display_name, metadata, access_token_encrypted')
    .eq('id', connectionId)
    .eq('workspace_id', workspaceId)
    .eq('platform', 'discord')
    .maybeSingle();

  if (connError) {
    logger.error('Failed to look up Discord connection for messages', {
      connectionId,
      workspaceId,
      error: connError.message,
    });
    return { ok: false, status: 500, error: 'Failed to load Discord connection' };
  }

  if (!conn) {
    return { ok: false, status: 404, error: 'Discord connection not found in this workspace' };
  }

  const meta = ((conn.metadata as Record<string, unknown> | null) || {}) as Record<string, unknown>;
  let guildId = typeof meta.guild_id === 'string' ? meta.guild_id : undefined;
  let channelId = typeof meta.channel_id === 'string' ? meta.channel_id : undefined;
  let guildName = typeof meta.guild_name === 'string' ? meta.guild_name : undefined;
  const channelName = typeof meta.channel_name === 'string' ? meta.channel_name : undefined;
  const channelType = typeof meta.channel_type === 'number' ? meta.channel_type : undefined;

  const puid = typeof conn.platform_user_id === 'string' ? conn.platform_user_id : '';
  if ((!guildId || !channelId) && puid.includes(':')) {
    const [gPart, cPart] = puid.split(':');
    if (gPart === 'channel' && cPart) {
      channelId = channelId || cPart;
    } else if (gPart && cPart) {
      guildId = guildId || gPart;
      channelId = channelId || cPart;
    }
  }

  if ((!guildId || !channelId) && conn.access_token_encrypted) {
    try {
      const decrypted = await decryptToken(conn.access_token_encrypted as string);
      const parsed = JSON.parse(decrypted) as {
        guildId?: string;
        channelId?: string;
        guildName?: string;
      };
      if (parsed.guildId) guildId = guildId || parsed.guildId;
      if (parsed.channelId) channelId = channelId || parsed.channelId;
      if (parsed.guildName) guildName = guildName || parsed.guildName;
    } catch {
      // Non-fatal fallback
    }
  }

  return {
    ok: true,
    connection: { connectionId, guildId, channelId, guildName, channelName, channelType, metadata: meta },
  };
}

// GET /api/discord/messages?workspaceId=...&connectionId=...&limit=30&before=...
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
    }

    const params = request.nextUrl.searchParams;
    const workspaceId = (params.get('workspaceId') || '').trim();
    const connectionId = (params.get('connectionId') || '').trim();
    const before = (params.get('before') || '').trim() || undefined;
    const rawLimit = parseInt(params.get('limit') || '30', 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, rawLimit)) : 30;

    if (!workspaceId || !connectionId) {
      return NextResponse.json(
        { ok: false, error: 'workspaceId and connectionId are required' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const resolved = await resolveWorkspaceDiscordConnection(workspaceId, connectionId);
    if (!resolved.ok) {
      return NextResponse.json(
        { ok: false, error: resolved.error },
        { status: resolved.status, headers: NO_STORE_HEADERS }
      );
    }

    const { guildId, channelId, guildName, channelName } = resolved.connection;
    let channelType = resolved.connection.channelType;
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

    // Backfill channel_type on legacy connections so Voice channels are detected automatically
    if (channelType === undefined && typeof discordAdapter.fetchChannelDetails === 'function') {
      try {
        const chDetails = await discordAdapter.fetchChannelDetails(channelId);
        if (chDetails.ok) {
          channelType = chDetails.type;
          const nextMeta: Record<string, unknown> = {
            ...resolved.connection.metadata,
            channel_type: chDetails.type,
            ...(chDetails.name && !channelName ? { channel_name: chDetails.name } : {}),
          };
          await supabaseAdmin
            .from('platform_connections')
            .update({ metadata: nextMeta, updated_at: new Date().toISOString() })
            .eq('id', connectionId)
            .eq('workspace_id', workspaceId);
        }
      } catch {
        // Non-fatal backfill
      }
    }

    const result = await discordAdapter.fetchChannelMessages(channelId, {
      guildId: guildId || null,
      limit,
      before,
    });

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

      const httpStatus = result.rateLimited ? 429 : 502;
      return NextResponse.json(
        { ok: false, error: result.error, status: result.status },
        { status: httpStatus, headers: NO_STORE_HEADERS }
      );
    }

    const channelUrl = guildId ? `https://discord.com/channels/${guildId}/${channelId}` : undefined;

    return NextResponse.json(
      {
        ok: true,
        connectionId,
        guildId: guildId || null,
        channelId,
        channelName: channelName || null,
        channelType: typeof channelType === 'number' ? channelType : null,
        guildName: guildName || null,
        channelUrl: channelUrl || null,
        messages: result.messages,
        fetchedAt: new Date().toISOString(),
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logger.error('Unexpected error in GET /api/discord/messages', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { ok: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

// POST /api/discord/messages  { workspaceId, connectionId, content, replyToMessageId? }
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
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const replyToMessageId =
      typeof body.replyToMessageId === 'string' && body.replyToMessageId.trim()
        ? body.replyToMessageId.trim()
        : undefined;

    if (!workspaceId || !connectionId || !content) {
      return NextResponse.json(
        { ok: false, error: 'workspaceId, connectionId, and content are required' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    if (content.length > 2000) {
      return NextResponse.json(
        { ok: false, error: 'Discord messages must be 2000 characters or fewer' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const resolved = await resolveWorkspaceDiscordConnection(workspaceId, connectionId);
    if (!resolved.ok) {
      return NextResponse.json(
        { ok: false, error: resolved.error },
        { status: resolved.status, headers: NO_STORE_HEADERS }
      );
    }

    const { guildId, channelId } = resolved.connection;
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

    const result = await discordAdapter.sendChannelMessage(channelId, {
      content,
      replyToMessageId,
      guildId: guildId || null,
    });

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

    // Best-effort human takeover: pause Discord AI auto-replies briefly after a manual reply from Unool
    if (guildId) {
      try {
        const { data: aiCfg } = await supabaseAdmin
          .from('discord_ai_configs')
          .select('human_takeover_minutes')
          .eq('workspace_id', workspaceId)
          .eq('guild_id', guildId)
          .maybeSingle();
        const mins =
          typeof aiCfg?.human_takeover_minutes === 'number'
            ? aiCfg.human_takeover_minutes
            : 30;
        if (mins > 0) {
          const untilIso = new Date(Date.now() + mins * 60_000).toISOString();
          await supabaseAdmin
            .from('discord_channel_ai_configs')
            .update({
              human_takeover_until: untilIso,
              human_takeover_by: user.id,
              updated_at: new Date().toISOString(),
            })
            .eq('workspace_id', workspaceId)
            .eq('guild_id', guildId)
            .eq('channel_id', channelId);
        }
      } catch {
        // Non-fatal: never fail manual Discord message sending if AI tables are not yet migrated
      }
    }

    return NextResponse.json(
      { ok: true, message: result.message },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logger.error('Unexpected error in POST /api/discord/messages', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { ok: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
