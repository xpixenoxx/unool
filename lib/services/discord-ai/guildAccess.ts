import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { logger } from '@/lib/logger';

export interface WorkspaceDiscordConnection {
  id: string;
  platformUserId: string;
  status: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  guildId: string | null;
  channelId: string | null;
  guildName: string | null;
  channelName: string | null;
  channelType: number | null;
}

export async function resolveWorkspaceDiscordConnections(
  workspaceId: string
): Promise<WorkspaceDiscordConnection[]> {
  const { data, error } = await supabaseAdmin
    .from('platform_connections')
    .select('id, platform_user_id, status, username, display_name, avatar_url, metadata, access_token_encrypted')
    .eq('workspace_id', workspaceId)
    .eq('platform', 'discord')
    .neq('status', 'revoked');

  if (error) {
    logger.error('Failed to resolve workspace Discord connections', {
      workspaceId,
      error: error.message,
    });
    return [];
  }

  const out: WorkspaceDiscordConnection[] = [];
  for (const row of data || []) {
    const meta = ((row.metadata as Record<string, unknown> | null) || {}) as Record<string, unknown>;
    let guildId = typeof meta.guild_id === 'string' ? meta.guild_id : null;
    let channelId = typeof meta.channel_id === 'string' ? meta.channel_id : null;
    let guildName = typeof meta.guild_name === 'string' ? meta.guild_name : null;
    const channelName = typeof meta.channel_name === 'string' ? meta.channel_name : null;
    const channelType = typeof meta.channel_type === 'number' ? meta.channel_type : null;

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

    out.push({
      id: String(row.id),
      platformUserId: puid,
      status: String(row.status || 'connected'),
      username: typeof row.username === 'string' ? row.username : null,
      displayName: typeof row.display_name === 'string' ? row.display_name : null,
      avatarUrl: typeof row.avatar_url === 'string' ? row.avatar_url : null,
      guildId,
      channelId,
      guildName,
      channelName,
      channelType,
    });
  }

  return out;
}

export async function verifyGuildBelongsToWorkspace(
  workspaceId: string,
  guildId: string
): Promise<{
  allowed: boolean;
  connections: WorkspaceDiscordConnection[];
  guildName: string | null;
  otherGuildNames: string[];
}> {
  const all = await resolveWorkspaceDiscordConnections(workspaceId);
  const matching = all.filter((c) => c.guildId === guildId);
  const otherGuildNames = Array.from(
    new Set(
      all
        .filter((c) => c.guildId && c.guildId !== guildId && c.guildName?.trim())
        .map((c) => c.guildName!.trim())
    )
  );
  return {
    allowed: matching.length > 0,
    connections: matching,
    guildName: matching.find((c) => c.guildName)?.guildName || null,
    otherGuildNames,
  };
}

export async function resolveChannelConnection(
  workspaceId: string,
  guildId: string,
  channelId: string
): Promise<WorkspaceDiscordConnection | null> {
  const all = await resolveWorkspaceDiscordConnections(workspaceId);
  return (
    all.find((c) => c.guildId === guildId && c.channelId === channelId) || null
  );
}
