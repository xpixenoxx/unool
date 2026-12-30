import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FacebookAdapter, facebookAdapter } from '../FacebookAdapter';
import { generateOAuthState, storeOAuthState, verifyAndConsumeOAuthState, createOAuthCookie, parseOAuthCookie } from '@/lib/auth/oauth-state';

describe('FacebookAdapter', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
  });

  it('reads authConfig with environment variables and fallback aliases', () => {
    process.env.FACEBOOK_APP_ID = 'meta_test_id_123';
    process.env.FACEBOOK_APP_SECRET = 'meta_test_secret_456';
    process.env.FACEBOOK_REDIRECT_URI = 'http://localhost:3000/api/auth/platform/callback';

    const adapter = new FacebookAdapter();
    expect(adapter.authConfig.clientId).toBe('meta_test_id_123');
    expect(adapter.authConfig.clientSecret).toBe('meta_test_secret_456');
    expect(adapter.authConfig.redirectUri).toBe('http://localhost:3000/api/auth/platform/callback');
    expect(adapter.authConfig.scopes).toEqual([
      'public_profile',
      'pages_show_list',
      'pages_read_engagement',
      'pages_read_user_content',
      'pages_manage_posts',
      'pages_manage_engagement',
      'pages_messaging',
      'pages_manage_metadata',
      'read_insights',
    ]);
    expect(adapter.authConfig.scopes).not.toContain('email');
  });

  it('builds getAuthUrl with state and effective redirectUri', () => {
    process.env.FACEBOOK_CLIENT_ID = 'fb_app_789';
    process.env.FACEBOOK_CLIENT_SECRET = 'fb_secret_999';

    const adapter = new FacebookAdapter();
    const url = adapter.getAuthUrl('test_state_123', 'http://localhost:3000/api/auth/platform/callback');
    const parsed = new URL(url);

    expect(parsed.hostname).toBe('www.facebook.com');
    expect(parsed.pathname).toContain('/dialog/oauth');
    expect(parsed.searchParams.get('client_id')).toBe('fb_app_789');
    expect(parsed.searchParams.get('state')).toBe('test_state_123');
    expect(parsed.searchParams.get('redirect_uri')).toBe('http://localhost:3000/api/auth/platform/callback');
    expect(parsed.searchParams.get('scope')).toContain('pages_show_list');
    expect(parsed.searchParams.get('scope')).toContain('read_insights');
    expect(parsed.searchParams.get('scope')).not.toContain('email');
  });

  it('exchanges code for short-lived and long-lived tokens using effective redirectUri', async () => {
    process.env.FACEBOOK_CLIENT_ID = 'fb_app_789';
    process.env.FACEBOOK_CLIENT_SECRET = 'fb_secret_999';

    let fetchCount = 0;
    let exchangeRedirectUri: string | null = null;

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      fetchCount++;
      const parsedUrl = new URL(url);
      if (fetchCount === 1) {
        // Step 1: code exchange
        exchangeRedirectUri = parsedUrl.searchParams.get('redirect_uri');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'short_lived_token_123',
            token_type: 'bearer',
            expires_in: 3600,
          }),
          headers: new Headers(),
        } as unknown as Response;
      } else {
        // Step 2: long-lived exchange
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'long_lived_token_456',
            token_type: 'bearer',
            expires_in: 5184000,
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
    });

    const adapter = new FacebookAdapter();
    const result = await adapter.exchangeCodeForToken('auth_code_xyz', 'http://localhost:3000/api/auth/platform/callback');

    expect(exchangeRedirectUri).toBe('http://localhost:3000/api/auth/platform/callback');
    expect(result.accessToken).toBe('long_lived_token_456');
    expect(result.expiresIn).toBe(5184000);
  });

  it('fetches user profile successfully', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'fb_user_1001',
        name: 'Jane Doe',
        picture: { data: { url: 'https://cdn.facebook.com/avatar.png' } },
      }),
      headers: new Headers(),
    } as unknown as Response);

    const adapter = new FacebookAdapter();
    const profile = await adapter.getUserProfile('test_access_token');

    expect(profile.platformUserId).toBe('fb_user_1001');
    expect(profile.displayName).toBe('Jane Doe');
    expect(profile.username).toBe('Jane Doe');
    expect(profile.avatarUrl).toBe('https://cdn.facebook.com/avatar.png');
  });

  it('fetches user pages and subscribes page webhook', async () => {
    let subscribedAppCalled = false;

    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/me/accounts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: 'page_999',
                name: 'My Store Page',
                category: 'Retail',
                access_token: 'page_token_abc',
                tasks: ['MANAGE', 'CREATE_CONTENT'],
              },
            ],
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/page_999/subscribed_apps')) {
        subscribedAppCalled = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404 } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const pages = await adapter.getUserPages('user_access_token');
    expect(pages).toHaveLength(1);
    expect(pages[0].id).toBe('page_999');
    expect(pages[0].name).toBe('My Store Page');

    await adapter.subscribePageWebhook(pages[0].accessToken, pages[0].id);
    expect(subscribedAppCalled).toBe(true);
  });

  it('falls back to feed-only webhook subscription when pages_messaging returns 403', async () => {
    const submittedFields: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/page_777/subscribed_apps')) {
        const bodyStr = init?.body ? String(init.body) : '';
        const params = new URLSearchParams(bodyStr);
        const fields = params.get('subscribed_fields') || '';
        submittedFields.push(fields);

        if (fields === 'feed,messages') {
          return {
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            text: async () => JSON.stringify({
              error: {
                message: '(#200) To subscribe to the messages field, one of these permissions is needed: pages_messaging',
                type: 'OAuthException',
                code: 200,
              },
            }),
            headers: new Headers(),
          } as unknown as Response;
        }

        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404 } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    await adapter.subscribePageWebhook('page_token_777', 'page_777');
    expect(submittedFields).toEqual(['feed,messages', 'feed']);
  });

  it('publishes text post and resolves canonical permalink from Graph API', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/me/accounts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: 'page_12345',
                name: 'Brand Page',
                category: 'Brand',
                access_token: 'page_token_xyz',
                tasks: ['MANAGE', 'CREATE_CONTENT'],
              },
            ],
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/page_12345/feed') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'page_12345_9876543210' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/page_12345_9876543210?fields=permalink_url')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'page_12345_9876543210',
            permalink_url: 'https://www.facebook.com/BrandPage/posts/9876543210',
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404 } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const result = await adapter.publish('user_token_123', {
      content: 'Hello world from unool!',
    });

    expect(result.platformPostId).toBe('page_12345_9876543210');
    expect(result.platformUrl).toBe('https://www.facebook.com/BrandPage/posts/9876543210');
  });

  it('publishes text post and falls back to deterministic canonical post url if permalink query fails', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/me/accounts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                id: 'page_12345',
                name: 'Brand Page',
                category: 'Brand',
                access_token: 'page_token_xyz',
                tasks: ['MANAGE', 'CREATE_CONTENT'],
              },
            ],
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/page_12345/feed') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'page_12345_9876543210' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('fields=permalink_url')) {
        return {
          ok: false,
          status: 500,
          text: async () => 'Internal error',
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404 } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const result = await adapter.publish('user_token_123', {
      content: 'Hello world from unool!',
    });

    expect(result.platformPostId).toBe('page_12345_9876543210');
    expect(result.platformUrl).toBe('https://www.facebook.com/page_12345/posts/9876543210');
  });

  it('sends a Private Reply via /{pageId}/messages with recipient.comment_id', async () => {
    let sentUrl = '';
    let sentBody: Record<string, unknown> = {};
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      sentUrl = url;
      sentBody = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        json: async () => ({ recipient_id: 'psid_1', message_id: 'mid_priv_1' }),
        headers: new Headers(),
      } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const res = await adapter.sendPrivateReplyFromComment('page_tok_1', 'page_999', 'cmt_123', 'Here is your guide!');
    expect(res.message_id).toBe('mid_priv_1');
    expect(sentUrl).toContain('/page_999/messages');
    expect(sentBody).toEqual({
      recipient: { comment_id: 'cmt_123' },
      message: { text: 'Here is your guide!' },
      access_token: 'page_tok_1',
    });
  });

  it('batches insights with period=lifetime and caches Page token across posts on the same Page', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      calledUrls.push(url);
      if (url.includes('/555?fields=access_token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'cached_page_token_555' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('fields=shares,reactions.summary')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            reactions: { summary: { total_count: 4 } },
            comments: { summary: { total_count: 5 } },
            shares: { count: 2 },
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/insights?metric=post_media_view,post_total_media_view_unique,post_clicks&period=lifetime')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { name: 'post_media_view', values: [{ value: 142 }] },
              { name: 'post_total_media_view_unique', values: [{ value: 98 }] },
              { name: 'post_clicks', values: [{ value: 7 }] },
            ],
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, text: async () => 'not found', headers: new Headers() } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const first = await adapter.getEngagement('user_tok_cache_test_1234', '555_1001');
    const second = await adapter.getEngagement('user_tok_cache_test_1234', '555_1002');

    expect(first).toEqual({
      impressions: 142,
      views: 142,
      reach: 98,
      engagedUsers: 0,
      likes: 4,
      comments: 5,
      clicks: 7,
      shares: 2,
      videoViews: 0,
      hasRealData: true,
    });
    expect(second.views).toBe(142);

    const pageTokenCalls = calledUrls.filter((u) => u.includes('/555?fields=access_token'));
    expect(pageTokenCalls).toHaveLength(1);
    const insightsCalls = calledUrls.filter((u) => u.includes('/insights?'));
    expect(insightsCalls).toHaveLength(2);
  });

  it('falls back sequentially to post_media_view and legacy post_impressions on HTTP 400 batch rejection', async () => {
    const insightMetricsQueried: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/888?fields=access_token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'page_tok_888' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('fields=shares,reactions.summary')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ reactions: { summary: { total_count: 1 } }, comments: { summary: { total_count: 2 } } }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/insights?')) {
        const parsed = new URL(url);
        const metric = parsed.searchParams.get('metric') || '';
        insightMetricsQueried.push(metric);
        if (metric === 'post_media_view,post_total_media_view_unique,post_clicks') {
          return {
            ok: false,
            status: 400,
            statusText: 'Bad Request',
            text: async () => JSON.stringify({ error: { message: 'Invalid metric', code: 100 } }),
            headers: new Headers(),
          } as unknown as Response;
        }
        if (metric === 'post_media_view') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: [{ name: 'post_media_view', values: [{ value: 0 }] }] }),
            headers: new Headers(),
          } as unknown as Response;
        }
        if (metric === 'post_total_media_view_unique') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: [] }),
            headers: new Headers(),
          } as unknown as Response;
        }
        if (metric === 'post_impressions,post_impressions_unique') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              data: [
                { name: 'post_impressions', values: [{ value: 64 }] },
                { name: 'post_impressions_unique', values: [{ value: 41 }] },
              ],
            }),
            headers: new Headers(),
          } as unknown as Response;
        }
      }
      return { ok: false, status: 404, text: async () => 'not found', headers: new Headers() } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const res = await adapter.getEngagement('user_tok_fallback_123456', '888_1001');
    expect(res.views).toBe(64);
    expect(res.impressions).toBe(64);
    expect(res.reach).toBe(41);
    expect(insightMetricsQueried).toEqual([
      'post_media_view,post_total_media_view_unique,post_clicks',
      'post_media_view',
      'post_total_media_view_unique',
      'post_impressions,post_impressions_unique',
    ]);
  });

  it('rethrows Cloudflare subrequest limit error instead of silently returning views: 0', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/991?fields=access_token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'page_tok_991' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      throw new Error('Too many subrequests by single Worker invocation.');
    });

    const adapter = new FacebookAdapter();
    await expect(
      adapter.getEngagement('user_tok_limit_123456789', '991_1001')
    ).rejects.toThrow(/Too many subrequests/i);
  });

  it('resolves Messenger sender name from Page Conversations API without calling profile endpoint', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      calledUrls.push(url);
      if (url.includes('/page_100/conversations')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              {
                participants: {
                  data: [
                    { id: 'page_100', name: 'Kaaka' },
                    { id: 'psid_777', name: 'Priya Sharma' },
                  ],
                },
              },
            ],
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, text: async () => 'not found', headers: new Headers() } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const name = await adapter.getMessengerSenderName('page_tok_1', 'page_100', 'psid_777');
    expect(name).toBe('Priya Sharma');
    expect(calledUrls).toHaveLength(1);
    expect(calledUrls[0]).toContain('/page_100/conversations');
  });

  it('falls back to Messenger User Profile API when Conversations API has no match', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/page_100/conversations')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [] }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/psid_888?fields=name,first_name,last_name')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ first_name: 'Arjun', last_name: 'Rao' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, text: async () => 'not found', headers: new Headers() } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const name = await adapter.getMessengerSenderName('page_tok_1', 'page_100', 'psid_888');
    expect(name).toBe('Arjun Rao');
  });

  it('returns null gracefully when both Messenger sender lookup APIs fail', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => 'forbidden',
      headers: new Headers(),
    } as unknown as Response);

    const adapter = new FacebookAdapter();
    const name = await adapter.getMessengerSenderName('page_tok_1', 'page_100', 'psid_999');
    expect(name).toBeNull();
  });

  it('returns immediately after video upload without polling status when no custom cover thumbnail is set', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      calledUrls.push(url);
      if (url.includes('/me/accounts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'page_v1', access_token: 'ptok_v1' }] }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/page_v1/videos') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'vid_fast_1' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('fields=permalink_url')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ permalink_url: 'https://www.facebook.com/page_v1/videos/vid_fast_1' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, headers: new Headers() } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const result = await adapter.publish('user_tok', {
      content: 'Fast video',
      mediaUrls: ['https://cdn.unool.co/video.mp4'],
    });

    expect(result.platformPostId).toBe('vid_fast_1');
    expect(result.platformUrl).toBe('https://www.facebook.com/page_v1/videos/vid_fast_1');
    expect(calledUrls.some((u) => u.includes('fields=status'))).toBe(false);
  });

  it('does not fail or throw timeout when custom cover video never becomes ready within short poll window', async () => {
    vi.useFakeTimers();
    try {
      let statusChecks = 0;
      globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes('/me/accounts')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: [{ id: 'page_v2', access_token: 'ptok_v2' }] }),
            headers: new Headers(),
          } as unknown as Response;
        }
        if (url.includes('/page_v2/videos') && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ id: 'vid_cover_1' }),
            headers: new Headers(),
          } as unknown as Response;
        }
        if (url.includes('fields=status')) {
          statusChecks++;
          return {
            ok: true,
            status: 200,
            json: async () => ({ status: { video_status: 'processing' } }),
            headers: new Headers(),
          } as unknown as Response;
        }
        if (url.includes('fields=permalink_url')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ permalink_url: 'https://www.facebook.com/page_v2/videos/vid_cover_1' }),
            headers: new Headers(),
          } as unknown as Response;
        }
        return { ok: false, status: 404, headers: new Headers() } as unknown as Response;
      });

      const adapter = new FacebookAdapter();
      const publishPromise = adapter.publish('user_tok', {
        content: 'Video with cover',
        mediaUrls: ['https://cdn.unool.co/video.mp4'],
        videoCover: { mode: 'custom', coverImageUrl: 'https://cdn.unool.co/cover.jpg' },
      });

      await vi.runAllTimersAsync();
      const result = await publishPromise;

      expect(result.platformPostId).toBe('vid_cover_1');
      expect(statusChecks).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('getAccountInsights falls back to getUserPages when platformUserId is a Facebook User ID', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/fb_user_id?fields=access_token')) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: 'Nonexisting field access_token' } }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/fb_user_id?fields=followers_count')) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: 'Nonexisting field fan_count' } }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/me/accounts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 'page_real_123', name: 'My Page', access_token: 'page_tok_real' }],
          }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/page_real_123?fields=followers_count')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ followers_count: 321, fan_count: 300 }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/page_real_123/insights')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [] }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, text: async () => '', headers: new Headers() } as unknown as Response;
    });

    const adapter = new FacebookAdapter();
    const res = await adapter.getAccountInsights('user_tok', 'fb_user_id');
    expect(res?.platform).toBe('facebook');
    expect(res?.followersCount).toBe(321);
  });
});

describe('OAuth State redirectUri persistence', () => {
  it('stores and restores redirectUri in cookie state', async () => {
    const state = generateOAuthState('ws_123', 'facebook');
    const cookie = createOAuthCookie(
      state,
      'ws_123',
      'user_456',
      'facebook',
      '/dashboard/automation?platform=facebook',
      'http://localhost:3000/api/auth/platform/callback'
    );

    expect(cookie).toContain('oauth_state=');

    const cookieHeader = cookie.split(';')[0];
    const verified = await verifyAndConsumeOAuthState(state, cookieHeader);

    expect(verified).not.toBeNull();
    expect(verified?.workspaceId).toBe('ws_123');
    expect(verified?.userId).toBe('user_456');
    expect(verified?.platform).toBe('facebook');
    expect(verified?.returnUrl).toBe('/dashboard/automation?platform=facebook');
    expect(verified?.redirectUri).toBe('http://localhost:3000/api/auth/platform/callback');
  });
});

