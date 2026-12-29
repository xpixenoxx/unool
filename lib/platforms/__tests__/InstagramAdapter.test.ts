import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InstagramAdapter } from '../InstagramAdapter';
import { MediaProcessingPendingError } from '../adapter';

describe('InstagramAdapter OAuth fallbacks and error handling', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('falls back to shortLivedToken when ig_exchange_token returns HTTP 400', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.instagram.com/oauth/access_token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'IG_SHORT_TOKEN',
            expires_in: 3600,
            scope: 'instagram_business_basic',
          }),
          text: async () => '',
          headers: new Headers(),
        };
      }
      if (url.includes('graph.instagram.com/access_token')) {
        return {
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          json: async () => ({}),
          text: async () =>
            JSON.stringify({
              error: {
                message: 'Unsupported request - method type: get',
                type: 'IGApiException',
                code: 100,
              },
            }),
          headers: new Headers(),
        };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '', headers: new Headers() };
    });
    globalThis.fetch = fetchMock as any;

    const adapter = new InstagramAdapter();
    const result = await adapter.exchangeCodeForToken('code-123', undefined, 'https://unool.co/api/auth/platform/callback');

    expect(result).toEqual({
      accessToken: 'IG_SHORT_TOKEN',
      refreshToken: 'IG_SHORT_TOKEN',
      expiresIn: 3600,
      scope: 'instagram_business_basic',
    });
  });

  it('falls back to core fields (id,username) when full-field /me query returns HTTP 400', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('profile_picture_url')) {
        return {
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          json: async () => ({}),
          text: async () =>
            JSON.stringify({
              error: {
                message: 'Unsupported request - method type: get',
                type: 'IGApiException',
                code: 100,
              },
            }),
          headers: new Headers(),
        };
      }
      if (url.includes('/me?fields=id,username')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: '17841400000000001',
            username: 'creator_handle',
          }),
          text: async () => '',
          headers: new Headers(),
        };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '', headers: new Headers() };
    });
    globalThis.fetch = fetchMock as any;

    const adapter = new InstagramAdapter();
    const profile = await adapter.getUserProfile('IG_ACCESS_TOKEN');

    expect(profile).toEqual({
      platformUserId: '17841400000000001',
      username: 'creator_handle',
      displayName: 'creator_handle',
      profileUrl: 'https://instagram.com/creator_handle',
      avatarUrl: undefined,
      instagramBusinessAccountId: undefined,
      accountType: undefined,
    });
  });

  it('throws readable Meta API code 100 guidance when both /me queries fail with IGApiException code 100', async () => {
    const errorPayload = JSON.stringify({
      error: {
        message: 'Unsupported request - method type: get',
        type: 'IGApiException',
        code: 100,
        fbtrace_id: 'AW1Y6qhSH1SIG7AQRxvU6Z0',
      },
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      json: async () => ({}),
      text: async () => errorPayload,
      headers: new Headers(),
    });
    globalThis.fetch = fetchMock as any;

    const adapter = new InstagramAdapter();
    await expect(adapter.getUserProfile('IG_ACCESS_TOKEN')).rejects.toThrow(
      /Instagram could not complete this connection \(Meta API code 100\)\. Make sure this Instagram account is a Professional \(Creator or Business\) account/
    );
    await expect(adapter.getUserProfile('IG_ACCESS_TOKEN')).rejects.not.toThrow(/IGApiException/);
  });

  it('fetches Instagram engagement and queries individual insights metrics cleanly when plays/shares fail with #100', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('fields=like_count,comments_count,media_type')) {
        expect(url.startsWith('https://graph.instagram.com/')).toBe(true);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            like_count: 14,
            comments_count: 3,
            media_type: 'REELS',
          }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=views')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ name: 'views', values: [{ value: 410 }] }] }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=reach')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ name: 'reach', values: [{ value: 320 }] }] }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=saved')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ name: 'saved', values: [{ value: 7 }] }] }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=shares') || url.includes('metric=plays')) {
        return {
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          text: async () => '{"error":{"message":"(#100) Unsupported metric","code":100}}',
          headers: new Headers(),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });
    globalThis.fetch = fetchMock as any;

    const adapter = new InstagramAdapter();
    const engagement = await adapter.getEngagement('IGAA_TEST_TOKEN', '1799999999999');

    expect(engagement).toMatchObject({
      likes: 14,
      comments: 3,
      shares: 0,
      saves: 7,
      saved: 7,
      views: 410,
      reach: 320,
      hasRealData: true,
    });
  });

  it('routes Facebook Login EAA Instagram tokens to graph.facebook.com for engagement', async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('fields=like_count,comments_count,media_type')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ like_count: 5, comments_count: 1, media_type: 'IMAGE' }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=reach')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ name: 'reach', values: [{ value: 88 }] }] }),
          headers: new Headers(),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
        headers: new Headers(),
      };
    });
    globalThis.fetch = fetchMock as any;

    const adapter = new InstagramAdapter();
    const engagement = await adapter.getEngagement('EAA_FB_PAGE_TOKEN', '1788888888888');

    expect(calledUrls.length).toBeGreaterThan(0);
    expect(calledUrls.every(u => u.startsWith('https://graph.facebook.com/'))).toBe(true);
    expect(engagement).toMatchObject({
      likes: 5,
      comments: 1,
      views: 88,
      reach: 88,
      hasRealData: true,
    });
  });

  it('skips /me lookup for IG token with numeric platformUserId and throws MediaProcessingPendingError when video is still IN_PROGRESS', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith('/17841400000000001/media')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'ig_cont_1' }),
          headers: new Headers(),
        };
      }
      if (url.includes('/ig_cont_1?fields=status_code')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status_code: 'IN_PROGRESS' }),
          headers: new Headers(),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    }) as any;

    const adapter = new InstagramAdapter({ videoPollDelaysMs: [0, 0] });
    let caught: unknown;
    try {
      await adapter.publish('IGAA_NATIVE_TOKEN', {
        content: 'Reel test',
        platformUserId: '17841400000000001',
        mediaUrls: ['https://cdn.unool.co/reel.mp4'],
      });
    } catch (err) {
      caught = err;
    }

    expect(calledUrls.some((u) => u.includes('/me?fields=id'))).toBe(false);
    expect(caught).toBeInstanceOf(MediaProcessingPendingError);
    expect((caught as MediaProcessingPendingError).pendingMedia).toMatchObject({
      mediaId: 'ig_cont_1',
      igAccountId: '17841400000000001',
      platform: 'instagram',
      attempt: 1,
    });
  });

  it('resumes pending Instagram video container without /me lookup or creating a new container', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('/ig_cont_resume?fields=status_code')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status_code: 'FINISHED' }),
          headers: new Headers(),
        };
      }
      if (url.endsWith('/17841400000000001/media_publish')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'ig_post_resumed' }),
          headers: new Headers(),
        };
      }
      if (url.includes('/ig_post_resumed?fields=permalink')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ permalink: 'https://instagram.com/reel/abc' }),
          headers: new Headers(),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    }) as any;

    const adapter = new InstagramAdapter({ videoPollDelaysMs: [0, 0] });
    const res = await adapter.publish('IGAA_NATIVE_TOKEN', {
      content: 'Reel test',
      mediaUrls: ['https://cdn.unool.co/reel.mp4'],
      pendingMedia: {
        mediaId: 'ig_cont_resume',
        igAccountId: '17841400000000001',
        platform: 'instagram',
        attempt: 1,
        createdAt: new Date().toISOString(),
      },
    });

    expect(res.platformPostId).toBe('ig_post_resumed');
    expect(res.platformUrl).toBe('https://instagram.com/reel/abc');
    expect(calledUrls.some((u) => u.includes('/me?fields=id'))).toBe(false);
    expect(calledUrls.some((u) => u.endsWith('/media'))).toBe(false);
  });

  it('batches account insights metrics into one call, falls back once on HTTP 400, and uses effectiveId for demographics', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('/17841400000000001?fields=followers_count')) {
        return { ok: false, status: 400, statusText: 'Bad Request', text: async () => '{}', headers: new Headers() };
      }
      if (url.includes('/me?fields=id,followers_count')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: '17841499999999999', followers_count: 250, follows_count: 100, media_count: 12 }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=reach,views,profile_views,accounts_engaged,profile_links_taps,total_interactions')) {
        return { ok: false, status: 400, statusText: 'Bad Request', text: async () => '{}', headers: new Headers() };
      }
      if (url.includes('metric=reach,profile_views,accounts_engaged,total_interactions')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { name: 'reach', total_value: { value: 400 } },
              { name: 'profile_views', total_value: { value: 55 } },
              { name: 'accounts_engaged', total_value: { value: 30 } },
              { name: 'total_interactions', total_value: { value: 85 } },
            ],
          }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=follows_and_unfollows')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                total_value: {
                  breakdowns: [
                    {
                      results: [
                        { dimension_values: ['FOLLOWER'], value: 12 },
                        { dimension_values: ['NON_FOLLOWER'], value: 3 },
                      ],
                    },
                  ],
                },
              },
            ],
          }),
          headers: new Headers(),
        };
      }
      if (url.includes('metric=follower_count')) {
        return { ok: true, status: 200, json: async () => ({ data: [{ values: [] }] }), headers: new Headers() };
      }
      if (url.includes('metric=follower_demographics')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                total_value: {
                  breakdowns: [{ results: [{ dimension_values: ['25-34'], value: 120 }] }],
                },
              },
            ],
          }),
          headers: new Headers(),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    }) as any;

    const adapter = new InstagramAdapter();
    const res = await adapter.getAccountInsights('IGAA_TEST_TOKEN', '17841400000000001');

    expect(res).not.toBeNull();
    expect(res?.followersCount).toBe(250);
    expect(res?.reach).toBe(400);
    expect(res?.profileViews).toBe(55);
    expect(res?.accountsEngaged).toBe(30);
    expect(res?.totalInteractions).toBe(85);
    expect(res?.followersGained).toBe(12);
    expect(res?.followersLost).toBe(3);

    // Confirm single batched request + single 4-metric fallback (never 6 individual calls)
    const totalInsightCalls = calledUrls.filter(
      (u) => u.includes('/insights?metric=') && u.includes('metric_type=total_value') && !u.includes('follows_and_unfollows') && !u.includes('follower_demographics')
    );
    expect(totalInsightCalls).toHaveLength(2);
    expect(totalInsightCalls[0]).toContain('/17841499999999999/insights?metric=reach,views,profile_views,accounts_engaged,profile_links_taps,total_interactions');
    expect(totalInsightCalls[1]).toContain('/17841499999999999/insights?metric=reach,profile_views,accounts_engaged,total_interactions');

    // Confirm demographics used effectiveId (resolved from /me) instead of raw platformUserId
    const demoCalls = calledUrls.filter((u) => u.includes('metric=follower_demographics'));
    expect(demoCalls).toHaveLength(4);
    expect(demoCalls.every((u) => u.includes('/17841499999999999/insights?'))).toBe(true);
  });
});
