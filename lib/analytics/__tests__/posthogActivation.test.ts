import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import {
  sanitizeAnalyticsUrl,
  sanitizeTelemetryProperties,
  trackServerFunnelEvent,
  type FunnelEventName,
} from '../posthog';

describe('PostHog activation telemetry & privacy sanitization', () => {
  const originalKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;

  afterEach(() => {
    if (originalKey === undefined) {
      delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    } else {
      process.env.NEXT_PUBLIC_POSTHOG_KEY = originalKey;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('strips query strings and fragments from URLs to prevent leaking OAuth/reset tokens', () => {
    expect(
      sanitizeAnalyticsUrl('https://unool.co/api/auth/platform/callback?code=SECRET_CODE&state=123#frag')
    ).toBe('https://unool.co/api/auth/platform/callback');
    expect(
      sanitizeAnalyticsUrl('https://unool.co/signin?token=reset_abc&email=user@example.com')
    ).toBe('https://unool.co/signin');
    expect(sanitizeAnalyticsUrl('javascript:alert(1)')).toBe('');
  });

  it('strips sensitive PII and raw content properties', () => {
    const clean = sanitizeTelemetryProperties({
      platform: 'instagram',
      hasMedia: true,
      email: 'user@example.com',
      accessToken: 'tok_live_123',
      caption: 'My raw post caption',
      dmText: 'Private DM text',
      phoneNumber: '+919999999999',
      undefinedKey: undefined,
    });
    expect(clean).toEqual({ platform: 'instagram', hasMedia: true });
  });

  it('no-ops cleanly when NEXT_PUBLIC_POSTHOG_KEY is unset', async () => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await trackServerFunnelEvent('ws-1', 'post_published_confirmed', { platform: 'linkedin' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends sanitized delivered-value activation events when key is configured', async () => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test_key';
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const events: FunnelEventName[] = [
      'public_profile_published',
      'public_profile_cta_clicked',
      'post_published_confirmed',
      'human_reply_delivered',
    ];
    for (const ev of events) {
      await trackServerFunnelEvent('ws-1', ev, {
        platform: 'instagram',
        caption: 'SECRET_CAPTION_SHOULD_BE_DROPPED',
        email: 'user@secret.test',
      });
    }

    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const call of fetchMock.mock.calls) {
      const bodyStr = String((call[1] as RequestInit).body);
      expect(bodyStr).not.toContain('SECRET_CAPTION_SHOULD_BE_DROPPED');
      expect(bodyStr).not.toContain('user@secret.test');
    }
  });

  it('property-based: sanitized URLs never contain "?" or "#" query/fragment separators', () => {
    fc.assert(
      fc.property(
        fc.webUrl({ validSchemes: ['http', 'https'] }),
        fc.string({ maxLength: 40 }),
        fc.string({ maxLength: 40 }),
        (baseUrl, queryVal, hashVal) => {
          const dirty = `${baseUrl}?code=${encodeURIComponent(queryVal)}#${encodeURIComponent(hashVal)}`;
          const cleaned = sanitizeAnalyticsUrl(dirty);
          expect(cleaned).not.toContain('?');
          expect(cleaned).not.toContain('#');
        }
      ),
      { numRuns: 100 }
    );
  });
});
