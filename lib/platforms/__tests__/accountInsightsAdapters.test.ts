import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { InstagramAdapter } from '@/lib/platforms/InstagramAdapter';
import { ThreadsAdapter } from '@/lib/platforms/ThreadsAdapter';
import { FacebookAdapter } from '@/lib/platforms/FacebookAdapter';
import { PinterestAdapter } from '@/lib/platforms/PinterestAdapter';
import { YoutubeAdapter } from '@/lib/platforms/YoutubeAdapter';

const okJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('Signal 2.0 Platform Account Insights Adapters', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('InstagramAdapter.getAccountInsights parses full >=100 followers breakdown & demographics', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('fields=followers_count')) {
        return okJson({ followers_count: 1450, follows_count: 210, media_count: 85 });
      }
      if (url.includes('metric=follows_and_unfollows')) {
        return okJson({
          data: [
            {
              total_value: {
                breakdowns: [
                  {
                    results: [
                      { dimension_values: ['FOLLOWER'], value: 42 },
                      { dimension_values: ['NON_FOLLOWER'], value: 9 },
                    ],
                  },
                ],
              },
            },
          ],
        });
      }
      if (url.includes('metric=follower_count')) {
        return okJson({
          data: [{ values: [{ value: 11, end_time: '2026-12-19T08:00:00+0000' }] }],
        });
      }
      if (url.includes('metric=follower_demographics')) {
        return okJson({
          data: [
            {
              total_value: {
                breakdowns: [
                  {
                    results: [{ dimension_values: ['25-34'], value: 620 }],
                  },
                ],
              },
            },
          ],
        });
      }
      if (url.includes('metric=reach')) return okJson({ data: [{ total_value: { value: 9800 } }] });
      if (url.includes('metric=views')) return okJson({ data: [{ total_value: { value: 15200 } }] });
      if (url.includes('metric=profile_views')) return okJson({ data: [{ total_value: { value: 340 } }] });
      return okJson({ data: [{ total_value: { value: 0 } }] });
    }) as typeof fetch;

    const adapter = new InstagramAdapter();
    const res = await adapter.getAccountInsights('IGAA_test', '17841400123');
    expect(res).not.toBeNull();
    expect(res?.followersCount).toBe(1450);
    expect(res?.followersGained).toBe(42);
    expect(res?.followersLost).toBe(9);
    expect(res?.netFollowers).toBe(33);
    expect(res?.gainLossSource).toBe('native_api');
    expect(res?.thresholdLimited).toBe(false);
    expect(res?.reach).toBe(9800);
    expect(res?.demographics?.thresholdLimited).toBe(false);
    expect(res?.demographics?.age?.['25-34']).toBe(620);
  });

  it('InstagramAdapter.getAccountInsights handles <100 followers threshold honestly without fake zeros', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('fields=followers_count')) {
        return okJson({ followers_count: 38, follows_count: 50, media_count: 6 });
      }
      return okJson({ data: [] });
    }) as typeof fetch;

    const adapter = new InstagramAdapter();
    const res = await adapter.getAccountInsights('IGAA_test', '17841400123');
    expect(res?.followersCount).toBe(38);
    expect(res?.gainLossSource).toBe('snapshot_delta');
    expect(res?.thresholdLimited).toBe(true);
    expect(res?.demographics?.thresholdLimited).toBe(true);
    expect(res?.demographics?.thresholdReason).toContain('100+');
  });

  it('InstagramAdapter.getEngagement fetches Reels avg watch time alongside views/saves/shares', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('fields=like_count')) {
        return okJson({ like_count: 120, comments_count: 18, media_type: 'REELS' });
      }
      if (url.includes('metric=views')) return okJson({ data: [{ values: [{ value: 4200 }] }] });
      if (url.includes('metric=saved')) return okJson({ data: [{ values: [{ value: 95 }] }] });
      if (url.includes('metric=shares')) return okJson({ data: [{ values: [{ value: 44 }] }] });
      if (url.includes('metric=ig_reels_avg_watch_time')) {
        return okJson({ data: [{ values: [{ value: 8400 }] }] });
      }
      if (url.includes('metric=ig_reels_video_view_total_time')) {
        return okJson({ data: [{ values: [{ value: 35280000 }] }] });
      }
      return okJson({ data: [] });
    }) as typeof fetch;

    const adapter = new InstagramAdapter();
    const eng = await adapter.getEngagement('IGAA_test', '99999');
    expect(eng.views).toBe(4200);
    expect(eng.saves).toBe(95);
    expect(eng.shares).toBe(44);
    expect(eng.avgWatchTimeMs).toBe(8400);
    expect(eng.totalWatchTimeMs).toBe(35280000);
  });

  it('ThreadsAdapter.getAccountInsights handles 422 demographics (<100 followers) gracefully', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('metric=followers_count')) {
        return okJson({ data: [{ total_value: { value: 120 } }] });
      }
      if (url.includes('metric=follower_demographics')) {
        return new Response(JSON.stringify({ error: { message: 'Not enough followers' } }), { status: 422 });
      }
      if (url.includes('metric=views,likes')) {
        return okJson({
          data: [
            { name: 'views', total_value: { value: 2500 } },
            { name: 'likes', total_value: { value: 90 } },
          ],
        });
      }
      return okJson({ data: [] });
    }) as typeof fetch;

    const adapter = new ThreadsAdapter();
    const res = await adapter.getAccountInsights('TH_test', 'threads_123');
    expect(res?.followersCount).toBe(120);
    expect(res?.views).toBe(2500);
    expect(res?.gainLossSource).toBe('snapshot_delta');
    expect(res?.demographics?.thresholdLimited).toBe(true);
  });

  it('FacebookAdapter.getAccountInsights degrades cleanly on 403 read_insights', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('fields=followers_count')) {
        return okJson({ followers_count: 512, fan_count: 490 });
      }
      if (url.includes('/insights')) {
        return new Response(JSON.stringify({ error: { code: 200 } }), { status: 403 });
      }
      return okJson({});
    }) as typeof fetch;

    const adapter = new FacebookAdapter();
    const res = await adapter.getAccountInsights('FB_page_token', '112233');
    expect(res?.followersCount).toBe(512);
    expect(res?.permissionLimited).toBe(true);
    expect(res?.gainLossSource).toBe('snapshot_delta');
  });

  it('PinterestAdapter.getAccountInsights returns follower & analytics totals', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/user_account')) {
        return okJson({ follower_count: 340, pin_count: 52, monthly_views: 11200 });
      }
      if (url.includes('/user_account/analytics')) {
        return okJson({
          all: { summary_metrics: { IMPRESSION: 12400, SAVE: 88, PIN_CLICK: 210, OUTBOUND_CLICK: 45, ENGAGEMENT: 343 } },
        });
      }
      return okJson({});
    }) as typeof fetch;

    const adapter = new PinterestAdapter();
    const res = await adapter.getAccountInsights('pin_tok', 'pin_user');
    expect(res?.followersCount).toBe(340);
    expect(res?.views).toBe(12400);
    expect(res?.websiteClicks).toBe(255);
  });

  it('YoutubeAdapter.getAccountInsights returns subscriber & channel view totals', async () => {
    global.fetch = vi.fn(async () =>
      okJson({
        items: [{ statistics: { subscriberCount: '2400', viewCount: '89000', videoCount: '41' } }],
      })
    ) as typeof fetch;

    const adapter = new YoutubeAdapter();
    const res = await adapter.getAccountInsights('yt_tok', 'ch_123');
    expect(res?.followersCount).toBe(2400);
    expect(res?.views).toBe(89000);
    expect(res?.mediaCount).toBe(41);
  });
});
