import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { decryptToken, encryptToken } from '@/lib/crypto/encryption';
import {
  discordAdapter,
  formatDiscordConnectionLabels,
  type DiscordGuildChannel,
} from '@/lib/platforms/DiscordAdapter';
import { SupabasePlatformRepository } from '@/lib/repositories/supabase/SupabasePlatformRepository';
import { getPlanContext } from '@/lib/middleware/plan-enforcement-middleware';
import { invalidateConnectionsCache } from '@/lib/cache/connectionsCache';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };
const platformRepository = new SupabasePlatformRepository();

interface ResolvedDiscordRow {
  id: string;
  platformUserId: string;
  status: string;
  username?: string;
  displayName?: string;
  avatarUrl?: string;
  guildId?: string;
  channelId?: string;
  guildName?: string;
  channelName?: string;
  channelType?: number;
}

async function resolveDiscordRows(workspaceId: string): Promise<{
  ok: true;
  rows: ResolvedDiscordRow[];
} | {
  ok: false;
  error: string;
}> {
  const { data, error } = await supabaseAdmin
    .from('platform_connections')
    .select('id, platform_user_id, status, username, display_name, avatar_url, metadata, access_token_encrypted')
    .eq('workspace_id', workspaceId)
    .eq('platform', 'discord')
    .neq('status', 'revoked');

  if (error) {
    logger.error('Failed to query Discord connections for servers route', {
      workspaceId,
      error: error.message,
    });
    return { ok: false, error: 'Failed to load Discord connections' };
  }

  const rows: ResolvedDiscordRow[] = [];
  for (const row of data || []) {
    const meta = ((row.metadata as Record<string, unknown> | null) || {}) as Record<string, unknown>;
    let guildId = typeof meta.guild_id === 'string' ? meta.guild_id : undefined;
    let channelId = typeof meta.channel_id === 'string' ? meta.channel_id : undefined;
    let guildName = typeof meta.guild_name === 'string' ? meta.guild_name : undefined;
    const channelName = typeof meta.channel_name === 'string' ? meta.channel_name : undefined;
    const channelType = typeof meta.channel_type === 'number' ? meta.channel_type : undefined;

    const puid = typeof row.platform_user_id === 'string' ? row.platform_user_id : '';
    if ((!guildId || !channelId) && puid.includes(':')) {
      const [gPart, cPart] = puid.split(':');
      if (gPart === 'channel' && cPart) {
        channelId = channelId || cPart;
      } else if (gPart && cPart) {
        guildId = guildId || gPart;
        channelId = channelId || cPart;
      }
    }

    if ((!guildId || !channelId || !guildName) && row.access_token_encrypted) {
      try {
        const decrypted = await decryptToken(row.access_token_encrypted as string);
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

    rows.push({
      id: row.id as string,
      platformUserId: puid,
      status: String(row.status || 'connected'),
      username: typeof row.username === 'string' ? row.username : undefined,
      displayName: typeof row.display_name === 'string' ? row.display_name : undefined,
      avatarUrl: typeof row.avatar_url === 'string' ? row.avatar_url : undefined,
      guildId,
      channelId,
      guildName,
      channelName,
      channelType,
    });
  }

  return { ok: true, rows };
}

export interface ManagedDiscordChannel extends DiscordGuildChannel {
  connected: boolean;
  connectionId: string | null;
}

// GET /api/discord/servers?workspaceId=...
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
    }

    const workspaceId = (request.nextUrl.searchParams.get('workspaceId') || '').trim();
    if (!workspaceId) {
      return NextResponse.json(
        { ok: false, error: 'workspaceId is required' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const loaded = await resolveDiscordRows(workspaceId);
    if (!loaded.ok) {
      return NextResponse.json({ ok: false, error: loaded.error }, { status: 500, headers: NO_STORE_HEADERS });
    }

    const guildGroups = new Map<
      string,
      {
        guildId: string;
        guildName: string;
        avatarUrl?: string;
        rows: ResolvedDiscordRow[];
      }
    >();

    for (const row of loaded.rows) {
      if (!row.guildId) continue;
      const existing = guildGroups.get(row.guildId);
      if (existing) {
        existing.rows.push(row);
        if (!existing.guildName && row.guildName) existing.guildName = row.guildName;
        if (!existing.avatarUrl && row.avatarUrl) existing.avatarUrl = row.avatarUrl;
      } else {
        guildGroups.set(row.guildId, {
          guildId: row.guildId,
          guildName: row.guildName || 'Discord Server',
          avatarUrl: row.avatarUrl,
          rows: [row],
        });
      }
    }

    const servers = await Promise.all(
      Array.from(guildGroups.values()).map(async (group) => {
        const connectedByChannelId = new Map<string, ResolvedDiscordRow>();
        for (const r of group.rows) {
          if (r.channelId) connectedByChannelId.set(r.channelId, r);
        }

        const fetched = await discordAdapter.fetchGuildChannels(group.guildId);
        let channels: ManagedDiscordChannel[];

        if (fetched.ok) {
          channels = fetched.channels.map((ch) => {
            const match = connectedByChannelId.get(ch.id);
            return {
              ...ch,
              connected: Boolean(match),
              connectionId: match?.id || null,
            };
          });
        } else {
          // Still expose already-connected channels so the user can open or remove them
          channels = group.rows
            .filter((r): r is ResolvedDiscordRow & { channelId: string } => Boolean(r.channelId))
            .map((r) => {
              const type = typeof r.channelType === 'number' ? r.channelType : 0;
              const kind: 'text' | 'announcement' | 'voice' =
                type === 5 ? 'announcement' : type === 2 ? 'voice' : 'text';
              return {
                id: r.channelId,
                name: (r.channelName || r.channelId.slice(-4)).replace(/^#+/, ''),
                type,
                kind,
                position: 0,
                parentId: null,
                canPin: type === 0 || type === 5,
                connected: true,
                connectionId: r.id,
              };
            });
        }

        return {
          guildId: group.guildId,
          guildName: group.guildName,
          avatarUrl: group.avatarUrl || null,
          connectedCount: group.rows.length,
          channels,
          error: fetched.ok ? null : fetched.error,
          missingPermissions: fetched.ok ? false : Boolean(fetched.missingPermissions),
          missingBotToken: fetched.ok ? false : Boolean(fetched.missingBotToken),
        };
      })
    );

    return NextResponse.json(
      { ok: true, servers },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logger.error('Unexpected error in GET /api/discord/servers', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { ok: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

// POST /api/discord/servers  { workspaceId, guildId, channelId }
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
    const guildId = typeof body.guildId === 'string' ? body.guildId.trim() : '';
    const channelId = typeof body.channelId === 'string' ? body.channelId.trim() : '';

    if (!workspaceId || !guildId || !channelId) {
      return NextResponse.json(
        { ok: false, error: 'workspaceId, guildId, and channelId are required' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const loaded = await resolveDiscordRows(workspaceId);
    if (!loaded.ok) {
      return NextResponse.json({ ok: false, error: loaded.error }, { status: 500, headers: NO_STORE_HEADERS });
    }

    // Security: only allow adding channels from a Discord server already connected to this workspace
    const guildRows = loaded.rows.filter((r) => r.guildId === guildId);
    if (guildRows.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'This Discord server is not connected to your workspace yet.' },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const chDetails = await discordAdapter.fetchChannelDetails(channelId);
    if (!chDetails.ok) {
      const httpStatus = chDetails.missingBotToken
        ? 503
        : chDetails.missingPermissions
          ? 403
          : chDetails.status === 400
            ? 400
            : chDetails.rateLimited
              ? 429
              : 502;
      return NextResponse.json(
        {
          ok: false,
          error: chDetails.error,
          missingBotToken: Boolean(chDetails.missingBotToken),
          missingPermissions: Boolean(chDetails.missingPermissions),
        },
        { status: httpStatus, headers: NO_STORE_HEADERS }
      );
    }

    if (chDetails.guildId !== guildId) {
      return NextResponse.json(
        { ok: false, error: 'Channel does not belong to the specified Discord server.' },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    if (chDetails.type !== 0 && chDetails.type !== 5 && chDetails.type !== 2) {
      return NextResponse.json(
        { ok: false, error: 'Only Text, Announcement, and Voice channels can be connected.' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const platformUserId = `${guildId}:${channelId}`;
    const alreadyConnected = guildRows.find(
      (r) => r.channelId === channelId && r.status === 'connected'
    );
    const guildName = guildRows.find((r) => r.guildName)?.guildName || 'Discord Server';
    const guildAvatar = guildRows.find((r) => r.avatarUrl)?.avatarUrl || '';

    if (alreadyConnected) {
      return NextResponse.json(
        {
          ok: true,
          alreadyConnected: true,
          connection: {
            id: alreadyConnected.id,
            platform: 'discord',
            platformUserId,
            username: alreadyConnected.username,
            displayName: alreadyConnected.displayName,
            avatarUrl: alreadyConnected.avatarUrl,
            status: alreadyConnected.status,
            guildId,
            guildName,
            channelId,
            channelName: chDetails.name,
            channelType: chDetails.type,
            channelUrl: `https://discord.com/channels/${guildId}/${channelId}`,
          },
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    // Enforce plan channel limit before adding a new Discord channel
    const planCtx = await getPlanContext(user.id, workspaceId);
    const channelLimit = planCtx?.limits?.channels;
    if (planCtx && typeof channelLimit === 'number' && channelLimit > 0) {
      const existingConnections = await platformRepository.findByWorkspaceId(workspaceId);
      const activeConnections = existingConnections.filter((c) => c.status === 'connected');
      if (activeConnections.length >= channelLimit) {
        return NextResponse.json(
          {
            ok: false,
            error: `Channel limit reached (${channelLimit}) for your ${planCtx.plan} plan. Upgrade to connect more channels.`,
            code: 'channel_limit_exceeded',
            limit: channelLimit,
            plan: planCtx.plan,
          },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
    }

    const encryptedToken = await encryptToken(
      JSON.stringify({
        accessToken: '',
        webhookUrl: '',
        botOnly: true,
        guildId,
        channelId,
        guildName,
      })
    );

    const labels = formatDiscordConnectionLabels({
      guildName,
      channelName: chDetails.name,
      channelId,
    });

    const saved = await platformRepository.create({
      workspaceId,
      userId: user.id,
      platform: 'discord',
      platformUserId,
      username: labels.username,
      displayName: labels.displayName,
      avatarUrl: guildAvatar || undefined,
      accessToken: encryptedToken,
      refreshToken: '',
      scopes: ['bot'],
      metadata: {
        guild_id: guildId,
        channel_id: channelId,
        guild_name: guildName,
        channel_name: chDetails.name,
        channel_type: chDetails.type,
        auth_method: 'bot_channel',
      },
    });

    await invalidateConnectionsCache(workspaceId);

    return NextResponse.json(
      {
        ok: true,
        connection: {
          id: saved.id,
          platform: 'discord',
          platformUserId: saved.platformUserId,
          username: saved.username,
          displayName: saved.displayName,
          avatarUrl: saved.avatarUrl,
          status: saved.status,
          guildId,
          guildName,
          channelId,
          channelName: chDetails.name,
          channelType: chDetails.type,
          channelUrl: `https://discord.com/channels/${guildId}/${channelId}`,
          authMethod: 'bot_channel',
        },
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logger.error('Unexpected error in POST /api/discord/servers', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { ok: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

// DELETE /api/discord/servers?workspaceId=...&connectionId=...
export async function DELETE(request: NextRequest) {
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

    if (!workspaceId || !connectionId) {
      return NextResponse.json(
        { ok: false, error: 'workspaceId and connectionId are required' },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE_HEADERS });
    }

    const { data: deleted, error: deleteError } = await supabaseAdmin
      .from('platform_connections')
      .delete()
      .eq('id', connectionId)
      .eq('workspace_id', workspaceId)
      .eq('platform', 'discord')
      .select('id')
      .maybeSingle();

    if (deleteError) {
      logger.error('Failed to delete Discord channel connection', {
        workspaceId,
        connectionId,
        error: deleteError.message,
      });
      return NextResponse.json(
        { ok: false, error: 'Failed to remove Discord channel' },
        { status: 500, headers: NO_STORE_HEADERS }
      );
    }

    if (!deleted) {
      return NextResponse.json(
        { ok: false, error: 'Discord connection not found in this workspace' },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    await invalidateConnectionsCache(workspaceId);

    return NextResponse.json(
      { ok: true, connectionId },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logger.error('Unexpected error in DELETE /api/discord/servers', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { ok: false, error: 'Internal server error' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
