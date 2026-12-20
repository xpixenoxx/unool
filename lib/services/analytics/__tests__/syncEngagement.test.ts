import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSupabaseFrom = vi.fn();
const mockDecryptToken = vi.fn();
const mockGetPlatformAdapter = vi.fn();

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
  },
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/platforms', () => ({
  getPlatformAdapter: (...args: unknown[]) => mockGetPlatformAdapter(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

interface MockRow {
  id: string;
  post_variant_id: string;
  platform_connection_id: string | null;
  platform_post_id: string;
  platform_url: string | null;
  engagement: Record<string, unknown>;
  last_synced_at?: string | null;
  created_at: string;
  post_variant: {
    post_id: string;
    platform: string;
    platform_connection_id: string | null;
    post: { workspace_id: string; status: string };
  };
}

function setupSupabaseMock(
  connections: Array<{ id: string; platform: string; access_token_encrypted: string; status: string }>,
  platformPosts: MockRow[],
  onUpdate?: (ppId: string, fields: Record<string, unknown>) => void
) {
  mockSupabaseFrom.mockImplementation((table: string) => {
    if (table === 'platform_connections') {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        then: (resolve: (val: unknown) => unknown) =>
          Promise.resolve({ data: connections, error: null }).then(resolve),
      };
    }
    if (table === 'platform_posts') {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        not: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue({ data: platformPosts, error: null }),
        update: vi.fn((fields: Record<string, unknown>) => ({
          eq: vi.fn(async (_col: string, id: string) => {
            onUpdate?.(id, fields);
            return { error: null };
          }),
        })),
      };
    }
    if (table === 'post_engagement_snapshots') {
      return {
        insert: vi.fn().mockResolvedValue({ error: null }),
      };
    }
    return {};
  });
}

describe('syncWorkspaceEngagement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDecryptToken.mockImplementation(async (enc: string) => `dec:${enc}`);
  });

  it('prioritizes today’s stale Threads post over 12 older unsynced Threads posts', async () => {
    const now = Date.now();
    const fourHoursAgo = new Date(now - 4 * 60 * 60 * 1000).toISOString();
    const oldPosts: MockRow[] = Array.from({ length: 12 }, (_, i) => ({
      id: `old-th-${i}`,
      post_variant_id: `var-old-${i}`,
      platform_connection_id: 'conn-th-active',
      platform_post_id: `1800000000${i}`,
      platform_url: null,
      engagement: {},
      last_synced_at: null,
      created_at: new Date(now - (20 + i) * 24 * 60 * 60 * 1000).toISOString(),
      post_variant: {
        post_id: `post-old-${i}`,
        platform: 'threads',
        platform_connection_id: 'conn-th-active',
        post: { workspace_id: 'ws-1', status: 'published' },
      },
    }));

    const freshPost: MockRow = {
      id: 'today-th',
      post_variant_id: 'var-today',
      platform_connection_id: 'conn-th-active',
      platform_post_id: '18206964739377565',
      platform_url: 'https://www.threads.com/@dino_saur2926/post/DhHnoTkjaaU',
      engagement: { views: 0, syncedAt: fourHoursAgo },
      last_synced_at: fourHoursAgo,
      created_at: fourHoursAgo,
      post_variant: {
        post_id: 'post-today',
        platform: 'threads',
        platform_connection_id: 'conn-th-active',
        post: { workspace_id: 'ws-1', status: 'published' },
      },
    };

    const syncedIds: string[] = [];
    const updatedFields = new Map<string, Record<string, unknown>>();

    setupSupabaseMock(
      [{ id: 'conn-th-active', platform: 'threads', access_token_encrypted: 'tok-th', status: 'connected' }],
      [freshPost, ...oldPosts],
      (id, fields) => updatedFields.set(id, fields)
    );

    mockGetPlatformAdapter.mockReturnValue({
      getEngagement: vi.fn(async (_token: string, postId: string) => {
        syncedIds.push(postId);
        return postId === '18206964739377565'
          ? { views: 42, replies: 3, comments: 3, reposts: 1, quotes: 0, shares: 1, likes: 0, hasRealData: true }
          : { views: 5, replies: 0, comments: 0, shares: 0, likes: 0, hasRealData: true };
      }),
    });

    const { syncWorkspaceEngagement } = await import('../syncEngagement');
    const res = await syncWorkspaceEngagement('ws-1', { maxPosts: 5, forceRefresh: false });

    expect(res.syncedCount).toBe(5);
    expect(syncedIds[0]).toBe('18206964739377565');
    expect((updatedFields.get('today-th')?.engagement as Record<string, unknown>)?.views).toBe(42);
  });

  it('isolates revoked accounts and skips publish-only channels without consuming maxPosts', async () => {
    const now = Date.now();
    const posts: MockRow[] = [
      {
        id: 'pp-revoked-th',
        post_variant_id: 'v-revoked',
        platform_connection_id: 'conn-th-revoked',
        platform_post_id: '18999999999',
        platform_url: null,
        engagement: {},
        created_at: new Date(now - 60_000).toISOString(),
        post_variant: {
          post_id: 'p-revoked',
          platform: 'threads',
          platform_connection_id: 'conn-th-revoked',
          post: { workspace_id: 'ws-2', status: 'published' },
        },
      },
      {
        id: 'pp-telegram',
        post_variant_id: 'v-tg',
        platform_connection_id: 'conn-tg',
        platform_post_id: '42',
        platform_url: null,
        engagement: {},
        created_at: new Date(now - 60_000).toISOString(),
        post_variant: {
          post_id: 'p-tg',
          platform: 'telegram',
          platform_connection_id: 'conn-tg',
          post: { workspace_id: 'ws-2', status: 'published' },
        },
      },
      {
        id: 'pp-slack',
        post_variant_id: 'v-sl',
        platform_connection_id: 'conn-sl',
        platform_post_id: '1700000000.1234',
        platform_url: null,
        engagement: {},
        created_at: new Date(now - 60_000).toISOString(),
        post_variant: {
          post_id: 'p-sl',
          platform: 'slack',
          platform_connection_id: 'conn-sl',
          post: { workspace_id: 'ws-2', status: 'published' },
        },
      },
      {
        id: 'pp-active-th',
        post_variant_id: 'v-active',
        platform_connection_id: 'conn-th-active',
        platform_post_id: '18222222222',
        platform_url: null,
        engagement: {},
        created_at: new Date(now - 120_000).toISOString(),
        post_variant: {
          post_id: 'p-active',
          platform: 'threads',
          platform_connection_id: 'conn-th-active',
          post: { workspace_id: 'ws-2', status: 'published' },
        },
      },
    ];

    setupSupabaseMock(
      [
        { id: 'conn-th-active', platform: 'threads', access_token_encrypted: 'tok-active', status: 'connected' },
        { id: 'conn-tg', platform: 'telegram', access_token_encrypted: 'tok-tg', status: 'connected' },
        { id: 'conn-sl', platform: 'slack', access_token_encrypted: 'tok-sl', status: 'connected' },
      ],
      posts
    );

    const getEngagementMock = vi.fn(async () => ({ views: 19, replies: 1, comments: 1, shares: 0, likes: 0 }));
    mockGetPlatformAdapter.mockReturnValue({ getEngagement: getEngagementMock });

    const { syncWorkspaceEngagement } = await import('../syncEngagement');
    const res = await syncWorkspaceEngagement('ws-2', { maxPosts: 1, forceRefresh: false });

    expect(res.unsupportedCount).toBe(2);
    expect(res.skippedCount).toBe(1);
    expect(res.syncedCount).toBe(1);
    expect(getEngagementMock).toHaveBeenCalledTimes(1);
    expect(getEngagementMock).toHaveBeenCalledWith('dec:tok-active', '18222222222');
  });

  it('bounds external API fetches to concurrency <= 4', async () => {
    const now = Date.now();
    const posts: MockRow[] = Array.from({ length: 10 }, (_, i) => ({
      id: `pp-${i}`,
      post_variant_id: `v-${i}`,
      platform_connection_id: i % 2 === 0 ? 'conn-th' : 'conn-ig',
      platform_post_id: `post-${i}`,
      platform_url: null,
      engagement: {},
      created_at: new Date(now - i * 60_000).toISOString(),
      post_variant: {
        post_id: `p-${i}`,
        platform: i % 2 === 0 ? 'threads' : 'instagram',
        platform_connection_id: i % 2 === 0 ? 'conn-th' : 'conn-ig',
        post: { workspace_id: 'ws-3', status: 'published' },
      },
    }));

    setupSupabaseMock(
      [
        { id: 'conn-th', platform: 'threads', access_token_encrypted: 'tok-th', status: 'connected' },
        { id: 'conn-ig', platform: 'instagram', access_token_encrypted: 'tok-ig', status: 'connected' },
      ],
      posts
    );

    let inFlight = 0;
    let maxInFlight = 0;
    mockGetPlatformAdapter.mockReturnValue({
      getEngagement: vi.fn(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return { views: 10, comments: 1, shares: 0, likes: 1 };
      }),
    });

    const { syncWorkspaceEngagement } = await import('../syncEngagement');
    const res = await syncWorkspaceEngagement('ws-3', { maxPosts: 10, forceRefresh: true });

    expect(res.syncedCount).toBe(10);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it('respects 10-minute failure cooldown on auto sync but retries on forceRefresh', async () => {
    const now = Date.now();
    const twoMinutesAgo = new Date(now - 2 * 60 * 1000).toISOString();
    const posts: MockRow[] = [
      {
        id: 'pp-fail-recent',
        post_variant_id: 'v-fail',
        platform_connection_id: 'conn-th',
        platform_post_id: '18555555555',
        platform_url: null,
        engagement: {
          _syncError: 'API error (500)',
          _lastAttemptAt: twoMinutesAgo,
        },
        created_at: new Date(now - 60 * 60 * 1000).toISOString(),
        post_variant: {
          post_id: 'p-fail',
          platform: 'threads',
          platform_connection_id: 'conn-th',
          post: { workspace_id: 'ws-4', status: 'published' },
        },
      },
    ];

    setupSupabaseMock(
      [{ id: 'conn-th', platform: 'threads', access_token_encrypted: 'tok-th', status: 'connected' }],
      posts
    );

    const getEngagementMock = vi.fn(async () => ({ views: 25, comments: 2, shares: 0, likes: 0 }));
    mockGetPlatformAdapter.mockReturnValue({ getEngagement: getEngagementMock });

    const { syncWorkspaceEngagement } = await import('../syncEngagement');

    const autoRes = await syncWorkspaceEngagement('ws-4', { maxPosts: 5, forceRefresh: false });
    expect(autoRes.skippedCount).toBe(1);
    expect(autoRes.syncedCount).toBe(0);
    expect(getEngagementMock).not.toHaveBeenCalled();

    const forceRes = await syncWorkspaceEngagement('ws-4', { maxPosts: 5, forceRefresh: true });
    expect(forceRes.syncedCount).toBe(1);
    expect(getEngagementMock).toHaveBeenCalledTimes(1);
  });

  it('preserves stored positive views when a fresh sync returns views: 0 alongside engagement', async () => {
    const now = Date.now();
    const updates: Array<{ ppId: string; fields: Record<string, unknown> }> = [];
    const posts: MockRow[] = [
      {
        id: 'pp-fb-views',
        post_variant_id: 'v-fb-1',
        platform_connection_id: 'conn-fb',
        platform_post_id: '1312602685275570_999',
        platform_url: null,
        engagement: {
          likes: 1,
          comments: 2,
          shares: 0,
          views: 11,
          impressions: 11,
          reach: 3,
          hasRealData: true,
        },
        created_at: new Date(now - 60 * 60 * 1000).toISOString(),
        post_variant: {
          post_id: 'p-fb-1',
          platform: 'facebook',
          platform_connection_id: 'conn-fb',
          post: { workspace_id: 'ws-5', status: 'published' },
        },
      },
    ];

    setupSupabaseMock(
      [{ id: 'conn-fb', platform: 'facebook', access_token_encrypted: 'tok-fb', status: 'connected' }],
      posts,
      (ppId, fields) => updates.push({ ppId, fields })
    );

    mockGetPlatformAdapter.mockReturnValue({
      getEngagement: vi.fn(async () => ({
        likes: 2,
        comments: 5,
        shares: 1,
        views: 0,
        impressions: 0,
        reach: 0,
        hasRealData: true,
      })),
    });

    const { syncWorkspaceEngagement } = await import('../syncEngagement');
    const res = await syncWorkspaceEngagement('ws-5', { maxPosts: 5, forceRefresh: true });

    expect(res.syncedCount).toBe(1);
    expect(updates).toHaveLength(1);
    const saved = updates[0].fields.engagement as Record<string, unknown>;
    expect(saved.likes).toBe(2);
    expect(saved.comments).toBe(5);
    expect(saved.views).toBe(11);
    expect(saved.impressions).toBe(11);
    expect(saved.reach).toBe(3);
  });

  it('stops early without writing DB errors when Worker subrequest limit is hit', async () => {
    const now = Date.now();
    const updates: Array<{ ppId: string; fields: Record<string, unknown> }> = [];
    const posts: MockRow[] = Array.from({ length: 6 }, (_, i) => ({
      id: `pp-sub-${i}`,
      post_variant_id: `v-sub-${i}`,
      platform_connection_id: 'conn-fb',
      platform_post_id: `1312602685275570_${i}`,
      platform_url: null,
      engagement: { views: 5, likes: 1, hasRealData: true },
      created_at: new Date(now - i * 1000).toISOString(),
      post_variant: {
        post_id: `p-sub-${i}`,
        platform: 'facebook',
        platform_connection_id: 'conn-fb',
        post: { workspace_id: 'ws-6', status: 'published' },
      },
    }));

    setupSupabaseMock(
      [{ id: 'conn-fb', platform: 'facebook', access_token_encrypted: 'tok-fb', status: 'connected' }],
      posts,
      (ppId, fields) => updates.push({ ppId, fields })
    );

    const getEngagementMock = vi.fn(async () => {
      throw new Error('Too many subrequests by single Worker invocation.');
    });
    mockGetPlatformAdapter.mockReturnValue({ getEngagement: getEngagementMock });

    const { syncWorkspaceEngagement } = await import('../syncEngagement');
    const res = await syncWorkspaceEngagement('ws-6', { maxPosts: 6, forceRefresh: true });

    expect(res.errors.some((e) => e.code === 'subrequest_limit')).toBe(true);
    expect(updates).toHaveLength(0);
    // At most the initial concurrent batch starts; remaining queued items are aborted cleanly.
    expect(getEngagementMock.mock.calls.length).toBeLessThan(6);
  });
});
