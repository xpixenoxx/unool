import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { postFirstComment } from '../firstComment';
import { TokenExpiredError } from '@/lib/utils/retry';

describe('postFirstComment (Instagram)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('uses graph.instagram.com for IG* tokens and returns commentId', async () => {
    let calledUrl = '';
    globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
      calledUrl = String(url);
      return new Response(JSON.stringify({ id: 'ig_cmt_101' }), { status: 200 });
    }) as any;

    const res = await postFirstComment('IGAA_TEST_TOKEN', '1800123456789', 'First comment!', 'instagram');
    expect(calledUrl).toContain('https://graph.instagram.com/v21.0/1800123456789/comments');
    expect(calledUrl).toContain('message=First+comment%21');
    expect(res).toEqual({ commentId: 'ig_cmt_101' });
  });

  it('uses graph.facebook.com for EAA* Facebook-Login tokens', async () => {
    let calledUrl = '';
    globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
      calledUrl = String(url);
      return new Response(JSON.stringify({ id: 'fb_ig_cmt_202' }), { status: 200 });
    }) as any;

    const res = await postFirstComment('EAA_TEST_TOKEN', '1800987654321', 'Check bio!', 'instagram');
    expect(calledUrl).toContain('https://graph.facebook.com/v21.0/1800987654321/comments');
    expect(res).toEqual({ commentId: 'fb_ig_cmt_202' });
  });

  it('respects explicit authMethod override over token prefix', async () => {
    let calledUrl = '';
    globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
      calledUrl = String(url);
      return new Response(JSON.stringify({ id: 'override_cmt_303' }), { status: 200 });
    }) as any;

    await postFirstComment('OPAQUE_TOKEN', '1800555666', 'Hello!', 'instagram', {
      authMethod: 'instagram_login',
    });
    expect(calledUrl).toContain('https://graph.instagram.com/v21.0/1800555666/comments');
  });

  it('throws TokenExpiredError on 401 or Meta code 190', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 190, message: 'Session has expired' } }), {
        status: 400,
      })
    ) as any;

    await expect(
      postFirstComment('IGAA_EXPIRED', '1800123456789', 'Test', 'instagram')
    ).rejects.toBeInstanceOf(TokenExpiredError);
  });
});
