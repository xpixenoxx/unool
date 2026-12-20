import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  chunkArray,
  queryInChunks,
  selectPrimaryPlatformPost,
} from '@/lib/supabase/chunkedQuery';

const mockSupabaseFrom = vi.fn();
const mockLoggerError = vi.fn();

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    error: (...args: unknown[]) => mockLoggerError(...args),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/plan-enforcement', () => ({
  getWorkspacePlanInfo: vi.fn().mockResolvedValue({
    planId: 'pro',
    planName: 'Pro',
    limits: { analytics_retention_days: 365 },
    features: { csv_export: true },
  }),
}));

describe('chunkedQuery helpers', () => {
  it('deduplicates items preserving first-seen order and splits into chunks', () => {
    expect(chunkArray([], 3)).toEqual([]);
    expect(chunkArray(['a', 'b', 'a', 'c', 'd', 'b', 'e'], 2)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e'],
    ]);
  });

  it('executes chunks with bounded concurrency and propagates the first error while keeping loaded rows', async () => {
    const ids = ['1', '2', '3', '2', '4', '5', '6', '7'];
    let inFlight = 0;
    let maxInFlight = 0;
    const seenChunks: string[][] = [];

    const result = await queryInChunks(
      ids,
      2,
      async (chunk) => {
        seenChunks.push(chunk);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;

        if (chunk[0] === '3') {
          return { data: null, error: { message: 'Chunk failed', code: '500' } };
        }
        return { data: chunk.map((id) => ({ id })), error: null };
      },
      { concurrency: 2 }
    );

    expect(seenChunks).toEqual([
      ['1', '2'],
      ['3', '4'],
      ['5', '6'],
      ['7'],
    ]);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(result.error).toEqual({ message: 'Chunk failed', code: '500' });
    expect(result.data).toEqual([
      { id: '1' },
      { id: '2' },
      { id: '5' },
      { id: '6' },
      { id: '7' },
    ]);
  });

  it('selectPrimaryPlatformPost prefers the latest valid sync timestamp over stale/empty duplicates', () => {
    expect(selectPrimaryPlatformPost([])).toBeUndefined();

    const single = {
      id: 'pp-single',
      last_synced_at: null,
      created_at: '2026-12-19T04:00:00Z',
      engagement: {},
    };
    expect(selectPrimaryPlatformPost([single])).toBe(single);

    const stale = {
      id: 'pp-stale',
      last_synced_at: '2026-12-19T05:00:00Z',
      created_at: '2026-12-19T04:00:00Z',
      engagement: { views: 2 },
    };
    const emptyNewerCreated = {
      id: 'pp-empty',
      last_synced_at: null,
      created_at: '2026-12-19T10:00:00Z',
      engagement: {},
    };
    const freshest = {
      id: 'pp-fresh',
      last_synced_at: '2026-12-19T09:50:20.504Z',
      created_at: '2026-12-19T04:56:37.711Z',
      engagement: { likes: 1, comments: 5, views: 13 },
    };

    expect(selectPrimaryPlatformPost([emptyNewerCreated, stale, freshest])?.id).toBe('pp-fresh');
  });

  it('selectPrimaryPlatformPost breaks ties by engagement presence and then newest created_at', () => {
    const emptyOlder = {
      id: 'pp-empty-old',
      last_synced_at: null,
      created_at: '2026-12-19T01:00:00Z',
      engagement: {},
    };
    const withEngagement = {
      id: 'pp-eng',
      last_synced_at: null,
      created_at: '2026-12-19T02:00:00Z',
      engagement: { likes: 2 },
    };
    const withEngagementNewer = {
      id: 'pp-eng-new',
      last_synced_at: null,
      created_at: '2026-12-19T03:00:00Z',
      engagement: { likes: 3 },
    };

    expect(selectPrimaryPlatformPost([emptyOlder, withEngagement, withEngagementNewer])?.id).toBe(
      'pp-eng-new'
    );
  });
});

describe('loadWorkspaceSignalAnalytics chunking', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('chunks large post_variants and platform_posts lookups and resolves live Instagram metrics', async () => {
    const workspaceId = '6ee2bad8-0606-4165-a7f8-f4f65086c067';
    const targetPostId = '9ca59247-ef8d-4459-b591-d7300bea57f9';
    const targetVariantId = '2758761b-5f57-4067-8b3e-b2096301e481';
    const targetConnId = '453b4a7f-4eff-453f-9254-b0c8ac3590c4';

    const posts = Array.from({ length: 250 }, (_, i) => {
      const id = i === 0 ? targetPostId : `post-${i}`;
      return {
        id,
        workspace_id: workspaceId,
        content: i === 0 ? 'Hi guys ,This is Dino.' : `Post ${i}`,
        status: 'published',
        published_at: '2026-12-19T04:56:38.385+00:00',
        created_at: '2026-12-19T04:56:00.000+00:00',
        updated_at: new Date(Date.UTC(2026, 11, 19, 10, 0, 0) - i * 1000).toISOString(),
      };
    });

    const variants: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 670; i++) {
      const isTarget = i === 0;
      const postId = isTarget ? targetPostId : posts[(i % 249) + 1].id;
      variants.push({
        id: isTarget ? targetVariantId : `var-${i}`,
        post_id: postId,
        platform: isTarget ? 'instagram' : i % 2 === 0 ? 'threads' : 'linkedin',
        platform_connection_id: isTarget ? targetConnId : `conn-${i % 2}`,
        status: 'published',
        adapted_content: isTarget ? 'Hi guys ,This is Dino.' : `Variant ${i}`,
        created_at: new Date(Date.UTC(2026, 11, 19, 4, 0, 0) + i * 1000).toISOString(),
        published_at: '2026-12-19T04:56:38.385+00:00',
      });
    }

    const platformPosts = [
      {
        id: 'pp-stale',
        post_variant_id: targetVariantId,
        platform_connection_id: targetConnId,
        platform_post_id: '17916722589583908',
        platform_url: null,
        sync_status: 'synced',
        sync_error: null,
        last_synced_at: '2026-12-19T05:52:15.805Z',
        created_at: '2026-12-19T04:56:37.000Z',
        engagement: {
          likes: 0,
          comments: 2,
          views: 4,
          shares: 0,
          saves: 0,
          hasRealData: true,
        },
      },
      {
        id: 'c177ac88-8324-48ee-82b7-7d931cbb8213',
        post_variant_id: targetVariantId,
        platform_connection_id: targetConnId,
        platform_post_id: '17916722589583908',
        platform_url: 'https://www.instagram.com/p/DhHhS8kAstv/',
        sync_status: 'synced',
        sync_error: null,
        last_synced_at: '2026-12-19T09:50:20.504Z',
        created_at: '2026-12-19T04:56:37.711Z',
        engagement: {
          likes: 1,
          comments: 5,
          views: 13,
          reach: 2,
          shares: 0,
          saves: 0,
          saved: 0,
          hasRealData: true,
          syncedAt: '2026-12-19T09:50:20.504Z',
          _lastSyncedAt: '2026-12-19T09:50:20.504Z',
        },
      },
    ];

    const postIdChunkSizes: number[] = [];
    const variantIdChunkSizes: number[] = [];

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'posts') {
        const builder = {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          in: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue({ data: posts, error: null }),
        };
        return builder;
      }
      if (table === 'platform_connections') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockResolvedValue({
            data: [
              {
                id: targetConnId,
                platform: 'instagram',
                platform_user_id: '17841400000000001',
                username: 'dino_saur2926',
                display_name: 'dino_saur2926',
                status: 'connected',
                updated_at: '2026-12-19T04:00:00Z',
              },
            ],
            error: null,
          }),
        };
      }
      if (table === 'post_variants') {
        let filtered = variants;
        const builder = {
          select: vi.fn().mockReturnThis(),
          in: vi.fn((col: string, ids: string[]) => {
            if (col === 'post_id') {
              postIdChunkSizes.push(ids.length);
              if (ids.length > 100) {
                filtered = [];
                return {
                  order: vi.fn().mockResolvedValue({ data: null, error: { message: 'Bad Request' } }),
                };
              }
              const idSet = new Set(ids);
              filtered = variants.filter((v) => idSet.has(String(v.post_id)));
            }
            return builder;
          }),
          order: vi.fn(async () => ({ data: filtered, error: null })),
        };
        return builder;
      }
      if (table === 'platform_posts') {
        return {
          select: vi.fn().mockReturnThis(),
          in: vi.fn(async (col: string, ids: string[]) => {
            if (col === 'post_variant_id') {
              variantIdChunkSizes.push(ids.length);
              if (ids.length > 100) {
                return { data: null, error: { message: 'Bad Request' } };
              }
              const idSet = new Set(ids);
              return {
                data: platformPosts.filter((pp) => idSet.has(pp.post_variant_id)),
                error: null,
              };
            }
            return { data: [], error: null };
          }),
        };
      }

      // Optional analytics tables
      const emptyResult = { data: [], error: null, count: 0 };
      const emptyBuilder: Record<string, unknown> = {
        select: vi.fn().mockImplementation(() => emptyBuilder),
        eq: vi.fn().mockImplementation(() => emptyBuilder),
        in: vi.fn().mockImplementation(() => emptyBuilder),
        gte: vi.fn().mockImplementation(() => emptyBuilder),
        limit: vi.fn().mockImplementation(() => Promise.resolve(emptyResult)),
        then: (resolve: (val: typeof emptyResult) => unknown) => Promise.resolve(emptyResult).then(resolve),
      };
      return emptyBuilder;
    });

    const { loadWorkspaceSignalAnalytics } = await import('@/lib/analytics/signalDataLoader');
    const { analytics } = await loadWorkspaceSignalAnalytics(
      workspaceId,
      { range: 'all', timezone: 'UTC' },
      300
    );

    expect(postIdChunkSizes.length).toBe(5); // 250 / 60 -> 60,60,60,60,10
    expect(postIdChunkSizes.every((size) => size <= 60)).toBe(true);

    expect(variantIdChunkSizes.length).toBe(9); // 670 / 80 -> 8*80 + 30
    expect(variantIdChunkSizes.every((size) => size <= 80)).toBe(true);

    expect(mockLoggerError).not.toHaveBeenCalled();

    const targetPost = analytics.posts.find((p) => p.id === targetPostId);
    expect(targetPost).toBeDefined();
    expect(targetPost?.variants).toHaveLength(1);

    const igVariant = targetPost!.variants[0];
    expect(igVariant.views).toBe(13);
    expect(igVariant.likes).toBe(1);
    expect(igVariant.comments).toBe(5);
    expect(igVariant.engagementRate).toBe(46.15);
    expect(igVariant.lastSyncedAt).toBe('2026-12-19T09:50:20.504Z');
    expect(igVariant.platformUrl).toBe('https://www.instagram.com/p/DhHhS8kAstv/');
  });
});
