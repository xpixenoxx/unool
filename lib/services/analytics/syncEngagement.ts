import { config } from '@/lib/config/schema';
import { decryptToken } from '@/lib/crypto/encryption';
import { getPlatformAdapter } from '@/lib/platforms';
import {
  extractExtendedEngagement,
  extractNormalizedEngagement,
  UniversalEngagement,
} from './normalize';
import { isPublishOnlyPlatform, canonicalPlatformId } from '@/lib/analytics/platformCapabilities';
import { TokenExpiredError, AuthenticationError } from '@/lib/utils/retry';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';

export interface SyncResult {
  syncedCount: number;
  failedCount: number;
  skippedCount: number;
  unsupportedCount: number;
  expiredTokenCount: number;
  rateLimitedCount: number;
  postsEngagement: Record<string, UniversalEngagement>; // keyed by platform_post.id
  errors: Array<{ platform: string; platformPostId: string; code: string; message: string }>;
}

const inflightWorkspaceSyncs = new Map<string, Promise<SyncResult>>();

function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  return (
    e.code === 'PGRST204' ||
    e.code === '42703' ||
    String(e.message || '').includes('sync_status') ||
    String(e.message || '').includes('last_synced_at')
  );
}

function sanitizeSyncError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || 'Sync failed');
  return msg
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/access_token=[^&\s]+/gi, 'access_token=[REDACTED]')
    .slice(0, 220);
}

/**
 * Synchronizes real engagement metrics from social platform APIs directly into platform_posts table.
 * Coalesces concurrent requests per (workspaceId, forceRefresh) to prevent redundant external API bursts.
 */
export async function syncWorkspaceEngagement(
  workspaceId: string,
  options: {
    maxPosts?: number;
    forceRefresh?: boolean;
    postIds?: string[];
    staleMs?: number;
  } = {}
): Promise<SyncResult> {
  const {
    maxPosts = 25,
    forceRefresh = false,
    postIds,
    staleMs = 5 * 60 * 1000,
  } = options;
  const inflightKey = !postIds || postIds.length === 0
    ? `${workspaceId}:${forceRefresh ? 'force' : 'auto'}`
    : null;

  if (inflightKey && inflightWorkspaceSyncs.has(inflightKey)) {
    return inflightWorkspaceSyncs.get(inflightKey)!;
  }

  const runPromise = (async (): Promise<SyncResult> => {
    const result: SyncResult = {
      syncedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      unsupportedCount: 0,
      expiredTokenCount: 0,
      rateLimitedCount: 0,
      postsEngagement: {},
      errors: [],
    };

    try {
      // 1. Fetch all connected platforms for this workspace (multi-account aware)
      const { data: connections, error: connError } = await supabaseAdmin
        .from('platform_connections')
        .select('id, platform, access_token_encrypted, status')
        .eq('workspace_id', workspaceId)
        .eq('status', 'connected');

      if (connError || !connections || connections.length === 0) {
        return result;
      }

      const connectionMap = new Map<string, { id: string; platform: string; token: string }>();
      for (const conn of connections) {
        try {
          const decrypted = await decryptToken(conn.access_token_encrypted);
          connectionMap.set(conn.id, {
            id: conn.id,
            platform: canonicalPlatformId(conn.platform),
            token: decrypted,
          });
        } catch {
          logger.warn('Failed to decrypt connection token for engagement sync', {
            connectionId: conn.id,
            platform: conn.platform,
          });
        }
      }

      if (connectionMap.size === 0) {
        return result;
      }

      // 2. Fetch platform_posts for published posts in this workspace
      const fetchLimit = Math.max(maxPosts * 3, 120);
      let query = supabaseAdmin
        .from('platform_posts')
        .select(`
          id,
          post_variant_id,
          platform_connection_id,
          platform_post_id,
          platform_url,
          engagement,
          last_synced_at,
          created_at,
          post_variant:post_variant_id!inner(
            post_id,
            platform,
            platform_connection_id,
            post:post_id!inner(workspace_id, status)
          )
        `)
        .eq('post_variant.post.workspace_id', workspaceId)
        .not('platform_post_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(fetchLimit);

      if (postIds && postIds.length > 0) {
        query = query.in('post_variant.post_id', postIds);
      }

      const { data: rawPPosts, error: ppError } = await query;
      if (ppError || !rawPPosts || rawPPosts.length === 0) {
        return result;
      }

      const now = Date.now();
      const staleCutoffMs = now - Math.max(0, staleMs);
      const failureCooldownCutoffMs = now - 10 * 60 * 1000;
      const recentUnsyncedWindowMs = now - 72 * 60 * 60 * 1000;

      type EligiblePost = {
        pp: any;
        variantObj: any;
        platform: string;
        connInfo: { id: string; platform: string; token: string };
        adapter: NonNullable<ReturnType<typeof getPlatformAdapter>>;
        createdMs: number;
        lastSyncedMs: number;
      };

      // Pre-filter eligible posts BEFORE partitioning & selecting so revoked accounts,
      // publish-only channels, and fresh/cooldown rows never starve recent posts.
      const eligibleByPlatform = new Map<string, EligiblePost[]>();

      for (const pp of rawPPosts as any[]) {
        const platformPostId = pp.platform_post_id;
        const variantObj = Array.isArray(pp.post_variant) ? pp.post_variant[0] : pp.post_variant;
        const targetConnId = pp.platform_connection_id || variantObj?.platform_connection_id;
        const variantPlatform = canonicalPlatformId(String(variantObj?.platform || ''));

        if (isPublishOnlyPlatform(variantPlatform)) {
          result.unsupportedCount++;
          result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
          continue;
        }

        let connInfo: { id: string; platform: string; token: string } | undefined;
        if (targetConnId) {
          // Strict account isolation: if the owning connection is revoked/disconnected,
          // never borrow a different active account's token on the same platform.
          connInfo = connectionMap.get(targetConnId);
        } else if (variantPlatform) {
          // Legacy row without platform_connection_id: fall back to first active connection matching platform.
          for (const conn of connectionMap.values()) {
            if (conn.platform === variantPlatform) {
              connInfo = conn;
              break;
            }
          }
        }

        const platform = canonicalPlatformId(connInfo?.platform || variantPlatform);
        if (isPublishOnlyPlatform(platform)) {
          result.unsupportedCount++;
          result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
          continue;
        }

        if (!platformPostId || !connInfo) {
          result.skippedCount++;
          result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
          continue;
        }

        const adapter = getPlatformAdapter(platform);
        if (!adapter || typeof adapter.getEngagement !== 'function') {
          result.unsupportedCount++;
          result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
          continue;
        }

        const lastSyncedStr = pp.last_synced_at || pp.engagement?.syncedAt || pp.engagement?._lastSyncedAt;
        const lastSyncedMs = lastSyncedStr ? new Date(lastSyncedStr).getTime() : 0;
        const safeLastSyncedMs = Number.isFinite(lastSyncedMs) ? lastSyncedMs : 0;

        if (!forceRefresh) {
          if (safeLastSyncedMs > staleCutoffMs) {
            result.skippedCount++;
            result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
            continue;
          }
          const lastAttemptStr = pp.engagement?._lastAttemptAt;
          const lastAttemptMs = lastAttemptStr ? new Date(lastAttemptStr).getTime() : 0;
          if (pp.engagement?._syncError && Number.isFinite(lastAttemptMs) && lastAttemptMs > failureCooldownCutoffMs) {
            result.skippedCount++;
            result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
            continue;
          }
        }

        const createdMs = pp.created_at ? new Date(pp.created_at).getTime() : 0;
        const safeCreatedMs = Number.isFinite(createdMs) ? createdMs : 0;

        if (!eligibleByPlatform.has(platform)) {
          eligibleByPlatform.set(platform, []);
        }
        eligibleByPlatform.get(platform)!.push({
          pp,
          variantObj,
          platform,
          connInfo,
          adapter,
          createdMs: safeCreatedMs,
          lastSyncedMs: safeLastSyncedMs,
        });
      }

      // Within each platform: prioritize recent (<72h) unsynced posts first, then newest created_at desc.
      for (const platPosts of eligibleByPlatform.values()) {
        platPosts.sort((a, b) => {
          const aRecentUnsynced = a.createdMs >= recentUnsyncedWindowMs && a.lastSyncedMs === 0;
          const bRecentUnsynced = b.createdMs >= recentUnsyncedWindowMs && b.lastSyncedMs === 0;
          if (aRecentUnsynced && !bRecentUnsynced) return -1;
          if (!aRecentUnsynced && bRecentUnsynced) return 1;
          return b.createdMs - a.createdMs;
        });
      }

      // Round-robin across eligible platforms up to maxPosts (or all matching rows when postIds is set)
      const selectedPosts: EligiblePost[] = [];
      if (postIds && postIds.length > 0) {
        for (const platPosts of eligibleByPlatform.values()) {
          selectedPosts.push(...platPosts);
        }
      } else {
        const buckets = Array.from(eligibleByPlatform.values());
        let round = 0;
        while (selectedPosts.length < maxPosts) {
          let addedThisRound = false;
          for (const bucket of buckets) {
            if (round < bucket.length && selectedPosts.length < maxPosts) {
              selectedPosts.push(bucket[round]);
              addedThisRound = true;
            }
          }
          if (!addedThisRound) break;
          round++;
        }
      }

      const snapshotsToInsert: Array<Record<string, unknown>> = [];

      const updatePlatformPostSafe = async (ppId: string, fields: Record<string, unknown>) => {
        const { error: upErr } = await supabaseAdmin
          .from('platform_posts')
          .update(fields)
          .eq('id', ppId);
        if (upErr && isMissingColumnError(upErr)) {
          const fallbackFields = { ...fields };
          delete fallbackFields.sync_status;
          delete fallbackFields.sync_error;
          delete fallbackFields.last_synced_at;
          await supabaseAdmin.from('platform_posts').update(fallbackFields).eq('id', ppId);
        }
      };

      // 3. Sync selected posts with bounded concurrency (4 workers) to respect Cloudflare Workers' 6-fetch limit
      const CONCURRENCY = 4;
      let nextIdx = 0;
      let subrequestBudgetExhausted = false;

      const processOne = async (entry: EligiblePost) => {
        const { pp, variantObj, platform, connInfo, adapter } = entry;
        const platformPostId = pp.platform_post_id;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;

        try {
          const fetchPromise = adapter.getEngagement!(connInfo.token, platformPostId);
          const timeoutPromise = new Promise<Record<string, unknown>>((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error('Timeout')), 8000);
          });

          const rawEngagement = await Promise.race([fetchPromise, timeoutPromise]);
          const rawObj = rawEngagement && typeof rawEngagement === 'object' ? rawEngagement : {};
          const nowIso = new Date().toISOString();

          // Purge cached Reddit metrics and snapshots immediately when upstream deletion/removal is detected
          if (platform === 'reddit' && rawObj._redditRemoved === true) {
            const { purgeRedditPostOnUpstreamRemoval } = await import('@/lib/services/reddit/cleanup');
            await purgeRedditPostOnUpstreamRemoval({
              platformPostRecordId: pp.id,
              workspaceId,
              reason: typeof rawObj._removedReason === 'string' ? rawObj._removedReason : undefined,
            });
            result.postsEngagement[pp.id] = extractNormalizedEngagement({});
            result.syncedCount++;
            return;
          }

          const prevNormalized = extractNormalizedEngagement(pp.engagement);
          const freshExtInitial = extractExtendedEngagement({ ...rawObj, syncedAt: nowIso });
          const prevExt = extractExtendedEngagement(pp.engagement);

          // Preserve monotonic views/reach when a transient insights hiccup returns 0 views
          const prevReach = Number((pp.engagement as Record<string, unknown> | null)?.reach ?? 0);
          const freshReach = Number(rawObj.reach ?? 0);
          const effectiveRawObj: Record<string, unknown> = { ...rawObj };
          if (freshExtInitial.views === 0 && prevExt.views > 0) {
            effectiveRawObj.views = prevExt.views;
            effectiveRawObj.impressions = prevExt.views;
          }
          if (prevReach > 0 && freshReach === 0) {
            effectiveRawObj.reach = prevReach;
          }

          const freshNormalized = extractNormalizedEngagement({
            ...effectiveRawObj,
            syncedAt: nowIso,
          });
          const freshExt = extractExtendedEngagement({ ...effectiveRawObj, syncedAt: nowIso });

          const hasFreshPositiveSignal =
            Object.keys(rawObj).length > 0 &&
            (freshExtInitial.total > 0 ||
              freshExtInitial.views > 0 ||
              freshExtInitial.clicks > 0 ||
              freshExtInitial.saves > 0 ||
              rawObj.hasRealData === true ||
              Object.keys(rawObj).some(k => !k.startsWith('_') && typeof rawObj[k] === 'number'));

          const normalized = hasFreshPositiveSignal
            ? freshNormalized
            : prevNormalized.hasRealData
            ? prevNormalized
            : freshNormalized;
          const activeExt = hasFreshPositiveSignal
            ? freshExt
            : prevExt.hasRealData
            ? prevExt
            : freshExt;

          const updatedPayload: Record<string, unknown> = {
            ...(pp.engagement || {}),
            ...(hasFreshPositiveSignal ? effectiveRawObj : {}),
            syncedAt: nowIso,
            _lastSyncedAt: nowIso,
            _syncError: null,
            _normalized: normalized,
          };

          const updateFields: Record<string, unknown> = {
            engagement: updatedPayload,
            sync_status: 'synced',
            sync_error: null,
            last_synced_at: nowIso,
          };
          if (connInfo.id && pp.platform_connection_id !== connInfo.id) {
            updateFields.platform_connection_id = connInfo.id;
          }

          await updatePlatformPostSafe(pp.id, updateFields);

          if (
            hasFreshPositiveSignal &&
            (freshExt.total !== prevExt.total ||
              freshExt.views !== prevExt.views ||
              freshExt.clicks !== prevExt.clicks)
          ) {
            snapshotsToInsert.push({
              workspace_id: workspaceId,
              platform_post_id: pp.id,
              post_id: variantObj?.post_id ?? null,
              platform,
              platform_connection_id: connInfo.id,
              captured_at: nowIso,
              likes: activeExt.likes,
              comments: activeExt.comments,
              shares: activeExt.shares,
              saves: activeExt.saves,
              clicks: activeExt.clicks,
              views: activeExt.views > 0 ? activeExt.views : null,
              total_engagements: activeExt.total,
              raw_metrics: rawObj,
            });
          }

          result.syncedCount++;
          result.postsEngagement[pp.id] = normalized;
        } catch (syncErr) {
          const nowIso = new Date().toISOString();
          const safeMsg = sanitizeSyncError(syncErr);

          if (/too many subrequests/i.test(safeMsg)) {
            if (!subrequestBudgetExhausted) {
              logger.warn('Engagement sync stopping early due to Worker subrequest limit', {
                workspaceId,
                platform,
                platformPostId,
              });
            }
            subrequestBudgetExhausted = true;
            result.errors.push({ platform, platformPostId, code: 'subrequest_limit', message: safeMsg });
            result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
            return;
          }

          const isAuthForbidden = syncErr instanceof AuthenticationError;
          const isExpired =
            syncErr instanceof TokenExpiredError ||
            (!isAuthForbidden && /token.*expired|401/i.test(safeMsg)) ||
            (isAuthForbidden && /token.*expired|401/i.test(safeMsg));
          const isRateLimited = /429|rate.?limit/i.test(safeMsg);
          const syncStatus = isExpired ? 'token_expired' : isRateLimited ? 'rate_limited' : 'error';

          if (isExpired) result.expiredTokenCount++;
          else if (isRateLimited) result.rateLimitedCount++;
          result.failedCount++;
          result.errors.push({ platform, platformPostId, code: syncStatus, message: safeMsg });

          const preservedPayload = {
            ...(pp.engagement || {}),
            _syncError: safeMsg,
            _syncErrorCode: syncStatus,
            _lastAttemptAt: nowIso,
          };
          await updatePlatformPostSafe(pp.id, {
            engagement: preservedPayload,
            sync_status: syncStatus,
            sync_error: safeMsg,
          }).catch(() => {});

          result.postsEngagement[pp.id] = extractNormalizedEngagement(pp.engagement);
        } finally {
          if (timeoutId !== undefined) {
            clearTimeout(timeoutId);
          }
        }
      };

      const workerCount = Math.min(CONCURRENCY, selectedPosts.length);
      if (workerCount > 0) {
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (nextIdx < selectedPosts.length && !subrequestBudgetExhausted) {
              const current = selectedPosts[nextIdx++];
              await processOne(current);
            }
          })
        );
      }

      if (snapshotsToInsert.length > 0 && typeof config !== 'undefined') {
        try {
          await supabaseAdmin.from('post_engagement_snapshots').insert(snapshotsToInsert);
        } catch {
          // Table may not yet exist if migration pending
        }
      }

      return result;
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Workspace engagement sync encountered an unexpected error', { error: err });
      return result;
    }
  })();

  if (inflightKey) {
    inflightWorkspaceSyncs.set(inflightKey, runPromise);
    runPromise.finally(() => {
      inflightWorkspaceSyncs.delete(inflightKey);
    });
  }

  return runPromise;
}
