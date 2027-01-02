import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbState = vi.hoisted(() => ({
  rule: null as any,
  campaigns: [] as any[],
  insertedCampaigns: [] as any[],
  updatedRules: [] as any[],
  failNextCampaignInsert: false,
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const filters: Record<string, any> = {};
      const inFilters: Record<string, any[]> = {};
      let pendingInsert: any = null;
      let pendingUpdate: any = null;

      const chain: any = {
        select: () => {
          if (pendingInsert && table === 'instagram_campaigns') {
            if (dbState.failNextCampaignInsert) {
              dbState.failNextCampaignInsert = false;
              return {
                single: () =>
                  Promise.resolve({ data: null, error: { message: 'simulated insert failure' } }),
              };
            }
            const created = {
              id: `camp_${dbState.campaigns.length + 1}`,
              ...pendingInsert,
            };
            dbState.campaigns.push(created);
            dbState.insertedCampaigns.push(created);
            return {
              single: () => Promise.resolve({ data: created, error: null }),
            };
          }
          return chain;
        },
        eq: (col: string, val: any) => {
          filters[col] = val;
          return chain;
        },
        in: (col: string, vals: any[]) => {
          inFilters[col] = vals;
          return chain;
        },
        insert: (payload: any) => {
          pendingInsert = payload;
          return chain;
        },
        update: (payload: any) => {
          pendingUpdate = payload;
          if (table === 'studio_post_automation_rules') {
            dbState.updatedRules.push(payload);
            if (dbState.rule) {
              dbState.rule = { ...dbState.rule, ...payload };
            }
          }
          return chain;
        },
        maybeSingle: () => {
          if (table === 'studio_post_automation_rules') {
            const matchesStatus =
              !inFilters.status || (dbState.rule && inFilters.status.includes(dbState.rule.status));
            const matchesWs = !filters.workspace_id || dbState.rule?.workspace_id === filters.workspace_id;
            const matchesPost = !filters.post_id || dbState.rule?.post_id === filters.post_id;
            return Promise.resolve({
              data: dbState.rule && matchesStatus && matchesWs && matchesPost ? { ...dbState.rule } : null,
              error: null,
            });
          }
          if (table === 'instagram_campaigns') {
            const match =
              dbState.campaigns.find(
                (c) =>
                  c.workspace_id === filters.workspace_id &&
                  c.post_id === filters.post_id &&
                  c.media_id === filters.media_id
              ) ?? null;
            return Promise.resolve({ data: match, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        then: (resolve: (v: any) => any, reject?: (e: any) => any) => {
          if (pendingUpdate) {
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  },
}));

import { bindStudioAutomationRuleOnPublish } from '../studioAutoAttach';

describe('bindStudioAutomationRuleOnPublish', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbState.campaigns = [];
    dbState.insertedCampaigns = [];
    dbState.updatedRules = [];
    dbState.failNextCampaignInsert = false;
    dbState.rule = {
      id: 'rule_1',
      workspace_id: 'ws_1',
      post_id: 'post_1',
      keywords: ['GUIDE'],
      dm_message: 'Here is the guide!',
      dm_cta_url: 'https://brand.unool.co/guide',
      dm_cta_title: 'Open Guide',
      public_replies: ['Sent!'],
      require_follow: true,
      capture_email: true,
      capture_phone: false,
      status: 'pending',
      bound_campaign_id: null,
      bound_platform_post_id: null,
    };
  });

  it('binds both Instagram and Facebook variants for the same post with platform-appropriate flags', async () => {
    const igResult = await bindStudioAutomationRuleOnPublish({
      workspaceId: 'ws_1',
      postId: 'post_1',
      platformPostId: 'ig_media_1',
      platform: 'instagram',
    });

    expect(igResult).toEqual({ bound: true, campaignId: 'camp_1' });
    expect(dbState.insertedCampaigns[0]).toMatchObject({
      name: 'Auto-DM (GUIDE)',
      media_id: 'ig_media_1',
      require_follow: true,
      dm_opening_enabled: true,
    });
    expect(dbState.rule.status).toBe('bound');

    // Facebook publishes second for the same post_id — must still bind!
    const fbResult = await bindStudioAutomationRuleOnPublish({
      workspaceId: 'ws_1',
      postId: 'post_1',
      platformPostId: 'fb_post_1',
      platform: 'facebook',
    });

    expect(fbResult).toEqual({ bound: true, campaignId: 'camp_2' });
    expect(dbState.insertedCampaigns).toHaveLength(2);
    expect(dbState.insertedCampaigns[1]).toMatchObject({
      name: 'Auto-DM (GUIDE) · FB',
      media_id: 'fb_post_1',
      require_follow: false,
      dm_opening_enabled: true,
    });
    // Preserve first bound campaign/post references on the rule
    expect(dbState.rule.bound_campaign_id).toBe('camp_1');
    expect(dbState.rule.bound_platform_post_id).toBe('ig_media_1');
  });

  it('is idempotent when called twice for the same (postId, platformPostId)', async () => {
    const first = await bindStudioAutomationRuleOnPublish({
      workspaceId: 'ws_1',
      postId: 'post_1',
      platformPostId: 'ig_media_1',
      platform: 'instagram',
    });
    const second = await bindStudioAutomationRuleOnPublish({
      workspaceId: 'ws_1',
      postId: 'post_1',
      platformPostId: 'ig_media_1',
      platform: 'instagram',
    });

    expect(first).toEqual({ bound: true, campaignId: 'camp_1' });
    expect(second).toEqual({ bound: true, campaignId: 'camp_1' });
    expect(dbState.insertedCampaigns).toHaveLength(1);
  });

  it('does not downgrade an already-bound rule to failed when a second platform insert fails', async () => {
    await bindStudioAutomationRuleOnPublish({
      workspaceId: 'ws_1',
      postId: 'post_1',
      platformPostId: 'ig_media_1',
      platform: 'instagram',
    });
    expect(dbState.rule.status).toBe('bound');

    dbState.failNextCampaignInsert = true;
    const fbFail = await bindStudioAutomationRuleOnPublish({
      workspaceId: 'ws_1',
      postId: 'post_1',
      platformPostId: 'fb_post_1',
      platform: 'facebook',
    });

    expect(fbFail).toEqual({ bound: false });
    expect(dbState.rule.status).toBe('bound');
  });

  it('marks a pending rule as failed if the first platform insert fails', async () => {
    dbState.failNextCampaignInsert = true;
    const res = await bindStudioAutomationRuleOnPublish({
      workspaceId: 'ws_1',
      postId: 'post_1',
      platformPostId: 'ig_media_1',
      platform: 'instagram',
    });

    expect(res).toEqual({ bound: false });
    expect(dbState.rule.status).toBe('failed');
  });
});
