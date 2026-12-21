import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sanitizeVideoCoverOptions } from '../videoCoverOptions';
import { InstagramAdapter } from '../InstagramAdapter';
import { FacebookAdapter } from '../FacebookAdapter';

describe('Video Cover Options & Meta Adapters', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('sanitizeVideoCoverOptions', () => {
    it('accepts valid custom cover URL and defaults mode to custom', () => {
      expect(
        sanitizeVideoCoverOptions({ coverImageUrl: 'https://cdn.example.com/cover.jpg' })
      ).toEqual({
        mode: 'custom',
        coverImageUrl: 'https://cdn.example.com/cover.jpg',
      });
    });

    it('accepts valid frame offset in ms and rounds to integer', () => {
      expect(sanitizeVideoCoverOptions({ thumbOffsetMs: 3450.7 })).toEqual({
        mode: 'frame',
        thumbOffsetMs: 3451,
      });
    });

    it('rejects non-http URLs, negative/NaN offsets, and empty payloads', () => {
      expect(sanitizeVideoCoverOptions({ coverImageUrl: 'javascript:alert(1)' })).toBeUndefined();
      expect(sanitizeVideoCoverOptions({ thumbOffsetMs: -100 })).toBeUndefined();
      expect(sanitizeVideoCoverOptions({ thumbOffsetMs: Number.NaN })).toBeUndefined();
      expect(sanitizeVideoCoverOptions({})).toBeUndefined();
      expect(sanitizeVideoCoverOptions(null)).toBeUndefined();
    });
  });

  describe('InstagramAdapter Reel cover page', () => {
    it('sends cover_url (and not thumb_offset) for custom cover mode', async () => {
      const containerBodies: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
        const s = String(url);
        if (s.includes('/me?fields=id')) {
          return new Response(JSON.stringify({ id: 'ig_123' }), { status: 200 });
        }
        if (s.includes('/ig_123/media') && !s.includes('media_publish')) {
          containerBodies.push(String(init?.body || ''));
          return new Response(JSON.stringify({ id: 'container_1' }), { status: 200 });
        }
        if (s.includes('fields=status_code')) {
          return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
        }
        if (s.includes('/media_publish')) {
          return new Response(JSON.stringify({ id: 'ig_post_1' }), { status: 200 });
        }
        if (s.includes('fields=permalink')) {
          return new Response(JSON.stringify({ permalink: 'https://instagram.com/reel/abc' }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as any;

      const adapter = new InstagramAdapter();
      await adapter.publish('IGAA_tok', {
        content: 'New Reel!',
        mediaUrls: ['https://cdn.example.com/reel.mp4'],
        videoCover: {
          mode: 'custom',
          coverImageUrl: 'https://cdn.example.com/cover.jpg',
          thumbOffsetMs: 2000,
        },
      });

      const params = new URLSearchParams(containerBodies[0]);
      expect(params.get('media_type')).toBe('REELS');
      expect(params.get('cover_url')).toBe('https://cdn.example.com/cover.jpg');
      expect(params.get('thumb_offset')).toBeNull();
    });

    it('sends thumb_offset (and not cover_url) for frame mode even when coverImageUrl is also present', async () => {
      const containerBodies: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
        const s = String(url);
        if (s.includes('/me?fields=id')) {
          return new Response(JSON.stringify({ id: 'ig_123' }), { status: 200 });
        }
        if (s.includes('/ig_123/media') && !s.includes('media_publish')) {
          containerBodies.push(String(init?.body || ''));
          return new Response(JSON.stringify({ id: 'container_2' }), { status: 200 });
        }
        if (s.includes('fields=status_code')) {
          return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
        }
        if (s.includes('/media_publish')) {
          return new Response(JSON.stringify({ id: 'ig_post_2' }), { status: 200 });
        }
        if (s.includes('fields=permalink')) {
          return new Response(JSON.stringify({ permalink: 'https://instagram.com/reel/def' }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as any;

      const adapter = new InstagramAdapter();
      await adapter.publish('IGAA_tok', {
        content: 'Frame cover Reel!',
        mediaUrls: ['https://cdn.example.com/reel.mp4'],
        videoCover: {
          mode: 'frame',
          thumbOffsetMs: 3500,
          coverImageUrl: 'https://cdn.example.com/captured-for-fb.jpg',
        },
      });

      const params = new URLSearchParams(containerBodies[0]);
      expect(params.get('media_type')).toBe('REELS');
      expect(params.get('thumb_offset')).toBe('3500');
      expect(params.get('cover_url')).toBeNull();
    });
  });

  describe('FacebookAdapter video cover page', () => {
    it('uploads preferred custom thumbnail via /{video_id}/thumbnails after video is ready', async () => {
      let thumbFormData: FormData | null = null;
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
        const s = String(url);
        if (s.includes('/me/accounts')) {
          return new Response(
            JSON.stringify({ data: [{ id: 'page_1', access_token: 'page_tok' }] }),
            { status: 200 }
          );
        }
        if (s.includes('/page_1/videos')) {
          return new Response(JSON.stringify({ id: 'vid_999' }), { status: 200 });
        }
        if (s.includes('/vid_999?fields=status')) {
          return new Response(JSON.stringify({ status: { video_status: 'ready' } }), { status: 200 });
        }
        if (s === 'https://cdn.example.com/cover.jpg') {
          return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        if (s.includes('/vid_999/thumbnails')) {
          thumbFormData = init?.body as FormData;
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ permalink_url: 'https://facebook.com/watch/?v=vid_999' }), {
          status: 200,
        });
      }) as any;

      const adapter = new FacebookAdapter();
      const res = await adapter.publish('fb_user_tok', {
        content: 'FB Video with cover',
        mediaUrls: ['https://cdn.example.com/video.mp4'],
        videoCover: {
          mode: 'custom',
          coverImageUrl: 'https://cdn.example.com/cover.jpg',
        },
      });

      expect(res.platformPostId).toBe('vid_999');
      expect(thumbFormData).not.toBeNull();
      expect(thumbFormData?.get('is_preferred')).toBe('true');
      expect(thumbFormData?.get('access_token')).toBe('page_tok');
      expect(thumbFormData?.get('source')).toBeTruthy();
    });

    it('keeps published video successful even if thumbnail upload fails', async () => {
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        if (s.includes('/me/accounts')) {
          return new Response(
            JSON.stringify({ data: [{ id: 'page_1', access_token: 'page_tok' }] }),
            { status: 200 }
          );
        }
        if (s.includes('/page_1/videos')) {
          return new Response(JSON.stringify({ id: 'vid_1000' }), { status: 200 });
        }
        if (s.includes('/vid_1000?fields=status')) {
          return new Response(JSON.stringify({ status: { video_status: 'ready' } }), { status: 200 });
        }
        if (s === 'https://cdn.example.com/cover.jpg') {
          return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        if (s.includes('/vid_1000/thumbnails')) {
          return new Response('Bad Request', { status: 400 });
        }
        return new Response(JSON.stringify({ permalink_url: 'https://facebook.com/watch/?v=vid_1000' }), {
          status: 200,
        });
      }) as any;

      const adapter = new FacebookAdapter();
      const res = await adapter.publish('fb_user_tok', {
        content: 'FB Video resilient cover',
        mediaUrls: ['https://cdn.example.com/video.mp4'],
        videoCover: {
          mode: 'custom',
          coverImageUrl: 'https://cdn.example.com/cover.jpg',
        },
      });

      expect(res.platformPostId).toBe('vid_1000');
    });
  });
});
