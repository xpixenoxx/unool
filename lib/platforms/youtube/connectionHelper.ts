import { decryptToken } from '@/lib/crypto/encryption';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { refreshPlatformConnectionToken } from '@/lib/services/automation/tokenRefresh';
import { TokenExpiredError } from '@/lib/utils/retry';

export const YOUTUBE_FORCE_SSL_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
export const YOUTUBE_FULL_SCOPE = 'https://www.googleapis.com/auth/youtube';

export class YouTubeConnectionNotFoundError extends Error {
  constructor(message = 'No connected YouTube account found for this workspace.') {
    super(message);
    this.name = 'YouTubeConnectionNotFoundError';
  }
}

export class YouTubeTokenDecryptError extends Error {
  constructor(message = 'Failed to decrypt YouTube access token. Please reconnect your channel.') {
    super(message);
    this.name = 'YouTubeTokenDecryptError';
  }
}

export class YouTubeScopeMissingError extends Error {
  constructor(
    message = 'Reconnect your YouTube account in Channels to grant permission for playlists and comments (youtube.force-ssl).'
  ) {
    super(message);
    this.name = 'YouTubeScopeMissingError';
  }
}

/**
 * Checks whether a stored connection's OAuth scopes include write access for
 * playlists (`playlistItems.insert`) and comments (`commentThreads.insert`).
 */
export function hasYouTubeForceSslScope(scopes: unknown): boolean {
  const list = Array.isArray(scopes)
    ? scopes.map((s) => String(s).trim().toLowerCase())
    : typeof scopes === 'string'
      ? scopes.split(/[\s,]+/).map((s) => s.trim().toLowerCase())
      : [];
  if (list.length === 0) return false;
  return list.includes(YOUTUBE_FORCE_SSL_SCOPE.toLowerCase()) || list.includes(YOUTUBE_FULL_SCOPE.toLowerCase());
}

/**
 * Resolves a workspace's connected YouTube account, decrypts its access token,
 * invokes `fn`, and transparently refreshes + retries once on `TokenExpiredError`.
 */
export async function withYouTubeConnection<T>(
  params: { workspaceId: string; connectionId?: string | null },
  fn: (accessToken: string, connection: Record<string, any>) => Promise<T>
): Promise<T> {
  let query = supabaseAdmin
    .from('platform_connections')
    .select('*')
    .eq('workspace_id', params.workspaceId)
    .eq('platform', 'youtube')
    .eq('status', 'connected');

  if (params.connectionId?.trim()) {
    query = query.eq('id', params.connectionId.trim());
  }

  const { data: connection, error } = await query
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !connection) {
    throw new YouTubeConnectionNotFoundError();
  }

  const encryptedToken = connection.access_token_encrypted || connection.access_token;
  if (!encryptedToken) {
    throw new YouTubeTokenDecryptError();
  }

  let accessToken: string;
  try {
    accessToken = await decryptToken(encryptedToken);
  } catch {
    throw new YouTubeTokenDecryptError();
  }

  try {
    return await fn(accessToken, connection);
  } catch (err) {
    if (!(err instanceof TokenExpiredError)) {
      throw err;
    }

    const refreshOutcome = await refreshPlatformConnectionToken(connection);
    if (!refreshOutcome.ok || !refreshOutcome.accessTokenEncrypted) {
      throw new TokenExpiredError(
        refreshOutcome.error || 'YouTube session expired. Please reconnect your channel.',
        'youtube'
      );
    }

    let freshToken: string;
    try {
      freshToken = await decryptToken(refreshOutcome.accessTokenEncrypted);
    } catch {
      throw new YouTubeTokenDecryptError();
    }

    return fn(freshToken, connection);
  }
}
