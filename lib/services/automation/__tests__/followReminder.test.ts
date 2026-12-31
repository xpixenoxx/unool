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
  SOFT_FOLLOW_REMINDER_DM_VARIANTS,
  buildFollowReminderButtons,
  dispatchSoftFollowReminderDm,
  hasRecentFollowReminderSent,
  isFollowReminderDismissInput,
  isSoftFollowReminderLog,
  pickFreshFollowReminderMessage,
} from '../followReminder';
import { GET as goRouteGet } from '@/app/go/[code]/route';

describe('Soft Follow Reminder (Separate Box 2 for Comments + All DMs)', () => {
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
    expect(isFollowReminderDismissInput('hi', null)).toBe(false);
  });

  it('builds the 3 stacked buttons (Follow, Maybe later, Close ✕) for Box 2', () => {
    expect(buildFollowReminderButtons('@dino_saur2926')).toEqual([
      { type: 'web_url', title: FOLLOW_REMINDER_FOLLOW_LABEL, url: 'https://instagram.com/dino_saur2926' },
      { type: 'postback', title: FOLLOW_REMINDER_LATER_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
      { type: 'postback', title: FOLLOW_REMINDER_CLOSE_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
    ]);
  });

  it('sends Box 2 button card on ANY inbound DM (e.g. "hi" greeting) AND comment link DMs for non-followers, even if previously dismissed', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendButtonTemplateMessage = vi.fn().mockResolvedValue({ messageId: 'mid_box2_1' });
    const sendGenericTemplateCard = vi.fn();
    const sendQuickReplyMessage = vi.fn();

    mocks.dmLogRows = [{ follow_status: 'reminder_dismissed', reasoning: 'follow_reminder_dismissed' }];

    const res = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'IGAA_tok',
      igUserId: 'ig_biz_1',
      recipientId: 'user_123',
      recipientUsername: 'panther.6014283',
      brandUsername: 'dino_saur2926',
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

    expect(res.sent).toBe(true);
    expect(res.messageId).toBe('mid_box2_1');
    expect(sendButtonTemplateMessage).toHaveBeenCalledWith(
      'IGAA_tok',
      'ig_biz_1',
      'user_123',
      expect.stringContaining('@dino_saur2926'),
      [
        { type: 'web_url', title: 'Follow', url: 'https://instagram.com/dino_saur2926' },
        { type: 'postback', title: 'Maybe later', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
        { type: 'postback', title: 'Close ✕', payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
      ]
    );
    expect(mocks.dmLogUpserts[0]?.follow_status).toBe('reminder_sent');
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

  it('rotates fresh, context-aware Soft Follow copy so consecutive DMs never repeat the same wording', () => {
    const seen: string[] = [];
    for (let i = 0; i < SOFT_FOLLOW_REMINDER_DM_VARIANTS.length; i += 1) {
      const next = pickFreshFollowReminderMessage({
        context: 'dm',
        recentMessages: [...seen].reverse(),
        brandUsername: 'dino_saur2926',
      });
      expect(seen).not.toContain(next);
      expect(next).toContain('@dino_saur2926');
      expect(next.toLowerCase()).not.toContain('hope that helps');
      seen.push(next);
    }

    // Even after exhausting every variant, never repeats the immediately preceding message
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
