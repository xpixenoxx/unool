import { decryptToken } from '@/lib/crypto/encryption';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { refreshPlatformConnectionToken } from '@/lib/services/automation/tokenRefresh';
import { TokenExpiredError } from '@/lib/utils/retry';

export class PinterestConnectionNotFoundError extends Error {
  constructor(message = 'No connected Pinterest account found for this workspace.') {
    super(message);
    this.name = 'PinterestConnectionNotFoundError';
  }
}

export class PinterestTokenDecryptError extends Error {
  constructor(message = 'Failed to decrypt Pinterest access token. Please reconnect your account.') {
    super(message);
    this.name = 'PinterestTokenDecryptError';
  }
}

/**
 * Resolves a workspace's connected Pinterest account, decrypts its access token,
 * invokes `fn`, and transparently refreshes + retries once on `TokenExpiredError`.
 */
export async function withPinterestConnection<T>(
  params: { workspaceId: string; connectionId?: string | null },
  fn: (accessToken: string, connection: Record<string, any>) => Promise<T>
): Promise<T> {
  let query = supabaseAdmin
    .from('platform_connections')
    .select('*')
    .eq('workspace_id', params.workspaceId)
    .eq('platform', 'pinterest')
    .eq('status', 'connected');

  if (params.connectionId?.trim()) {
    query = query.eq('id', params.connectionId.trim());
  }

  const { data: connection, error } = await query
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !connection) {
    throw new PinterestConnectionNotFoundError();
  }

  const encryptedToken = connection.access_token_encrypted || connection.access_token;
  if (!encryptedToken) {
    throw new PinterestTokenDecryptError();
  }

  let accessToken: string;
  try {
    accessToken = await decryptToken(encryptedToken);
  } catch {
    throw new PinterestTokenDecryptError();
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
        refreshOutcome.error || 'Pinterest session expired. Please reconnect your account.',
        'pinterest'
      );
    }

    let freshToken: string;
    try {
      freshToken = await decryptToken(refreshOutcome.accessTokenEncrypted);
    } catch {
      throw new PinterestTokenDecryptError();
    }

    return fn(freshToken, connection);
  }
}
