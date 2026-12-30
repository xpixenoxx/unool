import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockFrom, mockDecryptToken } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockDecryptToken: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: mockFrom,
  },
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: mockDecryptToken,
}));

vi.mock('@/lib/services/automation/tokenRefresh', () => ({
  refreshPlatformConnectionToken: vi.fn().mockResolvedValue({ ok: false }),
}));

import {
  hasYouTubeAnalyticsScope,
  hasYouTubeMonetaryScope,
  YOUTUBE_ANALYTICS_SCOPE,
  YOUTUBE_ANALYTICS_MONETARY_SCOPE,
} from '../connectionHelper';
import {
  loadWorkspaceYouTubeAnalytics,
  normalizeDemographics,
  parseIsoDurationToSeconds,
  parseYouTubeReportRows,
  resolveYouTubeDateWindow,
  resolveYouTubeWatchTimeMinutes,
} from '../analytics';

function createChainableQuery(result: { data: unknown; error: unknown }) {
  const chain: Record<string, any> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.order = vi.fn().mockReturnValue(chain);
  chain.limit = vi.fn().mockReturnValue(chain);
  chain.maybeSingle = vi.fn().mockResolvedValue(result);
  chain.then = (resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

describe('YouTube Analytics API v2 helpers & loader', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDecryptToken.mockResolvedValue('yt_access_tok');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('scope helpers', () => {
    it('detects yt-analytics.readonly and yt-analytics-monetary.readonly across array and string formats', () => {
      expect(hasYouTubeAnalyticsScope([YOUTUBE_ANALYTICS_SCOPE])).toBe(true);
      expect(hasYouTubeAnalyticsScope(`openid ${YOUTUBE_ANALYTICS_SCOPE}`)).toBe(true);
      expect(hasYouTubeAnalyticsScope(['https://www.googleapis.com/auth/youtube.readonly'])).toBe(false);
      expect(hasYouTubeAnalyticsScope(null)).toBe(false);

      expect(hasYouTubeMonetaryScope([YOUTUBE_ANALYTICS_MONETARY_SCOPE])).toBe(true);
      expect(hasYouTubeMonetaryScope(`${YOUTUBE_ANALYTICS_SCOPE} ${YOUTUBE_ANALYTICS_MONETARY_SCOPE}`)).toBe(true);
      expect(hasYouTubeMonetaryScope([YOUTUBE_ANALYTICS_SCOPE])).toBe(false);
    });
  });

  describe('pure helpers', () => {
    it('parses YouTube Analytics report rows dynamically by columnHeaders', () => {
      const parsed = parseYouTubeReportRows({
        columnHeaders: [{ name: 'day' }, { name: 'likes' }, { name: 'views' }],
        rows: [
          ['2026-12-01', 15, 200],
          ['2026-12-02', 30, 500],
        ],
      });
      expect(parsed).toEqual([
        { day: '2026-12-01', likes: 15, views: 200 },
        { day: '2026-12-02', likes: 30, views: 500 },
      ]);
      expect(parseYouTubeReportRows({ columnHeaders: [], rows: [] })).toEqual([]);
    });

    it('parses ISO 8601 durations into seconds', () => {
      expect(parseIsoDurationToSeconds('PT45S')).toBe(45);
      expect(parseIsoDurationToSeconds('PT3M12S')).toBe(192);
      expect(parseIsoDurationToSeconds('PT1H2M3S')).toBe(3723);
      expect(parseIsoDurationToSeconds('INVALID')).toBeNull();
      expect(parseIsoDurationToSeconds(null)).toBeNull();
    });

    it('resolves date windows consistently in UTC', () => {
      const now = new Date('2026-12-21T12:00:00Z');
      expect(resolveYouTubeDateWindow('7d', now)).toEqual({
        range: '7d',
        startDate: '2026-12-15',
        endDate: '2026-12-21',
      });
      expect(resolveYouTubeDateWindow('all', now, '2021-05-10T00:00:00Z')).toEqual({
        range: 'all',
        startDate: '2021-05-10',
        endDate: '2026-12-21',
      });
      expect(resolveYouTubeDateWindow('all', now, null)).toEqual({
        range: 'all',
        startDate: '2015-01-01',
        endDate: '2026-12-21',
      });
    });

    it('normalizes age/gender and country demographics with share percentages', () => {
      const demo = normalizeDemographics(
        [
          { ageGroup: 'age25-34', gender: 'male', viewerPercentage: 30.2 },
          { ageGroup: 'age25-34', gender: 'female', viewerPercentage: 20.1 },
          { ageGroup: 'age18-24', gender: 'male', viewerPercentage: 49.7 },
        ],
        [
          { country: 'US', views: 750, estimatedMinutesWatched: 1500 },
          { country: 'IN', views: 250, estimatedMinutesWatched: 500 },
        ]
      );

      expect(demo.available).toBe(true);
      expect(demo.ageGroups).toEqual([
        { rawKey: 'age18-24', label: '18–24', percentage: 49.7 },
        { rawKey: 'age25-34', label: '25–34', percentage: 50.3 },
      ]);
      expect(demo.genders).toEqual([
        { rawKey: 'male', label: 'Male', percentage: 79.9 },
        { rawKey: 'female', label: 'Female', percentage: 20.1 },
      ]);
      expect(demo.topCountries).toEqual([
        { countryCode: 'US', views: 750, watchTimeMinutes: 1500, sharePct: 75 },
        { countryCode: 'IN', views: 250, watchTimeMinutes: 500, sharePct: 25 },
      ]);
    });
  });

  describe('loadWorkspaceYouTubeAnalytics', () => {
    it('loads full channel, video, demographics, and revenue metrics when scopes are granted', async () => {
      const connRow = {
        id: 'conn-yt-1',
        display_name: 'Unool Studio',
        username: '@unoolstudio',
        avatar_url: 'https://cdn.example.com/avatar.png',
        platform_user_id: 'UC123',
        scopes: [
          'https://www.googleapis.com/auth/youtube.readonly',
          YOUTUBE_ANALYTICS_SCOPE,
          YOUTUBE_ANALYTICS_MONETARY_SCOPE,
        ],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC123',
                  snippet: {
                    title: 'Unool Studio',
                    customUrl: '@unoolstudio',
                    publishedAt: '2022-01-01T00:00:00Z',
                    thumbnails: { medium: { url: 'https://cdn.example.com/ch.jpg' } },
                  },
                  statistics: {
                    subscriberCount: '12400',
                    hiddenSubscriberCount: false,
                    viewCount: '450000',
                    videoCount: '42',
                  },
                  contentDetails: { relatedPlaylists: { uploads: 'UU123' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/videos')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'vid-1',
                  snippet: {
                    title: 'Full Product Walkthrough',
                    publishedAt: '2026-12-10T00:00:00Z',
                    thumbnails: { medium: { url: 'https://cdn.example.com/v1.jpg' } },
                  },
                  statistics: { viewCount: '5000', likeCount: '320', commentCount: '28' },
                  contentDetails: { duration: 'PT8M15S' },
                },
                {
                  id: 'short-1',
                  snippet: {
                    title: 'Quick Tip Short',
                    publishedAt: '2026-12-15T00:00:00Z',
                    thumbnails: { medium: { url: 'https://cdn.example.com/s1.jpg' } },
                  },
                  statistics: { viewCount: '2000', likeCount: '150', commentCount: '10' },
                  contentDetails: { duration: 'PT45S' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('youtubeanalytics.googleapis.com/v2/reports')) {
          const parsed = new URL(s);
          const dims = parsed.searchParams.get('dimensions');
          const metrics = parsed.searchParams.get('metrics') || '';

          if (dims === 'day' && metrics.includes('estimatedRevenue')) {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'day' },
                  { name: 'estimatedRevenue' },
                  { name: 'estimatedAdRevenue' },
                  { name: 'estimatedRedPartnerRevenue' },
                  { name: 'cpm' },
                  { name: 'playbackBasedCpm' },
                  { name: 'monetizedPlaybacks' },
                ],
                rows: [
                  ['2026-12-18', 12.5, 10.0, 2.5, 6.0, 8.0, 1000],
                  ['2026-12-19', 27.5, 22.0, 5.5, 8.0, 10.0, 3000],
                ],
              }),
              { status: 200 }
            );
          }

          if (dims === 'day') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'day' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'averageViewPercentage' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [
                  ['2026-12-18', 100, 300, 180, 40, 10, 1, 2, 3, 5, 2],
                  ['2026-12-19', 300, 1200, 240, 60, 40, 2, 8, 7, 15, 3],
                ],
              }),
              { status: 200 }
            );
          }

          if (dims === 'video') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'video' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'averageViewPercentage' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [
                  ['vid-1', 300, 1300, 260, 52.5, 35, 2, 7, 6, 14, 3],
                  ['short-1', 100, 200, 35, 77.8, 15, 1, 3, 4, 6, 2],
                ],
              }),
              { status: 200 }
            );
          }

          if (dims === 'ageGroup,gender') {
            return new Response(
              JSON.stringify({
                columnHeaders: [{ name: 'ageGroup' }, { name: 'gender' }, { name: 'viewerPercentage' }],
                rows: [['age25-34', 'female', 55.5]],
              }),
              { status: 200 }
            );
          }

          if (dims === 'country') {
            return new Response(
              JSON.stringify({
                columnHeaders: [{ name: 'country' }, { name: 'views' }, { name: 'estimatedMinutesWatched' }],
                rows: [['US', 400, 1500]],
              }),
              { status: 200 }
            );
          }
        }
        return new Response('{}', { status: 404 });
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', {
        range: '7d',
        now: new Date('2026-12-21T00:00:00Z'),
      });

      expect(payload.connected).toBe(true);
      expect(payload.permissions.hasAnalyticsScope).toBe(true);
      expect(payload.permissions.hasMonetaryScope).toBe(true);
      expect(payload.permissions.needsAnalyticsReconnect).toBe(false);

      // Weighted avg view duration: (180*100 + 240*300) / 400 = 225
      expect(payload.overview).toEqual({
        subscribers: 12400,
        subscribersGained: 20,
        subscribersLost: 5,
        netSubscribers: 15,
        views: 400,
        watchTimeMinutes: 1500,
        averageViewDurationSec: 225,
        averageViewPercentage: 55,
        likes: 50,
        dislikes: 3,
        comments: 10,
        shares: 10,
      });

      expect(payload.videos).toHaveLength(2);
      expect(payload.videos[0].isShort).toBe(false);
      expect(payload.videos[1].isShort).toBe(true);
      expect(payload.videos[1].url).toBe('https://www.youtube.com/shorts/short-1');

      expect(payload.demographics.available).toBe(true);
      expect(payload.demographics.ageGroups[0].label).toBe('25–34');
      expect(payload.demographics.topCountries[0].countryCode).toBe('US');

      expect(payload.revenue.status).toBe('available');
      expect(payload.revenue.estimatedRevenue).toBe(40);
      expect(payload.revenue.estimatedAdRevenue).toBe(32);
      expect(payload.revenue.estimatedRedPartnerRevenue).toBe(8);
      // Weighted CPM: (6*1000 + 8*3000) / 4000 = 7.5
      expect(payload.revenue.cpm).toBe(7.5);
      expect(payload.revenue.playbackBasedCpm).toBe(9.5);
      expect(payload.revenue.monetizedPlaybacks).toBe(4000);
    });

    it('degrades gracefully to Data API v3 when Analytics scope is missing', async () => {
      const connRow = {
        id: 'conn-yt-legacy',
        display_name: 'Legacy Channel',
        username: '@legacy',
        avatar_url: null,
        platform_user_id: 'UC999',
        scopes: ['https://www.googleapis.com/auth/youtube.readonly'],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC999',
                  snippet: { title: 'Legacy Channel', customUrl: '@legacy' },
                  statistics: { subscriberCount: '800', viewCount: '12000', videoCount: '5' },
                  contentDetails: { relatedPlaylists: { uploads: 'UU999' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/playlistItems')) {
          return new Response(
            JSON.stringify({ items: [{ contentDetails: { videoId: 'leg-vid-1' } }] }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/videos')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'leg-vid-1',
                  snippet: { title: 'Older Video', publishedAt: '2026-11-01T00:00:00Z' },
                  statistics: { viewCount: '3200', likeCount: '140', commentCount: '12' },
                  contentDetails: { duration: 'PT4M0S' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected Analytics call when scope missing: ${s}`);
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', { range: '30d' });
      expect(payload.connected).toBe(true);
      expect(payload.permissions.needsAnalyticsReconnect).toBe(true);
      expect(payload.permissions.reconnectUrl).toContain('reconnectConnectionId=conn-yt-legacy');
      expect(payload.overview.subscribers).toBe(800);
      expect(payload.overview.watchTimeMinutes).toBeNull();
      expect(payload.overview.dislikes).toBeNull();
      expect(payload.overview.shares).toBeNull();
      expect(payload.videos).toHaveLength(1);
      expect(payload.videos[0].dataSource).toBe('data_api');
      expect(payload.videos[0].watchTimeMinutes).toBeNull();
      expect(payload.revenue.status).toBe('scope_missing');
    });

    it('keeps core analytics intact and marks revenue as not_monetized on HTTP 403 monetary denial', async () => {
      const connRow = {
        id: 'conn-yt-2',
        display_name: 'Growing Channel',
        username: '@growing',
        avatar_url: null,
        platform_user_id: 'UC777',
        scopes: [YOUTUBE_ANALYTICS_SCOPE, YOUTUBE_ANALYTICS_MONETARY_SCOPE],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC777',
                  snippet: { title: 'Growing Channel', customUrl: '@growing' },
                  statistics: { subscriberCount: '250', viewCount: '4000', videoCount: '8' },
                  contentDetails: { relatedPlaylists: { uploads: 'UU777' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('youtubeanalytics.googleapis.com/v2/reports')) {
          const parsed = new URL(s);
          const metrics = parsed.searchParams.get('metrics') || '';
          const dims = parsed.searchParams.get('dimensions');
          if (metrics.includes('estimatedRevenue')) {
            return new Response(
              JSON.stringify({
                error: {
                  message: 'Channel is not eligible for monetization revenue reports.',
                  errors: [{ reason: 'forbidden' }],
                },
              }),
              { status: 403 }
            );
          }
          if (dims === 'day') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'day' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'averageViewPercentage' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [['2026-12-19', 120, 240, 120, 50, 15, 0, 4, 2, 8, 1]],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ columnHeaders: [], rows: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', { range: '7d' });
      expect(payload.overview.views).toBe(120);
      expect(payload.overview.watchTimeMinutes).toBe(240);
      expect(payload.overview.subscribersGained).toBe(8);
      expect(payload.overview.subscribersLost).toBe(1);
      expect(payload.revenue.status).toBe('not_monetized');
      expect(payload.revenue.estimatedRevenue).toBeNull();
    });

    it('merges brand-new Data API uploads not yet in Analytics video rows and uses live max counts on all range', async () => {
      const connRow = {
        id: 'conn-yt-merge',
        display_name: 'Merge Channel',
        username: '@merge',
        avatar_url: null,
        platform_user_id: 'UC555',
        scopes: [YOUTUBE_ANALYTICS_SCOPE],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC555',
                  snippet: { title: 'Merge Channel', customUrl: '@merge', publishedAt: '2024-01-01T00:00:00Z' },
                  statistics: { subscriberCount: '100', viewCount: '500', videoCount: '2' },
                  contentDetails: { relatedPlaylists: { uploads: 'UU555' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/playlistItems')) {
          return new Response(
            JSON.stringify({
              items: [
                { contentDetails: { videoId: 'vid-analytics' } },
                { contentDetails: { videoId: 'vid-brand-new' } },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/videos')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'vid-analytics',
                  snippet: { title: 'Tracked Video', publishedAt: '2026-12-01T00:00:00Z' },
                  statistics: { viewCount: '220', likeCount: '25', commentCount: '5' },
                  contentDetails: { duration: 'PT2M0S' },
                },
                {
                  id: 'vid-brand-new',
                  snippet: { title: 'Just Uploaded Short', publishedAt: '2026-12-22T00:00:00Z' },
                  statistics: { viewCount: '18', likeCount: '3', commentCount: '1' },
                  contentDetails: { duration: 'PT30S' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('youtubeanalytics.googleapis.com/v2/reports')) {
          const parsed = new URL(s);
          const dims = parsed.searchParams.get('dimensions');
          if (dims === 'video') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'video' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'averageViewPercentage' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [['vid-analytics', 180, 300, 100, 50, 20, 1, 4, 3, 2, 0]],
              }),
              { status: 200 }
            );
          }
          if (dims === 'day') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'day' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'averageViewPercentage' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [['2026-12-19', 180, 300, 100, 50, 20, 1, 4, 3, 2, 0]],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ columnHeaders: [], rows: [] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', { range: 'all' });
      expect(payload.videos).toHaveLength(2);
      const tracked = payload.videos.find((v) => v.videoId === 'vid-analytics');
      const brandNew = payload.videos.find((v) => v.videoId === 'vid-brand-new');
      expect(tracked?.dataSource).toBe('analytics');
      expect(tracked?.views).toBe(220); // live Data API max beats lagging 180
      expect(tracked?.likes).toBe(25);
      expect(tracked?.comments).toBe(5);
      expect(brandNew?.dataSource).toBe('data_api');
      expect(brandNew?.views).toBe(18);
    });

    it('surfaces Google Cloud enable-API notice instead of reconnect CTA on 403 accessNotConfigured', async () => {
      const connRow = {
        id: 'conn-yt-disabled',
        display_name: 'Disabled API Channel',
        username: '@disabledapi',
        avatar_url: null,
        platform_user_id: 'UC888',
        scopes: [YOUTUBE_ANALYTICS_SCOPE, YOUTUBE_ANALYTICS_MONETARY_SCOPE],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC888',
                  snippet: { title: 'Disabled API Channel', customUrl: '@disabledapi' },
                  statistics: { subscriberCount: '50', viewCount: '300', videoCount: '1' },
                  contentDetails: { relatedPlaylists: { uploads: 'UU888' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('youtubeanalytics.googleapis.com/v2/reports')) {
          return new Response(
            JSON.stringify({
              error: {
                message: 'YouTube Analytics API has not been used in project 123456 before or it is disabled.',
                errors: [{ reason: 'accessNotConfigured' }],
              },
            }),
            { status: 403 }
          );
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', { range: '30d' });
      expect(payload.permissions.needsAnalyticsReconnect).toBe(false);
      expect(payload.notices[0]).toContain('YouTube Analytics API is disabled');
      expect(payload.notices[0]).toContain('project 123456');
      expect(payload.notices[0]).toContain('project=123456');
    });

    it('falls back to reduced metric set when dimensions=video returns HTTP 400 on averageViewPercentage', async () => {
      const connRow = {
        id: 'conn-yt-400',
        display_name: 'Fallback Channel',
        username: '@fallback',
        avatar_url: null,
        platform_user_id: 'UC400',
        scopes: [YOUTUBE_ANALYTICS_SCOPE],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC400',
                  snippet: { title: 'Fallback Channel', customUrl: '@fallback', publishedAt: '2025-01-01T00:00:00Z' },
                  statistics: { subscriberCount: '20', viewCount: '300', videoCount: '1' },
                  contentDetails: { relatedPlaylists: { uploads: 'UU400' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/videos')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'vid-400',
                  snippet: { title: 'Car Short', publishedAt: '2026-08-11T00:00:00Z' },
                  statistics: { viewCount: '294', likeCount: '19', commentCount: '2' },
                  contentDetails: { duration: 'PT58S' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('youtubeanalytics.googleapis.com/v2/reports')) {
          const parsed = new URL(s);
          const dims = parsed.searchParams.get('dimensions');
          const metrics = parsed.searchParams.get('metrics') || '';
          if (dims === 'video' && metrics.includes('averageViewPercentage')) {
            return new Response(
              JSON.stringify({ error: { message: 'The query is not supported.' } }),
              { status: 400 }
            );
          }
          if (dims === 'video') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'video' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [['vid-400', 294, 145, 30, 19, 1, 2, 7, 4, 1]],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ columnHeaders: [], rows: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', { range: '30d' });
      expect(payload.videos).toHaveLength(1);
      expect(payload.videos[0]).toMatchObject({
        videoId: 'vid-400',
        dataSource: 'analytics',
        watchTimeMinutes: 145,
        averageViewDurationSec: 30,
        averageViewPercentage: null,
        dislikes: 1,
        shares: 7,
        subscribersGained: 4,
        subscribersLost: 1,
      });
    });

    it('hydrates older uploads with lifetime YouTube Analytics metrics when 30d report returns 0 rows', async () => {
      const connRow = {
        id: 'conn-yt-lt',
        display_name: 'Lifetime Hydrate',
        username: '@lifetime',
        avatar_url: null,
        platform_user_id: 'UCLT',
        scopes: [YOUTUBE_ANALYTICS_SCOPE],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UCLT',
                  snippet: { title: 'Lifetime Hydrate', customUrl: '@lifetime', publishedAt: '2026-01-01T00:00:00Z' },
                  statistics: { subscriberCount: '15', viewCount: '544', videoCount: '2' },
                  contentDetails: { relatedPlaylists: { uploads: 'UULT' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/playlistItems')) {
          return new Response(
            JSON.stringify({
              items: [
                { contentDetails: { videoId: 'old-aug-short' } },
                { contentDetails: { videoId: 'new-today-short' } },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('/youtube/v3/videos')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'old-aug-short',
                  snippet: { title: 'Aug Short', publishedAt: '2026-08-11T00:00:00Z' },
                  statistics: { viewCount: '294', likeCount: '19', commentCount: '2' },
                  contentDetails: { duration: 'PT58S' },
                },
                {
                  id: 'new-today-short',
                  snippet: { title: 'Today Short', publishedAt: '2026-12-22T00:00:00Z' },
                  statistics: { viewCount: '1', likeCount: '0', commentCount: '1' },
                  contentDetails: { duration: 'PT17S' },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('youtubeanalytics.googleapis.com/v2/reports')) {
          const parsed = new URL(s);
          const dims = parsed.searchParams.get('dimensions');
          const startDate = parsed.searchParams.get('startDate');
          const maxResults = parsed.searchParams.get('maxResults');
          if (dims === 'video' && startDate === '2026-01-01' && maxResults === '50') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'video' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'averageViewPercentage' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [['old-aug-short', 290, 96.5, 29, 50.0, 19, 2, 2, 5, 3, 0]],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ columnHeaders: [], rows: [] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', { range: '30d' });
      expect(payload.videos).toHaveLength(2);
      const aug = payload.videos.find((v) => v.videoId === 'old-aug-short');
      const today = payload.videos.find((v) => v.videoId === 'new-today-short');
      expect(aug).toMatchObject({
        dataSource: 'analytics',
        metricWindow: 'lifetime',
        views: 294, // Math.max(294 live, 290 analytics)
        watchTimeMinutes: 96.5,
        averageViewDurationSec: 29,
        dislikes: 2,
        shares: 5,
        subscribersGained: 3,
        subscribersLost: 0,
      });
      expect(today).toMatchObject({
        dataSource: 'data_api',
        watchTimeMinutes: null,
      });
      expect(payload.notices[0]).toContain('showing lifetime Analytics metrics');
    });

    it('computes sub-minute watch time from views * averageViewDurationSec when estimatedMinutesWatched is 0', async () => {
      expect(resolveYouTubeWatchTimeMinutes(0, 6, 9)).toBe(0.9);
      expect(resolveYouTubeWatchTimeMinutes(12, 6, 9)).toBe(12);
      expect(resolveYouTubeWatchTimeMinutes(0, 0, 0)).toBe(0);

      const connRow = {
        id: 'conn-yt-submin',
        display_name: 'Short Channel',
        username: '@shortch',
        avatar_url: null,
        platform_user_id: 'UC_SUBMIN',
        scopes: ['https://www.googleapis.com/auth/youtube.readonly', YOUTUBE_ANALYTICS_SCOPE],
        access_token_encrypted: 'enc_tok',
        updated_at: '2026-12-20T00:00:00Z',
      };

      mockFrom.mockImplementation(() => {
        const q = createChainableQuery({ data: [connRow], error: null });
        q.maybeSingle = vi.fn().mockResolvedValue({ data: connRow, error: null });
        return q;
      });

      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/youtube/v3/channels')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: 'UC_SUBMIN',
                  snippet: { title: 'Short Channel', customUrl: '@shortch', publishedAt: '2025-01-01T00:00:00Z' },
                  statistics: { subscriberCount: '18', viewCount: '6', videoCount: '1' },
                  contentDetails: { relatedPlaylists: { uploads: 'UU_SUBMIN' } },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (s.includes('youtubeanalytics.googleapis.com/v2/reports')) {
          const parsed = new URL(s);
          const dims = parsed.searchParams.get('dimensions');
          if (dims === 'day') {
            return new Response(
              JSON.stringify({
                columnHeaders: [
                  { name: 'day' },
                  { name: 'views' },
                  { name: 'estimatedMinutesWatched' },
                  { name: 'averageViewDuration' },
                  { name: 'averageViewPercentage' },
                  { name: 'likes' },
                  { name: 'dislikes' },
                  { name: 'comments' },
                  { name: 'shares' },
                  { name: 'subscribersGained' },
                  { name: 'subscribersLost' },
                ],
                rows: [['2026-12-28', 6, 0, 9, 54.7, 0, 1, 1, 2, 0, 0]],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ columnHeaders: [], rows: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }) as any;

      const payload = await loadWorkspaceYouTubeAnalytics('ws-1', { range: '30d' });
      expect(payload.overview.views).toBe(6);
      expect(payload.overview.averageViewDurationSec).toBe(9);
      expect(payload.overview.watchTimeMinutes).toBe(0.9);
      expect(payload.dailySeries[0]?.watchTimeMinutes).toBe(0.9);
    });
  });
});
