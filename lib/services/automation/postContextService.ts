import { Redis } from '@upstash/redis';
import { config } from '@/lib/config/schema';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import { decryptToken } from '@/lib/crypto/encryption';
import { API_VERSIONS } from '@/lib/platforms/apiVersions';
import {
  normalizePostContext,
  validatePostContextForAutomation,
  type PostAutomationContextRecord,
} from '@/lib/services/automation/postContextShared';

export {
  MAX_POST_CONTEXT_LENGTH,
  POST_CONTEXT_DESCRIPTION,
  POST_CONTEXT_LABEL,
  POST_CONTEXT_PLACEHOLDER,
  POST_CONTEXT_REQUIRED_ERROR,
  normalizePostContext,
  validatePostContextForAutomation,
  type PostAutomationContextRecord,
} from '@/lib/services/automation/postContextShared';

const CACHE_PREFIX = 'ig_post_ctx:v1:';
const MEMORY_TTL_MS = 15_000;
const REDIS_TTL_SECONDS = 60;
const REDIS_TIMEOUT_MS = 250;

let redisClient: Redis | null = null;
const memoryCache = new Map<string, { value: PostAutomationContextRecord | null; expiresAt: number }>();

function getRedis(): Redis | null {
  if (!config.UPSTASH_REDIS_REST_URL || !config.UPSTASH_REDIS_REST_TOKEN) return null;
  if (!redisClient) {
    try {
      redisClient = new Redis({
        url: config.UPSTASH_REDIS_REST_URL,
        token: config.UPSTASH_REDIS_REST_TOKEN,
      });
    } catch {
      return null;
    }
  }
  return redisClient;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('Redis timeout')), ms)),
  ]);
}

function cacheKey(workspaceId: string, mediaId: string): string {
  return `${CACHE_PREFIX}${workspaceId}:${mediaId}`;
}

export function clearPostContextCache(): void {
  memoryCache.clear();
}

export async function invalidatePostContextCache(
  workspaceId: string,
  mediaId: string
): Promise<void> {
  if (!workspaceId || !mediaId) return;
  const key = cacheKey(workspaceId, mediaId);
  memoryCache.delete(key);
  const r = getRedis();
  if (!r) return;
  try {
    await withTimeout(r.del(key), REDIS_TIMEOUT_MS);
  } catch {
    // Non-fatal
  }
}

export type PostContextLookupResult =
  | { ok: true; postContext: string; record: PostAutomationContextRecord }
  | {
      ok: false;
      reason: 'missing_media_id' | 'not_found' | 'automation_disabled' | 'empty_context' | 'db_error';
      record?: PostAutomationContextRecord;
      errorMessage?: string;
    };

/**
 * Retrieves the post-specific context strictly bound to (workspaceId, mediaId).
 * Never falls back to another post, latest post, or global account context.
 */
export async function getPostAutomationContext(params: {
  workspaceId: string;
  mediaId?: string | null;
  bypassCache?: boolean;
}): Promise<PostContextLookupResult> {
  const workspaceId = (params.workspaceId || '').trim();
  const cleanMediaId = (params.mediaId || '').trim();
  if (!workspaceId || !cleanMediaId) {
    return { ok: false, reason: 'missing_media_id' };
  }

  const key = cacheKey(workspaceId, cleanMediaId);
  const bypassCache = Boolean(params.bypassCache);

  const classifyRecord = (record: PostAutomationContextRecord | null): PostContextLookupResult => {
    if (!record) return { ok: false, reason: 'not_found' };
    if (record.automation_enabled !== true) {
      return { ok: false, reason: 'automation_disabled', record };
    }
    const trimmed = normalizePostContext(record.post_context);
    if (!trimmed) {
      return { ok: false, reason: 'empty_context', record };
    }
    return { ok: true, postContext: trimmed, record };
  };

  if (!bypassCache) {
    const mem = memoryCache.get(key);
    if (mem && mem.expiresAt > Date.now()) {
      return classifyRecord(mem.value);
    }

    const r = getRedis();
    if (r) {
      try {
        const raw = await withTimeout(r.get(key), REDIS_TIMEOUT_MS);
        if (raw !== null && raw !== undefined) {
          const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as
            | PostAutomationContextRecord
            | { __empty: true };
          const rec = parsed && '__empty' in parsed ? null : (parsed as PostAutomationContextRecord);
          memoryCache.set(key, { value: rec, expiresAt: Date.now() + MEMORY_TTL_MS });
          return classifyRecord(rec);
        }
      } catch {
        // Fall through to DB lookup
      }
    }
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('instagram_post_automation_contexts')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('platform_media_id', cleanMediaId)
      .maybeSingle();

    if (error) {
      logger.warn('Failed to fetch instagram_post_automation_contexts', {
        workspaceId,
        mediaId: cleanMediaId,
        error: error.message,
      });
      return { ok: false, reason: 'db_error', errorMessage: error.message };
    }

    const record = (data as PostAutomationContextRecord | null) ?? null;
    memoryCache.set(key, { value: record, expiresAt: Date.now() + MEMORY_TTL_MS });

    const r = getRedis();
    if (r) {
      try {
        await withTimeout(
          r.set(key, JSON.stringify(record ?? { __empty: true }), { ex: REDIS_TTL_SECONDS }),
          REDIS_TIMEOUT_MS
        );
      } catch {
        // Non-fatal
      }
    }

    return classifyRecord(record);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logger.warn('Exception fetching instagram_post_automation_contexts', {
      workspaceId,
      mediaId: cleanMediaId,
      error: errorMessage,
    });
    return { ok: false, reason: 'db_error', errorMessage };
  }
}

export async function listWorkspacePostContexts(
  workspaceId: string
): Promise<PostAutomationContextRecord[]> {
  if (!workspaceId) return [];
  const { data, error } = await supabaseAdmin
    .from('instagram_post_automation_contexts')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('updated_at', { ascending: false });

  if (error) {
    logger.warn('Failed to list instagram_post_automation_contexts', {
      workspaceId,
      error: error.message,
    });
    throw new Error(error.message);
  }

  return (data as PostAutomationContextRecord[]) || [];
}

/**
 * Verifies that the supplied Instagram media ID belongs to the workspace's connected
 * Instagram account or was published by this workspace through Unool.
 */
export async function verifyInstagramMediaOwnership(params: {
  workspaceId: string;
  mediaId: string;
}): Promise<{ owned: true; socialAccountId: string | null } | { owned: false; reason: string }> {
  const workspaceId = params.workspaceId.trim();
  const mediaId = params.mediaId.trim();
  if (!workspaceId || !mediaId) {
    return { owned: false, reason: 'Missing workspace or media ID' };
  }

  // 1. Existing context record owned by this workspace
  try {
    const { data: existingCtx } = await supabaseAdmin
      .from('instagram_post_automation_contexts')
      .select('id, social_account_id')
      .eq('workspace_id', workspaceId)
      .eq('platform_media_id', mediaId)
      .maybeSingle();

    if (existingCtx?.id) {
      return { owned: true, socialAccountId: existingCtx.social_account_id ?? null };
    }
  } catch {
    // Continue checking other ownership sources
  }

  // 2. Check platform_posts published from Unool strictly within this workspace
  try {
    const { data: publishedRow } = await supabaseAdmin
      .from('platform_posts')
      .select(`
        id,
        platform_post_id,
        post_variants!inner (
          platform,
          posts!inner (
            workspace_id
          )
        )
      `)
      .eq('platform_post_id', mediaId)
      .eq('post_variants.platform', 'instagram')
      .eq('post_variants.posts.workspace_id', workspaceId)
      .limit(1)
      .maybeSingle();

    if (publishedRow?.id) {
      const { data: conn } = await supabaseAdmin
        .from('platform_connections')
        .select('id')
        .eq('workspace_id', workspaceId)
        .eq('platform', 'instagram')
        .eq('status', 'connected')
        .limit(1)
        .maybeSingle();
      return { owned: true, socialAccountId: conn?.id ?? null };
    }
  } catch {
    // Continue to Graph API check
  }

  // 3. Verify directly against the workspace's connected Instagram account via Graph API
  try {
    const { data: connections } = await supabaseAdmin
      .from('platform_connections')
      .select('id, platform_user_id, username, access_token_encrypted')
      .eq('workspace_id', workspaceId)
      .eq('platform', 'instagram')
      .eq('status', 'connected');

    const connList = Array.isArray(connections) ? connections : [];
    for (const conn of connList) {
      if (!conn.access_token_encrypted) continue;
      try {
        const accessToken = await decryptToken(conn.access_token_encrypted);
        const mediaRes = await fetch(
          `https://graph.instagram.com/${API_VERSIONS.instagram}/${encodeURIComponent(mediaId)}?fields=id,username&access_token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(4000) }
        );
        if (mediaRes.ok) {
          const mediaData = await mediaRes.json();
          const ownerUsername = typeof mediaData?.username === 'string' ? mediaData.username.toLowerCase() : '';
          const connUsername = typeof conn.username === 'string' ? conn.username.toLowerCase() : '';
          if (mediaData?.id === mediaId && (!ownerUsername || !connUsername || ownerUsername === connUsername)) {
            return { owned: true, socialAccountId: conn.id };
          }
        }
      } catch {
        // Try next connection if present
      }
    }
  } catch {
    // Fall through to denied
  }

  return {
    owned: false,
    reason: 'Instagram media ID could not be verified as belonging to this workspace.',
  };
}

export async function upsertPostAutomationContext(params: {
  workspaceId: string;
  userId: string;
  socialAccountId?: string | null;
  platformMediaId: string;
  postContext: string;
  automationEnabled: boolean;
}): Promise<PostAutomationContextRecord> {
  const validation = validatePostContextForAutomation(
    params.postContext,
    params.automationEnabled
  );
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const cleanMediaId = params.platformMediaId.trim();
  const nowIso = new Date().toISOString();

  const { data, error } = await supabaseAdmin
    .from('instagram_post_automation_contexts')
    .upsert(
      {
        workspace_id: params.workspaceId,
        user_id: params.userId,
        social_account_id: params.socialAccountId ?? null,
        platform: 'instagram',
        platform_media_id: cleanMediaId,
        post_context: validation.trimmedContext,
        automation_enabled: Boolean(params.automationEnabled),
        updated_at: nowIso,
      },
      { onConflict: 'workspace_id,platform_media_id' }
    )
    .select()
    .single();

  if (error || !data) {
    logger.error('Failed to upsert instagram_post_automation_contexts', {
      workspaceId: params.workspaceId,
      mediaId: cleanMediaId,
      error: error?.message,
    });
    throw new Error(error?.message || 'Failed to save post context');
  }

  await invalidatePostContextCache(params.workspaceId, cleanMediaId);
  return data as PostAutomationContextRecord;
}
