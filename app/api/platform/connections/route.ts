import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { logger } from '@/lib/logger';
import { getPlatformAdapter, SUPPORTED_PLATFORMS } from '@/lib/platforms';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { refreshPlatformConnectionToken } from '@/lib/services/automation/tokenRefresh';
import { config } from '@/lib/config/schema';
import { decryptToken } from '@/lib/crypto/encryption';
import { formatDiscordConnectionLabels } from '@/lib/platforms/DiscordAdapter';
import {
  getCachedConnectionsPayload,
  setCachedConnectionsPayload,
  invalidateConnectionsCache,
} from '@/lib/cache/connectionsCache';

export const dynamic = 'force-dynamic';

const CUSTOM_FLOW_SET = new Set([
  'bluesky', 'mastodon', 'telegram', 'hashnode', 'devto', 'manual',
]);

function getConfiguredPlatforms(): Record<string, boolean> {
  const configured: Record<string, boolean> = {};
  for (const p of SUPPORTED_PLATFORMS) {
    if (CUSTOM_FLOW_SET.has(p)) {
      configured[p] = true;
    } else {
      configured[p] = Boolean(getPlatformAdapter(p)?.authConfig?.clientId);
    }
  }
  return configured;
}

async function tryRefreshToken(row: Record<string, any>): Promise<boolean> {
  const outcome = await refreshPlatformConnectionToken(row, {
    failureStatus: 'expired',
    sendExpiryAlert: true,
  });
  return outcome.ok;
}

export async function GET(request: NextRequest) {
  const traceId = crypto.randomUUID();
  const debug: string[] = [];

  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      logger.warn('Platform connections fetch: Unauthorized', { traceId });
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    debug.push(`auth:uid=${auth.userId.slice(0, 8)}:wid=${auth.workspaceId.slice(0, 8)}`);

    const bypassCache = request.nextUrl.searchParams.get('fresh') === '1';
    if (!bypassCache) {
      const cachedPayload = await getCachedConnectionsPayload<Record<string, unknown>>(auth.workspaceId);
      if (cachedPayload) {
        return NextResponse.json({
          ...cachedPayload,
          userId: auth.userId,
          cached: true,
        });
      }
    }

    // Strictly scope platform connections to the active authorized workspace (no cross-workspace bleed)
    const { data: rows, error: rowsErr } = await supabaseAdmin
      .from('platform_connections')
      .select('*')
      .eq('workspace_id', auth.workspaceId);

    if (rowsErr) {
      logger.error('Platform connections DB query failed', { traceId, workspaceId: auth.workspaceId, error: rowsErr });
      return NextResponse.json({ error: 'Failed to fetch connections' }, { status: 500 });
    }

    debug.push(`ws:wid=${auth.workspaceId.slice(0, 8)}:count=${rows?.length || 0}:err=none`);

    // Compute scheduled post dependency counts per platform (best-effort)
    const dependencyCounts: Record<string, { scheduledPosts: number }> = {};
    try {
      const { data: scheduledPosts } = await supabaseAdmin
        .from('posts')
        .select('id, post_variants(platform, status)')
        .eq('workspace_id', auth.workspaceId)
        .in('status', ['scheduled', 'queued']);

      if (scheduledPosts) {
        for (const post of scheduledPosts as any[]) {
          const variants = Array.isArray(post.post_variants) ? post.post_variants : [];
          for (const v of variants) {
            if (v?.platform && v.status !== 'published' && v.status !== 'cancelled') {
              const p = String(v.platform);
              dependencyCounts[p] = {
                scheduledPosts: (dependencyCounts[p]?.scheduledPosts || 0) + 1,
              };
            }
          }
        }
      }
    } catch {
      // Non-fatal dependency lookup
    }

    interface ConnectedAccountEntry {
      id: string;
      platform: string;
      platformUserId?: string;
      username?: string;
      displayName?: string;
      avatarUrl?: string;
      status: string;
      connectedAt?: string;
      expiresAt?: string;
      streamConfigured?: boolean;
      needsReconnect?: boolean;
      authMethod?: string;
      accountType?: string;
      pageId?: string;
      pageName?: string;
      guildId?: string;
      guildName?: string;
      channelId?: string;
      channelName?: string;
      channelType?: number;
      channelUrl?: string;
      scopes?: string[];
    }

    const result: Record<string, {
      platform: string;
      status: string;
      username?: string;
      displayName?: string;
      connectedAt?: string;
      expiresAt?: string;
      streamConfigured?: boolean;
      accounts?: ConnectedAccountEntry[];
    }> = {};
    for (const platform of SUPPORTED_PLATFORMS) {
      result[platform] = { platform, status: 'not_connected', accounts: [] };
    }
    const supportedSet = new Set<string>(SUPPORTED_PLATFORMS);

    const accountsByPlatform: Record<string, ConnectedAccountEntry[]> = {};
    const allAccounts: ConnectedAccountEntry[] = [];
    const statusPriority: Record<string, number> = { connected: 3, expired: 2, not_connected: 1 };

    if (rows && rows.length > 0) {
      // Collect refresh promises for connections with expired access tokens.
      // NOTE: Cloudflare Workers cancel un-awaited work once the response is sent, so these
      // must be awaited (bounded by a timeout below) instead of fire-and-forget.
      const refreshPromises: Promise<{ platform: string; refreshed: boolean; entry?: ConnectedAccountEntry }>[] = [];

      for (const row of rows) {
        const normalizedPlatform = String(row.platform || '').trim().toLowerCase();
        if (!supportedSet.has(normalizedPlatform)) {
          continue;
        }
        const now = new Date();
        const expiresAt = row.expires_at ? new Date(row.expires_at) : null;
        const hasRefreshToken = Boolean(row.refresh_token_encrypted || row.refresh_token);
        const accessTokenExpired = expiresAt && expiresAt <= now;
        const dbStatus = row.status as string;

        // Determine connection status
        let status: string;
        let needsRefresh = false;

        if (dbStatus === 'error' || dbStatus === 'revoked') {
          // If voluntarily disconnected (revoked), show as not_connected so UI displays clean Connect state;
          // error indicates a publishing auth failure requiring reconnect.
          status = dbStatus === 'revoked' ? 'not_connected' : 'expired';
        } else if (accessTokenExpired && !hasRefreshToken) {
          // Access token expired and no refresh token — truly expired
          status = 'expired';
        } else if (accessTokenExpired && hasRefreshToken) {
          // Access token expired but we have a refresh token — refresh now (awaited below)
          status = 'connected';
          needsRefresh = true;
        } else {
          status = 'connected';
        }

        // Detect tokens that can no longer be decrypted (e.g. encrypted with a retired key).
        // Reported to the UI as "reconnect required" — derived only, never persisted, so a
        // temporary key misconfiguration can't permanently flag healthy connections.
        let needsReconnect = false;
        if (dbStatus === 'error' && status === 'expired') needsReconnect = true;

        let streamConfigured: boolean | undefined = undefined;

        const rowMeta = (row.metadata as Record<string, unknown> | null) || {};
        let discordGuildId = typeof rowMeta.guild_id === 'string' ? rowMeta.guild_id : undefined;
        let discordChannelId = typeof rowMeta.channel_id === 'string' ? rowMeta.channel_id : undefined;
        let discordGuildName = typeof rowMeta.guild_name === 'string' ? rowMeta.guild_name : undefined;
        let discordChannelName =
          typeof rowMeta.channel_name === 'string' ? rowMeta.channel_name : undefined;
        let discordChannelType =
          typeof rowMeta.channel_type === 'number' ? rowMeta.channel_type : undefined;
        let hydratedUsername = row.username || undefined;
        let hydratedDisplayName = (row.display_name as string | null) || undefined;

        if (normalizedPlatform === 'discord') {
          const puid = typeof row.platform_user_id === 'string' ? row.platform_user_id : '';
          if ((!discordGuildId || !discordChannelId) && puid.includes(':')) {
            const [gPart, cPart] = puid.split(':');
            if (gPart === 'channel' && cPart) {
              discordChannelId = discordChannelId || cPart;
            } else if (gPart && cPart) {
              discordGuildId = discordGuildId || gPart;
              discordChannelId = discordChannelId || cPart;
            }
          }
          if ((!discordGuildId || !discordChannelId) && row.access_token_encrypted) {
            try {
              const dec = await decryptToken(row.access_token_encrypted as string);
              const parsed = JSON.parse(dec) as { guildId?: string; channelId?: string; guildName?: string };
              if (parsed.guildId) discordGuildId = discordGuildId || parsed.guildId;
              if (parsed.channelId) discordChannelId = discordChannelId || parsed.channelId;
              if (parsed.guildName) discordGuildName = discordGuildName || parsed.guildName;
            } catch {
              // Non-fatal
            }
          }
          if (!discordGuildName && typeof row.username === 'string') {
            const chMatch = row.username.match(/^#[^·]+ · (.+)$/);
            const suffixMatch = puid.includes(':') ? row.username.match(/^(.*?) \(#\d{4}\)$/) : null;
            if (chMatch?.[1]) {
              discordGuildName = chMatch[1].trim();
            } else if (suffixMatch?.[1]) {
              discordGuildName = suffixMatch[1].trim();
            }
          }

          if ((!discordChannelName || discordChannelType === undefined) && discordChannelId) {
            const botToken = (config.DISCORD_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN || '').trim();
            if (botToken) {
              try {
                const chRes = await fetch(
                  `https://discord.com/api/v10/channels/${encodeURIComponent(discordChannelId)}`,
                  {
                    headers: { Authorization: `Bot ${botToken}` },
                    signal: AbortSignal.timeout(2500),
                  }
                );
                if (chRes.ok) {
                  const chData = (await chRes.json()) as { name?: string; type?: number };
                  if (typeof chData?.name === 'string' && chData.name.trim()) {
                    discordChannelName = chData.name.trim();
                  }
                  if (typeof chData?.type === 'number') {
                    discordChannelType = chData.type;
                  }
                }
                if (!discordGuildName && discordGuildId) {
                  const gRes = await fetch(
                    `https://discord.com/api/v10/guilds/${encodeURIComponent(discordGuildId)}`,
                    {
                      headers: { Authorization: `Bot ${botToken}` },
                      signal: AbortSignal.timeout(2500),
                    }
                  );
                  if (gRes.ok) {
                    const gData = (await gRes.json()) as { name?: string };
                    if (typeof gData?.name === 'string' && gData.name.trim()) {
                      discordGuildName = gData.name.trim();
                    }
                  }
                }
                if (discordChannelName || discordChannelType !== undefined) {
                  const formatted = discordChannelName
                    ? formatDiscordConnectionLabels({
                        guildName: discordGuildName,
                        channelName: discordChannelName,
                        channelId: discordChannelId,
                      })
                    : null;
                  if (formatted) {
                    hydratedUsername = formatted.username;
                    hydratedDisplayName = formatted.displayName;
                  }
                  const nextMeta: Record<string, unknown> = {
                    ...rowMeta,
                    ...(discordChannelName ? { channel_name: discordChannelName } : {}),
                    ...(discordChannelType !== undefined ? { channel_type: discordChannelType } : {}),
                    ...(discordGuildName ? { guild_name: discordGuildName } : {}),
                    ...(discordGuildId ? { guild_id: discordGuildId } : {}),
                    ...(discordChannelId ? { channel_id: discordChannelId } : {}),
                  };
                  await supabaseAdmin
                    .from('platform_connections')
                    .update({
                      ...(formatted
                        ? { username: formatted.username, display_name: formatted.displayName }
                        : {}),
                      metadata: nextMeta,
                      updated_at: new Date().toISOString(),
                    })
                    .eq('id', row.id as string)
                    .eq('workspace_id', auth.workspaceId);
                }
              } catch {
                // Non-fatal: bot may not be in this server yet
              }
            }
          }
        }
        const discordChannelUrl =
          normalizedPlatform === 'discord' && discordGuildId && discordChannelId
            ? `https://discord.com/channels/${discordGuildId}/${discordChannelId}`
            : undefined;

        const accountEntry: ConnectedAccountEntry = {
          id: row.id as string,
          platform: row.platform,
          platformUserId: (row.platform_user_id as string | null) || undefined,
          username: hydratedUsername,
          displayName: hydratedDisplayName,
          avatarUrl: (row.avatar_url as string | null) || undefined,
          status,
          connectedAt: row.created_at,
          expiresAt: row.expires_at || undefined,
          streamConfigured,
          needsReconnect: needsReconnect || undefined,
          authMethod: typeof rowMeta.auth_method === 'string' ? rowMeta.auth_method : undefined,
          accountType: typeof rowMeta.account_type === 'string' ? rowMeta.account_type : undefined,
          pageId: typeof rowMeta.page_id === 'string' ? rowMeta.page_id : undefined,
          pageName: typeof rowMeta.page_name === 'string' ? rowMeta.page_name : undefined,
          guildId: discordGuildId,
          guildName: discordGuildName,
          channelId: discordChannelId,
          channelName: discordChannelName,
          channelType: discordChannelType,
          channelUrl: discordChannelUrl,
          scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : undefined,
        };

        if (needsRefresh) {
          refreshPromises.push(
            tryRefreshToken(row).then((refreshed) => ({
              platform: row.platform,
              refreshed,
              entry: accountEntry,
            }))
          );
        }

        if (status !== 'not_connected') {
          const list = accountsByPlatform[row.platform] ?? [];
          list.push(accountEntry);
          accountsByPlatform[row.platform] = list;
          allAccounts.push(accountEntry);
        }

        const current = result[row.platform];
        const currentPriority = current ? (statusPriority[current.status] ?? 0) : 0;
        const incomingPriority = statusPriority[status] ?? 0;

        if (!current || incomingPriority >= currentPriority) {
          result[row.platform] = {
            platform: row.platform,
            status,
            username: row.username || current?.username || undefined,
            displayName: (row.display_name as string | null) || current?.displayName || undefined,
            connectedAt: row.created_at || current?.connectedAt,
            expiresAt: row.expires_at || current?.expiresAt || undefined,
            streamConfigured: streamConfigured ?? current?.streamConfigured,
            accounts: accountsByPlatform[row.platform] || [],
          };
        } else {
          result[row.platform] = {
            ...current,
            accounts: accountsByPlatform[row.platform] || [],
          };
        }
      }

      let refreshTimedOut = false;
      // Await refreshes (bounded) — Workers drop un-awaited work after the response is sent.
      if (refreshPromises.length > 0) {
        const settled = await Promise.race([
          Promise.allSettled(refreshPromises),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
        ]);
        if (!settled) {
          refreshTimedOut = true;
        } else {
          for (const r of settled) {
            if (r.status === 'fulfilled' && !r.value.refreshed) {
              logger.warn('Token refresh failed for platform', { platform: r.value.platform, traceId });
              if (r.value.entry) r.value.entry.status = 'expired';
              const accts = accountsByPlatform[r.value.platform] || [];
              if (result[r.value.platform]) {
                result[r.value.platform].status = accts.some((a) => a.status === 'connected') ? 'connected' : 'expired';
              }
            }
          }
        }
        debug.push(`refresh_awaited:${refreshPromises.length}${settled ? '' : ':timeout'}`);
      }

      const configuredPlatforms = getConfiguredPlatforms();
      const totalFound = allAccounts.length;
      const responseData = {
        connections: result,
        accounts: allAccounts,
        totalFound,
        dependencyCounts,
        configuredPlatforms,
      };
      if (!refreshTimedOut) {
        await setCachedConnectionsPayload(auth.workspaceId, responseData, 30);
      }
      logger.info('Platform connections fetched', { traceId, workspaceId: auth.workspaceId, totalFound, debug });
      return NextResponse.json({
        ...responseData,
        userId: auth.userId,
      });
    }

    const configuredPlatforms = getConfiguredPlatforms();
    const totalFound = allAccounts.length;
    const emptyResponseData = {
      connections: result,
      accounts: allAccounts,
      totalFound,
      dependencyCounts,
      configuredPlatforms,
    };
    await setCachedConnectionsPayload(auth.workspaceId, emptyResponseData, 30);
    logger.info('Platform connections fetched', { traceId, workspaceId: auth.workspaceId, totalFound, debug });
    return NextResponse.json({
      ...emptyResponseData,
      userId: auth.userId,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    debug.push(`error:${err.message}`);
    logger.error('Failed to fetch platform connections', { traceId, error: err, debug });
    return NextResponse.json({ error: 'Failed to fetch connections' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const traceId = crypto.randomUUID();
  const connectionId = request.nextUrl.searchParams.get('connectionId');

  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const roleCheck = await requireWorkspaceRole(auth.userId, auth.workspaceId, [
      'owner',
      'admin',
      'editor',
    ]);
    if (!roleCheck.allowed) {
      return NextResponse.json(
        { error: 'Forbidden: Only owners, admins, or editors can disconnect channels.' },
        { status: 403 }
      );
    }

    if (!connectionId) {
      return NextResponse.json({ error: 'connectionId is required' }, { status: 400 });
    }

    const { SupabasePlatformRepository } = await import('@/lib/repositories/supabase/SupabasePlatformRepository');
    const { invalidateOverviewCache } = await import('@/lib/cache/overviewCache');
    const platformRepository = new SupabasePlatformRepository();

    const conn = await platformRepository.findById(connectionId);
    if (!conn || conn.workspaceId !== auth.workspaceId) {
      return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
    }

    if (conn.platform === 'reddit') {
      const { revokeAndCleanupRedditConnection } = await import('@/lib/services/reddit/cleanup');
      await revokeAndCleanupRedditConnection({
        connectionId: conn.id,
        workspaceId: auth.workspaceId,
      });
    } else {
      await platformRepository.disconnect(conn.id);
    }
    invalidateOverviewCache(auth.workspaceId);
    await invalidateConnectionsCache(auth.workspaceId);

    logger.info('Platform account disconnected', {
      traceId,
      workspaceId: auth.workspaceId,
      platform: conn.platform,
      connectionId: conn.id,
    });

    return NextResponse.json({ success: true, connectionId: conn.id, platform: conn.platform });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Failed to disconnect platform account', { traceId, connectionId, error: err });
    return NextResponse.json({ error: 'Failed to disconnect account' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const traceId = crypto.randomUUID();
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const roleCheck = await requireWorkspaceRole(auth.userId, auth.workspaceId, [
      'owner',
      'admin',
      'editor',
    ]);
    if (!roleCheck.allowed) {
      return NextResponse.json(
        { error: 'Forbidden: Only owners, admins, or editors can rename channels.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const { connectionId, channelName, serverName } = body as {
      connectionId?: string;
      channelName?: string;
      serverName?: string;
    };

    const cleanConnectionId = typeof connectionId === 'string' ? connectionId.trim() : '';
    const cleanChannelName =
      typeof channelName === 'string' ? channelName.trim().replace(/^#+/, '').trim() : '';
    const cleanServerName = typeof serverName === 'string' ? serverName.trim() : '';

    if (!cleanConnectionId) {
      return NextResponse.json({ error: 'connectionId is required' }, { status: 400 });
    }
    if (!cleanChannelName) {
      return NextResponse.json({ error: 'Channel name is required' }, { status: 400 });
    }
    if (cleanChannelName.length > 60) {
      return NextResponse.json({ error: 'Channel name must be 60 characters or fewer' }, { status: 400 });
    }
    if (cleanServerName.length > 80) {
      return NextResponse.json({ error: 'Server name must be 80 characters or fewer' }, { status: 400 });
    }

    const { data: row, error: fetchErr } = await supabaseAdmin
      .from('platform_connections')
      .select('*')
      .eq('id', cleanConnectionId)
      .eq('workspace_id', auth.workspaceId)
      .maybeSingle();

    if (fetchErr || !row) {
      return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
    }
    if (row.platform !== 'discord') {
      return NextResponse.json(
        { error: 'Channel renaming is only supported for Discord connections' },
        { status: 400 }
      );
    }

    const existingMeta = (row.metadata as Record<string, unknown> | null) || {};
    let guildId = typeof existingMeta.guild_id === 'string' ? existingMeta.guild_id : undefined;
    let channelId = typeof existingMeta.channel_id === 'string' ? existingMeta.channel_id : undefined;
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
    if ((!guildId || !channelId) && row.access_token_encrypted) {
      try {
        const dec = await decryptToken(row.access_token_encrypted as string);
        const parsed = JSON.parse(dec) as { guildId?: string; channelId?: string };
        if (parsed.guildId) guildId = guildId || parsed.guildId;
        if (parsed.channelId) channelId = channelId || parsed.channelId;
      } catch {
        // Non-fatal
      }
    }

    const resolvedGuildName =
      cleanServerName || (typeof existingMeta.guild_name === 'string' ? existingMeta.guild_name.trim() : '');
    const { username, displayName } = formatDiscordConnectionLabels({
      guildName: resolvedGuildName,
      channelName: cleanChannelName,
      channelId,
    });

    const nextMeta: Record<string, unknown> = {
      ...existingMeta,
      channel_name: cleanChannelName,
      ...(resolvedGuildName ? { guild_name: resolvedGuildName } : {}),
      ...(guildId ? { guild_id: guildId } : {}),
      ...(channelId ? { channel_id: channelId } : {}),
    };

    const updatePayload: Record<string, unknown> = {
      username,
      display_name: displayName,
      metadata: nextMeta,
      updated_at: new Date().toISOString(),
    };

    let result = await supabaseAdmin
      .from('platform_connections')
      .update(updatePayload)
      .eq('id', cleanConnectionId)
      .eq('workspace_id', auth.workspaceId)
      .select('id, username, display_name')
      .single();

    if (
      result.error &&
      (result.error.code === '42703' ||
        result.error.code === 'PGRST204' ||
        result.error.message?.includes('column'))
    ) {
      for (const col of ['metadata', 'display_name'] as const) {
        if (result.error && col in updatePayload) {
          delete updatePayload[col];
          result = await supabaseAdmin
            .from('platform_connections')
            .update(updatePayload)
            .eq('id', cleanConnectionId)
            .eq('workspace_id', auth.workspaceId)
            .select('id, username, display_name')
            .single();
        }
      }
    }

    if (result.error) {
      logger.error('Failed to rename Discord channel connection', {
        traceId,
        connectionId: cleanConnectionId,
        error: result.error,
      });
      return NextResponse.json({ error: 'Failed to save Discord channel label' }, { status: 500 });
    }

    const { invalidateOverviewCache } = await import('@/lib/cache/overviewCache');
    invalidateOverviewCache(auth.workspaceId);
    await invalidateConnectionsCache(auth.workspaceId);

    const channelUrl =
      guildId && channelId ? `https://discord.com/channels/${guildId}/${channelId}` : undefined;

    return NextResponse.json({
      success: true,
      connectionId: cleanConnectionId,
      username,
      displayName,
      channelName: cleanChannelName,
      guildName: resolvedGuildName || undefined,
      channelUrl,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('PATCH /api/platform/connections error', { traceId, error: err });
    return NextResponse.json({ error: 'Failed to update channel label' }, { status: 500 });
  }
}
