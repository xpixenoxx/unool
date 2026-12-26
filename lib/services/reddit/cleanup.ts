import { decryptToken } from '@/lib/crypto/encryption';
import { logger } from '@/lib/logger';
import { redditAdapter } from '@/lib/platforms/RedditAdapter';
import { supabaseAdmin } from '@/lib/supabase/admin';

function isMissingColumnOrTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  const msg = String(e.message || '');
  return (
    e.code === '42P01' ||
    e.code === 'PGRST205' ||
    e.code === 'PGRST204' ||
    e.code === '42703' ||
    msg.includes('sync_status') ||
    msg.includes('sync_error') ||
    msg.includes('post_engagement_snapshots')
  );
}

async function bestEffortRevokeTokens(
  accessTokenEncrypted?: string | null,
  refreshTokenEncrypted?: string | null,
  context?: { connectionId?: string; workspaceId?: string }
): Promise<{ revokedRefresh: boolean; revokedAccess: boolean }> {
  let revokedRefresh = false;
  let revokedAccess = false;

  if (refreshTokenEncrypted) {
    try {
      const refreshToken = await decryptToken(refreshTokenEncrypted);
      if (refreshToken) {
        await redditAdapter.revokeToken(refreshToken, 'refresh_token');
        revokedRefresh = true;
      }
    } catch (err) {
      logger.warn('Reddit upstream refresh token revocation failed (best-effort)', {
        ...context,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (accessTokenEncrypted) {
    try {
      const accessToken = await decryptToken(accessTokenEncrypted);
      if (accessToken) {
        await redditAdapter.revokeToken(accessToken, 'access_token');
        revokedAccess = true;
      }
    } catch (err) {
      logger.warn('Reddit upstream access token revocation failed (best-effort)', {
        ...context,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { revokedRefresh, revokedAccess };
}

export interface RedditDisconnectCleanupResult {
  revokedRefresh: boolean;
  revokedAccess: boolean;
  purgedPlatformPosts: number;
  purgedSnapshots: boolean;
  scrubbedConnection: boolean;
}

/**
 * Revokes Reddit OAuth tokens upstream via POST /api/v1/revoke_token and performs
 * scoped local cleanup of cached Reddit profile PII, tokens, post engagement, and snapshots.
 */
export async function revokeAndCleanupRedditConnection(params: {
  connectionId: string;
  workspaceId: string;
}): Promise<RedditDisconnectCleanupResult> {
  const { connectionId, workspaceId } = params;
  const nowIso = new Date().toISOString();
  const result: RedditDisconnectCleanupResult = {
    revokedRefresh: false,
    revokedAccess: false,
    purgedPlatformPosts: 0,
    purgedSnapshots: false,
    scrubbedConnection: false,
  };

  // 1. Load connection strictly scoped by id + workspace + platform
  const { data: conn, error: fetchErr } = await supabaseAdmin
    .from('platform_connections')
    .select('id, workspace_id, platform, access_token_encrypted, refresh_token_encrypted')
    .eq('id', connectionId)
    .eq('workspace_id', workspaceId)
    .eq('platform', 'reddit')
    .maybeSingle();

  if (fetchErr || !conn) {
    if (fetchErr) {
      logger.warn('Failed to fetch Reddit connection for disconnect cleanup', {
        connectionId,
        workspaceId,
        error: fetchErr.message,
      });
    }
    return result;
  }

  // 2. Best-effort upstream revocation on Reddit
  const revoked = await bestEffortRevokeTokens(
    conn.access_token_encrypted,
    conn.refresh_token_encrypted,
    { connectionId, workspaceId }
  );
  result.revokedRefresh = revoked.revokedRefresh;
  result.revokedAccess = revoked.revokedAccess;

  // 3. Clear cached engagement on platform_posts tied to this Reddit connection
  const purgedEngagementPayload = {
    _purgedOnDisconnect: true,
    purgedAt: nowIso,
  };

  const { data: ppRows, error: ppFetchErr } = await supabaseAdmin
    .from('platform_posts')
    .select('id')
    .eq('platform_connection_id', connectionId);

  if (!ppFetchErr && Array.isArray(ppRows) && ppRows.length > 0) {
    const ppIds = ppRows.map((r: { id: string }) => r.id).filter(Boolean);
    if (ppIds.length > 0) {
      const { error: ppUpdateErr } = await supabaseAdmin
        .from('platform_posts')
        .update({
          engagement: purgedEngagementPayload,
          sync_status: 'disconnected',
          sync_error: null,
        })
        .in('id', ppIds);

      if (ppUpdateErr && isMissingColumnOrTableError(ppUpdateErr)) {
        await supabaseAdmin
          .from('platform_posts')
          .update({ engagement: purgedEngagementPayload })
          .in('id', ppIds);
      }
      result.purgedPlatformPosts = ppIds.length;
    }
  }

  // 4. Delete engagement snapshots scoped to workspace + connection
  try {
    const { error: snapErr } = await supabaseAdmin
      .from('post_engagement_snapshots')
      .delete()
      .eq('workspace_id', workspaceId)
      .eq('platform_connection_id', connectionId);
    if (!snapErr || isMissingColumnOrTableError(snapErr)) {
      result.purgedSnapshots = !snapErr;
    }
  } catch {
    // Non-fatal if migration not applied
  }

  // 5. Scrub tokens and profile PII from platform_connections row
  const { error: scrubErr } = await supabaseAdmin
    .from('platform_connections')
    .update({
      status: 'revoked',
      access_token_encrypted: '',
      refresh_token_encrypted: null,
      expires_at: null,
      platform_user_id: '',
      username: '',
      display_name: null,
      avatar_url: null,
      metadata: {},
      updated_at: nowIso,
    })
    .eq('id', connectionId)
    .eq('workspace_id', workspaceId);

  if (scrubErr) {
    logger.warn('Failed to scrub Reddit connection row on disconnect', {
      connectionId,
      workspaceId,
      error: scrubErr.message,
    });
  } else {
    result.scrubbedConnection = true;
  }

  return result;
}

/**
 * Best-effort upstream revocation for all Reddit connections belonging to a user
 * or their owned workspaces during full account deletion (GDPR/DPDP erasure).
 */
export async function revokeRedditConnectionsForAccountDeletion(params: {
  userId: string;
  ownedWorkspaceIds: string[];
}): Promise<{ attemptedConnections: number; revokedTokens: number }> {
  const { userId, ownedWorkspaceIds } = params;
  const rowsById = new Map<
    string,
    { id: string; workspace_id?: string | null; access_token_encrypted?: string | null; refresh_token_encrypted?: string | null }
  >();

  if (ownedWorkspaceIds.length > 0) {
    const { data: wsRows } = await supabaseAdmin
      .from('platform_connections')
      .select('id, workspace_id, access_token_encrypted, refresh_token_encrypted')
      .eq('platform', 'reddit')
      .in('workspace_id', ownedWorkspaceIds);

    for (const row of wsRows || []) {
      if (row?.id) rowsById.set(row.id, row);
    }
  }

  const { data: userRows } = await supabaseAdmin
    .from('platform_connections')
    .select('id, workspace_id, access_token_encrypted, refresh_token_encrypted')
    .eq('platform', 'reddit')
    .eq('user_id', userId);

  for (const row of userRows || []) {
    if (row?.id) rowsById.set(row.id, row);
  }

  let revokedTokens = 0;
  for (const row of rowsById.values()) {
    const outcome = await bestEffortRevokeTokens(
      row.access_token_encrypted,
      row.refresh_token_encrypted,
      { connectionId: row.id, workspaceId: row.workspace_id || undefined }
    );
    if (outcome.revokedRefresh) revokedTokens++;
    if (outcome.revokedAccess) revokedTokens++;
  }

  return {
    attemptedConnections: rowsById.size,
    revokedTokens,
  };
}

/**
 * Purges cached Reddit engagement metrics and historical snapshots when a post
 * is detected as deleted or removed upstream on Reddit.
 */
export async function purgeRedditPostOnUpstreamRemoval(params: {
  platformPostRecordId: string;
  workspaceId: string;
  reason?: string;
}): Promise<void> {
  const { platformPostRecordId, workspaceId, reason } = params;
  const nowIso = new Date().toISOString();

  const purgedPayload = {
    _removedUpstream: true,
    removedAt: nowIso,
    removedReason: reason || 'removed_on_reddit',
  };

  const { error: upErr } = await supabaseAdmin
    .from('platform_posts')
    .update({
      engagement: purgedPayload,
      sync_status: 'removed_upstream',
      sync_error: null,
      last_synced_at: nowIso,
    })
    .eq('id', platformPostRecordId);

  if (upErr && isMissingColumnOrTableError(upErr)) {
    await supabaseAdmin
      .from('platform_posts')
      .update({ engagement: purgedPayload })
      .eq('id', platformPostRecordId);
  }

  try {
    await supabaseAdmin
      .from('post_engagement_snapshots')
      .delete()
      .eq('workspace_id', workspaceId)
      .eq('platform_post_id', platformPostRecordId);
  } catch {
    // Non-fatal if migration not applied
  }
}
