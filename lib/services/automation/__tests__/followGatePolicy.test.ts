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
  isExplicitCommentLinkOrResourceRequest,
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

  it('never repeats a reply, opening, or wording across many consecutive link asks', () => {
    const sent: string[] = [];
    for (let i = 0; i < 25; i++) {
      const reply = ensureFollowerLinkPublicReply('Check your DM!', [...sent].reverse(), 'Link please');
      expect(reply).toMatch(/inbox/i);
      expect(reply).not.toMatch(/check\s+your\s+(?:dm|inbox)/i);
      const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
      expect(sent.map(norm)).not.toContain(norm(reply));
      const opening = norm(reply).split(' ').slice(0, 2).join(' ');
      expect(sent.map((s) => norm(s).split(' ').slice(0, 2).join(' '))).not.toContain(opening);
      sent.push(reply);
    }
  });

  it('replaces a repetitive AI "check your DM" reply that was already used recently', () => {
    const reply = ensureFollowerLinkPublicReply('Check your DM!', ['Check your DM!'], 'Link please');
    expect(reply).not.toBe('Check your DM!');
    expect(reply).toMatch(/inbox/i);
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

  it('detects explicit comment link and resource requests without matching business enquiries', () => {
    for (const req of [
      'link',
      'Link please',
      'send me the resource',
      'where is the link?',
      'link pampinchu bro',
      'link bhejo',
      'can you share the pdf guide?',
    ]) {
      expect(isExplicitCommentLinkOrResourceRequest(req), `expected true for "${req}"`).toBe(true);
    }

    for (const nonReq of [
      'WhatsApp number please',
      'Where is your store?',
      'do you have more shirts like this?',
      'Contact details?',
      'Product details please',
      'Nice post!',
    ]) {
      expect(isExplicitCommentLinkOrResourceRequest(nonReq), `expected false for "${nonReq}"`).toBe(false);
    }
  });

  it('rejects and replaces any inbox reply that contains a URL', () => {
    const withUnool = ensureFollowerLinkPublicReply(
      'Dropped the link in your inbox: https://usha.unool.co/kit 📩',
      [],
      'link'
    );
    expect(withUnool).toMatch(/inbox/i);
    expect(withUnool).not.toMatch(/https?:\/\/|www\.|unool\.co/i);

    const withExternal = ensureFollowerLinkPublicReply(
      'Sent to your inbox https://notion.so/guide',
      [],
      'send me the resource'
    );
    expect(withExternal).toMatch(/inbox/i);
    expect(withExternal).not.toMatch(/https?:\/\/|www\.|notion\.so/i);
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
