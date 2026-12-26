import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RedditAdapter,
  getRedditRateLimitState,
  resetRedditRateLimitStateForTests,
} from '../RedditAdapter';
import { supportsRemotePostDeletion } from '../deletionSupport';
import {
  getRedditRequestedScopes,
  isCompliantRedditUserAgent,
  resolveRedditUserAgent,
} from '../reddit/capabilities';
import {
  AuthenticationError,
  RateLimitedError,
  TokenExpiredError,
  ValidationError,
} from '@/lib/utils/retry';

const TEST_UA = 'web:unool-test:1.0.0 (by /u/pixenox_owner)';

function mockJsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}

describe('RedditAdapter hardening & compliance', () => {
  const originalEnv = { ...process.env };
  const adapter = new RedditAdapter();

  beforeEach(() => {
    resetRedditRateLimitStateForTests();
    process.env.REDDIT_CLIENT_ID = 'test-client-id';
    process.env.REDDIT_CLIENT_SECRET = 'test-client-secret';
    process.env.REDDIT_REDIRECT_URI = 'https://unool.co/api/auth/platform/callback';
    process.env.REDDIT_USER_AGENT = TEST_UA;
    delete process.env.REDDIT_SUBREDDIT_PUBLISHING_ENABLED;
    delete process.env.REDDIT_REMOTE_DELETE_ENABLED;
    delete process.env.REDDIT_REPOST_ENABLED;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('enforces least-privilege scopes by default and gates optional scopes', () => {
    expect(getRedditRequestedScopes()).toEqual(['identity', 'submit', 'read']);
    expect(adapter.authConfig.scopes).toEqual(['identity', 'submit', 'read']);

    const authUrl = new URL(adapter.getAuthUrl('state-123'));
    expect(authUrl.searchParams.get('scope')).toBe('identity submit read');

    process.env.REDDIT_SUBREDDIT_PUBLISHING_ENABLED = 'true';
    expect(getRedditRequestedScopes()).toEqual(['identity', 'submit', 'read', 'mysubreddits']);

    process.env.REDDIT_REMOTE_DELETE_ENABLED = 'true';
    expect(getRedditRequestedScopes()).toEqual([
      'identity',
      'submit',
      'read',
      'mysubreddits',
      'edit',
    ]);
  });

  it('validates configurable User-Agent and never assumes /u/unool_app ownership', () => {
    expect(isCompliantRedditUserAgent(TEST_UA)).toBe(true);
    expect(isCompliantRedditUserAgent('Unool/1.0.0')).toBe(false);
    expect(isCompliantRedditUserAgent('web:unool:1.0.0 (by /u/UNCONFIGURED_REDDIT_USERNAME)')).toBe(false);

    delete process.env.REDDIT_USER_AGENT;
    const fallback = resolveRedditUserAgent();
    expect(fallback.configured).toBe(false);
    expect(fallback.compliant).toBe(false);
    expect(fallback.userAgent).not.toContain('unool_app');
    expect(fallback.userAgent).toContain('UNCONFIGURED_REDDIT_USERNAME');
  });

  it('sends the compliant configurable User-Agent on EVERY Reddit endpoint', async () => {
    process.env.REDDIT_REMOTE_DELETE_ENABLED = 'true';
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.includes('/access_token')) {
        return mockJsonResponse({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
      }
      if (target.includes('/revoke_token')) {
        return new Response(null, { status: 204 });
      }
      if (target.includes('/api/v1/me')) {
        return mockJsonResponse({ id: 'u1', name: 'creator_handle', icon_img: 'https://img/a.png?x=1' });
      }
      if (target.includes('/api/submit')) {
        return mockJsonResponse({ json: { errors: [], data: { id: 'abc123', url: 'https://reddit.com/u/creator_handle/comments/abc123/' } } });
      }
      if (target.includes('/api/del')) {
        return mockJsonResponse({});
      }
      if (target.includes('/by_id/')) {
        return mockJsonResponse({ data: { children: [{ data: { ups: 12, num_comments: 3, upvote_ratio: 0.9 } }] } });
      }
      return mockJsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    await adapter.exchangeCodeForToken('code-1');
    await adapter.refreshAccessToken('ref-1');
    await adapter.revokeToken('ref-1', 'refresh_token');
    await adapter.getUserProfile('acc-1');
    await adapter.publish('acc-1', { content: 'Hello\nBody text', username: 'creator_handle' });
    await adapter.deletePost('acc-1', 'abc123');
    await adapter.getEngagement('acc-1', 'abc123');

    expect(fetchMock).toHaveBeenCalledTimes(7);
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit | undefined;
      const headers = new Headers(init?.headers);
      expect(headers.get('User-Agent')).toBe(TEST_UA);
      expect(headers.get('User-Agent')).not.toBe('Unool/1.0.0');
    }
  });

  it('tracks X-Ratelimit headers, retries short 429s, and throws RateLimitedError on long windows', async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return mockJsonResponse(
          { message: 'Too Many Requests' },
          429,
          { 'Retry-After': '0', 'X-Ratelimit-Remaining': '0', 'X-Ratelimit-Reset': '0' }
        );
      }
      return mockJsonResponse(
        { id: 'u1', name: 'creator_handle' },
        200,
        { 'X-Ratelimit-Used': '5', 'X-Ratelimit-Remaining': '95', 'X-Ratelimit-Reset': '60' }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const profile = await adapter.getUserProfile('acc-1');
    expect(profile.username).toBe('creator_handle');
    expect(callCount).toBe(2);
    expect(getRedditRateLimitState().remaining).toBe(95);
    expect(getRedditRateLimitState().used).toBe(5);

    // Now simulate exhausted window with long reset (> 5s maxWaitMs)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        mockJsonResponse(
          { message: 'Rate limited' },
          429,
          { 'Retry-After': '30', 'X-Ratelimit-Remaining': '0', 'X-Ratelimit-Reset': '30' }
        )
      )
    );
    await expect(adapter.getUserProfile('acc-1')).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('preserves profile text posting and derives clean title/body', async () => {
    const fetchMock = vi.fn(async () =>
      mockJsonResponse({
        json: {
          errors: [],
          data: { id: 'post99', url: 'https://reddit.com/user/demo_user/comments/post99/' },
        },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await adapter.publish('acc-1', {
      username: 'demo_user',
      content: 'First line title\n\nSecond paragraph body',
    });

    expect(res.platformPostId).toBe('post99');
    const body = new URLSearchParams(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body.get('sr')).toBe('u_demo_user');
    expect(body.get('kind')).toBe('self');
    expect(body.get('title')).toBe('First line title');
    expect(body.get('text')).toBe('Second paragraph body');
  });

  it('blocks unsupported media uploads and unapproved subreddit publishing cleanly', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      adapter.publish('acc-1', {
        username: 'demo_user',
        content: 'Post with image',
        mediaUrls: ['https://cdn.example.com/pic.png'],
      })
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      adapter.publish('acc-1', {
        username: 'demo_user',
        content: 'Subreddit attempt',
        redditOptions: { targetType: 'subreddit', subreddit: 'typescript', title: 'Hello' },
      })
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(adapter.listSubscribedSubreddits('acc-1')).rejects.toBeInstanceOf(ValidationError);
    expect(fetchMock).not.toHaveBeenCalled();

    // When explicitly enabled in env, subreddit submission works
    process.env.REDDIT_SUBREDDIT_PUBLISHING_ENABLED = 'true';
    const srFetch = vi.fn(async () =>
      mockJsonResponse({
        json: { errors: [], data: { id: 'sr1', url: 'https://reddit.com/r/typescript/comments/sr1/' } },
      })
    );
    vi.stubGlobal('fetch', srFetch);

    const okRes = await adapter.publish('acc-1', {
      username: 'demo_user',
      content: 'Subreddit body',
      redditOptions: { targetType: 'subreddit', subreddit: 'r/typescript', title: 'Approved Post' },
    });
    expect(okRes.platformPostId).toBe('sr1');
    const srBody = new URLSearchParams(String((srFetch.mock.calls[0][1] as RequestInit).body));
    expect(srBody.get('sr')).toBe('typescript');
    expect(srBody.get('title')).toBe('Approved Post');
  });

  it('gates remote post deletion behind REDDIT_REMOTE_DELETE_ENABLED and separates 401 vs 403', async () => {
    expect(supportsRemotePostDeletion('reddit')).toBe(false);
    await expect(adapter.deletePost('acc-1', 'abc123')).rejects.toBeInstanceOf(AuthenticationError);

    process.env.REDDIT_REMOTE_DELETE_ENABLED = 'true';
    expect(supportsRemotePostDeletion('reddit')).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => mockJsonResponse({ message: 'Unauthorized' }, 401)));
    await expect(adapter.deletePost('acc-1', 'abc123')).rejects.toBeInstanceOf(TokenExpiredError);

    vi.stubGlobal('fetch', vi.fn(async () => mockJsonResponse({ message: 'Forbidden' }, 403)));
    await expect(adapter.deletePost('acc-1', 'abc123')).rejects.toBeInstanceOf(AuthenticationError);
  });

  it('calls Reddit revoke_token with Basic Auth and token_type_hint', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await adapter.revokeToken('secret-refresh-token', 'refresh_token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://www.reddit.com/api/v1/revoke_token');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe(
      `Basic ${Buffer.from('test-client-id:test-client-secret').toString('base64')}`
    );
    expect(headers.get('User-Agent')).toBe(TEST_UA);
    const body = new URLSearchParams(String(init.body));
    expect(body.get('token')).toBe('secret-refresh-token');
    expect(body.get('token_type_hint')).toBe('refresh_token');
  });

  it('detects Reddit-side removal/deletion inside getEngagement', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => mockJsonResponse({ data: { children: [] } })));
    await expect(adapter.getEngagement('acc-1', 'deleted1')).resolves.toMatchObject({
      _redditRemoved: true,
      _removedReason: 'not_found_upstream',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        mockJsonResponse({
          data: {
            children: [{ data: { author: '[deleted]', selftext: '[deleted]', ups: 0, num_comments: 0 } }],
          },
        })
      )
    );
    await expect(adapter.getEngagement('acc-1', 'deleted2')).resolves.toMatchObject({
      _redditRemoved: true,
      _removedReason: 'deleted_by_author',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        mockJsonResponse({
          data: {
            children: [
              { data: { author: 'creator', selftext: '[removed]', removed_by_category: 'moderator' } },
            ],
          },
        })
      )
    );
    await expect(adapter.getEngagement('acc-1', 'removed3')).resolves.toMatchObject({
      _redditRemoved: true,
      _removedReason: 'moderator',
    });
  });
});
