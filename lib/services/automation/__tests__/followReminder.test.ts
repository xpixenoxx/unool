import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  dmLogRows: [] as Array<Record<string, unknown>>,
  dmLogUpserts: [] as Array<Record<string, unknown>>,
  configRow: null as Record<string, unknown> | null,
  igConnRow: null as Record<string, unknown> | null,
  workspaceSettings: null as Record<string, unknown> | null,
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
      if (table === 'instagram_automation_config') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: mocks.configRow, error: null }),
            }),
          }),
        };
      }
      if (table === 'platform_connections') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({ data: mocks.igConnRow, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'workspaces') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { settings: mocks.workspaceSettings }, error: null }),
            }),
          }),
          update: () => ({
            eq: async () => ({ data: null, error: null }),
          }),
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
  dispatchSoftFollowReminderDm,
  formatFollowReminderDmMessage,
  formatFollowReminderPopupMessage,
  isFollowReminderDismissInput,
  loadWorkspaceFollowReminderConfig,
} from '../followReminder';
import { GET as goRouteGet } from '@/app/go/[code]/route';

describe('Soft Follow Reminder (DM + Dismissible Web Popup)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dmLogRows = [];
    mocks.dmLogUpserts = [];
    mocks.configRow = null;
    mocks.igConnRow = null;
    mocks.workspaceSettings = null;
  });

  it('recognizes Close / Maybe later / DISMISS_FOLLOW_REMINDER payloads cleanly', () => {
    expect(isFollowReminderDismissInput('', FOLLOW_REMINDER_DISMISS_PAYLOAD)).toBe(true);
    expect(isFollowReminderDismissInput('Close ✕', null)).toBe(true);
    expect(isFollowReminderDismissInput('Maybe later', null)).toBe(true);
    expect(isFollowReminderDismissInput('No thanks', null)).toBe(true);
    expect(isFollowReminderDismissInput('Send me the link please', null)).toBe(false);
  });

  it('formats DM reminder with 1-tap Instagram profile link and formats clean popup copy', () => {
    const dm = formatFollowReminderDmMessage(null, {
      username: 'rahul',
      brandUsername: '@usha_creator',
    });
    expect(dm).toContain('@usha_creator');
    expect(dm).toContain('https://instagram.com/usha_creator');

    const popup = formatFollowReminderPopupMessage(
      'Follow {author} at https://instagram.com/usha_creator for weekly drops!',
      { brandUsername: '@usha_creator' }
    );
    expect(popup).toContain('@usha_creator');
    expect(popup).not.toContain('https://');
  });

  it('sends a one-time non-blocking DM reminder with Close button AFTER a link is delivered to a non-follower', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendQuickReplyMessage = vi.fn().mockResolvedValue({ messageId: 'mid_remind_1' });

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
      automation: { checkUserFollowStatus, sendQuickReplyMessage },
      sourceEventId: 'cmt_1',
    });

    expect(res.sent).toBe(true);
    expect(res.messageId).toBe('mid_remind_1');
    expect(sendQuickReplyMessage).toHaveBeenCalledWith(
      'ig_tok',
      'ig_biz_1',
      'user_123',
      expect.stringContaining('https://instagram.com/usha_creator'),
      [{ title: FOLLOW_REMINDER_CLOSE_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD }]
    );
    expect(mocks.dmLogUpserts[0]?.follow_status).toBe('reminder_sent');
  });

  it('never sends a reminder when Force-Follow is active, no link was sent, user already follows, or user previously closed it', async () => {
    const checkUserFollowStatus = vi.fn().mockResolvedValue('not_following');
    const sendQuickReplyMessage = vi.fn().mockResolvedValue({ messageId: 'mid_x' });

    // 1. Force-Follow active -> skip
    const r1 = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Link: https://unool.co/x',
      followReminderEnabled: true,
      requireFollowForDm: true,
      automation: { checkUserFollowStatus, sendQuickReplyMessage },
    });
    expect(r1).toEqual({ sent: false, skippedReason: 'disabled_or_force_follow_active' });

    // 2. No link in delivered DM -> skip
    const r2 = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Thanks so much for the love! ❤️',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendQuickReplyMessage },
    });
    expect(r2).toEqual({ sent: false, skippedReason: 'no_link_in_delivered_dm' });

    // 3. Already following -> skip
    checkUserFollowStatus.mockResolvedValueOnce('following');
    const r3 = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Here you go: https://usha.unool.co/guide',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendQuickReplyMessage },
    });
    expect(r3).toEqual({ sent: false, skippedReason: 'already_following' });

    // 4. User previously dismissed/closed reminder -> never asks again
    mocks.dmLogRows = [{ follow_status: 'reminder_dismissed', reasoning: 'follow_reminder_dismissed' }];
    const r4 = await dispatchSoftFollowReminderDm({
      workspaceId: 'ws-1',
      accessToken: 'tok',
      igUserId: 'biz',
      recipientId: 'u1',
      deliveredDmText: 'Here you go: https://usha.unool.co/guide',
      followReminderEnabled: true,
      requireFollowForDm: false,
      automation: { checkUserFollowStatus, sendQuickReplyMessage },
    });
    expect(r4).toEqual({ sent: false, skippedReason: 'already_dismissed' });
    expect(sendQuickReplyMessage).not.toHaveBeenCalled();
  });

  it('GET /go/[code] renders a dismissible follow reminder popup for external links when enabled, and redirects directly for Unool Brand Materials pages', async () => {
    mocks.configRow = {
      enabled: true,
      require_follow_for_dm: false,
      follow_reminder_enabled: true,
      follow_reminder_message: 'Follow @{author} for more free templates! <script>alert(1)</script>',
    };
    mocks.igConnRow = { username: 'usha_creator' };

    // External URL -> dismissible popup HTML with escaped content & close/continue link
    mocks.resolveTrackedClick.mockResolvedValueOnce({
      destinationUrl: 'https://notion.so/my-free-guide',
      workspaceId: 'ws-1',
    });
    const extRes = await goRouteGet(
      new NextRequest('https://unool.co/go/abc12345', {
        headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Instagram' },
      }),
      { params: Promise.resolve({ code: 'abc12345' }) }
    );
    expect(extRes.status).toBe(200);
    const html = await extRes.text();
    expect(html).toContain('Follow @usha_creator');
    expect(html).toContain('Close &amp; Open Link');
    expect(html).toContain('https://notion.so/my-free-guide');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    // Unool Brand Materials URL -> direct 302 (BrandMaterialsPageView renders the popup itself)
    mocks.resolveTrackedClick.mockResolvedValueOnce({
      destinationUrl: 'https://usha.unool.co/lookbook',
      workspaceId: 'ws-1',
    });
    const brandRes = await goRouteGet(
      new NextRequest('https://unool.co/go/brand123', {
        headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Instagram' },
      }),
      { params: Promise.resolve({ code: 'brand123' }) }
    );
    expect(brandRes.status).toBe(302);
    expect(brandRes.headers.get('location')).toBe('https://usha.unool.co/lookbook');

    // Also verify loadWorkspaceFollowReminderConfig returns disabled when Force-Follow is enabled
    mocks.configRow = {
      enabled: true,
      require_follow_for_dm: true,
      follow_reminder_enabled: true,
      follow_reminder_message: 'Hi',
    };
    const cfgDisabled = await loadWorkspaceFollowReminderConfig('ws-1');
    expect(cfgDisabled.enabled).toBe(false);
  });
});
