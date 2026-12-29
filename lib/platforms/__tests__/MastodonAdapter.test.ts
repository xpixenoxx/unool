import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockValidateExternalInstanceUrl, mockValidateUrlForFetch } = vi.hoisted(() => ({
  mockValidateExternalInstanceUrl: vi.fn(),
  mockValidateUrlForFetch: vi.fn(),
}));

vi.mock('@/lib/auth/platform-connect', () => ({
  validateExternalInstanceUrl: mockValidateExternalInstanceUrl,
}));

vi.mock('@/lib/utils/url-validation', () => ({
  validateUrlForFetch: mockValidateUrlForFetch,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { MastodonAdapter } from '../MastodonAdapter';

function makeMp4Bytes(extraSize = 64): Uint8Array {
  const buf = new Uint8Array(12 + extraSize);
  // ISO BMFF ftyp box: [size][ftyp][isom]
  buf.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0);
  return buf;
}

function makeJpegBytes(width = 1080, height = 1080): Uint8Array {
  const buf = new Uint8Array(16);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xc0;
  buf[4] = 0x00;
  buf[5] = 0x0b;
  buf[6] = 0x08;
  buf[7] = (height >> 8) & 0xff;
  buf[8] = height & 0xff;
  buf[9] = (width >> 8) & 0xff;
  buf[10] = width & 0xff;
  buf[11] = 0x03;
  return buf;
}

describe('MastodonAdapter media upload', () => {
  const originalFetch = globalThis.fetch;
  const adapter = new MastodonAdapter();

  beforeEach(() => {
    vi.clearAllMocks();
    mockValidateExternalInstanceUrl.mockResolvedValue({
      ok: true,
      origin: 'https://mastodon.social',
    });
    mockValidateUrlForFetch.mockResolvedValue({ allowed: true });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('uploads video with real filename/MIME and polls GET /api/v1/media/{id} until ready before posting', async () => {
    vi.useFakeTimers();
    const token = JSON.stringify({ instanceUrl: 'mastodon.social', accessToken: 'tok-123' });
    let capturedForm: FormData | null = null;
    const callOrder: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v2/instance')) {
        return new Response(
          JSON.stringify({
            configuration: {
              media_attachments: {
                image_size_limit: 16 * 1024 * 1024,
                video_size_limit: 40 * 1024 * 1024,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://cdn.unool.co/uploads/demo') {
        callOrder.push('download_video');
        return new Response(makeMp4Bytes(), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        });
      }
      if (url.endsWith('/api/v2/media')) {
        callOrder.push('upload_media');
        capturedForm = init?.body as FormData;
        return new Response(JSON.stringify({ id: 'med-99', url: null }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/media/med-99')) {
        const prevPolls = callOrder.filter((c) => c === 'poll_media').length;
        callOrder.push('poll_media');
        if (prevPolls === 0) {
          return new Response('', { status: 206 });
        }
        return new Response(
          JSON.stringify({ id: 'med-99', url: 'https://files.mastodon.social/med-99.mp4' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/v1/statuses')) {
        callOrder.push('create_status');
        return new Response(
          JSON.stringify({
            id: 'st-1',
            url: 'https://mastodon.social/@user/st-1',
            created_at: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const promise = adapter.publish(token, {
      content: 'Check out our video!',
      mediaUrls: ['https://cdn.unool.co/uploads/demo'],
      mediaItems: [{ url: 'https://cdn.unool.co/uploads/demo', type: 'video' }],
    });

    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res.platformPostId).toBe('st-1');
    const uploadedFile = capturedForm?.get('file') as File;
    expect(uploadedFile).toBeTruthy();
    expect(uploadedFile.name).toBe('video.mp4');
    expect(uploadedFile.type).toBe('video/mp4');
    expect(callOrder).toEqual([
      'download_video',
      'upload_media',
      'poll_media',
      'poll_media',
      'create_status',
    ]);
  });

  it('uploads image with filename and alt description, and selects only the video when mixed with images', async () => {
    const token = JSON.stringify({ instanceUrl: 'mastodon-img.example', accessToken: 'tok-456' });
    const uploadedFiles: Array<{ name: string; type: string; desc: string | null }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v2/instance')) {
        return new Response(JSON.stringify({}), { status: 404 });
      }
      if (url === 'https://cdn.unool.co/uploads/photo.jpg') {
        return new Response(makeJpegBytes(), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      if (url === 'https://cdn.unool.co/uploads/clip.mp4') {
        return new Response(makeMp4Bytes(), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        });
      }
      if (url.endsWith('/api/v2/media')) {
        const fd = init?.body as FormData;
        const file = fd.get('file') as File;
        uploadedFiles.push({
          name: file.name,
          type: file.type,
          desc: (fd.get('description') as string | null) ?? null,
        });
        return new Response(
          JSON.stringify({ id: `med-${uploadedFiles.length}`, url: 'https://files.example/ok' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/v1/statuses')) {
        return new Response(
          JSON.stringify({
            id: 'st-2',
            url: 'https://mastodon-img.example/@u/st-2',
            created_at: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    // Image with alt text
    await adapter.publish(token, {
      content: 'Photo post',
      mediaUrls: ['https://cdn.unool.co/uploads/photo.jpg'],
      mediaItems: [{ url: 'https://cdn.unool.co/uploads/photo.jpg', type: 'image', alt: 'Team photo' }],
    });
    expect(uploadedFiles).toEqual([{ name: 'image.jpg', type: 'image/jpeg', desc: 'Team photo' }]);

    // Mixed video + image -> uploads ONLY the video
    uploadedFiles.length = 0;
    await adapter.publish(token, {
      content: 'Mixed post',
      mediaUrls: ['https://cdn.unool.co/uploads/photo.jpg', 'https://cdn.unool.co/uploads/clip.mp4'],
      mediaItems: [
        { url: 'https://cdn.unool.co/uploads/photo.jpg', type: 'image' },
        { url: 'https://cdn.unool.co/uploads/clip.mp4', type: 'video' },
      ],
    });
    expect(uploadedFiles).toEqual([{ name: 'video.mp4', type: 'video/mp4', desc: null }]);
  });

  it('surfaces real Mastodon 422 errors and rejects videos exceeding instance size limit', async () => {
    mockValidateExternalInstanceUrl.mockResolvedValue({
      ok: true,
      origin: 'https://mastodon-err.example',
    });
    const token = JSON.stringify({ instanceUrl: 'mastodon-err.example', accessToken: 'tok-789' });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v2/instance')) {
        return new Response(
          JSON.stringify({
            configuration: {
              media_attachments: {
                image_size_limit: 1024 * 1024,
                video_size_limit: 500, // tiny limit for fast test
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://cdn.unool.co/uploads/big.mp4') {
        return new Response(makeMp4Bytes(600), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        });
      }
      if (url === 'https://cdn.unool.co/uploads/bad.jpg') {
        return new Response(makeJpegBytes(), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        });
      }
      if (url.endsWith('/api/v2/media')) {
        return new Response(JSON.stringify({ error: 'File content type is invalid' }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await expect(
      adapter.publish(token, {
        content: 'Too big video',
        mediaUrls: ['https://cdn.unool.co/uploads/big.mp4'],
        mediaItems: [{ url: 'https://cdn.unool.co/uploads/big.mp4', type: 'video' }],
      })
    ).rejects.toThrow(/exceeds the instance's .* video limit/i);

    await expect(
      adapter.publish(token, {
        content: 'Rejected image',
        mediaUrls: ['https://cdn.unool.co/uploads/bad.jpg'],
        mediaItems: [{ url: 'https://cdn.unool.co/uploads/bad.jpg', type: 'image' }],
      })
    ).rejects.toThrow(/422.*File content type is invalid/i);
  });
});
