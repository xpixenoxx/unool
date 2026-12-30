import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockConfig = vi.hoisted(() => ({
  PINTEREST_USE_SANDBOX: false,
  PINTEREST_CLIENT_ID: '1618331',
  PINTEREST_CLIENT_SECRET: 'secret_abc',
  PINTEREST_REDIRECT_URI: 'https://unool.co/api/auth/platform/callback',
  NEXT_PUBLIC_APP_URL: 'https://unool.co',
}));

vi.mock('@/lib/config/schema', () => ({ config: mockConfig }));

import { PinterestAdapter } from '../PinterestAdapter';
import { MediaProcessingPendingError } from '../adapter';
import { TokenExpiredError } from '@/lib/utils/retry';

describe('PinterestAdapter', () => {
  const originalFetch = globalThis.fetch;
  const originalSandboxEnv = process.env.PINTEREST_USE_SANDBOX;

  beforeEach(() => {
    vi.restoreAllMocks();
    mockConfig.PINTEREST_USE_SANDBOX = false;
    delete process.env.PINTEREST_USE_SANDBOX;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mockConfig.PINTEREST_USE_SANDBOX = false;
    if (originalSandboxEnv === undefined) {
      delete process.env.PINTEREST_USE_SANDBOX;
    } else {
      process.env.PINTEREST_USE_SANDBOX = originalSandboxEnv;
    }
  });

  it('uses api-sandbox.pinterest.com/v5/oauth/token when sandbox mode is enabled', async () => {
    mockConfig.PINTEREST_USE_SANDBOX = true;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'sandbox_access',
        refresh_token: 'sandbox_refresh',
        expires_in: 2592000,
        scope: 'user_accounts:read pins:read pins:write boards:read boards:write',
      }),
      headers: new Headers(),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter();
    await adapter.exchangeCodeForToken('auth_code_123');
    await adapter.refreshAccessToken('sandbox_refresh');

    expect(fetchMock.mock.calls[0][0]).toBe('https://api-sandbox.pinterest.com/v5/oauth/token');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api-sandbox.pinterest.com/v5/oauth/token');
  });

  it('uses api.pinterest.com/v5/oauth/token in production mode', async () => {
    mockConfig.PINTEREST_USE_SANDBOX = false;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'prod_access',
        refresh_token: 'prod_refresh',
        expires_in: 2592000,
      }),
      headers: new Headers(),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter();
    await adapter.exchangeCodeForToken('auth_code_prod');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.pinterest.com/v5/oauth/token');
  });

  it('maps accountType and profileUrl fallback in getUserProfile', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'u123',
        username: 'unoolapp',
        account_type: 'BUSINESS',
        profile_image: 'https://i.pinimg.com/avatar.png',
      }),
      headers: new Headers(),
    } as unknown as Response);

    const adapter = new PinterestAdapter();
    const profile = await adapter.getUserProfile('tok');

    expect(profile).toEqual({
      platformUserId: 'u123',
      username: 'unoolapp',
      displayName: 'unoolapp',
      profileUrl: 'https://www.pinterest.com/unoolapp/',
      avatarUrl: 'https://i.pinimg.com/avatar.png',
      accountType: 'BUSINESS',
    });
  });

  it('supports listBoards, createBoard, updateBoard, deleteBoard', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          items: [{ id: 'b1', name: 'Design', privacy: 'PUBLIC', pin_count: 12, media: { image_cover_url: 'https://img/b1.jpg' } }],
          bookmark: 'next_page',
        }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: 'b2', name: 'Launches', description: 'Product launches', privacy: 'SECRET' }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'b2', name: 'Launches v2', privacy: 'PUBLIC' }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 204,
        headers: new Headers(),
      });
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter();
    const listed = await adapter.listBoards('tok');
    expect(listed.bookmark).toBe('next_page');
    expect(listed.items[0]).toEqual({
      id: 'b1',
      name: 'Design',
      description: undefined,
      privacy: 'PUBLIC',
      pinCount: 12,
      mediaUrl: 'https://img/b1.jpg',
    });

    const created = await adapter.createBoard('tok', { name: 'Launches', description: 'Product launches', privacy: 'SECRET' });
    expect(created.id).toBe('b2');
    expect(created.privacy).toBe('SECRET');

    const updated = await adapter.updateBoard('tok', 'b2', { name: 'Launches v2', privacy: 'PUBLIC' });
    expect(updated.name).toBe('Launches v2');

    await adapter.deleteBoard('tok', 'b2');
    expect(fetchMock.mock.calls[3][0]).toBe('https://api.pinterest.com/v5/boards/b2');
    expect(fetchMock.mock.calls[3][1].method).toBe('DELETE');
  });

  it('supports listPins and updatePin', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          items: [{ id: 'p1', title: 'Old title', board_id: 'b1', media: { images: { '600x': { url: 'https://img/p1.jpg' } } } }],
        }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'p1', title: 'New title', alt_text: 'Updated alt', link: 'https://unool.co/post' }),
        headers: new Headers(),
      });
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter();
    const pins = await adapter.listPins('tok', { boardId: 'b1' });
    expect(fetchMock.mock.calls[0][0]).toContain('/boards/b1/pins');
    expect(pins.items[0].mediaUrl).toBe('https://img/p1.jpg');

    const updated = await adapter.updatePin('tok', 'p1', {
      title: 'New title',
      altText: 'Updated alt',
      link: 'https://unool.co/post',
    });
    expect(updated.title).toBe('New title');
    const patchBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(patchBody.alt_text).toBe('Updated alt');
    expect(patchBody.link).toBe('https://unool.co/post');
  });

  it('skips GET /v5/boards when explicit boardId is provided and sends title/link/altText', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ id: 'pin_99' }),
      headers: new Headers(),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter();
    const result = await adapter.publish('tok', {
      content: 'First line ignored for title\nMore description here',
      mediaUrls: ['https://cdn.unool.co/pin.jpg'],
      pinterestOptions: {
        boardId: 'board_custom',
        title: 'Custom Pin Title',
        link: 'https://unool.co/launch',
        altText: 'Screenshot of Unool launch',
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.pinterest.com/v5/pins');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toEqual({
      board_id: 'board_custom',
      title: 'Custom Pin Title',
      description: 'First line ignored for title\nMore description here',
      link: 'https://unool.co/launch',
      alt_text: 'Screenshot of Unool launch',
      media_source: {
        source_type: 'image_url',
        url: 'https://cdn.unool.co/pin.jpg',
      },
    });
    expect(result.platformPostId).toBe('pin_99');
  });

  it('auto-creates "Unool" board when boardId is omitted and no boards exist', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ items: [] }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: 'auto_board_1', name: 'Unool' }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: 'pin_auto' }),
        headers: new Headers(),
      });
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter();
    await adapter.publish('tok', {
      content: 'Hello Pinterest',
      mediaUrls: ['https://cdn.unool.co/a.jpg'],
    });

    expect(fetchMock.mock.calls[1][0]).toBe('https://api.pinterest.com/v5/boards');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).board_id).toBe('auto_board_1');
  });

  it('creates a carousel pin with multiple_image_urls clamped to max 5 images', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ id: 'pin_carousel' }),
      headers: new Headers(),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter();
    await adapter.publish('tok', {
      content: 'Carousel post',
      mediaItems: [1, 2, 3, 4, 5, 6].map((n) => ({ url: `https://cdn.unool.co/${n}.jpg`, type: 'image' as const })),
      pinterestOptions: {
        boardId: 'board_1',
        link: 'https://unool.co/carousel',
      },
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.media_source.source_type).toBe('multiple_image_urls');
    expect(body.media_source.items).toHaveLength(5);
    expect(body.media_source.items[0].url).toBe('https://cdn.unool.co/1.jpg');
    expect(body.media_source.items[4].url).toBe('https://cdn.unool.co/5.jpg');
    expect(body.media_source.items[0].link).toBe('https://unool.co/carousel');
  });

  it('runs 4-step video upload without Authorization header on S3 POST', async () => {
    const fetchMock = vi.fn()
      // 1. POST /v5/media
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          media_id: 'med_777',
          upload_url: 'https://pinterest-media-upload.s3.amazonaws.com/',
          upload_parameters: {
            key: 'uploads/med_777',
            policy: 'abc',
            'x-amz-signature': 'sig',
          },
        }),
        headers: new Headers(),
      })
      // 2. GET video binary
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'video/mp4' }),
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      })
      // 3. POST S3 upload_url
      .mockResolvedValueOnce({
        ok: true,
        status: 204,
        text: async () => '',
        headers: new Headers(),
      })
      // 4. Poll GET /v5/media/med_777 (processing)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ media_id: 'med_777', status: 'processing' }),
        headers: new Headers(),
      })
      // 5. Poll GET /v5/media/med_777 (succeeded)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ media_id: 'med_777', status: 'succeeded' }),
        headers: new Headers(),
      })
      // 6. POST /v5/pins
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: 'pin_vid' }),
        headers: new Headers(),
      });
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter({ videoPollIntervalMs: 0, videoMaxPollAttempts: 5 });
    const res = await adapter.publish('tok', {
      content: 'My video pin',
      mediaItems: [{ url: 'https://cdn.unool.co/demo.mp4', type: 'video' }],
      pinterestOptions: {
        boardId: 'board_vid',
        coverImageUrl: 'https://cdn.unool.co/cover.jpg',
      },
    });

    expect(res.platformPostId).toBe('pin_vid');
    // S3 upload call (index 2) must NOT include Authorization header, and file must be last key in FormData
    const s3Call = fetchMock.mock.calls[2];
    expect(s3Call[0]).toBe('https://pinterest-media-upload.s3.amazonaws.com/');
    expect(s3Call[1].headers).toBeUndefined();
    const formKeys = Array.from((s3Call[1].body as FormData).keys());
    expect(formKeys).toEqual(['key', 'policy', 'x-amz-signature', 'file']);

    const pinBody = JSON.parse(fetchMock.mock.calls[5][1].body);
    expect(pinBody.media_source).toEqual({
      source_type: 'video_id',
      media_id: 'med_777',
      cover_image_url: 'https://cdn.unool.co/cover.jpg',
    });
  });

  it('surfaces friendly Trial Access message on error code 29 and throws TokenExpiredError on 401', async () => {
    const adapter = new PinterestAdapter();

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ code: 29, message: 'Trial access denied' }),
      headers: new Headers(),
    } as unknown as Response);

    await expect(
      adapter.publish('tok', {
        content: 'Pin',
        mediaUrls: ['https://cdn.unool.co/a.jpg'],
        pinterestOptions: { boardId: 'b1' },
      })
    ).rejects.toThrow(/Trial Access/);

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => 'Unauthorized',
      headers: new Headers(),
    } as unknown as Response);

    await expect(adapter.listBoards('expired_tok')).rejects.toBeInstanceOf(TokenExpiredError);
  });

  it('throws MediaProcessingPendingError when video is still processing after inline polls', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          media_id: 'med_pending_1',
          upload_url: 'https://pinterest-media-upload.s3.amazonaws.com/',
          upload_parameters: { key: 'uploads/med_pending_1' },
        }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'video/mp4' }),
        arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 204,
        text: async () => '',
        headers: new Headers(),
      })
      .mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ media_id: 'med_pending_1', status: 'processing' }),
        headers: new Headers(),
      });
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter({ videoPollIntervalMs: 0, videoMaxPollAttempts: 2 });
    let caught: unknown;
    try {
      await adapter.publish('tok', {
        content: 'Slow video pin',
        mediaItems: [{ url: 'https://cdn.unool.co/slow.mp4', type: 'video' }],
        pinterestOptions: { boardId: 'board_slow' },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(MediaProcessingPendingError);
    expect((caught as MediaProcessingPendingError).pendingMedia).toMatchObject({
      mediaId: 'med_pending_1',
      platform: 'pinterest',
      boardId: 'board_slow',
      attempt: 1,
    });
  });

  it('resumes pending video media without re-registering or re-uploading binary to S3', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ media_id: 'med_resume_1', status: 'succeeded' }),
        headers: new Headers(),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: 'pin_resumed' }),
        headers: new Headers(),
      });
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter({ videoPollIntervalMs: 0, videoMaxPollAttempts: 2 });
    const res = await adapter.publish('tok', {
      content: 'Resumed video pin',
      mediaItems: [{ url: 'https://cdn.unool.co/slow.mp4', type: 'video' }],
      pendingMedia: {
        mediaId: 'med_resume_1',
        platform: 'pinterest',
        boardId: 'board_resumed',
        attempt: 1,
        createdAt: new Date().toISOString(),
      },
    });

    expect(res.platformPostId).toBe('pin_resumed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.pinterest.com/v5/media/med_resume_1');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.pinterest.com/v5/pins');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).board_id).toBe('board_resumed');
  });

  it('throws a regular Error (not MediaProcessingPendingError) when Pinterest reports status failed', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ media_id: 'med_fail_1', status: 'failed' }),
      headers: new Headers(),
    });
    globalThis.fetch = fetchMock;

    const adapter = new PinterestAdapter({ videoPollIntervalMs: 0, videoMaxPollAttempts: 2 });
    let caught: unknown;
    try {
      await adapter.publish('tok', {
        content: 'Failed video pin',
        mediaItems: [{ url: 'https://cdn.unool.co/bad.mp4', type: 'video' }],
        pendingMedia: {
          mediaId: 'med_fail_1',
          platform: 'pinterest',
          boardId: 'board_fail',
          attempt: 1,
          createdAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(MediaProcessingPendingError);
    expect((caught as Error).message).toContain('Pinterest video processing failed for media med_fail_1');
  });
});
