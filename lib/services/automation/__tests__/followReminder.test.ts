import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  dmLogRows: [] as Array<Record<string, unknown>>,
  dmLogUpserts: [] as Array<Record<string, unknown>>,
  resolveTrackedClick: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'instagram_dm_logs') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({ data: mocks.dmLogRows, error: null }),
                }),
              }),
            }),
          }),
          upsert: async (row: Record<string, unknown>) => {
            mocks.dmLogUpserts.push(row);
            return { data: row, error: null };
          },
        };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    },
  },
}));

vi.mock('@/lib/services/automation/trackedLinks', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/automation/trackedLinks')>(
    '@/lib/services/automation/trackedLinks'
  );
  return {
    ...actual,
    resolveAndRecordTrackedClick: mocks.resolveTrackedClick,
  };
});

import {
  FOLLOW_REMINDER_CLOSE_LABEL,
  FOLLOW_REMINDER_DISMISS_PAYLOAD,
  FOLLOW_REMINDER_FOLLOW_LABEL,
  FOLLOW_REMINDER_LATER_LABEL,
  FOLLOW_REMINDER_OPEN_LINK_LABEL,
  buildCommentLinkFollowReminderCard,
  buildFollowReminderButtons,
  dispatchCommentLinkWithSoftFollowReminder,
  dispatchSoftFollowReminderDm,
  hasRecentFollowReminderSent,
  isFollowReminderDismissInput,
} from '../followReminder';
import { GET as goRouteGet } from '@/app/go/[code]/route';

describe('Soft Follow Reminder (Instagram DM-only Generic Template Cards)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dmLogRows = [];
    mocks.dmLogUpserts = [];
  });

  it('recognizes Maybe later / Close / DISMISS_FOLLOW_REMINDER postbacks and text cleanly', () => {
    expect(isFollowReminderDismissInput('', FOLLOW_REMINDER_DISMISS_PAYLOAD)).toBe(true);
    expect(isFollowReminderDismissInput('Close ✕', null)).toBe(true);
    expect(isFollowReminderDismissInput('Maybe later', null)).toBe(true);
    expect(isFollowReminderDismissInput('No thanks', null)).toBe(true);
    expect(isFollowReminderDismissInput('Send me the link please', null)).toBe(false);
  });

  it('builds standalone DM card buttons (Follow, Maybe later, Close) and 1-shot comment card (Open Link, Follow, Maybe later)', () => {
    expect(buildFollowReminderButtons('@usha_creator')).toEqual([
      { type: 'web_url', title: FOLLOW_REMINDER_FOLLOW_LABEL, url: 'https://instagram.com/usha_creator' },
      { type: 'postback', title: FOLLOW_REMINDER_LATER_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
      { type: 'postback', title: FOLLOW_REMINDER_CLOSE_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
    ]);

    const commentCard = buildCommentLinkFollowReminderCard({
      linkUrl: 'https://usha.unool.co/lookbook',
      brandUsername: '@dino_saur2926',
      recipientUsername: 'swiha_sri',
    });
    expect(commentCard.title).toContain('@dino_saur2926');
    expect(commentCard.buttons).toEqual([
      { type: 'web_url', title: FOLLOW_REMINDER_OPEN_LINK_LABEL, url: 'https://usha.unool.co/lookbook' },
      { type: 'web_url', title: FOLLOW_REMINDER_FOLLOW_LABEL, url: 'https://instagram.com/dino_saur2926' },
      { type: 'postback', title: FOLLOW_REMINDER_LATER_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
    ]);
  });

  it('sends ONE combined 1-shot Comment Private Reply card (link + Follow + Maybe later) for non-followers and falls back to normal DM for followers', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendGenericTemplateCard = vi.fn().mockResolvedValue({ messageId: 'mid_comment_card_1', usedFallback: false });

    const res = await dispatchCommentLinkWithSoftFollowReminder({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_test_token',
      igUserId: 'ig_biz_1',
      commentId: 'cmt_123',
      commenterId: 'user_456',
      commenterUsername: 'swiha_sri',
      brandUsername: 'dino_saur2926',
      linkUrl: 'https://usha.unool.co/check-out-this-one-materials',
      baseLinkDmText: "Got you, @swiha_sri! Here's everything from the post: https://usha.unool.co/check-out-this-one-materials",
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendGenericTemplateCard },
    });

    expect(res.handled).toBe(true);
    expect(res.ok).toBe(true);
    expect(sendGenericTemplateCard).toHaveBeenCalledWith(
      'IGAA_test_token',
      'ig_biz_1',
      { commentId: 'cmt_123' },
      [
        expect.objectContaining({
          buttons: [
            { type: 'web_url', title: 'Open Link', url: 'https://usha.unool.co/check-out-this-one-materials' },
            { type: 'web_url', title: 'Follow', url: 'https://instagram.com/dino_saur2926' },
            { type: 'postback', title: 'Maybe later', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
          ],
        }),
      ],
      expect.stringContaining('https://instagram.com/dino_saur2926')
    );
    expect(mocks.dmLogUpserts[0]?.follow_status).toBe('reminder_sent');

    // Already following -> returns handled: false so normal link DM runs with no follow reminder
    checkUserFollowStatus.mockResolvedValueOnce('following');
    const followerRes = await dispatchCommentLinkWithSoftFollowReminder({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_test_token',
      igUserId: 'ig_biz_1',
      commentId: 'cmt_124',
      commenterId: 'user_456',
      commenterUsername: 'swiha_sri',
      brandUsername: 'dino_saur2926',
      linkUrl: 'https://usha.unool.co/check-out-this-one-materials',
      baseLinkDmText: 'Here is your link!',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendGenericTemplateCard },
    });
    expect(followerRes).toEqual({ handled: false, ok: false, skippedReason: 'already_following' });
  });

  it('sends the interactive Generic Template follow card EVERY time a link DM is delivered in 24h DMs to a non-follower, even if dismissed before', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendGenericTemplateCard = vi.fn().mockResolvedValue({ messageId: 'mid_card_1', usedFallback: false });
    const sendQuickReplyMessage = vi.fn();

    mocks.dmLogRows = [{ follow_status: 'reminder_dismissed', reasoning: 'follow_reminder_dismissed' }];

    const res = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      recipientUsername: 'ananya',
      brandUsername: 'usha_creator',
      deliveredDmText: 'Here is your link! https://usha.unool.co/lookbook',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendGenericTemplateCard, sendQuickReplyMessage },
      sourceEventId: 'dm_2',
    });

    expect(res.sent).toBe(true);
    expect(res.messageId).toBe('mid_card_1');
    expect(sendGenericTemplateCard).toHaveBeenCalledWith(
      'IGAA_tok',
      'ig_biz_1',
      { id: 'user_123' },
      [
        expect.objectContaining({
          title: 'Follow @usha_creator 💜',
          buttons: [
            { type: 'web_url', title: 'Follow', url: 'https://instagram.com/usha_creator' },
            { type: 'postback', title: 'Maybe later', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
            { type: 'postback', title: 'Close ✕', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
          ],
        }),
      ],
      expect.stringContaining('https://instagram.com/usha_creator')
    );
    expect(mocks.dmLogUpserts[0]?.follow_status).toBe('reminder_sent');
  });

  it('stops sending once the user is following, or when Force-Follow is active, or when no link was delivered', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('following');
    const sendGenericTemplateCard = vi.fn().mockResolvedValue({ messageId: 'mid_x' });
    const sendQuickReplyMessage = vi.fn();

    const rFollowing = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Here you go: https://usha.unool.co/guide',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendGenericTemplateCard, sendQuickReplyMessage },
    });
    expect(rFollowing).toEqual({ sent: false, skippedReason: 'already_following' });

    checkUserFollowStatus.mockResolvedValue('not_following');
    const rForce = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Link: https://unool.co/x',
      followReminderEnabled: true,
      requireFollowForDm: true,
      automation: { checkUserFollowStatus, sendGenericTemplateCard, sendQuickReplyMessage },
    });
    expect(rForce).toEqual({ sent: false, skippedReason: 'disabled_or_force_follow_active' });

    const rNoLink = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Thanks for commenting! ❤️',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendGenericTemplateCard, sendQuickReplyMessage },
    });
    expect(rNoLink).toEqual({ sent: false, skippedReason: 'no_link_in_delivered_dm' });
    expect(sendGenericTemplateCard).not.toHaveBeenCalled();

    mocks.dmLogRows = [{ follow_status: 'reminder_sent', reasoning: 'follow_reminder_sent' }];
    expect(await hasRecentFollowReminderSent('ws-1', 'u1')).toBe(true);
  });

  it('GET /go/[code] always redirects directly (302) with no web follow popup', async () => {
    mocks.resolveTrackedClick.mockResolvedValueOnce({
      destinationUrl: 'https://notion.so/my-free-guide',
      workspaceId: 'ws-1',
    });

    const res = await goRouteGet(
      new NextRequest('https://unool.co/go/abc12345', {
        headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Instagram' },
      }),
      { params: Promise.resolve({ code: 'abc12345' }) }
    );

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://notion.so/my-free-guide');
  });
});
