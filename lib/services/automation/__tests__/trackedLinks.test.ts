import { describe, it, expect, vi, beforeEach } from 'vitest';

const { dbInsertSpy, dbUpdateSpy, mockCancelScheduledTask, mockDispatchWebhooks } = vi.hoisted(() => ({
  dbInsertSpy: vi.fn().mockResolvedValue({ error: null }),
  dbUpdateSpy: vi.fn().mockResolvedValue({ error: null }),
  mockCancelScheduledTask: vi.fn().mockResolvedValue(true),
  mockDispatchWebhooks: vi.fn().mockResolvedValue({ delivered: 0, failed: 0 }),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        insert: (...args: unknown[]) => dbInsertSpy(...args),
        update: (...args: unknown[]) => {
          dbUpdateSpy(...args);
          return chain;
        },
        maybeSingle: async () => ({
          data: {
            id: 'link_1',
            workspace_id: 'ws_1',
            destination_url: 'https://usha.unool.co/shirt',
            campaign_id: 'camp_1',
            enrollment_id: 'enroll_1',
            contact_id: 'contact_1',
            ab_variant: 'A',
            click_count: 0,
            nudge_qstash_id: 'nudge_msg_1',
          },
          error: null,
        }),
      };
      return chain;
    },
  },
}));

vi.mock('@/lib/config/schema', () => ({
  config: { NEXT_PUBLIC_APP_URL: 'https://unool.co' },
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/services/QueueService', () => ({
  queueService: {
    cancelScheduledTask: (...args: unknown[]) => mockCancelScheduledTask(...args),
  },
}));

vi.mock('@/lib/services/automation/leadSync', () => ({
  dispatchWorkspaceWebhooks: (...args: unknown[]) => mockDispatchWebhooks(...args),
}));

vi.mock('@/lib/cloudflare/edgeBindings', () => ({
  getEdgeKv: async () => null,
  runEdgeWaitUntil: async (p: Promise<unknown>) => {
    await p;
  },
}));

import {
  isLinkPreviewBotUserAgent,
  summarizeCampaignClicks,
  resolveAndRecordTrackedClick,
} from '../trackedLinks';

describe('trackedLinks — Preview Bot Filtering & Unique CTR', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('flags link-preview crawlers while allowing real Instagram in-app & mobile browsers', () => {
    expect(isLinkPreviewBotUserAgent('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)')).toBe(true);
    expect(isLinkPreviewBotUserAgent('meta-externalagent/1.1')).toBe(true);
    expect(isLinkPreviewBotUserAgent('Facebot')).toBe(true);
    expect(isLinkPreviewBotUserAgent('Slackbot-LinkExpanding 1.0')).toBe(true);
    expect(isLinkPreviewBotUserAgent('curl/8.4.0')).toBe(true);

    // Real human browsers (including IG in-app WebView) must NOT be filtered
    expect(
      isLinkPreviewBotUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0'
      )
    ).toBe(false);
    expect(
      isLinkPreviewBotUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 Instagram 350.0.0.0'
      )
    ).toBe(false);
  });

  it('filters bot rows and deduplicates repeat human clicks per link/contact and A/B variant', () => {
    const summary = summarizeCampaignClicks([
      // Meta crawler hits (should be ignored completely)
      { id: '1', tracked_link_id: 'l1', ab_variant: 'A', user_agent: 'facebookexternalhit/1.1' },
      { id: '2', tracked_link_id: 'l1', ab_variant: 'A', user_agent: 'meta-externalagent/1.1' },
      // Same human clicks link l1 three times
      { id: '3', tracked_link_id: 'l1', ab_variant: 'A', user_agent: 'Instagram 350.0.0' },
      { id: '4', tracked_link_id: 'l1', ab_variant: 'A', user_agent: 'Instagram 350.0.0' },
      { id: '5', tracked_link_id: 'l1', ab_variant: 'A', user_agent: 'Chrome/130.0' },
      // Another human clicks variant B once
      { id: '6', tracked_link_id: 'l2', ab_variant: 'B', user_agent: 'Instagram 350.0.0' },
    ]);

    expect(summary).toEqual({
      uniqueClicks: 2,
      totalClicks: 4,
      variantAUniqueClicks: 1,
      variantBUniqueClicks: 1,
    });
  });

  it('returns destinationUrl for preview bots without recording clicks, cancelling nudges, or firing webhooks', async () => {
    const res = await resolveAndRecordTrackedClick('abcd1234', {
      userAgent: 'facebookexternalhit/1.1',
      referer: null,
    });

    expect(res.destinationUrl).toBe('https://usha.unool.co/shirt');
    expect(dbInsertSpy).not.toHaveBeenCalled();
    expect(dbUpdateSpy).not.toHaveBeenCalled();
    expect(mockCancelScheduledTask).not.toHaveBeenCalled();
    expect(mockDispatchWebhooks).not.toHaveBeenCalled();
  });
});
