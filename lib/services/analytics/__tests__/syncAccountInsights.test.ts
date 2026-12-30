import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockFrom,
  mockDecryptToken,
  mockGetPlatformAdapter,
  mockRefreshPlatformToken,
} = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockGetPlatformAdapter: vi.fn(),
  mockRefreshPlatformToken: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { from: (...args: unknown[]) => mockFrom(...args) },
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/platforms', () => ({
  getPlatformAdapter: (...args: unknown[]) => mockGetPlatformAdapter(...args),
}));

vi.mock('@/lib/services/PublishService', () => ({
  publishService: {
    refreshPlatformToken: (...args: unknown[]) => mockRefreshPlatformToken(...args),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { syncWorkspaceAccountInsights } from '../syncAccountInsights';
import { TokenExpiredError } from '@/lib/utils/retry';

function makeDbMock(options: {
  connections: any[];
  snapshots?: any[];
  upsertError?: { message: string } | null;
}) {
  const snapshots = options.snapshots || [];
  mockFrom.mockImplementation((table: string) => {
    if (table === 'platform_connections') {
      return {
        select: () => ({
          eq: () => ({
            eq: async () => ({ data: options.connections, error: null }),
          }),
        }),
      };
    }
    if (table === 'account_metrics_snapshots') {
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: async () => ({ data: snapshots, error: null }),
            }),
            eq: () => ({
              lt: () => ({
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          }),
        }),
        upsert: async () => ({ error: options.upsertError ?? null }),
      };
    }
    return {
      select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }),
      upsert: async () => ({ error: null }),
    };
  });
}

describe('syncWorkspaceAccountInsights', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDecryptToken.mockResolvedValue('tok_valid');
  });

  it('filters unsupported platforms before slicing maxAccounts so supported accounts actually sync', async () => {
    const igInsights = vi.fn().mockResolvedValue({
      platform: 'instagram',
      followersCount: 420,
      followersGained: 5,
      followersLost: 1,
      netFollowers: 4,
      reach: 1200,
      views: 1500,
      profileViews: 80,
      accountsEngaged: 60,
      websiteClicks: 10,
      totalInteractions: 90,
      gainLossSource: 'native_api',
    });
    const ytInsights = vi.fn().mockResolvedValue({
      platform: 'youtube',
      followersCount: 1500,
      followersGained: 0,
      followersLost: 0,
      netFollowers: 0,
      reach: 5000,
      views: 5000,
      profileViews: 0,
      accountsEngaged: 0,
      websiteClicks: 0,
      totalInteractions: 0,
      gainLossSource: 'snapshot_delta',
    });

    mockGetPlatformAdapter.mockImplementation((platform: string) => {
      if (platform === 'instagram') return { getAccountInsights: igInsights };
      if (platform === 'youtube') return { getAccountInsights: ytInsights };
      return { publish: vi.fn() }; // unsupported (no getAccountInsights)
    });

    makeDbMock({
      connections: [
        { id: 'c-d1', platform: 'discord', platform_user_id: 'd1', access_token_encrypted: 'e' },
        { id: 'c-tg', platform: 'telegram', platform_user_id: 't1', access_token_encrypted: 'e' },
        { id: 'c-ms', platform: 'mastodon', platform_user_id: 'm1', access_token_encrypted: 'e' },
        { id: 'c-bs', platform: 'bluesky', platform_user_id: 'b1', access_token_encrypted: 'e' },
        { id: 'c-ig', platform: 'instagram', platform_user_id: 'ig1', username: 'creator', access_token_encrypted: 'e' },
        { id: 'c-yt', platform: 'youtube', platform_user_id: 'yt1', username: 'channel', access_token_encrypted: 'e' },
      ],
    });

    const summary = await syncWorkspaceAccountInsights('ws-1', { maxAccounts: 2, forceRefresh: true });
    expect(summary.accountsSynced).toBe(2);
    expect(summary.accountsSkipped).toBe(4);
    expect(igInsights).toHaveBeenCalledTimes(1);
    expect(ytInsights).toHaveBeenCalledTimes(1);
  });

  it('prioritizes never-synced accounts ahead of stale ones and skips fresh snapshots without consuming slots', async () => {
    const calledIds: string[] = [];
    mockGetPlatformAdapter.mockImplementation(() => ({
      getAccountInsights: vi.fn(async (_tok: string, id: string) => {
        calledIds.push(id);
        return {
          platform: 'instagram',
          followersCount: 100,
          followersGained: 0,
          followersLost: 0,
          netFollowers: 0,
          reach: 0,
          views: 0,
          profileViews: 0,
          accountsEngaged: 0,
          websiteClicks: 0,
          totalInteractions: 0,
          gainLossSource: 'snapshot_delta',
        };
      }),
    }));

    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    makeDbMock({
      connections: [
        { id: 'c-fresh', platform: 'instagram', platform_user_id: 'fresh', access_token_encrypted: 'e' },
        { id: 'c-stale', platform: 'instagram', platform_user_id: 'stale', access_token_encrypted: 'e' },
        { id: 'c-never', platform: 'instagram', platform_user_id: 'never', access_token_encrypted: 'e' },
      ],
      snapshots: [
        { platform_connection_id: 'c-fresh', snapshot_date: nowIso.slice(0, 10), followers_count: 10, synced_at: nowIso },
        { platform_connection_id: 'c-stale', snapshot_date: staleIso.slice(0, 10), followers_count: 20, synced_at: staleIso },
      ],
    });

    const summary = await syncWorkspaceAccountInsights('ws-1', { maxAccounts: 2, forceRefresh: false });
    expect(summary.accountsSynced).toBe(2);
    expect(summary.accountsSkipped).toBe(1);
    expect(calledIds).toEqual(['never', 'stale']);
  });

  it('refreshes expired token and retries getAccountInsights once cleanly', async () => {
    const getAccountInsights = vi
      .fn()
      .mockRejectedValueOnce(new TokenExpiredError('expired', 'youtube'))
      .mockResolvedValueOnce({
        platform: 'youtube',
        followersCount: 900,
        followersGained: 0,
        followersLost: 0,
        netFollowers: 0,
        reach: 1000,
        views: 1000,
        profileViews: 0,
        accountsEngaged: 0,
        websiteClicks: 0,
        totalInteractions: 0,
        gainLossSource: 'snapshot_delta',
      });

    mockGetPlatformAdapter.mockReturnValue({ getAccountInsights });
    mockRefreshPlatformToken.mockResolvedValueOnce({ ok: true, value: 'enc_new_tok' });
    mockDecryptToken.mockResolvedValueOnce('tok_old').mockResolvedValueOnce('tok_new');

    makeDbMock({
      connections: [
        { id: 'c-yt', platform: 'youtube', platform_user_id: 'yt1', access_token_encrypted: 'enc_old' },
      ],
    });

    const summary = await syncWorkspaceAccountInsights('ws-1', { maxAccounts: 1, forceRefresh: true });
    expect(mockRefreshPlatformToken).toHaveBeenCalledWith('c-yt');
    expect(getAccountInsights).toHaveBeenCalledTimes(2);
    expect(getAccountInsights.mock.calls[1][0]).toBe('tok_new');
    expect(summary.accountsSynced).toBe(1);
    expect(summary.accountsFailed).toBe(0);
  });

  it('records account as failed (not synced) when snapshot upsert fails', async () => {
    mockGetPlatformAdapter.mockReturnValue({
      getAccountInsights: vi.fn().mockResolvedValue({
        platform: 'instagram',
        followersCount: 120,
        followersGained: 0,
        followersLost: 0,
        netFollowers: 0,
        reach: 0,
        views: 0,
        profileViews: 0,
        accountsEngaged: 0,
        websiteClicks: 0,
        totalInteractions: 0,
        gainLossSource: 'snapshot_delta',
      }),
    });

    makeDbMock({
      connections: [
        { id: 'c-ig', platform: 'instagram', platform_user_id: 'ig1', access_token_encrypted: 'e' },
      ],
      upsertError: { message: 'relation "account_metrics_snapshots" does not exist' },
    });

    const summary = await syncWorkspaceAccountInsights('ws-1', { maxAccounts: 1, forceRefresh: true });
    expect(summary.accountsSynced).toBe(0);
    expect(summary.accountsFailed).toBe(1);
    expect(summary.platformStatuses[0].status).toBe('failed');
  });

  it('computes previous-day delta from initial snapshots without extra per-account queries and supports excludeConnectionIds batching', async () => {
    const yesterdayStr = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const upsertedPayloads: any[] = [];
    let snapshotSelectCalls = 0;

    mockFrom.mockImplementation((table: string) => {
      if (table === 'platform_connections') {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({
                data: [
                  { id: 'c-1', platform: 'instagram', platform_user_id: 'ig1', access_token_encrypted: 'e' },
                  { id: 'c-2', platform: 'instagram', platform_user_id: 'ig2', access_token_encrypted: 'e' },
                  { id: 'c-3', platform: 'instagram', platform_user_id: 'ig3', access_token_encrypted: 'e' },
                ],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === 'account_metrics_snapshots') {
        return {
          select: () => {
            snapshotSelectCalls++;
            return {
              eq: () => ({
                order: () => ({
                  limit: async () => ({
                    data: [
                      { platform_connection_id: 'c-1', snapshot_date: yesterdayStr, followers_count: 90, synced_at: `${yesterdayStr}T10:00:00Z` },
                    ],
                    error: null,
                  }),
                }),
              }),
            };
          },
          upsert: async (rows: any[]) => {
            upsertedPayloads.push(...rows);
            return { error: null };
          },
        };
      }
      return {
        select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }),
        upsert: async () => ({ error: null }),
      };
    });

    mockGetPlatformAdapter.mockReturnValue({
      getAccountInsights: vi.fn().mockResolvedValue({
        platform: 'instagram',
        followersCount: 105,
        followersGained: 0,
        followersLost: 0,
        netFollowers: 0,
        reach: 10,
        views: 20,
        profileViews: 5,
        accountsEngaged: 3,
        websiteClicks: 1,
        totalInteractions: 4,
        gainLossSource: 'snapshot_delta',
      }),
    });

    const batch1 = await syncWorkspaceAccountInsights('ws-1', { maxAccounts: 1, forceRefresh: true });
    expect(snapshotSelectCalls).toBe(1);
    expect(batch1.accountsSynced).toBe(1);
    expect(batch1.remainingEligible).toBe(2);
    expect(batch1.processedConnectionIds).toEqual(['c-2']);

    const batch2 = await syncWorkspaceAccountInsights('ws-1', {
      maxAccounts: 1,
      forceRefresh: false,
      excludeConnectionIds: batch1.processedConnectionIds,
    });
    expect(batch2.accountsSynced).toBe(1);
    expect(batch2.remainingEligible).toBe(1);
    expect(batch2.processedConnectionIds).toEqual(['c-3']);

    const batch3 = await syncWorkspaceAccountInsights('ws-1', {
      maxAccounts: 1,
      forceRefresh: false,
      excludeConnectionIds: [...(batch1.processedConnectionIds || []), ...(batch2.processedConnectionIds || [])],
    });
    expect(batch3.accountsSynced).toBe(1);
    expect(batch3.remainingEligible).toBe(0);
    expect(batch3.processedConnectionIds).toEqual(['c-1']);

    const c1Row = upsertedPayloads.find((r) => r.platform_connection_id === 'c-1');
    expect(c1Row.followers_gained).toBe(15);
    expect(c1Row.net_followers).toBe(15);
    expect(snapshotSelectCalls).toBe(3); // strictly 1 select per batch, 0 per-account prevRows queries
  });

  it('stops batch cleanly when encountering Too many subrequests and preserves already-synced accounts', async () => {
    const getAccountInsights = vi
      .fn()
      .mockResolvedValueOnce({
        platform: 'instagram',
        followersCount: 100,
        followersGained: 1,
        followersLost: 0,
        netFollowers: 1,
        reach: 10,
        views: 10,
        profileViews: 2,
        accountsEngaged: 1,
        websiteClicks: 0,
        totalInteractions: 1,
        gainLossSource: 'native_api',
      })
      .mockRejectedValueOnce(new Error('Too many subrequests by single Worker invocation.'));

    mockGetPlatformAdapter.mockReturnValue({ getAccountInsights });
    makeDbMock({
      connections: [
        { id: 'c-1', platform: 'instagram', platform_user_id: 'ig1', access_token_encrypted: 'e' },
        { id: 'c-2', platform: 'instagram', platform_user_id: 'ig2', access_token_encrypted: 'e' },
        { id: 'c-3', platform: 'instagram', platform_user_id: 'ig3', access_token_encrypted: 'e' },
      ],
    });

    const summary = await syncWorkspaceAccountInsights('ws-1', { maxAccounts: 3, forceRefresh: true });
    expect(summary.accountsSynced).toBe(1);
    expect(summary.accountsFailed).toBe(0);
    expect(summary.processedConnectionIds).toEqual(['c-1']);
    expect(summary.remainingEligible).toBe(2);
    expect(getAccountInsights).toHaveBeenCalledTimes(2);
  });
});
