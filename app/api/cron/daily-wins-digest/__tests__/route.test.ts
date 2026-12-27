import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockFrom = vi.fn();
const mockGetUserById = vi.fn();
const mockResendSend = vi.fn();
const mockGetCurrentAuth = vi.fn();
const mockVerifyWorkspaceAccess = vi.fn();

const mockConfig: Record<string, string | undefined> = {
  RESEND_API_KEY: 're_test_key',
  NEXT_PUBLIC_APP_URL: 'https://unool.co',
};

vi.mock('@/lib/config/schema', () => ({
  config: mockConfig,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/auth/server', () => ({
  getCurrentAuth: (...args: unknown[]) => mockGetCurrentAuth(...args),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
  verifyWorkspaceAccess: (...args: unknown[]) => mockVerifyWorkspaceAccess(...args),
}));

vi.mock('resend', () => ({
  Resend: class MockResend {
    emails = {
      send: (...args: unknown[]) => mockResendSend(...args),
    };
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockFrom(...args),
    auth: {
      admin: {
        getUserById: (...args: unknown[]) => mockGetUserById(...args),
      },
    },
  },
}));

function makeChain(result: { data?: unknown; count?: number | null; error?: unknown }) {
  const chain: Record<string, any> = {};
  for (const method of ['select', 'eq', 'neq', 'gte', 'lte', 'or', 'order', 'limit', 'insert', 'delete']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.maybeSingle = vi.fn(() => Promise.resolve(result));
  chain.single = vi.fn(() => Promise.resolve(result));
  chain.then = (resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

describe('Daily Wins Digest engine & routes', () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    mockConfig.RESEND_API_KEY = 're_test_key';
    mockConfig.NEXT_PUBLIC_APP_URL = 'https://unool.co';
    process.env.CRON_SECRET = 'cron-secret-123';
    process.env.RESEND_API_KEY = 're_test_key';
    delete process.env.RESEND_DIGEST_FROM_EMAIL;
    delete process.env.RESEND_FROM_EMAIL;
    mockResendSend.mockResolvedValue({ data: { id: 'email-123' }, error: null });
    mockGetCurrentAuth.mockResolvedValue({ userId: 'u-1', workspaceId: 'ws-1' });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockGetUserById.mockResolvedValue({ data: { user: null }, error: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...origEnv };
  });

  it('resolveLocalClock & isWorkspaceDueForDigest handle UTC, half-hour IANA offsets, midnight, and invalid TZ', async () => {
    const { resolveLocalClock, isWorkspaceDueForDigest, normalizeDigestHour } = await import(
      '@/lib/services/automation/dailyWinsDigest'
    );

    expect(normalizeDigestHour(0)).toBe(0);
    expect(normalizeDigestHour('0')).toBe(0);
    expect(normalizeDigestHour(25)).toBe(23);
    expect(normalizeDigestHour(-3)).toBe(0);
    expect(normalizeDigestHour(undefined, 8)).toBe(8);

    // 02:30Z == 08:00 IST (Asia/Kolkata UTC+5:30)
    const istEight = new Date('2026-12-27T02:30:00Z');
    expect(resolveLocalClock('Asia/Kolkata', istEight)).toEqual({
      timezone: 'Asia/Kolkata',
      localDate: '2026-12-27',
      hour: 8,
      minute: 0,
    });
    expect(isWorkspaceDueForDigest({ dailyDigestHour: 8, timezone: 'Asia/Kolkata', now: istEight }).due).toBe(true);
    expect(isWorkspaceDueForDigest({ dailyDigestHour: 9, timezone: 'Asia/Kolkata', now: istEight }).due).toBe(false);

    // 03:30Z == 09:00 IST -> not due for hour 8
    const istNine = new Date('2026-12-27T03:30:00Z');
    expect(isWorkspaceDueForDigest({ dailyDigestHour: 8, timezone: 'Asia/Kolkata', now: istNine }).due).toBe(false);

    // America/New_York (EST UTC-5 in December)
    const nyEight = new Date('2026-12-27T13:00:00Z');
    expect(isWorkspaceDueForDigest({ dailyDigestHour: 8, timezone: 'America/New_York', now: nyEight }).due).toBe(true);

    // Midnight hour = 0
    const utcMidnight = new Date('2026-12-27T00:15:00Z');
    expect(isWorkspaceDueForDigest({ dailyDigestHour: 0, timezone: 'UTC', now: utcMidnight }).due).toBe(true);

    // Invalid timezone falls back cleanly to UTC
    expect(resolveLocalClock('Invalid/Zone_XYZ', utcMidnight)).toEqual({
      timezone: 'UTC',
      localDate: '2026-12-27',
      hour: 0,
      minute: 15,
    });
  });

  it('resolveWorkspaceOwner queries full_name (not name) and falls back to auth.admin.getUserById', async () => {
    const usersChain = makeChain({ data: { email: 'owner@unool.co', full_name: 'Asha Rao' }, error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'workspaces') return makeChain({ data: { name: 'Studio Asha', owner_id: 'u-1' }, error: null });
      if (table === 'users') return usersChain;
      return makeChain({ data: null, error: null });
    });

    const { resolveWorkspaceOwner } = await import('@/lib/services/automation/dailyWinsDigest');
    const owner = await resolveWorkspaceOwner('ws-1');
    expect(usersChain.select).toHaveBeenCalledWith('email, full_name');
    expect(owner).toEqual({
      workspaceName: 'Studio Asha',
      ownerId: 'u-1',
      email: 'owner@unool.co',
      fullName: 'Asha Rao',
    });

    // Fallback path when public.users returns no row
    mockFrom.mockImplementation((table: string) => {
      if (table === 'workspaces') return makeChain({ data: { name: 'Fallback Studio', owner_id: 'u-2' }, error: null });
      if (table === 'users') return makeChain({ data: null, error: null });
      return makeChain({ data: null, error: null });
    });
    mockGetUserById.mockResolvedValueOnce({
      data: { user: { email: 'auth@unool.co', user_metadata: { full_name: 'Auth User' } } },
      error: null,
    });

    const fallbackOwner = await resolveWorkspaceOwner('ws-1');
    expect(mockGetUserById).toHaveBeenCalledWith('u-2');
    expect(fallbackOwner).toEqual({
      workspaceName: 'Fallback Studio',
      ownerId: 'u-2',
      email: 'auth@unool.co',
      fullName: 'Auth User',
    });
  });

  it('computeDailyWinsSnapshot aggregates exact 24h metrics, sorts expiring hot leads, and picks topNextAction', async () => {
    const now = new Date('2026-12-27T08:00:00Z');
    const expiring1h = new Date(now.getTime() - 23 * 3600000).toISOString();
    const expiring5h = new Date(now.getTime() - 19 * 3600000).toISOString();
    const tooOld = new Date(now.getTime() - 25 * 3600000).toISOString();

    let commentCall = 0;
    let dmCall = 0;
    let contactCall = 0;

    mockFrom.mockImplementation((table: string) => {
      if (table === 'instagram_comment_logs') {
        commentCall++;
        return makeChain({ count: commentCall === 1 ? 12 : 7, error: null });
      }
      if (table === 'instagram_dm_logs') {
        dmCall++;
        return makeChain({ count: dmCall === 1 ? 5 : 3, error: null });
      }
      if (table === 'workspace_contacts') {
        contactCall++;
        if (contactCall === 1) return makeChain({ count: 4, error: null });
        if (contactCall === 2) {
          return makeChain({
            data: [
              { id: 'c2', username: 'later', intent_score: 70, is_vip: false, last_dm_at: expiring5h },
              { id: 'c1', username: 'soon', intent_score: 90, is_vip: true, last_dm_at: expiring1h },
              { id: 'c3', username: 'expired', intent_score: 95, is_vip: true, last_dm_at: tooOld },
            ],
            error: null,
          });
        }
        return makeChain({
          data: [
            { id: 'l1', username: 'buyer1', email: 'b1@example.com', is_vip: true, consent_at: now.toISOString() },
          ],
          error: null,
        });
      }
      if (table === 'tracked_link_clicks') return makeChain({ count: 9, error: null });
      if (table === 'instagram_flagged_comments') return makeChain({ count: 2, error: null });
      if (table === 'instagram_flagged_dms') return makeChain({ count: 1, error: null });
      if (table === 'instagram_campaigns') return makeChain({ count: 3, error: null });
      return makeChain({ count: 0, data: [], error: null });
    });

    const { computeDailyWinsSnapshot } = await import('@/lib/services/automation/dailyWinsDigest');
    const snap = await computeDailyWinsSnapshot('ws-1', now);

    expect(snap.repliesSent24h).toBe(12);
    expect(snap.commentDmsSent24h).toBe(7);
    expect(snap.dmRepliesSent24h).toBe(5);
    expect(snap.dmsSent24h).toBe(12);
    expect(snap.followUnlocks24h).toBe(3);
    expect(snap.leadsCaptured24h).toBe(4);
    expect(snap.clicks24h).toBe(9);
    expect(snap.pendingTriageCount).toBe(3);
    expect(snap.activeCampaignsCount).toBe(3);
    expect(snap.totalActivity).toBe(12 + 12 + 4 + 9 + 3);
    expect(snap.expiringHotLeads.map((l) => l.username)).toEqual(['soon', 'later']);
    expect(snap.topNextAction?.priority).toBe('urgent');
    expect(snap.topNextAction?.title).toContain('2 hot buyers');
  });

  it('renderDailyWinsDigestEmail escapes HTML and handles manual test prefix', async () => {
    const { renderDailyWinsDigestEmail } = await import('@/lib/services/automation/dailyWinsDigest');
    const { subject, html } = renderDailyWinsDigestEmail({
      ownerName: '<script>alert(1)</script>',
      workspaceName: 'A & B <Studio>',
      appUrl: 'https://unool.co/',
      timezone: 'Asia/Kolkata',
      isManualTest: true,
      snapshot: {
        windowStartIso: '2026-12-26T08:00:00.000Z',
        windowEndIso: '2026-12-27T08:00:00.000Z',
        repliesSent24h: 2,
        commentDmsSent24h: 3,
        dmRepliesSent24h: 1,
        dmsSent24h: 4,
        leadsCaptured24h: 1,
        clicks24h: 5,
        followUnlocks24h: 0,
        pendingTriageCount: 0,
        activeCampaignsCount: 1,
        totalActivity: 12,
        expiringHotLeads: [
          {
            contactId: 'c1',
            username: 'evil<user>',
            fullName: null,
            intentScore: 80,
            isVip: true,
            email: null,
            phone: null,
            hoursRemaining: 2.5,
            lastDmAt: '2026-12-26T10:30:00Z',
          },
        ],
        recentCapturedLeads: [
          {
            contactId: 'c2',
            username: 'lead"x',
            email: 'lead@example.com',
            phone: null,
            isVip: false,
            consentAt: '2026-12-27T05:00:00Z',
          },
        ],
        topNextAction: null,
      },
    });

    expect(subject).toBe('[Live Snapshot] While you slept: 4 DMs, 1 leads, 5 clicks');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('A &amp; B &lt;Studio&gt;');
    expect(html).toContain('@evil&lt;user&gt;');
    expect(html).toContain('lead&quot;x');
  });

  it('cron route fails closed on missing/wrong CRON_SECRET and missing RESEND_API_KEY', async () => {
    const { GET, POST } = await import('@/app/api/cron/daily-wins-digest/route');

    delete process.env.CRON_SECRET;
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const res503 = await POST(new NextRequest('https://unool.co/api/cron/daily-wins-digest', { method: 'POST' }));
    expect(res503.status).toBe(503);

    (process.env as Record<string, string | undefined>).NODE_ENV = 'test';
    const res401Missing = await GET(new NextRequest('https://unool.co/api/cron/daily-wins-digest'));
    expect(res401Missing.status).toBe(401);

    process.env.CRON_SECRET = 'cron-secret-123';
    const res401Bad = await GET(
      new NextRequest('https://unool.co/api/cron/daily-wins-digest', {
        headers: { Authorization: 'Bearer wrong' },
      })
    );
    expect(res401Bad.status).toBe(401);

    mockConfig.RESEND_API_KEY = '';
    delete process.env.RESEND_API_KEY;
    const resNoResend = await POST(
      new NextRequest('https://unool.co/api/cron/daily-wins-digest', {
        method: 'POST',
        headers: { Authorization: 'Bearer cron-secret-123' },
      })
    );
    expect(resNoResend.status).toBe(503);
  });

  it('cron route skips non-due and inactive workspaces, sends due active workspace, and rolls back dedup on Resend failure', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T02:30:00Z')); // 08:00 IST, 02:30 UTC

    const notifDeleteChain = makeChain({ data: null, error: null });
    const notifInsertChain = makeChain({ data: null, error: null });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'instagram_automation_config') {
        return makeChain({
          data: [
            { workspace_id: 'ws-not-due', daily_digest_enabled: true, daily_digest_hour: 8, active_hours_timezone: 'UTC' },
            { workspace_id: 'ws-inactive', daily_digest_enabled: true, daily_digest_hour: 8, active_hours_timezone: 'Asia/Kolkata' },
            { workspace_id: 'ws-active', daily_digest_enabled: true, daily_digest_hour: 8, active_hours_timezone: 'Asia/Kolkata' },
          ],
          error: null,
        });
      }
      if (table === 'automation_notification_log') {
        return {
          select: vi.fn(() => makeChain({ data: null, error: null })),
          insert: vi.fn(() => notifInsertChain),
          delete: vi.fn(() => notifDeleteChain),
        };
      }
      if (table === 'workspaces') {
        return makeChain({ data: { name: 'Creator Co', owner_id: 'u-1' }, error: null });
      }
      if (table === 'users') {
        return makeChain({ data: { email: 'creator@example.com', full_name: 'Riya' }, error: null });
      }
      if (table === 'instagram_comment_logs') {
        // Return 0 for ws-inactive, 5 for ws-active
        return {
          select: vi.fn(() => ({
            eq: vi.fn((col: string, val: string) => {
              const countVal = col === 'workspace_id' && val === 'ws-active' ? 5 : 0;
              return makeChain({ count: countVal, error: null });
            }),
          })),
        };
      }
      return makeChain({ count: 0, data: [], error: null });
    });

    const { POST } = await import('@/app/api/cron/daily-wins-digest/route');
    const res = await POST(
      new NextRequest('https://unool.co/api/cron/daily-wins-digest', {
        method: 'POST',
        headers: { Authorization: 'Bearer cron-secret-123' },
      })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.checked).toBe(3);
    expect(json.sent).toBe(1);
    expect(json.skippedNotDue).toBe(1);
    expect(json.skippedNoActivity).toBe(1);
    expect(json.failed).toBe(0);
    expect(mockResendSend).toHaveBeenCalledTimes(1);
    expect(mockResendSend.mock.calls[0][0].to).toBe('creator@example.com');
    expect(notifDeleteChain.delete).not.toHaveBeenCalled();

    // Now simulate Resend failure -> dedup row MUST be rolled back so next run retries
    mockResendSend.mockResolvedValueOnce({ data: null, error: { message: 'Resend rate limited' } });
    const resFail = await POST(
      new NextRequest('https://unool.co/api/cron/daily-wins-digest', {
        method: 'POST',
        headers: { Authorization: 'Bearer cron-secret-123' },
      })
    );
    expect(resFail.status).toBe(200);
    const jsonFail = await resFail.json();
    expect(jsonFail.failed).toBe(1);
    expect(notifDeleteChain.eq).toHaveBeenCalledWith('workspace_id', 'ws-active');
    expect(notifDeleteChain.eq).toHaveBeenCalledWith('dedup_key', 'daily_digest:2026-12-27');
  });

  it('/api/automation/digest enforces auth and sends live manual test without consuming dedup slot', async () => {
    const notifInsert = vi.fn(() => makeChain({ data: null, error: null }));

    mockFrom.mockImplementation((table: string) => {
      if (table === 'instagram_automation_config') {
        return makeChain({
          data: {
            enabled: true,
            daily_digest_enabled: true,
            daily_digest_hour: 8,
            active_hours_timezone: 'Asia/Kolkata',
          },
          error: null,
        });
      }
      if (table === 'automation_notification_log') {
        return {
          select: vi.fn(() => makeChain({ data: { created_at: '2026-12-26T02:30:00Z' }, error: null })),
          insert: notifInsert,
        };
      }
      if (table === 'workspaces') return makeChain({ data: { name: 'My Brand', owner_id: 'u-1' }, error: null });
      if (table === 'users') return makeChain({ data: { email: 'me@unool.co', full_name: 'Dev' }, error: null });
      return makeChain({ count: 0, data: [], error: null });
    });

    const { GET, POST } = await import('@/app/api/automation/digest/route');

    // Unauthenticated
    mockGetCurrentAuth.mockResolvedValueOnce(null);
    expect((await GET(new NextRequest('https://unool.co/api/automation/digest?workspaceId=ws-1'))).status).toBe(401);

    // Forbidden workspace
    mockGetCurrentAuth.mockResolvedValueOnce({ userId: 'u-1', workspaceId: 'ws-other' });
    mockVerifyWorkspaceAccess.mockResolvedValueOnce(false);
    expect((await GET(new NextRequest('https://unool.co/api/automation/digest?workspaceId=ws-1'))).status).toBe(403);

    // GET preview
    const getRes = await GET(new NextRequest('https://unool.co/api/automation/digest?workspaceId=ws-1'));
    expect(getRes.status).toBe(200);
    const preview = await getRes.json();
    expect(preview.ok).toBe(true);
    expect(preview.recipientEmail).toBe('me@unool.co');
    expect(preview.dailyDigestHour).toBe(8);
    expect(preview.timezone).toBe('Asia/Kolkata');
    expect(preview.lastSentAt).toBe('2026-12-26T02:30:00Z');

    // POST manual test sends immediately and does NOT insert into automation_notification_log
    const postRes = await POST(
      new NextRequest('https://unool.co/api/automation/digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: 'ws-1' }),
      })
    );
    expect(postRes.status).toBe(200);
    const postJson = await postRes.json();
    expect(postJson.sent).toBe(true);
    expect(postJson.recipientEmail).toBe('me@unool.co');
    expect(mockResendSend).toHaveBeenCalledTimes(1);
    expect(mockResendSend.mock.calls[0][0].subject).toContain('[Live Snapshot]');
    expect(notifInsert).not.toHaveBeenCalled();
  });
});
