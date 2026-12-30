/**
 * Bounded Account Insights & Native Media History Sync Engine
 *
 * Syncs connected account metrics (followers, gained/lost, reach, profile views, demographics)
 * into `account_metrics_snapshots` and imports native posts published outside Unool into
 * `external_media_posts` (NEVER into `posts`, so importing history never consumes plan quotas).
 *
 * Designed strictly for Cloudflare Workers subrequest budgets and concurrent coalescing.
 */

import { decryptToken } from '@/lib/crypto/encryption';
import { getPlatformAdapter } from '@/lib/platforms';
import { canonicalPlatformId } from '@/lib/analytics/platformCapabilities';
import { extractPostTelemetry } from '@/lib/analytics/postTelemetry';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { TokenExpiredError, AuthenticationError } from '@/lib/utils/retry';
import { logger } from '@/lib/logger';

export interface PlatformAccountSyncStatus {
  platform: string;
  accountLabel: string | null;
  status: 'synced' | 'skipped' | 'failed' | 'unsupported' | 'expired';
  followersCount?: number;
  nativeMediaCount?: number;
  note?: string;
}

export interface AccountSyncSummary {
  accountsSynced: number;
  accountsSkipped: number;
  accountsFailed: number;
  nativeMediaSynced: number;
  platformStatuses: PlatformAccountSyncStatus[];
  remainingEligible?: number;
  processedConnectionIds?: string[];
}

export interface SyncAccountOptions {
  forceRefresh?: boolean;
  maxAccounts?: number;
  includeRecentMedia?: boolean;
  lookbackDays?: number;
  staleMs?: number;
  excludeConnectionIds?: string[];
}

const inflightAccountSyncs = new Map<string, Promise<AccountSyncSummary>>();

function isSubrequestLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /too many subrequests/i.test(msg);
}

function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string | null; message?: string | null };
  return (
    e.code === '42P01' ||
    e.code === 'PGRST205' ||
    Boolean(e.message && /does not exist|schema cache/i.test(e.message))
  );
}

function sanitizeErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || 'Sync error');
  return msg
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/access_token=[^&\s]+/gi, 'access_token=[REDACTED]')
    .slice(0, 180);
}

export async function syncWorkspaceAccountInsights(
  workspaceId: string,
  options: SyncAccountOptions = {}
): Promise<AccountSyncSummary> {
  const {
    forceRefresh = false,
    maxAccounts = 4,
    includeRecentMedia = false,
    lookbackDays = 28,
    staleMs = 5 * 60 * 1000,
    excludeConnectionIds,
  } = options;

  const excludeSet = new Set((excludeConnectionIds || []).filter(Boolean));
  const useInflightDedupe = excludeSet.size === 0;
  const inflightKey = `${workspaceId}:${forceRefresh ? 'force' : 'auto'}:${includeRecentMedia ? 'media' : 'acct'}`;
  if (useInflightDedupe) {
    const existing = inflightAccountSyncs.get(inflightKey);
    if (existing) {
      return existing;
    }
  }

  const run = (async (): Promise<AccountSyncSummary> => {
    const summary: AccountSyncSummary = {
      accountsSynced: 0,
      accountsSkipped: 0,
      accountsFailed: 0,
      nativeMediaSynced: 0,
      platformStatuses: [],
      remainingEligible: 0,
      processedConnectionIds: [],
    };

    try {
      const { data: connections, error: connErr } = await supabaseAdmin
        .from('platform_connections')
        .select('id, platform, platform_user_id, username, display_name, access_token_encrypted, status')
        .eq('workspace_id', workspaceId)
        .eq('status', 'connected');

      if (connErr || !connections || connections.length === 0) {
        return summary;
      }

      const todayStr = new Date().toISOString().slice(0, 10);
      const staleCutoffMs = Date.now() - Math.max(0, staleMs);

      // Load latest snapshot per connection (and previous-day snapshot for deltas) in one DB query
      const latestSnapshotByConn = new Map<
        string,
        { snapshot_date: string; followers_count: number; synced_at: string }
      >();
      const prevSnapshotByConn = new Map<
        string,
        { snapshot_date: string; followers_count: number }
      >();

      try {
        const { data: existingSnaps, error: snapErr } = await supabaseAdmin
          .from('account_metrics_snapshots')
          .select('platform_connection_id, snapshot_date, followers_count, synced_at')
          .eq('workspace_id', workspaceId)
          .order('snapshot_date', { ascending: false })
          .limit(200);

        if (snapErr && isMissingTableError(snapErr)) {
          logger.debug('account_metrics_snapshots table not migrated yet; skipping account sync', {
            workspaceId,
          });
          return summary;
        }

        for (const row of (existingSnaps || []) as Array<{
          platform_connection_id: string;
          snapshot_date: string;
          followers_count: number;
          synced_at: string;
        }>) {
          if (!latestSnapshotByConn.has(row.platform_connection_id)) {
            latestSnapshotByConn.set(row.platform_connection_id, row);
          }
          if (row.snapshot_date < todayStr && !prevSnapshotByConn.has(row.platform_connection_id)) {
            prevSnapshotByConn.set(row.platform_connection_id, {
              snapshot_date: row.snapshot_date,
              followers_count: row.followers_count,
            });
          }
        }
      } catch {
        // Table not yet available
        return summary;
      }

      const untilDate = new Date();
      const sinceDate = new Date(untilDate.getTime() - lookbackDays * 24 * 60 * 60 * 1000);

      type ConnectionRow = {
        id: string;
        platform: string;
        platform_user_id: string;
        username?: string | null;
        display_name?: string | null;
        access_token_encrypted: string;
      };

      // Filter unsupported and fresh accounts BEFORE slicing by maxAccounts so edge
      // sync slots are never wasted on platforms without getAccountInsights (Discord,
      // Telegram, LinkedIn, Mastodon, Bluesky) or already-fresh snapshots.
      const needingSync: Array<{
        conn: ConnectionRow;
        platform: string;
        accountLabel: string | null;
        adapter: NonNullable<ReturnType<typeof getPlatformAdapter>>;
        latestSnap?: { snapshot_date: string; followers_count: number; synced_at: string };
      }> = [];

      for (const conn of connections as ConnectionRow[]) {
        const platform = canonicalPlatformId(conn.platform);
        const accountLabel = conn.display_name || conn.username || null;
        const adapter = getPlatformAdapter(platform);

        if (!adapter || typeof adapter.getAccountInsights !== 'function') {
          summary.accountsSkipped++;
          summary.platformStatuses.push({
            platform,
            accountLabel,
            status: 'unsupported',
            note: 'Account-level insights API not available for this channel.',
          });
          continue;
        }

        if (excludeSet.has(conn.id)) {
          summary.accountsSkipped++;
          summary.platformStatuses.push({
            platform,
            accountLabel,
            status: 'skipped',
            followersCount: latestSnapshotByConn.get(conn.id)?.followers_count,
            note: 'Already processed in previous batch.',
          });
          continue;
        }

        const latestSnap = latestSnapshotByConn.get(conn.id);
        if (!forceRefresh && latestSnap?.synced_at) {
          const lastMs = Date.parse(latestSnap.synced_at);
          if (Number.isFinite(lastMs) && lastMs > staleCutoffMs) {
            summary.accountsSkipped++;
            summary.platformStatuses.push({
              platform,
              accountLabel,
              status: 'skipped',
              followersCount: latestSnap.followers_count,
              note: 'Fresh snapshot cached (<5m old).',
            });
            continue;
          }
        }

        needingSync.push({ conn, platform, accountLabel, adapter, latestSnap });
      }

      // Fair round-robin: prioritize never-synced accounts first, then oldest synced_at.
      needingSync.sort((a, b) => {
        const aMs = a.latestSnap?.synced_at ? Date.parse(a.latestSnap.synced_at) : 0;
        const bMs = b.latestSnap?.synced_at ? Date.parse(b.latestSnap.synced_at) : 0;
        return (Number.isFinite(aMs) ? aMs : 0) - (Number.isFinite(bMs) ? bMs : 0);
      });

      const eligible = needingSync.slice(0, Math.max(1, maxAccounts));
      summary.remainingEligible = Math.max(0, needingSync.length - eligible.length);
      summary.processedConnectionIds = [];

      for (let i = 0; i < eligible.length; i++) {
        const { conn, platform, accountLabel, adapter } = eligible[i];
        let accessToken = '';
        try {
          accessToken = await decryptToken(conn.access_token_encrypted);
        } catch {
          summary.accountsFailed++;
          summary.processedConnectionIds.push(conn.id);
          summary.platformStatuses.push({
            platform,
            accountLabel,
            status: 'expired',
            note: 'Could not decrypt connection token — please reconnect.',
          });
          continue;
        }

        try {
          let insights;
          try {
            insights = await adapter.getAccountInsights!(accessToken, conn.platform_user_id, {
              since: sinceDate,
              until: untilDate,
            });
          } catch (firstErr) {
            if (firstErr instanceof TokenExpiredError) {
              const { publishService } = await import('@/lib/services/PublishService');
              const refreshed = await publishService.refreshPlatformToken(conn.id);
              if (refreshed.ok) {
                accessToken = await decryptToken(refreshed.value);
                insights = await adapter.getAccountInsights!(accessToken, conn.platform_user_id, {
                  since: sinceDate,
                  until: untilDate,
                });
              } else {
                throw firstErr;
              }
            } else {
              throw firstErr;
            }
          }

          if (!insights) {
            summary.accountsFailed++;
            summary.processedConnectionIds.push(conn.id);
            summary.platformStatuses.push({
              platform,
              accountLabel,
              status: 'failed',
              note: 'Platform API returned no account insights.',
            });
            continue;
          }

          // Compute snapshot delta fallback whenever Meta/Threads/FB/Pinterest/YT don't provide daily gain/loss
          let followersGained = insights.followersGained;
          let followersLost = insights.followersLost;
          let netFollowers = insights.netFollowers;
          let deltaSource = insights.gainLossSource;

          const prevSnap = prevSnapshotByConn.get(conn.id);

          if (
            (deltaSource === 'snapshot_delta' || (followersGained === 0 && followersLost === 0)) &&
            prevSnap
          ) {
            const delta = insights.followersCount - Number(prevSnap.followers_count || 0);
            followersGained = Math.max(0, delta);
            followersLost = Math.max(0, -delta);
            netFollowers = delta;
            deltaSource = 'snapshot_delta';
          }

          const nowIso = new Date().toISOString();
          const snapshotRows: Array<Record<string, unknown>> = [
            {
              workspace_id: workspaceId,
              platform_connection_id: conn.id,
              platform,
              snapshot_date: todayStr,
              followers_count: insights.followersCount,
              follows_count: insights.followsCount ?? null,
              media_count: insights.mediaCount ?? null,
              followers_gained: followersGained,
              followers_lost: followersLost,
              net_followers: netFollowers,
              reach: insights.reach,
              views: insights.views,
              profile_views: insights.profileViews,
              accounts_engaged: insights.accountsEngaged,
              website_clicks: insights.websiteClicks,
              total_interactions: insights.totalInteractions,
              demographics: insights.demographics || {},
              raw_metrics: {
                ...(insights.rawMetrics || {}),
                gainLossSource: deltaSource,
                thresholdLimited: Boolean(insights.thresholdLimited),
                permissionLimited: Boolean(insights.permissionLimited),
                limitationNote: insights.limitationNote || null,
              },
              synced_at: nowIso,
              updated_at: nowIso,
            },
          ];

          // Backfill historical daily points if Meta returned them (never overwrite today's full snapshot)
          if (Array.isArray(insights.dailySeries) && insights.dailySeries.length > 0) {
            for (const pt of insights.dailySeries.slice(-29)) {
              if (!pt.date || pt.date === todayStr) continue;
              snapshotRows.push({
                workspace_id: workspaceId,
                platform_connection_id: conn.id,
                platform,
                snapshot_date: pt.date,
                followers_count: pt.followersCount ?? insights.followersCount,
                followers_gained: pt.followersGained,
                followers_lost: pt.followersLost,
                net_followers: pt.netFollowers,
                reach: pt.reach,
                views: pt.views,
                profile_views: pt.profileViews,
                accounts_engaged: pt.accountsEngaged,
                website_clicks: pt.websiteClicks,
                total_interactions: pt.totalInteractions,
                demographics: {},
                raw_metrics: { gainLossSource: 'native_daily_series' },
                synced_at: nowIso,
                updated_at: nowIso,
              });
            }
          }

          const { error: upsertErr } = await supabaseAdmin
            .from('account_metrics_snapshots')
            .upsert(snapshotRows, { onConflict: 'platform_connection_id,snapshot_date' });

          if (upsertErr) {
            if (isSubrequestLimitError(upsertErr)) {
              logger.warn('Account insights sync hit subrequest limit during upsert; stopping batch early', {
                workspaceId,
                platform,
                processed: summary.processedConnectionIds.length,
              });
              summary.remainingEligible = Math.max(0, needingSync.length - i);
              break;
            }
            logger.warn('Failed to upsert account metrics snapshot', {
              workspaceId,
              platform,
              error: upsertErr.message,
            });
            summary.accountsFailed++;
            summary.processedConnectionIds.push(conn.id);
            summary.platformStatuses.push({
              platform,
              accountLabel,
              status: 'failed',
              note: sanitizeErrorMessage(upsertErr.message),
            });
            continue;
          }

          let mediaCountSynced = 0;
          if (includeRecentMedia && typeof adapter.getRecentMedia === 'function') {
            try {
              const nativePosts = await adapter.getRecentMedia(accessToken, conn.platform_user_id, 20);
              if (nativePosts.length > 0) {
                const rows = nativePosts.map((mp) => {
                  const telemetry = extractPostTelemetry({
                    content: mp.caption || '',
                    mediaUrls: mp.thumbnailUrl ? [mp.thumbnailUrl] : [],
                    platforms: [platform],
                  });
                  return {
                    workspace_id: workspaceId,
                    platform_connection_id: conn.id,
                    platform,
                    platform_post_id: mp.platformPostId,
                    media_type: mp.mediaType,
                    caption: mp.caption || '',
                    permalink: mp.permalink,
                    thumbnail_url: mp.thumbnailUrl,
                    published_at: mp.publishedAt,
                    hook_type: telemetry.hookType,
                    hook_score: telemetry.hookScore,
                    word_count: telemetry.wordCount,
                    content_format: telemetry.contentFormat,
                    engagement: mp.engagement || {},
                    last_synced_at: nowIso,
                    updated_at: nowIso,
                  };
                });

                const { error: mediaErr } = await supabaseAdmin
                  .from('external_media_posts')
                  .upsert(rows, { onConflict: 'platform_connection_id,platform_post_id' });

                if (!mediaErr) {
                  mediaCountSynced = rows.length;
                  summary.nativeMediaSynced += rows.length;
                } else if (!isMissingTableError(mediaErr)) {
                  logger.warn('Failed to upsert external_media_posts', {
                    workspaceId,
                    platform,
                    error: mediaErr.message,
                  });
                }
              }
            } catch (mediaSyncErr) {
              logger.warn('Native media history sync failed cleanly', {
                workspaceId,
                platform,
                error: sanitizeErrorMessage(mediaSyncErr),
              });
            }
          }

          summary.accountsSynced++;
          summary.processedConnectionIds.push(conn.id);
          summary.platformStatuses.push({
            platform,
            accountLabel,
            status: 'synced',
            followersCount: insights.followersCount,
            nativeMediaCount: mediaCountSynced,
            note: insights.limitationNote,
          });
        } catch (err) {
          if (isSubrequestLimitError(err)) {
            logger.warn('Account insights sync hit subrequest limit; stopping batch early', {
              workspaceId,
              connectionId: conn.id,
              platform,
              processed: summary.processedConnectionIds.length,
            });
            summary.remainingEligible = Math.max(0, needingSync.length - i);
            break;
          }
          const isAuthErr = err instanceof TokenExpiredError || err instanceof AuthenticationError;
          summary.accountsFailed++;
          summary.processedConnectionIds.push(conn.id);
          summary.platformStatuses.push({
            platform,
            accountLabel,
            status: isAuthErr ? 'expired' : 'failed',
            note: isAuthErr ? 'Reconnect account token to resume live metrics.' : sanitizeErrorMessage(err),
          });
          logger.warn('Account insights sync failed for connection', {
            workspaceId,
            connectionId: conn.id,
            platform,
            error: sanitizeErrorMessage(err),
          });
        }
      }
    } catch (outerErr) {
      logger.warn('Account insights workspace sync encountered unexpected error', {
        workspaceId,
        error: sanitizeErrorMessage(outerErr),
      });
    }

    return summary;
  })();

  if (useInflightDedupe) {
    inflightAccountSyncs.set(inflightKey, run);
  }
  try {
    return await run;
  } finally {
    if (useInflightDedupe) {
      inflightAccountSyncs.delete(inflightKey);
    }
  }
}
