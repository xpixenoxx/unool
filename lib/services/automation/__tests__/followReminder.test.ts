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
  DM_FOLLOW_REMINDER_WINDOW_MS,
  FOLLOW_REMINDER_DISMISS_PAYLOAD,
  FOLLOW_REMINDER_FOLLOW_LABEL,
  FOLLOW_REMINDER_LATER_LABEL,
  SOFT_FOLLOW_REMINDER_DM_VARIANTS,
  buildFollowReminderButtons,
  dispatchSoftFollowReminderDm,
  hasRecentFollowReminderSent,
  isFollowReminderDismissInput,
  isSoftFollowReminderLog,
  pickFreshFollowReminderMessage,
} from '../followReminder';
import { GET as goRouteGet } from '@/app/go/[code]/route';

describe('Soft Follow Reminder (2 buttons: Follow + Maybe later, 24h DM cooldown, every-time comments)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dmLogRows = [];
    mocks.dmLogUpserts = [];
  });

  it('recognizes Maybe later / DISMISS_FOLLOW_REMINDER postbacks and text cleanly', () => {
    expect(isFollowReminderDismissInput('', FOLLOW_REMINDER_DISMISS_PAYLOAD)).toBe(true);
    expect(isFollowReminderDismissInput('Maybe later', null)).toBe(true);
    expect(isFollowReminderDismissInput('No thanks', null)).toBe(true);
    expect(isFollowReminderDismissInput('hi', null)).toBe(false);
  });

  it('builds ONLY 2 clean buttons (Follow and Maybe later — no Close button)', () => {
    expect(buildFollowReminderButtons('@dino_saur2926')).toEqual([
      { type: 'web_url', title: FOLLOW_REMINDER_FOLLOW_LABEL, url: 'https://instagram.com/dino_saur2926' },
      { type: 'postback', title: FOLLOW_REMINDER_LATER_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
    ]);
  });

  it('sends Box 2 once per 24h in DM conversations, skips subsequent DMs in the same 24h window, and sends again after 24h', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendButtonTemplateMessage = vi.fn().mockResolvedValue({ messageId: 'mid_box2_1' });
    const sendGenericTemplateCard = vi.fn();
    const sendQuickReplyMessage = vi.fn();

    // 1. First DM in 24h window -> sends Box 2 with Follow + Maybe later
    const first = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      recipientUsername: 'panther.6014283',
      brandUsername: 'dino_saur2926',
      context: 'dm',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: {
        checkUserFollowStatus,
        sendButtonTemplateMessage,
        sendGenericTemplateCard,
        sendQuickReplyMessage,
      },
      sourceEventId: 'dm_hi_1',
    });
    expect(first.sent).toBe(true);
    expect(sendButtonTemplateMessage).toHaveBeenCalledWith(
      'IGAA_tok',
      'ig_biz_1',
      'user_123',
      expect.stringContaining('@dino_saur2926'),
      [
        { type: 'web_url', title: 'Follow', url: 'https://instagram.com/dino_saur2926' },
        { type: 'postback', title: 'Maybe later', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
      ]
    );

    // 2. Follow-up DM inside the same 24h window (after reminder_sent) -> SKIPS without hitting Meta API
    mocks.dmLogRows = [
      {
        ai_reply: sendButtonTemplateMessage.mock.calls[0][3],
        follow_status: 'reminder_sent',
        reasoning: 'follow_reminder_sent',
        created_at: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      },
    ];
    const afterSent = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      brandUsername: 'dino_saur2926',
      context: 'dm',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: {
        checkUserFollowStatus,
        sendButtonTemplateMessage,
        sendGenericTemplateCard,
        sendQuickReplyMessage,
      },
      sourceEventId: 'dm_hi_2a',
    });
    expect(afterSent).toEqual({ sent: false, skippedReason: 'already_reminded_in_24h_window' });
    expect(sendButtonTemplateMessage).toHaveBeenCalledTimes(1);
    expect(checkUserFollowStatus).toHaveBeenCalledTimes(1);

    // 3. Follow-up DM inside the same 24h window (after reminder_dismissed) -> SKIPS
    mocks.dmLogRows = [
      {
        follow_status: 'reminder_dismissed',
        reasoning: 'follow_reminder_dismissed',
        created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      },
    ];
    const afterDismissed = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      brandUsername: 'dino_saur2926',
      context: 'dm',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: {
        checkUserFollowStatus,
        sendButtonTemplateMessage,
        sendGenericTemplateCard,
        sendQuickReplyMessage,
      },
      sourceEventId: 'dm_hi_2b',
    });
    expect(afterDismissed).toEqual({ sent: false, skippedReason: 'already_reminded_in_24h_window' });
    expect(sendButtonTemplateMessage).toHaveBeenCalledTimes(1);

    // 4. After 24h window expires -> sends again with fresh wording!
    mocks.dmLogRows = [
      {
        ai_reply: sendButtonTemplateMessage.mock.calls[0][3],
        follow_status: 'reminder_sent',
        reasoning: 'follow_reminder_sent',
        created_at: new Date(Date.now() - DM_FOLLOW_REMINDER_WINDOW_MS - 60_000).toISOString(),
      },
    ];
    const nextDay = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      brandUsername: 'dino_saur2926',
      context: 'dm',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: {
        checkUserFollowStatus,
        sendButtonTemplateMessage,
        sendGenericTemplateCard,
        sendQuickReplyMessage,
      },
      sourceEventId: 'dm_hi_3',
    });
    expect(nextDay.sent).toBe(true);
    expect(sendButtonTemplateMessage).toHaveBeenCalledTimes(2);
    expect(sendButtonTemplateMessage.mock.calls[1][3]).not.toBe(sendButtonTemplateMessage.mock.calls[0][3]);
  });

  it('asks EVERY time on comments (context: comment_link) even within 24h if still not following', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendButtonTemplateMessage = vi.fn().mockResolvedValue({ messageId: 'mid_cmt_box2' });
    const sendGenericTemplateCard = vi.fn();
    const sendQuickReplyMessage = vi.fn();

    mocks.dmLogRows = [
      {
        ai_reply: 'Previous reminder text',
        follow_status: 'reminder_dismissed',
        reasoning: 'follow_reminder_dismissed',
        created_at: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      },
    ];

    const res = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      brandUsername: 'dino_saur2926',
      context: 'comment_link',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: {
        checkUserFollowStatus,
        sendButtonTemplateMessage,
        sendGenericTemplateCard,
        sendQuickReplyMessage,
      },
      sourceEventId: 'cmt_2',
    });

    expect(res.sent).toBe(true);
    expect(sendButtonTemplateMessage).toHaveBeenCalledTimes(1);
  });

  it('skips when the user is already following or when Force-Follow is active', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('following');
    const sendButtonTemplateMessage = vi.fn().mockResolvedValue({ messageId: 'mid_x' });
    const sendGenericTemplateCard = vi.fn();
    const sendQuickReplyMessage = vi.fn();

    const rFollowing = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'biz',
      recipientId: 'u1',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: {
        checkUserFollowStatus,
        sendButtonTemplateMessage,
        sendGenericTemplateCard,
        sendQuickReplyMessage,
      },
    });
    expect(rFollowing).toEqual({ sent: false, skippedReason: 'already_following' });

    checkUserFollowStatus.mockResolvedValue('not_following');
    const rForce = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'biz',
      recipientId: 'u1',
      followReminderEnabled: true,
      requireFollowForDm: true,
      automation: {
        checkUserFollowStatus,
        sendButtonTemplateMessage,
        sendGenericTemplateCard,
        sendQuickReplyMessage,
      },
    });
    expect(rForce).toEqual({ sent: false, skippedReason: 'disabled_or_force_follow_active' });
    expect(sendButtonTemplateMessage).not.toHaveBeenCalled();
  });

  it('identifies Soft Follow Reminder log rows so they never consume the 4-DM/24h conversation turn limit', async () => {
    expect(isSoftFollowReminderLog({ follow_status: 'reminder_sent', reasoning: '' })).toBe(true);
    expect(isSoftFollowReminderLog({ follow_status: 'reminder_dismissed', reasoning: '' })).toBe(true);
    expect(isSoftFollowReminderLog({ follow_status: null, reasoning: 'follow_reminder_sent: box 2' })).toBe(true);
    expect(isSoftFollowReminderLog({ follow_status: 'not_following', reasoning: 'Normal DM reply' })).toBe(false);

    mocks.dmLogRows = [{ follow_status: 'reminder_sent', reasoning: 'follow_reminder_sent' }];
    expect(await hasRecentFollowReminderSent('ws-1', 'u1')).toBe(true);
  });

  it('rotates fresh, context-aware Soft Follow copy so consecutive prompts never repeat', () => {
    const seen: string[] = [];
    for (let i = 0; i < SOFT_FOLLOW_REMINDER_DM_VARIANTS.length; i += 1) {
      const next = pickFreshFollowReminderMessage({
        context: 'dm',
        recentMessages: [...seen].reverse(),
        brandUsername: 'dino_saur2926',
      });
      expect(seen).not.toContain(next);
      expect(next).toContain('@dino_saur2926');
      seen.push(next);
    }

    const afterFullCycle = pickFreshFollowReminderMessage({
      context: 'dm',
      recentMessages: [seen[seen.length - 1], ...seen.slice(0, -1)],
      brandUsername: 'dino_saur2926',
    });
    expect(afterFullCycle).not.toBe(seen[seen.length - 1]);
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
