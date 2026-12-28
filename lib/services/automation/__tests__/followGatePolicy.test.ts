import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbMockState = {
  contact: null as Record<string, unknown> | null,
  dmLog: null as Record<string, unknown> | null,
  contactUpdates: [] as Array<Record<string, unknown>>,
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
        update: (payload: Record<string, unknown>) => {
          if (table === 'workspace_contacts') dbMockState.contactUpdates.push(payload);
          return { eq: () => Promise.resolve({ error: null }) };
        },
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
    dbMockState.contactUpdates.length = 0;
  });

  it('formats default follow-gate ask with @author handle and respects custom templates', () => {
    expect(formatFollowGatePublicAsk(null, '@dino_saur2926')).toBe(
      '👋 Follow @dino_saur2926 and DM us "link" to get the link! 🚀'
    );
    expect(formatFollowGatePublicAsk('Follow {handle} & DM "link"', '@brand')).toBe(
      'Follow @brand & DM "link"'
    );
  });

  it('replaces "DM us link" / missing DM cue with a rotating "Check your DM" reply', () => {
    expect(ensureFollowerLinkPublicReply('DM us "link" and we will send it!', [])).toMatch(
      /check your dm/i
    );
    expect(ensureFollowerLinkPublicReply('Follow @brand to unlock!', [])).toMatch(
      /check your dm/i
    );
    expect(ensureFollowerLinkPublicReply('Check your DM! Just sent it over 📩', [])).toBe(
      'Check your DM! Just sent it over 📩'
    );
    // Rotates away from a recently used opening
    const rotated = ensureFollowerLinkPublicReply('DM us link', [
      'Check your DM! Sent the link over 📩',
    ]);
    expect(rotated).toMatch(/check your dm/i);
    expect(rotated).not.toBe('Check your DM! Sent the link over 📩');
  });

  it('uses natural regional Check your DM fallbacks for Romanized Telugu and Hindi commenters', () => {
    const teReply = ensureFollowerLinkPublicReply(null, [], 'link pampinchu bro');
    expect(teReply).toMatch(/dm/i);
    expect(teReply).toMatch(/pampincha|chudu/i);

    const hiReply = ensureFollowerLinkPublicReply(null, [], 'link bhejo bhai');
    expect(hiReply).toMatch(/dm/i);
    expect(hiReply).toMatch(/bhej|dekho/i);

    // Keeps existing natural regional DM reply untouched
    expect(
      ensureFollowerLinkPublicReply('DM chudu! Details pampincha 📩', [], 'link pampinchu bro')
    ).toBe('DM chudu! Details pampincha 📩');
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
      is_following_business: true,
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

  it('writes is_following_business (not is_following) when updating cached follow status from Meta live check', async () => {
    dbMockState.contact = {
      id: 'contact_live_1',
      platform_user_id: 'igsid_live_1',
      is_following_business: false,
    };
    const checkUserFollowStatus = vi.fn().mockResolvedValue('following');
    const res = await resolveCommenterFollowStatus({
      workspaceId: 'ws_1',
      accessToken: 'tok_1',
      commenterId: 'igsid_live_1',
      commenterUsername: 'live_fan',
      automation: { checkUserFollowStatus },
    });

    expect(res.isFollower).toBe(true);
    expect(dbMockState.contactUpdates).toContainEqual({ is_following_business: true });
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
