import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const dbState = {
  orderRow: null as Record<string, unknown> | null,
  subscriptionRow: null as Record<string, unknown> | null,
  workspaceUpdates: [] as Array<Record<string, unknown>>,
  subscriptionUpdates: [] as Array<Record<string, unknown>>,
  subscriptionUpserts: [] as Array<Record<string, unknown>>,
};

function makeMockQuery(table: string) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    lt: () => chain,
    order: () => chain,
    limit: () => chain,
    insert: () => chain,
    upsert: (payload: Record<string, unknown>) => {
      if (table === 'subscriptions') dbState.subscriptionUpserts.push(payload);
      return chain;
    },
    update: (payload: Record<string, unknown>) => {
      if (table === 'workspaces') dbState.workspaceUpdates.push(payload);
      if (table === 'subscriptions') dbState.subscriptionUpdates.push(payload);
      return chain;
    },
    delete: () => chain,
    single: async () => {
      if (table === 'payment_orders') return { data: dbState.orderRow, error: null };
      if (table === 'subscriptions') return { data: dbState.subscriptionRow, error: null };
      return { data: { id: 'mock-id' }, error: null };
    },
    maybeSingle: async () => {
      if (table === 'payment_orders') return { data: dbState.orderRow, error: null };
      if (table === 'subscriptions') return { data: dbState.subscriptionRow, error: null };
      return { data: null, error: null };
    },
    then: (resolve: (value: { data: Array<{ id: string }>; error: null }) => void) =>
      Promise.resolve({ data: [{ id: 'row-1' }], error: null }).then(resolve),
  };
  return chain;
}

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => makeMockQuery(table),
    rpc: async () => ({ data: null, error: null }),
  },
}));

vi.mock('@/lib/cloudflare/edgeBindings', () => ({
  getWorkersAi: async () => null,
  resolveAiGatewayEndpoint: (_provider: string, baseUrl: string) => ({
    baseUrl,
    extraHeaders: {},
  }),
}));

vi.mock('@/lib/utils/url-validation', () => ({
  validateUrlForFetch: async () => ({ allowed: true }),
  isAllowedExtractionDomain: () => true,
  safeFetchExternalPage: async () =>
    new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/html' } }),
}));

import { ProfileExtractor } from '@/lib/ai/ProfileExtractor';
import { transcribeInstagramVoiceNote, isAllowedMetaAudioUrl } from '@/lib/services/automation/voiceTranscriber';
import { POST as qstashPublishPOST } from '@/app/api/webhooks/qstash/publish/route';
import { POST as dpdpPurgePOST } from '@/app/api/cron/dpdp-retention-purge/route';
import { generateHumanizedCampaignOpening } from '@/lib/services/automation/campaignExecutor';
import { GroqProvider } from '@/lib/ai/providers/GroqProvider';
import { markOrderPaid, markSubscriptionPastDueWithGrace } from '@/lib/billing/subscription';
import fs from 'node:fs';
import path from 'node:path';

describe('Unool Lockdown Security & Human Engine Regression Suite', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    dbState.orderRow = null;
    dbState.subscriptionRow = null;
    dbState.workspaceUpdates = [];
    dbState.subscriptionUpdates = [];
    dbState.subscriptionUpserts = [];
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('ProfileExtractor fails closed with clear error instead of hallucinating when fetch returns 403', async () => {
    const res = await ProfileExtractor.extractFromUrl('https://blocked-creator-site.example');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.message).toMatch(/never invent fake profile details/i);
    }
  });

  it('voiceTranscriber blocks non-Meta SSRF URLs before calling fetch', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(isAllowedMetaAudioUrl('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset=1')).toBe(true);
    expect(isAllowedMetaAudioUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isAllowedMetaAudioUrl('https://evil.example.com/note.ogg')).toBe(false);

    const metadataAttempt = await transcribeInstagramVoiceNote(
      'http://169.254.169.254/latest/meta-data',
      'test-groq-key'
    );
    expect(metadataAttempt.ok).toBe(false);
    expect(metadataAttempt.error).toMatch(/Blocked non-Meta/i);

    const externalAttempt = await transcribeInstagramVoiceNote(
      'https://evil.example.com/voice.ogg',
      'test-groq-key'
    );
    expect(externalAttempt.ok).toBe(false);
    expect(externalAttempt.error).toMatch(/Blocked non-Meta/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('QStash publish webhook fails closed with 503 in production when signing keys are absent', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.QSTASH_CURRENT_SIGNING_KEY;
    delete process.env.QSTASH_NEXT_SIGNING_KEY;

    const req = new NextRequest('https://unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ postId: 'p1', workspaceId: 'w1', variants: [] }),
    });

    const res = await qstashPublishPOST(req);
    expect(res.status).toBe(503);
  });

  it('generateHumanizedCampaignOpening rejects banned "Check DM" bot phrases', async () => {
    process.env.GROQ_API_KEY = 'test-groq-key';
    vi.spyOn(GroqProvider.prototype, 'generateObject').mockResolvedValue({
      ok: true,
      value: {
        publicReply: 'Check DM 🚀 sent it right over!',
        dmOpener: 'Link sent! Thanks for reaching out.',
      },
    } as never);

    const result = await generateHumanizedCampaignOpening({
      workspaceId: 'ws-human-1',
      mediaId: 'media-1',
      campaignName: 'Summer Drop',
      brandUsername: 'studio_demo',
      commenterUsername: 'ananya',
      inboundText: 'PP?',
      baseDmBody: 'Here is the Linen Wrap Dress collection link.',
      recentThreadReplies: [],
    });

    expect(result.publicReply).toBeNull();
    expect(result.dmLeadIn).toBeNull();
  });

  it('DPDP retention purge fails closed (503 in prod without CRON_SECRET, 401 when mismatched)', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CRON_SECRET;

    const noSecretReq = new NextRequest('https://unool.co/api/cron/dpdp-retention-purge', {
      method: 'POST',
    });
    const noSecretRes = await dpdpPurgePOST(noSecretReq);
    expect(noSecretRes.status).toBe(503);

    process.env.CRON_SECRET = 'super-secret-cron-token-123';
    const badTokenReq = new NextRequest('https://unool.co/api/cron/dpdp-retention-purge', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-token' },
    });
    const badTokenRes = await dpdpPurgePOST(badTokenReq);
    expect(badTokenRes.status).toBe(401);
  });

  it('subscription lifecycle grants 7-day period on ₹99 trial and 3-day grace window on AutoPay past_due', async () => {
    dbState.orderRow = {
      id: 'ord-1',
      workspace_id: 'ws-trial-1',
      user_id: 'user-trial-1',
      cf_order_id: 'cf_trial_1',
      plan_id: 'pro',
      billing_cycle: 'monthly',
      amount_paise: 9900,
      currency: 'INR',
      status: 'PENDING',
      cf_payment_id: null,
      payment_method: null,
      metadata: { is_trial: true, trial_days: 7, cf_subscription_id: 'sub_trial_1' },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const beforeMs = Date.now();
    const res = await markOrderPaid('cf_trial_1', 'pay_trial_1', 'upi');
    expect(res.success).toBe(true);

    const wsUpdate = dbState.workspaceUpdates[0];
    expect(wsUpdate?.plan).toBe('pro');
    expect(wsUpdate?.plan_status).toBe('trialing');
    const expiresMs = new Date(String(wsUpdate?.plan_expires_at)).getTime();
    const diffDays = (expiresMs - beforeMs) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThan(6.9);
    expect(diffDays).toBeLessThan(7.1);

    dbState.workspaceUpdates = [];
    dbState.subscriptionRow = {
      id: 'sub-row-1',
      workspace_id: 'ws-trial-1',
      user_id: 'user-trial-1',
      plan_id: 'pro',
      billing_cycle: 'monthly',
      amount_paise: 119900,
      currency: 'INR',
      cf_subscription_id: 'sub_trial_1',
      status: 'active',
      metadata: {},
    };

    const graceBefore = Date.now();
    await markSubscriptionPastDueWithGrace({
      cfSubscriptionId: 'sub_trial_1',
      workspaceId: 'ws-trial-1',
      reason: 'Insufficient UPI balance',
    });

    const subUpdate = dbState.subscriptionUpdates[0];
    const graceWsUpdate = dbState.workspaceUpdates[0];
    expect(subUpdate?.status).toBe('past_due');
    expect(graceWsUpdate?.plan_status).toBe('active');
    const graceDiffDays = (new Date(String(graceWsUpdate?.plan_expires_at)).getTime() - graceBefore) / (24 * 60 * 60 * 1000);
    expect(graceDiffDays).toBeGreaterThan(2.9);
    expect(graceDiffDays).toBeLessThan(3.1);
  });

  it('staged lockdown SQL migration matches PLANS_FALLBACK quotas & uses %L for Vault cron_secret escaping', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261202000001_unool_lockdown_plans_humanize_dpdp_cron.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('"ig_comments_per_month": 1000');
    expect(sql).toContain('"ig_comments_per_month": -1');
    expect(sql).toContain('"human_ai_replies_per_month": 30');
    expect(sql).toContain('"human_ai_replies_per_month": 2500');
    expect(sql).toContain('"human_ai_replies_per_month": 12500');
    expect(sql).toContain('"voice_notes_per_month": 5');
    expect(sql).toContain('"voice_notes_per_month": 150');
    expect(sql).toContain('"voice_notes_per_month": 750');
    expect(sql).toContain('"is_publicly_listed": false');
    expect(sql).toContain("headers := jsonb_build_object('Authorization', %L)");
    expect(sql).not.toContain("'Bearer %s'");
  });
});
