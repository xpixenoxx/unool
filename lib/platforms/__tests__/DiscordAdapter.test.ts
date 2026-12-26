import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockValidateUrlForFetch } = vi.hoisted(() => ({
  mockValidateUrlForFetch: vi.fn(),
}));

vi.mock('@/lib/utils/url-validation', () => ({
  validateUrlForFetch: mockValidateUrlForFetch,
}));

import { DiscordAdapter } from '../DiscordAdapter';

const TOKEN_DATA = JSON.stringify({
  accessToken: 'discord_access_token',
  webhookUrl: 'https://discord.com/api/webhooks/123456/secret_token',
  channelId: '987654321',
  guildId: '111222333',
});

describe('DiscordAdapter.publish', () => {
  const adapter = new DiscordAdapter();
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockValidateUrlForFetch.mockReset();
    mockValidateUrlForFetch.mockResolvedValue({ allowed: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('sends text-only posts as application/json with content only', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'msg_text_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await adapter.publish(TOKEN_DATA, {
      content: 'Hello Discord community!',
    });

    expect(result.platformPostId).toBe('msg_text_1');
    expect(result.platformUrl).toBe('https://discord.com/channels/111222333/987654321/msg_text_1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://discord.com/api/webhooks/123456/secret_token?wait=true');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      content: 'Hello Discord community!',
    });
  });

  it('uploads images as native multipart attachments without including the R2 URL in content', async () => {
    const r2ImageUrl =
      'https://pub-f5f3abe30986442abc2cb62974eb9059.r2.dev/optimized/discord_7695f67b-ea87-4b7a-806d-baf2ba5b4355.jpg';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_img_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await adapter.publish(TOKEN_DATA, {
      content: 'Test no 2 image',
      mediaUrls: [r2ImageUrl],
    });

    expect(result.platformPostId).toBe('msg_img_1');
    expect(mockValidateUrlForFetch).toHaveBeenCalledWith(r2ImageUrl);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [webhookUrl, init] = fetchMock.mock.calls[1];
    expect(webhookUrl).toBe('https://discord.com/api/webhooks/123456/secret_token?wait=true');
    expect(init?.headers).toBeUndefined();
    expect(init?.body).toBeInstanceOf(FormData);

    const formData = init?.body as FormData;
    const rawPayload = String(formData.get('payload_json'));
    expect(rawPayload).not.toContain(r2ImageUrl);
    expect(rawPayload).not.toContain('r2.dev');
    expect(JSON.parse(rawPayload)).toEqual({
      content: 'Test no 2 image',
      attachments: [{ id: 0, filename: 'image-1.jpg' }],
    });

    const uploadedFile = formData.get('files[0]') as File;
    expect(uploadedFile).toBeTruthy();
    expect(uploadedFile.name).toBe('image-1.jpg');
    expect(uploadedFile.type).toBe('image/jpeg');
  });

  it('uploads videos as native multipart attachments without including the URL in content', async () => {
    const r2VideoUrl =
      'https://pub-f5f3abe30986442abc2cb62974eb9059.r2.dev/uploads/sample-clip.mp4';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18]), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_vid_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await adapter.publish(TOKEN_DATA, {
      content: 'Check out this clip',
      mediaItems: [{ url: r2VideoUrl, type: 'video' }],
    });

    expect(result.platformPostId).toBe('msg_vid_1');
    const formData = fetchMock.mock.calls[1][1]?.body as FormData;
    const rawPayload = String(formData.get('payload_json'));
    expect(rawPayload).not.toContain(r2VideoUrl);
    expect(JSON.parse(rawPayload)).toEqual({
      content: 'Check out this clip',
      attachments: [{ id: 0, filename: 'video-1.mp4' }],
    });

    const uploadedFile = formData.get('files[0]') as File;
    expect(uploadedFile.name).toBe('video-1.mp4');
    expect(uploadedFile.type).toBe('video/mp4');
  });

  it('uploads multiple mediaItems with alt descriptions and no URLs in content', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([4, 5, 6]), {
          status: 200,
          headers: { 'Content-Type': 'video/webm' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_multi_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await adapter.publish(TOKEN_DATA, {
      content: 'Gallery post',
      mediaItems: [
        { url: 'https://cdn.example.com/a.png', type: 'image', alt: 'First photo' },
        { url: 'https://cdn.example.com/b.webm', type: 'video', alt: 'Demo clip' },
      ],
    });

    const formData = fetchMock.mock.calls[2][1]?.body as FormData;
    const payload = JSON.parse(String(formData.get('payload_json')));
    expect(payload).toEqual({
      content: 'Gallery post',
      attachments: [
        { id: 0, filename: 'image-1.png', description: 'First photo' },
        { id: 1, filename: 'video-2.webm', description: 'Demo clip' },
      ],
    });
    expect(formData.get('files[0]')).toBeTruthy();
    expect(formData.get('files[1]')).toBeTruthy();
  });

  it('omits empty content when publishing media-only posts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_only_media' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await adapter.publish(TOKEN_DATA, {
      content: '   ',
      mediaUrls: ['https://cdn.example.com/pic.webp'],
    });

    const formData = fetchMock.mock.calls[1][1]?.body as FormData;
    expect(JSON.parse(String(formData.get('payload_json')))).toEqual({
      attachments: [{ id: 0, filename: 'image-1.webp' }],
    });
  });

  it('throws a clear size-limit error when Discord returns HTTP 413', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        })
      )
      .mockResolvedValueOnce(new Response('Request entity too large', { status: 413 }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      adapter.publish(TOKEN_DATA, {
        content: 'Big video',
        mediaItems: [{ url: 'https://cdn.example.com/big.mp4', type: 'video' }],
      })
    ).rejects.toThrow(/file upload size limit/i);
  });

  it('blocks SSRF-disallowed media URLs and never calls the Discord webhook', async () => {
    mockValidateUrlForFetch.mockResolvedValueOnce({
      allowed: false,
      reason: 'private IP range',
    });
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      adapter.publish(TOKEN_DATA, {
        content: 'Blocked',
        mediaUrls: ['http://169.254.169.254/latest/meta-data/'],
      })
    ).rejects.toThrow(/Discord media URL blocked: private IP range/i);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
