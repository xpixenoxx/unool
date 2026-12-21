import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetCurrentAuth = vi.fn();
const mockVerifyWorkspaceAccess = vi.fn();
const mockLoadAnalytics = vi.fn();
const mockEnforcePlanLimits = vi.fn();
const mockFrom = vi.fn();

vi.mock('@/lib/auth/server', () => ({
  getCurrentAuth: (...args: unknown[]) => mockGetCurrentAuth(...args),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
  verifyWorkspaceAccess: (...args: unknown[]) => mockVerifyWorkspaceAccess(...args),
}));

vi.mock('@/lib/analytics/signalDataLoader', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/lib/analytics/signalDataLoader')>();
  return {
    ...mod,
    loadWorkspaceSignalAnalytics: (...args: unknown[]) => mockLoadAnalytics(...args),
  };
});

vi.mock('@/lib/entitlements', () => ({
  enforcePlanLimits: (...args: unknown[]) => mockEnforcePlanLimits(...args),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

vi.mock('@/lib/ai/provider', () => ({
  generateWithFallback: vi.fn(async () => ({ ok: false, error: new Error('mock fallback') })),
}));

import { GET as exploreGet, POST as explorePost } from '@/app/api/signal/explore-insights/route';
import { POST as cronPost } from '@/app/api/cron/analytics-snapshots/route';
import { computeSignalAnalytics } from '@/lib/analytics/signalEngine';

describe('Explore Insights & Analytics Snapshots Cron Routes', () => {
  const origSecret = process.env.CRON_SECRET;
  const origEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentAuth.mockResolvedValue({ userId: 'u-1', workspaceId: 'ws-1' });
    mockVerifyWorkspaceAccess.mockResolvedValue(false);
    mockEnforcePlanLimits.mockResolvedValue({ allowed: true, checks: {} });
    mockLoadAnalytics.mockResolvedValue({
      analytics: computeSignalAnalytics({
        posts: [],
        connectedAccounts: [],
        options: { range: '30d', timezone: 'UTC' },
      }),
    });
    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
      upsert: async () => ({ error: null }),
    });
  });

  afterEach(() => {
    process.env.CRON_SECRET = origSecret;
    (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
  });

  it('rejects unauthenticated Explore Insights GET with 401', async () => {
    mockGetCurrentAuth.mockResolvedValueOnce(null);
    const res = await exploreGet(new NextRequest('https://unool.co/api/signal/explore-insights'));
    expect(res.status).toBe(401);
  });

  it('rejects cross-workspace Explore Insights GET with 403', async () => {
    const res = await exploreGet(
      new NextRequest('https://unool.co/api/signal/explore-insights?workspaceId=other-ws')
    );
    expect(res.status).toBe(403);
  });

  it('returns deterministic Explore Insights briefing on GET when AI falls back', async () => {
    const res = await exploreGet(
      new NextRequest('https://unool.co/api/signal/explore-insights?range=30d')
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.source).toBe('deterministic');
    expect(typeof json.headline).toBe('string');
    expect(json.followerForensics).toBeDefined();
  });

  it('validates Ask Signal POST payload and enforces AI plan credits', async () => {
    const badRes = await explorePost(
      new NextRequest('https://unool.co/api/signal/explore-insights', {
        method: 'POST',
        body: JSON.stringify({ question: 'hi' }),
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(badRes.status).toBe(400);

    mockEnforcePlanLimits.mockResolvedValueOnce({
      allowed: false,
      checks: { use_ai: { allowed: false, limit: 20, current: 20, remaining: 0, message: 'Upgrade required' } },
    });
    const blockedRes = await explorePost(
      new NextRequest('https://unool.co/api/signal/explore-insights', {
        method: 'POST',
        body: JSON.stringify({ question: 'What drove my top post?' }),
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(blockedRes.status).toBe(402);

    const okRes = await explorePost(
      new NextRequest('https://unool.co/api/signal/explore-insights', {
        method: 'POST',
        body: JSON.stringify({ question: 'What drove my top post?' }),
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(okRes.status).toBe(200);
    const json = await okRes.json();
    expect(typeof json.answer).toBe('string');
    expect(Array.isArray(json.citations)).toBe(true);
  });

  it('fails closed on /api/cron/analytics-snapshots when CRON_SECRET is missing or mismatched', async () => {
    delete process.env.CRON_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const res503 = await cronPost(
      new NextRequest('https://unool.co/api/cron/analytics-snapshots', { method: 'POST' })
    );
    expect(res503.status).toBe(503);

    process.env.CRON_SECRET = 'super-secret-cron-token';
    const res401 = await cronPost(
      new NextRequest('https://unool.co/api/cron/analytics-snapshots', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-token' },
      })
    );
    expect(res401.status).toBe(401);

    mockFrom.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          limit: async () => ({ data: [], error: null }),
        }),
      }),
    });
    const res200 = await cronPost(
      new NextRequest('https://unool.co/api/cron/analytics-snapshots', {
        method: 'POST',
        headers: { Authorization: 'Bearer super-secret-cron-token' },
      })
    );
    expect(res200.status).toBe(200);
    const body = await res200.json();
    expect(body.ok).toBe(true);
  });
});
