import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignalAnalyticsPayload } from '@/lib/analytics/signalEngine';
import { TokenExpiredError } from '@/lib/utils/retry';

const mockState = vi.hoisted(() => ({
  calls: [] as Array<{ op: string; table: string; payload?: unknown; filters: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  decryptToken: vi.fn(),
  encryptToken: vi.fn(),
  revokeToken: vi.fn(),
  deletePost: vi.fn(),
  refreshAccessToken: vi.fn(),
  generateWithFallback: vi.fn(),
}));

function makeQueryBuilder(table: string) {
  const filters: Record<string, unknown> = {};
  let mode: 'select' | 'update' | 'delete' = 'select';
  let payload: unknown;

  const resolveRows = () => {
    const rows = mockState.tables[table] || [];
    return rows.filter((row) =>
      Object.entries(filters).every(([key, val]) => {
        if (Array.isArray(val)) return val.includes(row[key]);
        return row[key] === val;
      })
    );
  };

  const builder: any = {
    select: () => {
      mode = 'select';
      return builder;
    },
    update: (data: unknown) => {
      mode = 'update';
      payload = data;
      return builder;
    },
    delete: () => {
      mode = 'delete';
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filters[col] = vals;
      return builder;
    },
    not: () => builder,
    maybeSingle: async () => {
      mockState.calls.push({ op: mode, table, payload, filters: { ...filters } });
      const matched = resolveRows();
      return { data: matched[0] || null, error: null };
    },
    then: (resolve: (val: unknown) => unknown) => {
      mockState.calls.push({ op: mode, table, payload, filters: { ...filters } });
      return Promise.resolve(resolve({ data: resolveRows(), error: null }));
    },
  };
  return builder;
}

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => makeQueryBuilder(table),
  },
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: mockState.decryptToken,
  encryptToken: mockState.encryptToken,
}));

vi.mock('@/lib/platforms/RedditAdapter', () => ({
  redditAdapter: {
    revokeToken: mockState.revokeToken,
  },
}));

vi.mock('@/lib/platforms', () => ({
  getPlatformAdapter: (platform: string) =>
    platform === 'reddit'
      ? {
          platform: 'reddit',
          deletePost: mockState.deletePost,
          refreshAccessToken: mockState.refreshAccessToken,
          revokeToken: mockState.revokeToken,
        }
      : null,
}));

vi.mock('@/lib/ai/provider', () => ({
  generateWithFallback: mockState.generateWithFallback,
}));

import {
  purgeRedditPostOnUpstreamRemoval,
  revokeAndCleanupRedditConnection,
  revokeRedditConnectionsForAccountDeletion,
} from '../cleanup';
import { deleteRemotePlatformPosts } from '@/lib/services/posts/deleteRemotePlatformPosts';
import {
  answerSignalQuestion,
  buildCompactDigest,
  filterAnalyticsForExternalAi,
  generateExploreInsights,
} from '@/lib/analytics/exploreInsights';

function buildMockAnalytics(posts: SignalAnalyticsPayload['posts']): SignalAnalyticsPayload {
  return {
    meta: { effectiveRange: '30d', timezone: 'UTC' },
    kpis: {
      views: { value: 100, priorValue: 80, deltaPct: 25, eligibleVariants: 1 },
      totalEngagements: { value: 20, priorValue: 10, deltaPct: 100 },
      avgEngagementsPerPost: { value: 10, priorValue: 5, deltaPct: 100 },
      weightedEngagementRate: { value: 5, priorValue: 4, deltaPct: 25 },
      publishedCount: { value: posts.length, priorValue: 1, deltaPct: 100 },
      momentumPct: { value: 12, priorValue: 5, deltaPct: 7 },
    },
    audienceGrowth: {
      totalFollowers: 500,
      followersGained: 15,
      followersLost: 2,
      netFollowers: 13,
      priorNetFollowers: 5,
      hasSnapshotHistory: false,
      thresholdLimitedAccounts: [],
      postFollowerSpikes: posts.map((p) => ({
        postId: p.id,
        snippet: p.content.slice(0, 40),
        netFollowers24h: 3,
      })),
    },
    hookBreakdown: [],
    recurringPatterns: [],
    timing: { bestSlots: [] },
    funnels: { automation: { dmSent: 0 } },
    fullLoopFunnel: { stages: [] },
    posts,
  } as unknown as SignalAnalyticsPayload;
}

describe('Reddit revocation, scoped cleanup, remote delete refresh, and AI boundary', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    mockState.calls = [];
    mockState.tables = {};
    mockState.decryptToken.mockReset().mockImplementation(async (val: string) => `dec:${val}`);
    mockState.encryptToken.mockReset().mockImplementation(async (val: string) => `enc:${val}`);
    mockState.revokeToken.mockReset().mockResolvedValue(undefined);
    mockState.deletePost.mockReset().mockResolvedValue(undefined);
    mockState.refreshAccessToken.mockReset().mockResolvedValue({
      accessToken: 'fresh-access-token',
      refreshToken: 'fresh-refresh-token',
      expiresIn: 3600,
    });
    mockState.generateWithFallback.mockReset().mockResolvedValue({ ok: false, value: null });
    delete process.env.REDDIT_REMOTE_DELETE_ENABLED;
    delete process.env.REDDIT_AI_ANALYSIS_PERMITTED;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('revokes tokens upstream and scrubs PII, engagement, and snapshots on disconnect', async () => {
    mockState.tables.platform_connections = [
      {
        id: 'conn-r1',
        workspace_id: 'ws-1',
        platform: 'reddit',
        access_token_encrypted: 'atk',
        refresh_token_encrypted: 'rtk',
      },
    ];
    mockState.tables.platform_posts = [{ id: 'pp-1', platform_connection_id: 'conn-r1' }];

    const res = await revokeAndCleanupRedditConnection({
      connectionId: 'conn-r1',
      workspaceId: 'ws-1',
    });

    expect(res.revokedRefresh).toBe(true);
    expect(res.revokedAccess).toBe(true);
    expect(res.purgedPlatformPosts).toBe(1);
    expect(res.purgedSnapshots).toBe(true);
    expect(res.scrubbedConnection).toBe(true);

    expect(mockState.revokeToken).toHaveBeenCalledWith('dec:rtk', 'refresh_token');
    expect(mockState.revokeToken).toHaveBeenCalledWith('dec:atk', 'access_token');

    const ppUpdate = mockState.calls.find(
      (c) => c.op === 'update' && c.table === 'platform_posts'
    );
    expect(ppUpdate?.payload).toMatchObject({
      engagement: { _purgedOnDisconnect: true },
      sync_status: 'disconnected',
    });

    const snapDelete = mockState.calls.find(
      (c) => c.op === 'delete' && c.table === 'post_engagement_snapshots'
    );
    expect(snapDelete?.filters).toEqual({
      workspace_id: 'ws-1',
      platform_connection_id: 'conn-r1',
    });

    const connScrub = mockState.calls.find(
      (c) => c.op === 'update' && c.table === 'platform_connections'
    );
    expect(connScrub?.payload).toMatchObject({
      status: 'revoked',
      access_token_encrypted: '',
      refresh_token_encrypted: null,
      platform_user_id: '',
      username: '',
      display_name: null,
      avatar_url: null,
    });
  });

  it('revokes Reddit tokens across owned workspaces during account deletion', async () => {
    mockState.tables.platform_connections = [
      {
        id: 'conn-ws',
        workspace_id: 'ws-owned',
        user_id: 'user-1',
        platform: 'reddit',
        access_token_encrypted: 'atk-1',
        refresh_token_encrypted: 'rtk-1',
      },
    ];

    const outcome = await revokeRedditConnectionsForAccountDeletion({
      userId: 'user-1',
      ownedWorkspaceIds: ['ws-owned'],
    });
    expect(outcome.attemptedConnections).toBe(1);
    expect(outcome.revokedTokens).toBe(2);
    expect(mockState.revokeToken).toHaveBeenCalledTimes(2);
  });

  it('purges cached Reddit post engagement and snapshots when removed upstream', async () => {
    await purgeRedditPostOnUpstreamRemoval({
      platformPostRecordId: 'pp-removed',
      workspaceId: 'ws-1',
      reason: 'deleted_by_author',
    });

    const ppUpdate = mockState.calls.find(
      (c) => c.op === 'update' && c.table === 'platform_posts'
    );
    expect(ppUpdate?.payload).toMatchObject({
      engagement: { _removedUpstream: true, removedReason: 'deleted_by_author' },
      sync_status: 'removed_upstream',
    });

    const snapDelete = mockState.calls.find(
      (c) => c.op === 'delete' && c.table === 'post_engagement_snapshots'
    );
    expect(snapDelete?.filters).toEqual({
      workspace_id: 'ws-1',
      platform_post_id: 'pp-removed',
    });
  });

  it('gates Reddit remote deletion and refreshes token on 401 before retrying deletePost', async () => {
    mockState.tables.platform_posts = [
      {
        id: 'pp-r1',
        post_variant_id: 'var-r1',
        platform_connection_id: 'conn-r1',
        platform_post_id: 'abc123',
      },
    ];
    mockState.tables.platform_connections = [
      {
        id: 'conn-r1',
        workspace_id: 'ws-1',
        platform: 'reddit',
        status: 'connected',
        access_token_encrypted: 'old-atk',
        refresh_token_encrypted: 'old-rtk',
      },
    ];

    // Disabled by default
    const disabledSummary = await deleteRemotePlatformPosts('ws-1', [
      { id: 'var-r1', platform: 'reddit', platform_connection_id: 'conn-r1' },
    ]);
    expect(disabledSummary.unsupported).toHaveLength(1);
    expect(disabledSummary.deleted).toHaveLength(0);

    // Enabled: first call throws 401 TokenExpiredError, triggers refresh, retries cleanly
    process.env.REDDIT_REMOTE_DELETE_ENABLED = 'true';
    mockState.deletePost
      .mockRejectedValueOnce(new TokenExpiredError('expired', 'reddit'))
      .mockResolvedValueOnce(undefined);

    const enabledSummary = await deleteRemotePlatformPosts('ws-1', [
      { id: 'var-r1', platform: 'reddit', platform_connection_id: 'conn-r1' },
    ]);

    expect(mockState.refreshAccessToken).toHaveBeenCalledWith('dec:old-rtk');
    expect(mockState.deletePost).toHaveBeenCalledTimes(2);
    expect(mockState.deletePost).toHaveBeenNthCalledWith(2, 'fresh-access-token', 'abc123');
    expect(enabledSummary.deleted).toHaveLength(1);
    expect(enabledSummary.failed).toHaveLength(0);
  });

  it('excludes Reddit-derived posts from external AI prompts unless expressly permitted', async () => {
    const redditOnly = buildMockAnalytics([
      {
        id: 'reddit-post-1',
        effectiveStatus: 'published',
        source: 'unool',
        originKind: 'native',
        hookLabel: 'Question',
        contentFormat: 'text',
        content: 'SECRET_REDDIT_CONTENT_DO_NOT_SEND_TO_LLM',
        variants: [{ canonicalPlatform: 'reddit', platform: 'reddit' }],
        scopedEngagement: {
          views: null,
          likes: 42,
          comments: 7,
          shares: 0,
          saves: 0,
          totalEngagements: 49,
          engagementRate: 0,
        },
        attribution: null,
      } as any,
    ]);

    const filtered = filterAnalyticsForExternalAi(redditOnly);
    expect(filtered.excludedRedditPosts).toBe(1);
    expect(filtered.analytics.posts).toHaveLength(0);
    expect(filtered.analytics.audienceGrowth?.postFollowerSpikes).toHaveLength(0);

    const digest = buildCompactDigest(redditOnly);
    expect(JSON.stringify(digest)).not.toContain('SECRET_REDDIT_CONTENT_DO_NOT_SEND_TO_LLM');

    const insights = await generateExploreInsights(redditOnly);
    expect(insights.source).toBe('deterministic');
    expect(mockState.generateWithFallback).not.toHaveBeenCalled();

    const qa = await answerSignalQuestion(redditOnly, 'How did my Reddit post perform?');
    expect(qa.source).toBe('deterministic');
    expect(mockState.generateWithFallback).not.toHaveBeenCalled();
  });
});
