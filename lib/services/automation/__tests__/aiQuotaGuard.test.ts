import { describe, expect, it, vi } from 'vitest';
import { checkHumanAiReplyQuota, checkVoiceNoteQuota } from '../aiQuotaGuard';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function makeMockClient(counts: Record<string, number>) {
  return {
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        ilike: () => chain,
        gte: () => chain,
        then: (resolve: any) => Promise.resolve({ count: counts[table] ?? 0, error: null }).then(resolve),
      };
      return chain;
    },
  } as any;
}

describe('aiQuotaGuard runtime enforcement (CQ-07)', () => {
  it('fails closed on missing/undefined limits and allows explicit unlimited (-1)', async () => {
    const client = { from: vi.fn() } as any;
    expect((await checkHumanAiReplyQuota('ws-1', -1, client)).allowed).toBe(true);
    expect((await checkVoiceNoteQuota('ws-1', -1, client)).allowed).toBe(true);
    expect((await checkHumanAiReplyQuota('ws-1', undefined, client)).allowed).toBe(false);
    expect((await checkHumanAiReplyQuota('ws-1', undefined, client)).unavailable).toBe(true);
    expect(client.from).not.toHaveBeenCalled();
  });

  it('denies zero quota immediately', async () => {
    const client = { from: vi.fn() } as any;
    expect((await checkHumanAiReplyQuota('ws-1', 0, client)).allowed).toBe(false);
    expect((await checkVoiceNoteQuota('ws-1', 0, client)).allowed).toBe(false);
  });

  it('blocks human AI replies when comments + DMs reach monthly cap', async () => {
    const client = makeMockClient({ instagram_comment_logs: 20, instagram_dm_logs: 10 });
    const blocked = await checkHumanAiReplyQuota('ws-1', 30, client);
    expect(blocked.allowed).toBe(false);
    expect(blocked.used).toBe(30);
    expect(blocked.reason).toContain('30/30');

    const allowed = await checkHumanAiReplyQuota('ws-1', 31, client);
    expect(allowed.allowed).toBe(true);
  });

  it('blocks Whisper voice notes when monthly transcription cap is reached', async () => {
    const client = makeMockClient({ instagram_dm_logs: 5 });
    const blocked = await checkVoiceNoteQuota('ws-1', 5, client);
    expect(blocked.allowed).toBe(false);
    expect(blocked.used).toBe(5);
    expect(blocked.reason).toContain('5/5');

    const allowed = await checkVoiceNoteQuota('ws-1', 6, client);
    expect(allowed.allowed).toBe(true);
  });
});
