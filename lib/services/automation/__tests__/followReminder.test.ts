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
  buildFollowReminderButtons,
  dispatchSoftFollowReminderDm,
  hasRecentFollowReminderSent,
  isFollowReminderDismissInput,
} from '../followReminder';
import { GET as goRouteGet } from '@/app/go/[code]/route';

describe('Soft Follow Reminder (Instagram DM-only)', () => {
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

  it('builds native Instagram DM Button Template actions with Follow, Maybe later, and Close', () => {
    const buttons = buildFollowReminderButtons('@usha_creator');
    expect(buttons).toEqual([
      { type: 'web_url', title: FOLLOW_REMINDER_FOLLOW_LABEL, url: 'https://instagram.com/usha_creator' },
      { type: 'postback', title: FOLLOW_REMINDER_LATER_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
      { type: 'postback', title: FOLLOW_REMINDER_CLOSE_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
    ]);
  });

  it('sends the interactive follow card EVERY time a link DM is delivered to a non-follower, even if they dismissed it before', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendButtonTemplateMessage = vi.fn().mockResolvedValue({ messageId: 'mid_card_1' });
    const sendQuickReplyMessage = vi.fn();

    // Simulate user previously tapped Close / Maybe later on an earlier link
    mocks.dmLogRows = [{ follow_status: 'reminder_dismissed', reasoning: 'follow_reminder_dismissed' }];

    const res = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'ig_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      recipientUsername: 'ananya',
      brandUsername: 'usha_creator',
      deliveredDmText: 'Here is your link! https://usha.unool.co/lookbook',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendButtonTemplateMessage, sendQuickReplyMessage },
      sourceEventId: 'cmt_2',
    });

    expect(res.sent).toBe(true);
    expect(res.messageId).toBe('mid_card_1');
    expect(sendButtonTemplateMessage).toHaveBeenCalledWith(
      'ig_tok',
      'ig_biz_1',
      'user_123',
      expect.stringContaining('@usha_creator'),
      [
        { type: 'web_url', title: 'Follow', url: 'https://instagram.com/usha_creator' },
        { type: 'postback', title: 'Maybe later', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
        { type: 'postback', title: 'Close ✕', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
      ]
    );
    expect(mocks.dmLogUpserts[0]?.follow_status).toBe('reminder_sent');
  });

  it('stops sending once the user is following, or when Force-Follow is active, or when no link was delivered', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('following');
    const sendButtonTemplateMessage = vi.fn().mockResolvedValue({ messageId: 'mid_x' });
    const sendQuickReplyMessage = vi.fn();

    // 1. User now follows -> skip
    const rFollowing = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Here you go: https://usha.unool.co/guide',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendButtonTemplateMessage, sendQuickReplyMessage },
    });
    expect(rFollowing).toEqual({ sent: false, skippedReason: 'already_following' });

    // 2. Force-Follow active -> skip
    checkUserFollowStatus.mockResolvedValue('not_following');
    const rForce = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Link: https://unool.co/x',
      followReminderEnabled: true,
      requireFollowForDm: true,
      automation: { checkUserFollowStatus, sendButtonTemplateMessage, sendQuickReplyMessage },
    });
    expect(rForce).toEqual({ sent: false, skippedReason: 'disabled_or_force_follow_active' });

    // 3. No link in DM -> skip
    const rNoLink = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Thanks for commenting! ❤️',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendButtonTemplateMessage, sendQuickReplyMessage },
    });
    expect(rNoLink).toEqual({ sent: false, skippedReason: 'no_link_in_delivered_dm' });
    expect(sendButtonTemplateMessage).not.toHaveBeenCalled();

    // 4. Recent reminder detection for plain-text "Maybe later"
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
