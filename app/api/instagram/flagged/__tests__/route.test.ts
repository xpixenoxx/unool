import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetUser,
  mockVerifyWorkspaceAccess,
  dbState,
  upsertedFlaggedDms,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockVerifyWorkspaceAccess: vi.fn(),
  upsertedFlaggedDms: [] as Array<Record<string, any>>,
  dbState: {
    flaggedComments: [] as Array<Record<string, any>>,
    commentLogs: [] as Array<Record<string, any>>,
    flaggedDms: [] as Array<Record<string, any>>,
    dmLogs: [] as Array<Record<string, any>>,
    vipContacts: [] as Array<Record<string, any>>,
    humanAgentTagApproved: false,
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test_service_key',
  },
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: (...args: unknown[]) => mockGetUser(...args),
    },
  }),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
  verifyWorkspaceAccess: (...args: unknown[]) => mockVerifyWorkspaceAccess(...args),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const filters: Array<{ col: string; val: any }> = [];
      let selectedCols = '*';

      const applyFilters = (rows: Array<Record<string, any>>) =>
        rows.filter((row) => filters.every((f) => row[f.col] === f.val));

      const chain: any = {
        select: (cols = '*') => {
          selectedCols = cols;
          return chain;
        },
        eq: (col: string, val: any) => {
          filters.push({ col, val });
          return chain;
        },
        not: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === 'instagram_automation_config') {
            return {
              data: { human_agent_tag_approved: dbState.humanAgentTagApproved },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        upsert: async (payload: Record<string, any>) => {
          if (table === 'instagram_flagged_dms') {
            upsertedFlaggedDms.push(payload);
          }
          return { error: null };
        },
        then: (resolve: (val: any) => any, reject?: (err: any) => any) => {
          let rows: Array<Record<string, any>> = [];
          if (table === 'instagram_flagged_comments') {
            rows = applyFilters(dbState.flaggedComments);
          } else if (table === 'instagram_comment_logs') {
            rows = applyFilters(dbState.commentLogs);
          } else if (table === 'instagram_flagged_dms') {
            rows = applyFilters(dbState.flaggedDms);
            if (selectedCols === 'message_id, status' || selectedCols === 'message_id, status, reasoning' || selectedCols === 'message_id, status, reasoning, message_text') {
              rows = rows.map((r) => ({
                message_id: r.message_id,
                status: r.status,
                reasoning: r.reasoning,
                message_text: r.message_text,
              }));
            }
          } else if (table === 'instagram_dm_logs') {
            rows = applyFilters(dbState.dmLogs);
          } else if (table === 'workspace_contacts') {
            rows = applyFilters(dbState.vipContacts);
          }
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  },
}));

import { GET } from '../route';

describe('GET /api/instagram/flagged', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    upsertedFlaggedDms.length = 0;
    dbState.flaggedComments = [];
    dbState.commentLogs = [];
    dbState.flaggedDms = [];
    dbState.dmLogs = [];
    dbState.vipContacts = [];
    dbState.humanAgentTagApproved = false;
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user_1' } } });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
  });

  it('reconciles orphaned escalated DMs from instagram_dm_logs without resurrecting dismissed or replied DMs', async () => {
    dbState.flaggedDms = [
      {
        id: 'fdm_dismissed',
        workspace_id: 'ws_1',
        message_id: 'msg_dismissed',
        sender_id: 's_1',
        message_text: 'Already dismissed',
        classification: 'unrelated',
        status: 'dismissed',
        lead_score: 0,
        created_at: '2026-12-28T09:00:00Z',
      },
      {
        id: 'fdm_replied',
        workspace_id: 'ws_1',
        message_id: 'msg_replied',
        sender_id: 's_2',
        message_text: 'Already replied',
        classification: 'question',
        status: 'replied',
        lead_score: 1,
        created_at: '2026-12-28T09:05:00Z',
      },
    ];
    dbState.dmLogs = [
      {
        id: 'log_orphan',
        workspace_id: 'ws_1',
        message_id: 'msg_orphan',
        sender_id: '1905116643852531',
        sender_username: null,
        message_text: 'What are you doing?',
        classification: 'unrelated',
        ai_reply: '',
        lead_score: 0,
        escalated: true,
        auto_replied: false,
        reasoning: 'Personal question about the creator routed to Triage',
        created_at: '2026-12-28T10:01:00Z',
      },
      {
        id: 'log_dismissed',
        workspace_id: 'ws_1',
        message_id: 'msg_dismissed',
        sender_id: 's_1',
        message_text: 'Already dismissed',
        classification: 'unrelated',
        ai_reply: '',
        escalated: true,
        auto_replied: false,
        created_at: '2026-12-28T09:00:00Z',
      },
      {
        id: 'log_replied',
        workspace_id: 'ws_1',
        message_id: 'msg_replied',
        sender_id: 's_2',
        message_text: 'Already replied',
        classification: 'question',
        ai_reply: '',
        escalated: true,
        auto_replied: false,
        created_at: '2026-12-28T09:05:00Z',
      },
    ];

    const req = new NextRequest(
      'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=all'
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');

    const json = await res.json();
    expect(upsertedFlaggedDms).toHaveLength(1);
    expect(upsertedFlaggedDms[0].message_id).toBe('msg_orphan');
    expect(upsertedFlaggedDms[0].status).toBe('pending');
    expect(json.flagged).toHaveLength(1);
    expect(json.flagged[0].comment_id).toBe('msg_orphan');
    expect(json.flagged[0].item_type).toBe('dm');
    expect(json.statusCounts.pending).toBe(1);
    expect(json.statusCounts.rejected).toBe(1);
    expect(json.statusCounts.replied).toBe(1);
    expect(json.typeCounts).toEqual({ all: 1, collabs: 0, dms: 1, stories: 0, comments: 0 });
  });

  it('sorts brand-new normal-priority escalated DMs ahead of older high-priority comments', async () => {
    dbState.flaggedComments = Array.from({ length: 22 }).map((_, i) => ({
      id: `fc_${i}`,
      workspace_id: 'ws_1',
      comment_id: `cmt_${i}`,
      comment_text: `Older high priority comment ${i}`,
      commenter_username: `user_${i}`,
      classification: 'negative',
      suggested_reply: '',
      reasoning: 'Older flagged comment',
      status: 'pending',
      priority: 'high',
      lead_score: 2,
      created_at: `2026-12-27T10:${String(i).padStart(2, '0')}:00Z`,
    }));
    dbState.flaggedDms = [
      {
        id: 'fdm_new',
        workspace_id: 'ws_1',
        message_id: 'msg_what_doing',
        sender_id: '1905116643852531',
        sender_username: null,
        message_text: 'What are you doing?',
        classification: 'question',
        ai_suggested_reply: null,
        reasoning: 'Personal question routed to Triage',
        status: 'pending',
        lead_score: 0,
        created_at: '2026-12-28T10:01:00Z',
      },
    ];

    const req = new NextRequest(
      'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=all&page=1&limit=20'
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.flagged).toHaveLength(20);
    expect(json.flagged[0].comment_id).toBe('msg_what_doing');
    expect(json.flagged[0].item_type).toBe('dm');
    expect(json.typeCounts).toEqual({ all: 23, collabs: 0, dms: 1, stories: 0, comments: 22 });

    const dmOnlyRes = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=dms'
      )
    );
    const dmOnlyJson = await dmOnlyRes.json();
    expect(dmOnlyJson.flagged).toHaveLength(1);
    expect(dmOnlyJson.typeCounts).toEqual({ all: 23, collabs: 0, dms: 1, stories: 0, comments: 22 });

    const commentOnlyRes = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=comments'
      )
    );
    const commentOnlyJson = await commentOnlyRes.json();
    expect(commentOnlyJson.flagged).toHaveLength(22);
    expect(commentOnlyJson.typeCounts).toEqual({ all: 23, collabs: 0, dms: 1, stories: 0, comments: 22 });
  });

  it('elevates VIP contacts to high priority and sorts them ahead of newer non-VIP items', async () => {
    dbState.vipContacts = [
      {
        workspace_id: 'ws_1',
        platform_user_id: 'vip_sender_1',
        username: 'big_creator',
        is_vip: true,
      },
      {
        workspace_id: 'ws_1',
        platform_user_id: 'vip_sender_2',
        username: 'Starred_Fan',
        is_vip: true,
      },
    ];
    dbState.flaggedDms = [
      {
        id: 'fdm_vip_old',
        workspace_id: 'ws_1',
        message_id: 'msg_vip_old',
        sender_id: 'vip_sender_1',
        sender_username: 'big_creator',
        message_text: 'Quick collab question',
        classification: 'question',
        ai_suggested_reply: null,
        reasoning: 'Personal question routed to Triage',
        status: 'pending',
        lead_score: 0,
        created_at: '2026-12-27T08:00:00Z',
      },
      {
        id: 'fdm_regular_newest',
        workspace_id: 'ws_1',
        message_id: 'msg_regular_newest',
        sender_id: 'reg_1',
        sender_username: 'normal_user',
        message_text: 'Where are you?',
        classification: 'question',
        ai_suggested_reply: null,
        reasoning: 'Personal question routed to Triage',
        status: 'pending',
        lead_score: 0,
        created_at: '2026-12-28T11:00:00Z',
      },
    ];
    dbState.flaggedComments = [
      {
        id: 'fc_vip_comment',
        workspace_id: 'ws_1',
        comment_id: 'cmt_vip_1',
        comment_text: 'Where is the drop?',
        commenter_username: '@starred_fan',
        classification: 'question',
        suggested_reply: '',
        reasoning: 'Flagged for review',
        status: 'pending',
        priority: 'normal',
        lead_score: 0,
        created_at: '2026-12-27T09:00:00Z',
      },
      {
        id: 'fc_regular_older',
        workspace_id: 'ws_1',
        comment_id: 'cmt_reg_older',
        comment_text: 'Question from yesterday',
        commenter_username: 'regular_two',
        classification: 'question',
        suggested_reply: '',
        reasoning: 'Flagged for review',
        status: 'pending',
        priority: 'normal',
        lead_score: 0,
        created_at: '2026-12-27T12:00:00Z',
      },
    ];

    const res = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=all'
      )
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.flagged.map((item: any) => item.comment_id)).toEqual([
      'cmt_vip_1',
      'msg_vip_old',
      'msg_regular_newest',
      'cmt_reg_older',
    ]);
    expect(json.flagged[0].is_vip).toBe(true);
    expect(json.flagged[0].priority).toBe('high');
    expect(json.flagged[1].is_vip).toBe(true);
    expect(json.flagged[1].priority).toBe('high');
    expect(json.flagged[2].is_vip).toBe(false);
    expect(json.flagged[2].priority).toBe('normal');
    expect(json.flagged[3].is_vip).toBe(false);
    expect(json.flagged[3].priority).toBe('normal');
  });

  it('separates Story replies and reactions into item_type=story, reconciles orphans, and applies VIP priority', async () => {
    dbState.vipContacts = [
      {
        workspace_id: 'ws_1',
        platform_user_id: 'vip_story_user',
        username: 'vip_story_fan',
        is_vip: true,
      },
    ];
    dbState.flaggedDms = [
      {
        id: 'fdm_regular_dm',
        workspace_id: 'ws_1',
        message_id: 'msg_dm_1',
        sender_id: 'reg_dm',
        sender_username: 'reg_dm_user',
        message_text: 'Where are you?',
        classification: 'question',
        ai_suggested_reply: null,
        reasoning: 'Personal question routed to Triage',
        status: 'pending',
        lead_score: 0,
        created_at: '2026-12-28T11:00:00Z',
      },
      {
        id: 'fdm_story_reply',
        workspace_id: 'ws_1',
        message_id: 'msg_story_reply_1',
        sender_id: 'vip_story_user',
        sender_username: 'vip_story_fan',
        message_text: 'Which studio?',
        classification: 'question',
        ai_suggested_reply: null,
        reasoning: '[Story Reply — "Launch Story"] Personal question routed to Triage',
        status: 'pending',
        lead_score: 0,
        created_at: '2026-12-28T10:30:00Z',
      },
    ];
    dbState.dmLogs = [
      {
        id: 'log_story_react_orphan',
        workspace_id: 'ws_1',
        message_id: 'msg_story_react_1',
        sender_id: '2984440198602456',
        sender_username: null,
        message_text: '🩸🩸🩸',
        classification: 'unrelated',
        ai_reply: 'SKIP',
        lead_score: 0,
        escalated: true,
        auto_replied: false,
        trigger_surface: 'story_reply',
        reasoning: '[Story Reaction] Ambiguous emoji reaction on Story "Instagram Story" — flagged for human review',
        created_at: '2026-12-28T10:45:00Z',
      },
    ];

    const allRes = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=all'
      )
    );
    const allJson = await allRes.json();
    expect(allJson.typeCounts).toEqual({ all: 3, collabs: 0, dms: 1, stories: 2, comments: 0 });
    expect(allJson.flagged.map((i: any) => i.comment_id)).toEqual([
      'msg_story_reply_1',
      'msg_dm_1',
      'msg_story_react_1',
    ]);
    expect(allJson.flagged[0]).toMatchObject({
      item_type: 'story',
      story_kind: 'reply',
      is_vip: true,
      priority: 'high',
    });
    expect(allJson.flagged[1]).toMatchObject({
      item_type: 'dm',
      is_vip: false,
      priority: 'normal',
    });
    expect(allJson.flagged[2]).toMatchObject({
      item_type: 'story',
      story_kind: 'reaction',
      is_vip: false,
      priority: 'normal',
    });

    const storiesOnlyRes = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=stories'
      )
    );
    const storiesOnlyJson = await storiesOnlyRes.json();
    expect(storiesOnlyJson.flagged).toHaveLength(2);
    expect(storiesOnlyJson.flagged.every((i: any) => i.item_type === 'story')).toBe(true);
    expect(storiesOnlyJson.typeCounts).toEqual({ all: 3, collabs: 0, dms: 1, stories: 2, comments: 0 });
  });

  it('separates Collabs & Promotions DMs and comments with zero double-counting and enriches numeric sender IDs with real @username', async () => {
    dbState.vipContacts = [
      {
        workspace_id: 'ws_1',
        platform_user_id: '1905116643852531',
        username: 'creator_maya',
        is_vip: false,
      },
    ];
    dbState.flaggedDms = [
      {
        id: 'fdm_collab_1',
        workspace_id: 'ws_1',
        message_id: 'msg_collab_1',
        sender_id: '1905116643852531',
        sender_username: '1905116643852531',
        message_text: "axctually i'm here to give you collab opportunity",
        classification: 'question',
        ai_suggested_reply: null,
        lead_score: 2,
        reasoning: '[Collab & Promotion] Collaboration or promotion inquiry — held in Triage for creator review without AI auto-reply.',
        status: 'pending',
        created_at: '2026-12-28T11:30:00Z',
      },
      {
        id: 'fdm_normal_1',
        workspace_id: 'ws_1',
        message_id: 'msg_normal_1',
        sender_id: 's_normal',
        sender_username: 'buyer_raj',
        message_text: 'Where is your studio?',
        classification: 'question',
        ai_suggested_reply: null,
        lead_score: 1,
        reasoning: 'Personal question flagged for review',
        status: 'pending',
        created_at: '2026-12-28T11:20:00Z',
      },
    ];
    dbState.flaggedComments = [
      {
        id: 'fc_collab_1',
        workspace_id: 'ws_1',
        comment_id: 'cmt_collab_1',
        media_id: 'm_1',
        comment_text: 'Interested in paid promotion',
        commenter_username: 'brand_alex',
        classification: 'question',
        suggested_reply: '',
        lead_score: 2,
        priority: 'high',
        reasoning: '[Collab & Promotion] Collaboration or promotion inquiry — held in Triage for creator review without AI auto-reply.',
        status: 'pending',
        created_at: '2026-12-28T11:10:00Z',
      },
      {
        id: 'fc_normal_1',
        workspace_id: 'ws_1',
        comment_id: 'cmt_normal_1',
        media_id: 'm_1',
        comment_text: 'Very bad quality',
        commenter_username: 'sad_user',
        classification: 'negative',
        suggested_reply: '',
        lead_score: 0,
        priority: 'high',
        reasoning: 'Negative feedback',
        status: 'pending',
        created_at: '2026-12-28T11:00:00Z',
      },
    ];

    const allRes = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=all'
      )
    );
    const allJson = await allRes.json();
    expect(allJson.typeCounts).toEqual({
      all: 4,
      collabs: 2,
      dms: 1,
      stories: 0,
      comments: 1,
    });

    const collabOnlyRes = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=collabs'
      )
    );
    const collabOnlyJson = await collabOnlyRes.json();
    expect(collabOnlyJson.flagged).toHaveLength(2);
    expect(collabOnlyJson.flagged.every((i: any) => i.is_collab_promo === true)).toBe(true);
    expect(collabOnlyJson.flagged[0]).toMatchObject({
      comment_id: 'msg_collab_1',
      commenter_username: 'creator_maya',
      comment_text: "axctually i'm here to give you collab opportunity",
      item_type: 'dm',
      is_collab_promo: true,
    });
    expect(collabOnlyJson.flagged[1]).toMatchObject({
      comment_id: 'cmt_collab_1',
      commenter_username: 'brand_alex',
      comment_text: 'Interested in paid promotion',
      item_type: 'comment',
      is_collab_promo: true,
    });

    const dmsOnlyRes = await GET(
      new NextRequest(
        'https://app.unool.co/api/instagram/flagged?workspaceId=ws_1&status=pending&type=dms'
      )
    );
    const dmsOnlyJson = await dmsOnlyRes.json();
    expect(dmsOnlyJson.flagged).toHaveLength(1);
    expect(dmsOnlyJson.flagged[0].comment_id).toBe('msg_normal_1');
  });
});
