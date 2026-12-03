import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RedditAdapter } from '../RedditAdapter';
import { MastodonAdapter } from '../MastodonAdapter';
import {
  createOAuthCookie,
  parseOAuthCookie,
  createPKCECookie,
  parseAndConsumePKCECookie,
} from '@/lib/auth/oauth-state';

describe('platform connection hardening', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('Reddit sends a User-Agent on token exchange', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }),
      text: async () => '',
      headers: new Headers(),
    });
    globalThis.fetch = fetchMock as any;
    const adapter = new RedditAdapter();
    const out = await adapter.exchangeCodeForToken('code', undefined, 'https://unool.co/cb');
    expect(out.accessToken).toBe('a');
    const init = fetchMock.mock.calls[0][1];
    expect(init.headers['User-Agent']).toContain('unool');
  });

  it('Reddit publish sends api_type=json and rejects json.errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ json: { errors: [['RATELIMIT', 'slow down', 'ratelimit']] } }),
      text: async () => '',
      headers: new Headers(),
    });
    globalThis.fetch = fetchMock as any;
    const adapter = new RedditAdapter();
    await expect(
      adapter.publish('tok', { content: 'hi', username: 'bob' } as any)
    ).rejects.toThrow(/Reddit publish failed/);
    expect(String(fetchMock.mock.calls[0][1].body)).toContain('api_type=json');
  });

  it.each([
    ['loopback ipv4', 'http://127.0.0.1'],
    ['cloud metadata ipv4', 'https://169.254.169.254'],
    ['localhost', 'http://localhost:3000'],
  ])('Mastodon rejects disallowed instance URL (%s) before fetching', async (_label, instanceUrl) => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;
    const adapter = new MastodonAdapter();
    await expect(
      adapter.publish(JSON.stringify({ instanceUrl, accessToken: 'tok' }), { content: 'hello' })
    ).rejects.toThrow(/Invalid or disallowed Mastodon instance URL/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('oauth cookie preserves extras', () => {
    const cookie = createOAuthCookie('st', 'ws', 'u', 'x', '/dashboard', 'https://unool.co/cb', 600, {
      codeVerifier: 'cv',
      reconnectConnectionId: 'conn1',
      addAccount: true,
    });
    const parsed = parseOAuthCookie(cookie.split(';')[0]);
    expect(parsed?.data.codeVerifier).toBe('cv');
    expect(parsed?.data.reconnectConnectionId).toBe('conn1');
    expect(parsed?.data.addAccount).toBe(true);
  });

  it('PKCE cookie values containing "=" are preserved', () => {
    const header = createPKCECookie('abc', 'ver=ifier==').split(';')[0];
    expect(parseAndConsumePKCECookie(header, 'abc')).toBe('ver=ifier==');
  });
});
