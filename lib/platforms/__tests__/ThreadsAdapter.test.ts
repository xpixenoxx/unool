import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ThreadsAdapter, threadsAdapter } from '../ThreadsAdapter';
import { MediaProcessingPendingError } from '../adapter';
import { TokenExpiredError, AuthenticationError } from '@/lib/utils/retry';

describe('ThreadsAdapter - getEngagement', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('fetches and aggregates Threads post insights accurately', async () => {
    const mockApiResponse = {
      data: [
        { name: 'likes', values: [{ value: 35 }] },
        { name: 'replies', values: [{ value: 7 }] },
        { name: 'reposts', values: [{ value: 4 }] },
        { name: 'quotes', values: [{ value: 2 }] },
        { name: 'views', values: [{ value: 620 }] },
      ],
    };

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockApiResponse,
      headers: new Headers(),
    } as unknown as Response);

    const result = await threadsAdapter.getEngagement('mock_token', '178912345678901');

    expect(result.likes).toBe(35);
    expect(result.comments).toBe(7);
    expect(result.replies).toBe(7);
    expect(result.reposts).toBe(4);
    expect(result.quotes).toBe(2);
    expect(result.shares).toBe(6); // 4 reposts + 2 quotes
    expect(result.views).toBe(620);
    expect(result.totalInteractions).toBe(48); // 35 + 7 + 6
  });

  it('handles fallback gracefully when first candidate returns 400 (e.g. shares in-development)', async () => {
    let callCount = 0;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      callCount++;
      // First attempt with 'shares' metric fails with 400
      if (url.includes('shares')) {
        return {
          ok: false,
          status: 400,
          text: async () => '{"error":{"message":"Invalid metric: shares"}}',
          headers: new Headers(),
        } as unknown as Response;
      }

      // Second candidate (without shares) succeeds
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { name: 'likes', values: [{ value: 12 }] },
            { name: 'replies', values: [{ value: 3 }] },
            { name: 'reposts', values: [{ value: 2 }] },
            { name: 'quotes', values: [{ value: 1 }] },
            { name: 'views', values: [{ value: 180 }] },
          ],
        }),
        headers: new Headers(),
      } as unknown as Response;
    });

    const result = await threadsAdapter.getEngagement('mock_token', '178912345678902');

    expect(callCount).toBeGreaterThanOrEqual(2);
    expect(result.likes).toBe(12);
    expect(result.comments).toBe(3);
    expect(result.shares).toBe(3); // 2 reposts + 1 quote
    expect(result.views).toBe(180);
    expect(result.totalInteractions).toBe(18);
  });

  it('throws TokenExpiredError when response status is 401 or 403', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => '{"error":{"message":"Error validating access token"}}',
      headers: new Headers(),
    } as unknown as Response);

    await expect(
      threadsAdapter.getEngagement('expired_token', '178912345678903')
    ).rejects.toThrow(TokenExpiredError);
  });

  it('throws immediately on HTTP 403 (AuthenticationError) without trying fallback candidates', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => '{"error":{"message":"Permissions error"}}',
      headers: new Headers(),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    await expect(
      threadsAdapter.getEngagement('forbidden_token', '178912345678905')
    ).rejects.toThrow(AuthenticationError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws lastError when all metric candidates fail instead of returning fake zeros', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => '{"error":{"message":"Unsupported metric"}}',
      headers: new Headers(),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    await expect(
      threadsAdapter.getEngagement('mock_token', '178912345678906')
    ).rejects.toThrow(/Unsupported metric/);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('handles empty data array (repost facade or no metrics) safely', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [] }),
      headers: new Headers(),
    } as unknown as Response);

    const result = await threadsAdapter.getEngagement('mock_token', '178912345678904');

    expect(result.likes).toBe(0);
    expect(result.comments).toBe(0);
    expect(result.shares).toBe(0);
    expect(result.views).toBe(0);
    expect(result.totalInteractions).toBe(0);
  });
});

describe('ThreadsAdapter - authConfig & getAuthUrl', () => {
  it('includes all required Threads OAuth scopes including threads_manage_mentions and threads_delete', () => {
    const expectedScopes = [
      'threads_basic',
      'threads_content_publish',
      'threads_manage_replies',
      'threads_read_replies',
      'threads_manage_mentions',
      'threads_manage_insights',
      'threads_delete',
    ];

    expect(threadsAdapter.authConfig.scopes).toEqual(expectedScopes);

    const authUrl = threadsAdapter.getAuthUrl('test_state', 'https://example.com/api/auth/platform/callback');
    const parsed = new URL(authUrl);
    expect(parsed.origin + parsed.pathname).toBe('https://threads.net/oauth/authorize');
    expect(parsed.searchParams.get('scope')).toBe(expectedScopes.join(','));
    expect(parsed.searchParams.get('force_reauth')).toBe('true');
    expect(parsed.searchParams.get('state')).toBe('test_state');
  });
});

describe('ThreadsAdapter - getMediaContext', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns full context including text, username, repliedToId, and rootPostId', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'reply_999',
        text: 'Does this support WebGL export?',
        username: 'alice',
        media_type: 'TEXT_POST',
        permalink: 'https://www.threads.com/@alice/post/abc',
        replied_to: { id: 'comment_555' },
        root_post: { id: 'root_111' },
      }),
      headers: new Headers(),
    } as unknown as Response);

    const ctx = await threadsAdapter.getMediaContext('mock_token', 'reply_999');
    expect(ctx).toEqual({
      id: 'reply_999',
      text: 'Does this support WebGL export?',
      username: 'alice',
      mediaType: 'TEXT_POST',
      permalink: 'https://www.threads.com/@alice/post/abc',
      repliedToId: 'comment_555',
      rootPostId: 'root_111',
    });
  });

  it('falls back to minimal fields on HTTP 400 when replied_to/root_post are unsupported on top-level posts', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('replied_to')) {
        return {
          ok: false,
          status: 400,
          text: async () => '{"error":{"message":"Unsupported field replied_to"}}',
          headers: new Headers(),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'root_111',
          text: 'Launching our new 3D shader library today!',
          username: 'creator',
          media_type: 'IMAGE',
          permalink: 'https://www.threads.com/@creator/post/xyz',
        }),
        headers: new Headers(),
      } as unknown as Response;
    });
    globalThis.fetch = fetchMock;

    const ctx = await threadsAdapter.getMediaContext('mock_token', 'root_111');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ctx).toEqual({
      id: 'root_111',
      text: 'Launching our new 3D shader library today!',
      username: 'creator',
      mediaType: 'IMAGE',
      permalink: 'https://www.threads.com/@creator/post/xyz',
      repliedToId: undefined,
      rootPostId: undefined,
    });
  });

  it('returns null gracefully on HTTP 403 or API errors without throwing', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => '{"error":{"message":"Forbidden"}}',
      headers: new Headers(),
    } as unknown as Response);

    const ctx = await threadsAdapter.getMediaContext('mock_token', 'private_post_1');
    expect(ctx).toBeNull();
  });

  it('throws MediaProcessingPendingError when Threads video container stays IN_PROGRESS', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/me/threads')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'th_cont_1' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/th_cont_1?fields=status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'IN_PROGRESS' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, headers: new Headers() } as unknown as Response;
    });

    const adapter = new ThreadsAdapter({ videoPollDelaysMs: [0, 0] });
    let caught: unknown;
    try {
      await adapter.publish('th_tok', {
        content: 'Threads video',
        mediaUrls: ['https://cdn.unool.co/clip.mp4'],
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(MediaProcessingPendingError);
    expect((caught as MediaProcessingPendingError).pendingMedia).toMatchObject({
      mediaId: 'th_cont_1',
      platform: 'threads',
      attempt: 1,
    });
  });

  it('resumes pending Threads video container without creating a duplicate container', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes('/th_cont_resume?fields=status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'FINISHED' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.endsWith('/me/threads_publish')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'th_post_resumed' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/th_post_resumed?fields=permalink')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ permalink: 'https://www.threads.net/@u/post/xyz' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, headers: new Headers() } as unknown as Response;
    });

    const adapter = new ThreadsAdapter({ videoPollDelaysMs: [0, 0] });
    const res = await adapter.publish('th_tok', {
      content: 'Threads video',
      mediaUrls: ['https://cdn.unool.co/clip.mp4'],
      pendingMedia: {
        mediaId: 'th_cont_resume',
        platform: 'threads',
        attempt: 1,
        createdAt: new Date().toISOString(),
      },
    });

    expect(res.platformPostId).toBe('th_post_resumed');
    expect(res.platformUrl).toBe('https://www.threads.net/@u/post/xyz');
    expect(calledUrls.some((u) => u.endsWith('/me/threads'))).toBe(false);
  });

  it('publishes a carousel with an extensionless video identified via mediaItems[i].type', async () => {
    const createBodies: URLSearchParams[] = [];
    let containerSeq = 0;

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/me/threads')) {
        createBodies.push(new URLSearchParams(String(init?.body || '')));
        containerSeq += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: `th_c_${containerSeq}` }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('?fields=status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'FINISHED' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.endsWith('/me/threads_publish')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'th_carousel_post' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      if (url.includes('/th_carousel_post?fields=permalink')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ permalink: 'https://www.threads.net/@u/post/carousel' }),
          headers: new Headers(),
        } as unknown as Response;
      }
      return { ok: false, status: 404, headers: new Headers() } as unknown as Response;
    });

    const adapter = new ThreadsAdapter({ videoPollDelaysMs: [0], defaultPollDelaysMs: [0] });
    const res = await adapter.publish('th_tok', {
      content: 'Mixed carousel',
      mediaUrls: ['https://cdn.unool.co/media/img1', 'https://cdn.unool.co/media/vid123'],
      mediaItems: [
        { url: 'https://cdn.unool.co/media/img1', type: 'image' },
        { url: 'https://cdn.unool.co/media/vid123', type: 'video' },
      ],
    });

    expect(res.platformPostId).toBe('th_carousel_post');
    expect(createBodies).toHaveLength(3);
    expect(createBodies[0].get('media_type')).toBe('IMAGE');
    expect(createBodies[0].get('image_url')).toBe('https://cdn.unool.co/media/img1');
    expect(createBodies[0].get('is_carousel_item')).toBe('true');

    expect(createBodies[1].get('media_type')).toBe('VIDEO');
    expect(createBodies[1].get('video_url')).toBe('https://cdn.unool.co/media/vid123');
    expect(createBodies[1].get('is_carousel_item')).toBe('true');

    expect(createBodies[2].get('media_type')).toBe('CAROUSEL');
    expect(createBodies[2].get('children')).toBe('th_c_1,th_c_2');
  });
});
