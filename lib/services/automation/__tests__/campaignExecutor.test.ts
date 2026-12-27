import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockResolveCommenterFollowStatus,
  mockUpsertWorkspaceContact,
  mockCreateTrackedLink,
  mockDispatchWorkspaceWebhooks,
} = vi.hoisted(() => ({
  mockResolveCommenterFollowStatus: vi.fn(),
  mockUpsertWorkspaceContact: vi.fn(),
  mockCreateTrackedLink: vi.fn(),
  mockDispatchWorkspaceWebhooks: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        gte: () => chain,
        insert: () => chain,
        update: () => chain,
        maybeSingle: async () => ({ data: { id: 'enroll_1' }, error: null }),
      };
      return chain;
    },
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/services/automation/followGatePolicy', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/automation/followGatePolicy')>(
    '@/lib/services/automation/followGatePolicy'
  );
  return {
    ...actual,
    resolveCommenterFollowStatus: (...args: unknown[]) =>
      mockResolveCommenterFollowStatus(...args),
  };
});

vi.mock('@/lib/services/automation/leadCapture', () => ({
  upsertWorkspaceContact: (...args: unknown[]) => mockUpsertWorkspaceContact(...args),
}));

vi.mock('@/lib/services/automation/trackedLinks', () => ({
  createTrackedLink: (...args: unknown[]) => mockCreateTrackedLink(...args),
}));

vi.mock('@/lib/services/automation/leadSync', () => ({
  dispatchWorkspaceWebhooks: (...args: unknown[]) => mockDispatchWorkspaceWebhooks(...args),
}));

vi.mock('@/lib/services/automation/notificationBudget', () => ({
  recordBudgetedNotification: vi.fn().mockResolvedValue(undefined),
}));

import { executeMatchedCampaign } from '../campaignExecutor';
import type { InstagramCampaign } from '../campaignMatcher';

function makeCampaign(overrides: Partial<InstagramCampaign> = {}): InstagramCampaign {
  return {
    id: 'camp_1',
    workspace_id: 'ws_1',
    name: 'Car Link Flow',
    trigger_surface: 'comment',
    trigger_mode: 'fuzzy',
    keywords: ['link'],
    public_replies: [],
    dm_message: 'Here are the details you asked for: {{link}}',
    dm_cta_url: 'https://usha.unool.co/post-mww6490u',
    dm_cta_title: 'Open Link',
    dm_opening_enabled: false,
    require_follow: true,
    humanize_opening: false,
    dedup_user_post_hours: 0,
    is_active: true,
    priority: 100,
    ...overrides,
  } as InstagramCampaign;
}

describe('campaignExecutor — follower comment replies get BOTH public reply and DM', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpsertWorkspaceContact.mockResolvedValue({
      id: 'contact_1',
      opted_out: false,
      is_vip: false,
    });
    mockCreateTrackedLink.mockResolvedValue({
      shortUrl: 'https://usha.unool.co/go/abc123',
      code: 'abc123',
    });
  });

  it('posts BOTH public reply AND private DM for a verified follower even when public_replies is empty', async () => {
    mockResolveCommenterFollowStatus.mockResolvedValueOnce({
      isFollower: true,
      status: 'following',
      source: 'meta_live',
    });

    const postPublicReply = vi.fn().mockResolvedValue({ replyId: 'pub_reply_1' });
    const sendDmForComment = vi.fn().mockResolvedValue({ messageId: 'dm_msg_1' });

    const res = await executeMatchedCampaign({
      workspaceId: 'ws_1',
      connectionId: 'conn_1',
      igUserId: 'ig_brand_1',
      brandUsername: 'dino_saur2926',
      accessToken: 'tok_1',
      automation: {
        postPublicReply,
        sendDmForComment,
      } as any,
      campaign: makeCampaign({ public_replies: [], humanize_opening: false }),
      surface: 'comment',
      triggerEventId: 'cmt_follower_1',
      mediaId: 'media_1',
      platformUserId: 'igsid_follower',
      username: 'swiha_sri',
      inboundText: 'link pampinchu bro',
      recentPublicReplies: [],
    });

    expect(res.executed).toBe(true);
    expect(res.publicReplySent).toBe(true);
    expect(res.dmSent).toBe(true);
    expect(postPublicReply).toHaveBeenCalledTimes(1);
    expect(postPublicReply.mock.calls[0][3]).toMatch(/dm/i);
    expect(sendDmForComment).toHaveBeenCalledTimes(1);
    expect(sendDmForComment.mock.calls[0][4]).toContain('https://usha.unool.co/go/abc123');
    // Public reply is dispatched BEFORE DM
    expect(postPublicReply.mock.invocationCallOrder[0]).toBeLessThan(
      sendDmForComment.mock.invocationCallOrder[0]
    );
  });

  it('posts ONLY the follow-gate public prompt and NO DM for a non-follower', async () => {
    mockResolveCommenterFollowStatus.mockResolvedValueOnce({
      isFollower: false,
      status: 'not_following',
      source: 'meta_live',
    });

    const postPublicReply = vi.fn().mockResolvedValue({ replyId: 'pub_gate_1' });
    const sendDmForComment = vi.fn().mockResolvedValue({ messageId: 'dm_should_not_send' });

    const res = await executeMatchedCampaign({
      workspaceId: 'ws_1',
      connectionId: 'conn_1',
      igUserId: 'ig_brand_1',
      brandUsername: 'dino_saur2926',
      accessToken: 'tok_1',
      automation: {
        postPublicReply,
        sendDmForComment,
      } as any,
      campaign: makeCampaign({ require_follow: true, public_replies: [] }),
      surface: 'comment',
      triggerEventId: 'cmt_nonfollower_1',
      mediaId: 'media_1',
      platformUserId: 'igsid_visitor',
      username: 'new_visitor',
      inboundText: 'link please',
      recentPublicReplies: [],
    });

    expect(res.executed).toBe(true);
    expect(res.publicReplySent).toBe(true);
    expect(res.dmSent).toBe(false);
    expect(postPublicReply).toHaveBeenCalledTimes(1);
    expect(postPublicReply.mock.calls[0][3]).toContain('@dino_saur2926');
    expect(sendDmForComment).not.toHaveBeenCalled();
  });

  it('sends Button Template follow-check and detective retry copy on DM surface for non-followers', async () => {
    const sendSenderAction = vi.fn().mockResolvedValue(undefined);
    const sendButtonTemplateMessage = vi.fn().mockResolvedValue({ messageId: 'btn_camp_1' });

    const initialRes = await executeMatchedCampaign({
      workspaceId: 'ws_1',
      connectionId: 'conn_1',
      igUserId: 'ig_brand_1',
      brandUsername: 'dino_saur2926',
      accessToken: 'tok_1',
      automation: {
        sendSenderAction,
        sendButtonTemplateMessage,
      } as any,
      campaign: makeCampaign({ trigger_surface: 'dm_keyword', require_follow: true }),
      surface: 'dm_keyword',
      triggerEventId: 'dm_evt_1',
      platformUserId: 'igsid_visitor',
      username: 'swiha_sri',
      inboundText: 'link',
      profile: { id: 'igsid_visitor', isUserFollowBusiness: false },
    });

    expect(initialRes.executed).toBe(true);
    expect(initialRes.dmSent).toBe(true);
    expect(sendButtonTemplateMessage).toHaveBeenCalledTimes(1);
    const [, , , initialText, initialButtons] = sendButtonTemplateMessage.mock.calls[0];
    expect(initialText).toContain('Hey @swiha_sri!');
    expect(initialText).toContain('Are you following @dino_saur2926 yet?');
    expect(initialText).toContain('\n\n');
    expect(initialButtons).toEqual([
      {
        type: 'postback',
        title: "I've Followed!",
        payload: 'CONFIRM_CAMPAIGN_FOLLOW:camp_1:enroll_1',
      },
    ]);

    const retryRes = await executeMatchedCampaign({
      workspaceId: 'ws_1',
      connectionId: 'conn_1',
      igUserId: 'ig_brand_1',
      brandUsername: 'dino_saur2926',
      accessToken: 'tok_1',
      automation: {
        sendSenderAction,
        sendButtonTemplateMessage,
      } as any,
      campaign: makeCampaign({ trigger_surface: 'dm_keyword', require_follow: true }),
      surface: 'dm_keyword',
      triggerEventId: 'dm_evt_2',
      platformUserId: 'igsid_visitor',
      username: 'swiha_sri',
      inboundText: 'CONFIRM_CAMPAIGN_FOLLOW:camp_1:enroll_1',
      profile: { id: 'igsid_visitor', isUserFollowBusiness: false },
    });

    expect(retryRes.executed).toBe(true);
    expect(retryRes.dmSent).toBe(true);
    expect(sendButtonTemplateMessage).toHaveBeenCalledTimes(2);
    const retryText = sendButtonTemplateMessage.mock.calls[1][3];
    expect(retryText).toContain('Hold on, detective!');
    expect(retryText).toContain("We couldn't spot your follow just yet!");
    expect(retryText).toContain('@dino_saur2926');
  });
});
