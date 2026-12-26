import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbMockState = {
  contact: null as Record<string, unknown> | null,
  dmLog: null as Record<string, unknown> | null,
};

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        ilike: () => chain,
        in: () => chain,
        gte: () => chain,
        order: () => chain,
        limit: () => chain,
        update: () => ({ eq: () => Promise.resolve({ error: null }) }),
        maybeSingle: async () => {
          if (table === 'workspace_contacts') return { data: dbMockState.contact, error: null };
          if (table === 'instagram_dm_logs') return { data: dbMockState.dmLog, error: null };
          return { data: null, error: null };
        },
      };
      return chain;
    },
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  formatFollowGatePublicAsk,
  ensureFollowerLinkPublicReply,
  resolveCommenterFollowStatus,
} from '../followGatePolicy';

describe('followGatePolicy — Commenter follower verification & link replies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMockState.contact = null;
    dbMockState.dmLog = null;
  });

  it('formats default follow-gate ask with @author handle and respects custom templates', () => {
    expect(formatFollowGatePublicAsk(null, '@dino_saur2926')).toBe(
      '👋 Follow @dino_saur2926 and DM us "link" to get the link! 🚀'
    );
    expect(formatFollowGatePublicAsk('Follow {handle} & DM "link"', '@brand')).toBe(
      'Follow @brand & DM "link"'
    );
  });

  it('replaces "DM us link" / banned "Check your DM" cues with a rotating natural inbox reply', () => {
    const replacedAsk = ensureFollowerLinkPublicReply('DM us "link" and we will send it!', []);
    expect(replacedAsk).toMatch(/inbox/i);
    expect(replacedAsk).not.toMatch(/check\s+your\s+dm/i);

    const replacedFollow = ensureFollowerLinkPublicReply('Follow @brand to unlock!', []);
    expect(replacedFollow).toMatch(/inbox/i);
    expect(replacedFollow).not.toMatch(/check\s+your\s+dm/i);

    const replacedBot = ensureFollowerLinkPublicReply('Check your DM! Just sent it over 📩', []);
    expect(replacedBot).toMatch(/inbox/i);
    expect(replacedBot).not.toMatch(/check\s+your\s+dm/i);

    // Keeps an already-natural inbox reply untouched
    expect(ensureFollowerLinkPublicReply('Dropped the details in your inbox 📩', [])).toBe(
      'Dropped the details in your inbox 📩'
    );
    // Rotates away from a recently used opening
    const rotated = ensureFollowerLinkPublicReply('DM us link', [
      'Dropped the link in your inbox 📩',
    ]);
    expect(rotated).toMatch(/inbox/i);
    expect(rotated).not.toBe('Dropped the link in your inbox 📩');
  });

  it('uses natural regional inbox fallbacks for Romanized Telugu and Hindi commenters without "Check your DM"', () => {
    const teReply = ensureFollowerLinkPublicReply(null, [], 'link pampinchu bro');
    expect(teReply).toMatch(/inbox/i);
    expect(teReply).toMatch(/share\s+chesanu|pettanu/i);
    expect(teReply).not.toMatch(/check\s+your\s+dm/i);

    const hiReply = ensureFollowerLinkPublicReply(null, [], 'link bhejo bhai');
    expect(hiReply).toMatch(/inbox/i);
    expect(hiReply).toMatch(/share\s+kar\s+di|drop\s+kar\s+diya/i);
    expect(hiReply).not.toMatch(/check\s+your\s+dm/i);

    // Keeps existing natural regional inbox reply untouched
    expect(
      ensureFollowerLinkPublicReply('Details mee inbox lo share chesanu 📩', [], 'link pampinchu bro')
    ).toBe('Details mee inbox lo share chesanu 📩');
  });

  it('returns meta_live following when checkUserFollowStatus confirms follower', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('following');
    const res = await resolveCommenterFollowStatus({
      workspaceId: 'ws_1',
      accessToken: 'tok_1',
      commenterId: 'igsid_123',
      commenterUsername: 'fan_user',
      automation: { checkUserFollowStatus },
    });

    expect(res).toEqual({
      isFollower: true,
      status: 'following',
      source: 'meta_live',
    });
    expect(checkUserFollowStatus).toHaveBeenCalledWith('tok_1', 'igsid_123');
  });

  it('returns meta_live not_following when checkUserFollowStatus returns not_following', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const res = await resolveCommenterFollowStatus({
      workspaceId: 'ws_1',
      accessToken: 'tok_1',
      commenterId: 'igsid_456',
      commenterUsername: 'visitor_user',
      automation: { checkUserFollowStatus },
    });

    expect(res).toEqual({
      isFollower: false,
      status: 'not_following',
      source: 'meta_live',
    });
  });

  it('falls back to stored consented DM IGSID and cached follow status when Meta returns unknown', async () => {
    dbMockState.contact = {
      id: 'contact_1',
      platform_user_id: 'igsid_consented_99',
      is_following: true,
    };
    const checkUserFollowStatus = vi.fn().mockResolvedValue('unknown');
    const res = await resolveCommenterFollowStatus({
      workspaceId: 'ws_1',
      accessToken: 'tok_1',
      commenterId: 'comment_from_id_1',
      commenterUsername: 'returning_fan',
      automation: { checkUserFollowStatus },
    });

    expect(checkUserFollowStatus).toHaveBeenCalledWith('tok_1', 'comment_from_id_1');
    expect(checkUserFollowStatus).toHaveBeenCalledWith('tok_1', 'igsid_consented_99');
    expect(res).toEqual({
      isFollower: true,
      status: 'following',
      source: 'cached_verified',
    });
  });

  it('treats completely unverified commenters as non-followers so they get Follow + DM prompt', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('unknown');
    const res = await resolveCommenterFollowStatus({
      workspaceId: 'ws_1',
      accessToken: 'tok_1',
      commenterId: 'new_user_1',
      commenterUsername: 'brand_new_visitor',
      automation: { checkUserFollowStatus },
    });

    expect(res).toEqual({
      isFollower: false,
      status: 'unknown',
      source: 'unverified',
    });
  });
});
