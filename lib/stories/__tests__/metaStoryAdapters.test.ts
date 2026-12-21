import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { instagramStoryAdapter } from '../adapters/instagramStoryAdapter';
import { facebookStoryAdapter } from '../adapters/facebookStoryAdapter';

describe('Meta Story Adapters (Option A — No OAuth Changes)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('publishes an Instagram Image Story with media_type=STORIES, polls status, and calls media_publish', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? String(init.body) : undefined });

      if (url.includes('/me?fields=id,username')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: '178414001', username: 'creator_ig' }),
          headers: new Headers(),
        };
      }
      if (url.includes('/media_publish')) {
        return { ok: true, status: 200, json: async () => ({ id: 'ig_story_live_99' }), headers: new Headers() };
      }
      if (url.includes('/media') && init?.method === 'POST') {
        expect(String(init.body)).toContain('media_type=STORIES');
        expect(String(init.body)).toContain('image_url=');
        return { ok: true, status: 200, json: async () => ({ id: 'ig_container_123' }), headers: new Headers() };
      }
      if (url.includes('ig_container_123?fields=status_code')) {
        return { ok: true, status: 200, json: async () => ({ status_code: 'FINISHED' }), headers: new Headers() };
      }
      if (url.includes('ig_story_live_99?fields=')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'ig_story_live_99',
            media_product_type: 'STORY',
            permalink: 'https://instagram.com/stories/u/99',
          }),
          headers: new Headers(),
        };
      }
      return { ok: true, status: 200, json: async () => ({}), headers: new Headers() };
    }) as any;

    const result = await instagramStoryAdapter.publishStory({
      accessToken: 'IG_TEST_TOKEN',
      igUserId: 'stale_cached_id',
      authMethod: 'instagram_login',
      mediaUrl: 'https://media.unool.co/stories/hello.jpg',
      mediaType: 'image',
    });

    expect(result.platformMediaId).toBe('ig_story_live_99');
    expect(result.permalink).toBe('https://instagram.com/stories/u/99');
    expect(result.responseMetadata.verifiedOnPlatform).toBe(true);
    expect(result.responseMetadata.publishedUsername).toBe('creator_ig');
    expect(result.responseMetadata.igUserId).toBe('178414001');
    expect(calls.some((c) => c.url.includes('graph.instagram.com/v21.0/178414001/media'))).toBe(true);
  });

  it('throws when Instagram media_publish returns empty media ID instead of faking success', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/me?fields=id,username')) {
        return { ok: true, status: 200, json: async () => ({ id: '178414001', username: 'creator_ig' }), headers: new Headers() };
      }
      if (url.includes('/media_publish')) {
        return { ok: true, status: 200, json: async () => ({}), headers: new Headers() };
      }
      if (url.includes('/media') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ id: 'ig_container_empty' }), headers: new Headers() };
      }
      if (url.includes('ig_container_empty?fields=status_code')) {
        return { ok: true, status: 200, json: async () => ({ status_code: 'FINISHED' }), headers: new Headers() };
      }
      return { ok: true, status: 200, json: async () => ({}), headers: new Headers() };
    }) as any;

    await expect(
      instagramStoryAdapter.publishStory({
        accessToken: 'IG_TEST_TOKEN',
        authMethod: 'instagram_login',
        mediaUrl: 'https://media.unool.co/stories/hello.jpg',
        mediaType: 'image',
      })
    ).rejects.toThrow(/did not confirm a published Story media ID/i);
  });

  it('publishes a Facebook Page Photo Story via unpublished photo + /photo_stories', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/me/accounts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 'page_101', name: 'Demo', category: 'Brand', access_token: 'PAGE_TOK', tasks: ['CREATE_CONTENT'] }],
          }),
          headers: new Headers(),
        };
      }
      if (url.includes('/page_101/photos')) {
        expect(String(init?.body)).toContain('published=false');
        return { ok: true, status: 200, json: async () => ({ id: 'photo_555' }), headers: new Headers() };
      }
      if (url.includes('/page_101/photo_stories')) {
        expect(String(init?.body)).toContain('photo_id=photo_555');
        return { ok: true, status: 200, json: async () => ({ post_id: 'fb_story_777' }), headers: new Headers() };
      }
      return { ok: false, status: 404, text: async () => 'not found', headers: new Headers() };
    }) as any;

    const result = await facebookStoryAdapter.publishStory({
      accessToken: 'EAA_USER_TOK',
      pageId: 'page_101',
      mediaUrl: 'https://media.unool.co/stories/fb.jpg',
      mediaType: 'image',
    });

    expect(result.platformMediaId).toBe('fb_story_777');
    expect(result.pageId).toBe('page_101');
  });

  it('publishes a Facebook Page Video Story via 3-phase upload_phase start -> file_url -> finish', async () => {
    const phases: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/me/accounts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ id: 'page_202', name: 'Demo', category: 'Brand', access_token: 'PAGE_TOK', tasks: ['MANAGE'] }],
          }),
          headers: new Headers(),
        };
      }
      if (url.includes('/page_202/video_stories')) {
        const body = String(init?.body || '');
        if (body.includes('upload_phase=start')) {
          phases.push('start');
          return {
            ok: true,
            status: 200,
            json: async () => ({ video_id: 'vid_888', upload_url: 'https://rupload.facebook.com/video-upload/vid_888' }),
            headers: new Headers(),
          };
        }
        if (body.includes('upload_phase=finish')) {
          phases.push('finish');
          return { ok: true, status: 200, json: async () => ({ post_id: 'fb_vid_story_999' }), headers: new Headers() };
        }
      }
      if (url.includes('rupload.facebook.com/video-upload/vid_888')) {
        phases.push('transfer');
        return { ok: true, status: 200, json: async () => ({ success: true }), headers: new Headers() };
      }
      return { ok: false, status: 404, text: async () => '', headers: new Headers() };
    }) as any;

    const result = await facebookStoryAdapter.publishStory({
      accessToken: 'EAA_USER_TOK',
      mediaUrl: 'https://media.unool.co/stories/clip.mp4',
      mediaType: 'video',
    });

    expect(phases).toEqual(['start', 'transfer', 'finish']);
    expect(result.platformMediaId).toBe('fb_vid_story_999');
  });
});
