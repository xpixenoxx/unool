import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  checkHumanAiReplyQuota,
  checkVoiceNoteQuota,
  releaseQuotaReservation,
  resetQuotaReservationsForTest,
} from '../aiQuotaGuard';
import { evaluateAiReplyQuality } from '../aiReplyQuality';
import { ensureFollowerLinkPublicReply } from '../followGatePolicy';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function makeDbMock(counts: Record<string, number>, errorTables: Set<string> = new Set()) {
  return {
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        ilike: () => chain,
        gte: () => chain,
        then: (resolve: any) =>
          Promise.resolve(
            errorTables.has(table)
              ? { count: null, error: { message: `DB error on ${table}` } }
              : { count: counts[table] ?? 0, error: null }
          ).then(resolve),
      };
      return chain;
    },
  } as any;
}

const BANNED_ROBOTIC_PHRASES =
  /\b(check\s+(?:your\s+)?(?:dm|dms|inbox)|dm\s+sent|link\s+in\s+dm|link\s+sent|sent\s+you\s+a\s+dm|thanks\s+for\s+reaching\s+out)\b/i;

describe('Queued vs Sync Automation Parity & Fail-Closed Suite (PROMPT14 §4A)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetQuotaReservationsForTest();
  });

  it('distinguishes legitimate unlimited (-1) from missing/corrupt plan data (fail-closed)', async () => {
    const db = makeDbMock({});
    expect((await checkHumanAiReplyQuota('ws-1', -1, db)).allowed).toBe(true);
    expect((await checkVoiceNoteQuota('ws-1', -1, db)).allowed).toBe(true);

    const missing = await checkHumanAiReplyQuota('ws-1', undefined, db);
    expect(missing.allowed).toBe(false);
    expect(missing.unavailable).toBe(true);

    const nullLimit = await checkHumanAiReplyQuota('ws-1', null, db);
    expect(nullLimit.allowed).toBe(false);
    expect(nullLimit.unavailable).toBe(true);

    const nanVoice = await checkVoiceNoteQuota('ws-1', Number.NaN, db);
    expect(nanVoice.allowed).toBe(false);
    expect(nanVoice.unavailable).toBe(true);
  });

  it('fails closed on Supabase { error } object and thrown exceptions (never defaults to 0 usage)', async () => {
    const errDb = makeDbMock({}, new Set(['instagram_comment_logs']));
    const resErr = await checkHumanAiReplyQuota('ws-1', 30, errDb);
    expect(resErr.allowed).toBe(false);
    expect(resErr.unavailable).toBe(true);
    expect(resErr.reason).toMatch(/preserved for human review/i);

    const voiceErrDb = makeDbMock({}, new Set(['instagram_dm_logs']));
    const vResErr = await checkVoiceNoteQuota('ws-1', 5, voiceErrDb);
    expect(vResErr.allowed).toBe(false);
    expect(vResErr.unavailable).toBe(true);

    const throwingDb = {
      from: () => {
        throw new Error('network reset');
      },
    } as any;
    const thrownRes = await checkHumanAiReplyQuota('ws-1', 30, throwingDb);
    expect(thrownRes.allowed).toBe(false);
    expect(thrownRes.unavailable).toBe(true);
  });

  it('handles zero allowance, last unit, exhausted allowance, and month rollover', async () => {
    const dbZero = makeDbMock({ instagram_comment_logs: 0, instagram_dm_logs: 0 });
    expect((await checkHumanAiReplyQuota('ws-1', 0, dbZero)).allowed).toBe(false);

    const dbLast = makeDbMock({ instagram_comment_logs: 20, instagram_dm_logs: 9 });
    expect((await checkHumanAiReplyQuota('ws-1', 30, dbLast)).allowed).toBe(true);

    const dbExhausted = makeDbMock({ instagram_comment_logs: 20, instagram_dm_logs: 10 });
    expect((await checkHumanAiReplyQuota('ws-1', 30, dbExhausted)).allowed).toBe(false);

    // Month boundary rollover: deterministic now date
    let capturedMonthStart = '';
    const captureDb = {
      from: () => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          gte: (_col: string, val: string) => {
            capturedMonthStart = val;
            return chain;
          },
          then: (resolve: any) => Promise.resolve({ count: 0, error: null }).then(resolve),
        };
        return chain;
      },
    } as any;
    await checkHumanAiReplyQuota('ws-rollover', 30, captureDb, {
      now: new Date('2027-01-01T00:05:00.000Z'),
    });
    expect(capturedMonthStart).toBe('2027-01-01T00:00:00.000Z');
  });

  it('allows AT MOST ONE of two simultaneous events competing for the single remaining unit', async () => {
    const db = makeDbMock({ instagram_comment_logs: 29, instagram_dm_logs: 0 });
    const [a, b] = await Promise.all([
      checkHumanAiReplyQuota('ws-race', 30, db, { reserve: true }),
      checkHumanAiReplyQuota('ws-race', 30, db, { reserve: true }),
    ]);

    const allowedCount = [a.allowed, b.allowed].filter(Boolean).length;
    expect(allowedCount).toBe(1);

    // Separate workspace is unaffected
    const ws2 = await checkHumanAiReplyQuota('ws-other', 30, makeDbMock({ instagram_comment_logs: 0, instagram_dm_logs: 0 }), { reserve: true });
    expect(ws2.allowed).toBe(true);

    // Releasing the granted slot allows future requests cleanly
    releaseQuotaReservation(a.reservationKey || b.reservationKey);
    releaseQuotaReservation(ws2.reservationKey);
  });

  it('hard-stops invented price, promo code, COD, stock, and shipping claims even when enforceStopOnLowQuality=false', () => {
    const cases = [
      'Price is ₹1,499 today only!',
      'Use code VIP50 at checkout!',
      'Yes, COD is available across India!',
      'This saree is in stock and ships today with free shipping!',
    ];

    for (const candidate of cases) {
      const evalRes = evaluateAiReplyQuality({
        replyText: candidate,
        inboundText: 'Anna ee saree rate entha, COD undha?',
        channel: 'dm',
        modelConfidence: 0.95,
        allowedFactsText: 'Linen Saree collection. Ask team for pricing and delivery.',
        enforceStopOnLowQuality: false, // Style preference MUST NOT authorise invented claims!
      });
      expect(evalRes.shouldStop, `Expected hard stop for: ${candidate}`).toBe(true);
      expect(evalRes.hallucinatedFacts.length).toBeGreaterThan(0);
    }
  });

  it('follow-gate fallback replies across EN/TE/HI/TA never match BANNED_ROBOTIC_PHRASES', () => {
    const inputs = [
      { cand: 'DM us link!', text: 'link please' },
      { cand: 'Check your DM! Sent it over', text: 'link please' },
      { cand: null, text: 'link pampinchu bro' },
      { cand: null, text: 'link bhejo bhai' },
      { cand: null, text: 'link anuppu bro' },
    ];
    for (const { cand, text } of inputs) {
      const rendered = ensureFollowerLinkPublicReply(cand, [], text);
      expect(rendered.length).toBeGreaterThan(6);
      expect(BANNED_ROBOTIC_PHRASES.test(rendered), `Banned phrase leaked: ${rendered}`).toBe(false);
    }
  });
});
