import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockDecryptToken,
  mockGetPageAccessToken,
  mockPostCommentReply,
  mockSendPrivateReplyFromComment,
  mockSendMessengerMessage,
  mockHideComment,
  mockClassifyAndGenerateReply,
  mockClassifyAndReplyDM,
  mockResolveCreatorDeliveryLink,
  mockResolvePostAttachedResource,
  mockHasCommenterReceivedPostResourceDm,
  mockIsAutomationEnabledServer,
  supabaseCalls,
  dbState,
} = vi.hoisted(() => {
  const supabaseCalls: Array<{ table: string; op: string; data?: unknown; filters: Array<{ col: string; val: unknown }> }> = [];
  const dbState = {
    existingJob: null as any,
    upsertErrors: [] as Array<{ table: string; error: any }>,
    fbConfig: {
      workspace_id: '11111111-1111-4111-8111-111111111111',
      page_id: 'page_123',
      enabled: true,
      auto_reply_comments: true,
      auto_reply_dm: true,
      auto_hide_spam: true,
      flag_negative: true,
      flag_spam: true,
      max_replies_per_hour: 20,
      dm_max_replies_per_hour: 20,
      link_url: null as string | null,
    } as any,
    wsSettings: null as any,
    connections: [
      {
        id: 'conn_1',
        workspace_id: '11111111-1111-4111-8111-111111111111',
        user_id: 'user_1',
        platform: 'facebook',
        username: 'creator_page',
        display_name: 'Creator Page',
        access_token_encrypted: 'enc_user_tok',
        status: 'connected',
      },
    ],
    commentLog: null as any,
    dmLog: null as any,
    dmHistory: [] as any[],
    velocityRow: null as any,
    recentReplies: [] as any[],
    contactRecord: null as any,
  };

  return {
    mockDecryptToken: vi.fn(),
    mockGetPageAccessToken: vi.fn(),
    mockPostCommentReply: vi.fn(),
    mockSendPrivateReplyFromComment: vi.fn(),
    mockSendMessengerMessage: vi.fn(),
    mockHideComment: vi.fn(),
    mockClassifyAndGenerateReply: vi.fn(),
    mockClassifyAndReplyDM: vi.fn(),
    mockResolveCreatorDeliveryLink: vi.fn(),
    mockResolvePostAttachedResource: vi.fn().mockResolvedValue(null),
    mockHasCommenterReceivedPostResourceDm: vi.fn().mockResolvedValue(false),
    mockIsAutomationEnabledServer: vi.fn(),
    supabaseCalls,
    dbState,
  };
});

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    GROQ_API_KEY: 'test_groq_key',
    NEXT_PUBLIC_APP_URL: 'https://unool.co',
  },
}));

vi.mock('@/lib/feature-flags-server', () => ({
  isAutomationEnabledServer: (...args: unknown[]) => mockIsAutomationEnabledServer(...args),
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/platforms/FacebookAdapter', () => ({
  facebookAdapter: {
    getPageAccessToken: (...args: unknown[]) => mockGetPageAccessToken(...args),
    postCommentReply: (...args: unknown[]) => mockPostCommentReply(...args),
    sendPrivateReplyFromComment: (...args: unknown[]) => mockSendPrivateReplyFromComment(...args),
    sendMessengerMessage: (...args: unknown[]) => mockSendMessengerMessage(...args),
    hideComment: (...args: unknown[]) => mockHideComment(...args),
  },
}));

vi.mock('@/lib/services/InstagramCommentAutomation', () => ({
  InstagramCommentAutomation: class {
    async classifyAndGenerateReply(...args: unknown[]) {
      return mockClassifyAndGenerateReply(...args);
    }
    async classifyAndReplyDM(...args: unknown[]) {
      return mockClassifyAndReplyDM(...args);
    }
  },
}));

vi.mock('@/lib/services/automation/linkResolver', () => ({
  resolveCreatorDeliveryLink: (...args: unknown[]) => mockResolveCreatorDeliveryLink(...args),
  resolvePostAttachedResource: (...args: unknown[]) => mockResolvePostAttachedResource(...args),
  hasCommenterReceivedPostResourceDm: (...args: unknown[]) => mockHasCommenterReceivedPostResourceDm(...args),
  buildPostResourceDmMessage: ({ url, suggestedDM }: { url: string; suggestedDM?: string | null }) =>
    suggestedDM && suggestedDM.trim() ? suggestedDM.trim() : `Here is the resource: ${url}`,
  resolveWorkspaceSubdomainUrl: async () => undefined,
  isValidUnoolSubdomainUrl: () => false,
}));

vi.mock('@/lib/services/QueueService', () => ({
  queueService: {
    isAvailable: () => false,
    enqueueFacebookOutboundTask: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const filters: Array<{ col: string; val: unknown }> = [];
      let isOrderAsc = false;
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filters.push({ col, val });
          return chain;
        },
        gte: (col: string, val: unknown) => {
          filters.push({ col, val });
          return chain;
        },
        not: () => chain,
        limit: () => chain,
        order: (_col: string, opts?: { ascending?: boolean }) => {
          isOrderAsc = Boolean(opts?.ascending);
          return chain;
        },
        update: (data: unknown) => {
          supabaseCalls.push({ table, op: 'update', data, filters: [...filters] });
          return chain;
        },
        upsert: (data: unknown) => {
          supabaseCalls.push({ table, op: 'upsert', data, filters: [...filters] });
          const nextErr = dbState.upsertErrors.findIndex((e) => e.table === table);
          if (nextErr >= 0) {
            const [item] = dbState.upsertErrors.splice(nextErr, 1);
            return Promise.resolve({ error: item.error });
          }
          return Promise.resolve({ error: null });
        },
        insert: (data: unknown) => {
          supabaseCalls.push({ table, op: 'insert', data, filters: [...filters] });
          return Promise.resolve({ error: null });
        },
        maybeSingle: () => {
          supabaseCalls.push({ table, op: 'maybeSingle', filters: [...filters] });
          if (table === 'facebook_outbound_jobs') return Promise.resolve({ data: dbState.existingJob, error: null });
          if (table === 'facebook_automation_config') return Promise.resolve({ data: dbState.fbConfig, error: null });
          if (table === 'workspaces') return Promise.resolve({ data: dbState.wsSettings ? { settings: dbState.wsSettings } : null, error: null });
          if (table === 'facebook_comment_logs') return Promise.resolve({ data: dbState.commentLog, error: null });
          if (table === 'facebook_dm_logs') return Promise.resolve({ data: dbState.dmLog, error: null });
          if (table === 'workspace_contacts') return Promise.resolve({ data: dbState.contactRecord, error: null });
          return Promise.resolve({ data: null, error: null });
        },
        single: () => {
          supabaseCalls.push({ table, op: 'single', filters: [...filters] });
          if (table === 'instagram_reply_velocity') return Promise.resolve({ data: dbState.velocityRow, error: null });
          return Promise.resolve({ data: null, error: null });
        },
        then: (resolve: (val: any) => void) => {
          supabaseCalls.push({ table, op: 'select', filters: [...filters] });
          if (table === 'platform_connections') return resolve({ data: dbState.connections, error: null });
          if (table === 'facebook_dm_logs') {
            if (!isOrderAsc) return resolve({ data: [], error: null });
            const createdFilter = filters.find((f) => f.col === 'created_at');
            const cutoffMs = typeof createdFilter?.val === 'string' ? Date.parse(createdFilter.val) : NaN;
            const filtered = Number.isFinite(cutoffMs)
              ? dbState.dmHistory.filter((row: any) => {
                  if (!row?.created_at) return true;
                  const rowMs = Date.parse(row.created_at);
                  return !Number.isFinite(rowMs) || rowMs >= cutoffMs;
                })
              : dbState.dmHistory;
            return resolve({ data: filtered, error: null });
          }
          if (table === 'facebook_comment_logs') {
            return resolve({ data: dbState.recentReplies, error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  },
}));

import { processFacebookOutboundJob } from '../facebookOutbound';
import { VelocityThrottle } from '../velocity';
import { LexicalEntropyGuard } from '../lexical';

const WS_ID = '11111111-1111-4111-8111-111111111111';

describe('Facebook automation fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    supabaseCalls.length = 0;
    dbState.existingJob = null;
    dbState.upsertErrors = [];
    dbState.fbConfig = {
      workspace_id: WS_ID,
      page_id: 'page_123',
      enabled: true,
      auto_reply_comments: true,
      auto_reply_dm: true,
      auto_hide_spam: true,
      flag_negative: true,
      flag_spam: true,
      max_replies_per_hour: 20,
      dm_max_replies_per_hour: 20,
      link_url: null,
    };
    dbState.wsSettings = null;
    dbState.commentLog = null;
    dbState.dmLog = null;
    dbState.dmHistory = [];
    dbState.velocityRow = null;
    dbState.recentReplies = [];

    mockIsAutomationEnabledServer.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('fb_user_token');
    mockGetPageAccessToken.mockResolvedValue('fb_page_token');
    mockPostCommentReply.mockResolvedValue({ id: 'fb_reply_1' });
    mockSendPrivateReplyFromComment.mockResolvedValue({ message_id: 'fb_dm_1' });
    mockSendMessengerMessage.mockResolvedValue({ message_id: 'fb_msg_1' });
    mockHideComment.mockResolvedValue(undefined);
    mockResolveCreatorDeliveryLink.mockResolvedValue('https://creator.unool.co/kit');
    mockResolvePostAttachedResource.mockResolvedValue(null);
    mockHasCommenterReceivedPostResourceDm.mockResolvedValue(false);
    dbState.contactRecord = null;
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'question',
      confidence: 0.95,
      suggestedReply: 'Yes, webhooks work out of the box!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Product question',
    });
    mockClassifyAndReplyDM.mockResolvedValue({
      classification: 'question',
      confidence: 0.92,
      suggestedReply: 'Hey! Happy to walk you through it.',
      leadScore: 1,
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'Direct question',
    });
  });

  it('strips fb:, fb-dm:, and threads: prefixes in VelocityThrottle so workspace_id stays a clean UUID', async () => {
    const throttle = new VelocityThrottle();
    await throttle.canReply(`fb:${WS_ID}`, 20);
    await throttle.canReply(`fb-dm:${WS_ID}`, 15);
    await throttle.canReply(`threads:${WS_ID}`, 25);

    const velocityQueries = supabaseCalls.filter((c) => c.table === 'instagram_reply_velocity' && c.op === 'single');
    expect(velocityQueries).toHaveLength(3);
    expect(velocityQueries[0].filters).toEqual(
      expect.arrayContaining([
        { col: 'workspace_id', val: WS_ID },
        { col: 'channel', val: 'fb_comment' },
      ])
    );
    expect(velocityQueries[1].filters).toEqual(
      expect.arrayContaining([
        { col: 'workspace_id', val: WS_ID },
        { col: 'channel', val: 'fb_dm' },
      ])
    );
    expect(velocityQueries[2].filters).toEqual(
      expect.arrayContaining([
        { col: 'workspace_id', val: WS_ID },
        { col: 'channel', val: 'threads_reply' },
      ])
    );
  });

  it('routes fb: keys in LexicalEntropyGuard to facebook_comment_logs with clean UUID and post_id', async () => {
    const guard = new LexicalEntropyGuard();
    await guard.getRecentReplies(`fb:${WS_ID}`, 15, 'post_999');

    const fbLogQueries = supabaseCalls.filter((c) => c.table === 'facebook_comment_logs' && c.op === 'select');
    expect(fbLogQueries.length).toBeGreaterThan(0);
    expect(fbLogQueries[0].filters).toEqual(
      expect.arrayContaining([
        { col: 'workspace_id', val: WS_ID },
        { col: 'post_id', val: 'post_999' },
      ])
    );
  });

  it('executes autoHideSpam for spam comments even though shouldAutoReply is false', async () => {
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'spam',
      confidence: 0.99,
      suggestedReply: 'SKIP',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: 'Crypto spam',
    });

    const res = await processFacebookOutboundJob({
      jobId: 'job_spam_1',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_spam_1',
      commentText: 'MAKE $10000 NOW CLICK MY LINK',
    });

    const json = await res.json();
    expect(json.action).toBe('spam_hidden');
    expect(mockHideComment).toHaveBeenCalledWith('fb_page_token', 'cmt_spam_1', true);
    expect(mockPostCommentReply).not.toHaveBeenCalled();

    const logUpsert = supabaseCalls.find((c) => c.table === 'facebook_comment_logs' && c.op === 'upsert');
    expect((logUpsert?.data as any)?.post_id).toBe('');
  });

  it('respects auto_reply_dm=false on comment link_request and still uses resolved creator link when enabled', async () => {
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'link_request',
      confidence: 0.96,
      suggestedReply: 'Just sent you the resource!',
      suggestedDM: 'Here is the link: https://creator.unool.co/kit',
      threadHook: null,
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: true,
      shouldFlagForReview: false,
      reasoning: 'Link ask',
    });

    // 1) auto_reply_dm = false -> public reply only, NO private DM
    dbState.fbConfig.auto_reply_dm = false;
    await processFacebookOutboundJob({
      jobId: 'job_link_no_dm',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_link_1',
      postId: 'post_1',
      commentText: 'Send link pls',
    });
    expect(mockPostCommentReply).toHaveBeenCalledTimes(1);
    expect(mockSendPrivateReplyFromComment).not.toHaveBeenCalled();

    // 2) auto_reply_dm = true with null cfg.link_url -> resolves creator link and sends private DM
    vi.clearAllMocks();
    mockIsAutomationEnabledServer.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('fb_user_token');
    mockGetPageAccessToken.mockResolvedValue('fb_page_token');
    mockPostCommentReply.mockResolvedValue({ id: 'fb_reply_2' });
    mockSendPrivateReplyFromComment.mockResolvedValue({ message_id: 'fb_dm_2' });
    mockResolveCreatorDeliveryLink.mockResolvedValue('https://creator.unool.co/kit');
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'link_request',
      confidence: 0.96,
      suggestedReply: 'Check your Messenger inbox for the guide!',
      suggestedDM: 'Here is the link: https://creator.unool.co/kit',
      threadHook: null,
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: true,
      shouldFlagForReview: false,
      reasoning: 'Link ask',
    });
    dbState.fbConfig.auto_reply_dm = true;
    dbState.fbConfig.link_url = null;

    await processFacebookOutboundJob({
      jobId: 'job_link_with_dm',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_link_2',
      postId: 'post_1',
      commentText: 'Send link pls',
    });
    expect(mockSendPrivateReplyFromComment).toHaveBeenCalledWith(
      'fb_page_token',
      'page_123',
      'cmt_link_2',
      'Here is the link: https://creator.unool.co/kit'
    );
  });

  it('uses classifyAndReplyDM for messenger_reply and writes facebook_dm_logs without non-existent updated_at', async () => {
    dbState.dmHistory = [
      { message_text: 'Hi', ai_reply: 'Hey! How can I help?', escalated: false },
    ];

    const res = await processFacebookOutboundJob({
      jobId: 'job_dm_1',
      jobType: 'messenger_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      messageId: 'mid_1',
      senderId: 'psid_999',
      dmText: 'What is the price?',
    });

    expect(res.status).toBe(200);
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'mid_1', senderId: 'psid_999', text: 'What is the price?' }),
      expect.objectContaining({ dmAutoReplyEnabled: true, linkUrl: 'https://creator.unool.co/kit' }),
      [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hey! How can I help?' },
      ],
      2,
      'Creator Page',
      true
    );
    expect(mockClassifyAndGenerateReply).not.toHaveBeenCalled();
    expect(mockSendMessengerMessage).toHaveBeenCalledWith(
      'fb_page_token',
      'page_123',
      'psid_999',
      'Hey! Happy to walk you through it.'
    );

    const dmUpsert = supabaseCalls.find((c) => c.table === 'facebook_dm_logs' && c.op === 'upsert');
    expect(dmUpsert).toBeDefined();
    expect((dmUpsert?.data as any)?.updated_at).toBeUndefined();
    expect((dmUpsert?.data as any)?.auto_replied).toBe(true);
  });

  it('falls back to core columns in facebook_comment_logs when optional dm_sent/updated_at columns are missing', async () => {
    mockResolveCreatorDeliveryLink.mockResolvedValueOnce(undefined);
    dbState.upsertErrors = [
      {
        table: 'facebook_comment_logs',
        error: { code: 'PGRST204', message: "Could not find the 'dm_sent' column of 'facebook_comment_logs' in the schema cache" },
      },
    ];

    const res = await processFacebookOutboundJob({
      jobId: 'job_schema_fallback',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_schema_1',
      postId: 'post_1',
      commentText: 'How does pricing work?',
    });

    expect(res.status).toBe(200);
    const commentUpserts = supabaseCalls.filter((c) => c.table === 'facebook_comment_logs' && c.op === 'upsert');
    expect(commentUpserts).toHaveLength(2);
    expect((commentUpserts[0].data as any).dm_sent).toBe(false);
    expect((commentUpserts[1].data as any).dm_sent).toBeUndefined();
    expect((commentUpserts[1].data as any).updated_at).toBeUndefined();
    expect((commentUpserts[1].data as any).comment_id).toBe('cmt_schema_1');
  });

  it('logs comment as failed/flagged in facebook_comment_logs and dead-letters immediately on Meta 403 permission error', async () => {
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'purchase_intent',
      confidence: 0.99,
      suggestedReply: 'Sending our pricing guide to your inbox now!',
      suggestedDM: 'https://creator.unool.co/kit',
      threadHook: null,
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: true,
      shouldFlagForReview: false,
      reasoning: 'Price inquiry',
    });
    mockPostCommentReply.mockRejectedValueOnce(
      Object.assign(
        new Error('Permission denied (403): {"error":{"message":"(#200) The permission(s) pages_read_user_content are not available","type":"OAuthException","code":200}}'),
        { name: 'AuthenticationError', statusCode: 403 }
      )
    );

    const res = await processFacebookOutboundJob({
      jobId: 'job_perm_403',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_perm_403',
      postId: 'post_perm_403',
      commentText: 'hey price?',
      commenterName: 'Valar Morghulis',
    });

    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.deadLetter).toBe(true);

    const logUpsert = supabaseCalls.find((c) => c.table === 'facebook_comment_logs' && c.op === 'upsert');
    expect(logUpsert).toBeDefined();
    expect((logUpsert?.data as any).auto_replied).toBe(false);
    expect((logUpsert?.data as any).delivery_status).toBe('failed');
    expect((logUpsert?.data as any).flagged_for_review).toBe(true);
    expect((logUpsert?.data as any).reasoning).toContain('pages_read_user_content');
  });

  it('records Private DM failure details in facebook_comment_logs when sendPrivateReplyFromComment throws', async () => {
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'link_request',
      confidence: 0.94,
      suggestedReply: "I'll send the link to your Messenger inbox!",
      suggestedDM: 'Here is the resource: https://creator.unool.co/kit',
      threadHook: null,
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: true,
      shouldFlagForReview: false,
      reasoning: 'User requested resource link',
    });
    mockSendPrivateReplyFromComment.mockRejectedValueOnce(
      new Error('Permission denied (403): (#200) pages_messaging required')
    );

    const res = await processFacebookOutboundJob({
      jobId: 'job_dm_fail_log',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_dm_fail',
      postId: 'post_dm_fail',
      commentText: 'send me link',
      commenterName: 'Tester',
    });

    expect(res.status).toBe(200);
    expect(mockPostCommentReply).toHaveBeenCalledTimes(1);
    const logUpsert = supabaseCalls.find((c) => c.table === 'facebook_comment_logs' && c.op === 'upsert');
    expect(logUpsert).toBeDefined();
    expect((logUpsert?.data as any).auto_replied).toBe(true);
    expect((logUpsert?.data as any).dm_sent).toBe(false);
    expect((logUpsert?.data as any).reasoning).toContain('Private DM failed:');
    expect((logUpsert?.data as any).reasoning).toContain('pages_messaging');
  });

  it('skips processing when global admin automation kill-switch is off', async () => {
    mockIsAutomationEnabledServer.mockResolvedValueOnce(false);
    const res = await processFacebookOutboundJob({
      jobId: 'job_killed',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_killed',
      commentText: 'Hello',
    });
    const json = await res.json();
    expect(json.action).toBe('automation_disabled_by_admin');
    expect(mockPostCommentReply).not.toHaveBeenCalled();
  });

  it('scopes facebook_dm_logs turn-limit history to a rolling 24-hour window with a 4-DM cap', async () => {
    const now = Date.now();
    const hourMs = 60 * 60 * 1000;
    dbState.dmHistory = Array.from({ length: 5 }, (_, i) => ({
      message_text: `old fb dm ${i}`,
      ai_reply: `old fb reply ${i}`,
      escalated: i === 4,
      created_at: new Date(now - (25 + i) * hourMs).toISOString(),
    }));

    const res = await processFacebookOutboundJob({
      jobId: 'job_fb_dm_window',
      jobType: 'messenger_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      messageId: 'mid_after_24h',
      senderId: 'psid_window_1',
      dmText: 'Hi',
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.action).not.toBe('turn_limit_reached');
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'mid_after_24h' }),
      expect.anything(),
      [],
      1,
      expect.any(String),
      true
    );

    const dmSelect = supabaseCalls.find((c) => c.table === 'facebook_dm_logs' && c.op === 'select');
    const createdFilter = dmSelect?.filters?.find((f: any) => f.col === 'created_at');
    expect(typeof createdFilter?.val).toBe('string');
    const ageHours = (now - Date.parse(createdFilter.val)) / hourMs;
    expect(ageHours).toBeGreaterThan(23.9);
    expect(ageHours).toBeLessThan(24.1);

    // 4 replies within the last 24 hours MUST trigger turn_limit_reached
    mockClassifyAndReplyDM.mockClear();
    dbState.dmHistory = Array.from({ length: 4 }, (_, i) => ({
      message_text: `recent fb dm ${i}`,
      ai_reply: `recent fb reply ${i}`,
      escalated: false,
      created_at: new Date(now - (1 + i) * hourMs).toISOString(),
    }));

    const cappedRes = await processFacebookOutboundJob({
      jobId: 'job_fb_dm_capped',
      jobType: 'messenger_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      messageId: 'mid_within_24h',
      senderId: 'psid_window_1',
      dmText: 'One more message',
    });

    expect(cappedRes.status).toBe(200);
    const cappedJson = await cappedRes.json();
    expect(cappedJson.action).toBe('turn_limit_reached');
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });

  it('passes platform facebook and workspace recentReplies from facebook_dm_logs into classifyAndReplyDM', async () => {
    const guard = new LexicalEntropyGuard();
    await guard.getRecentReplies(`fb-dm:${WS_ID}`, 15);
    const guardSelect = supabaseCalls.find((c) => c.table === 'facebook_dm_logs' && c.op === 'select');
    expect(guardSelect).toBeDefined();

    const res = await processFacebookOutboundJob({
      jobId: 'job_fb_dm_unique',
      jobType: 'messenger_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      messageId: 'mid_unique_1',
      senderId: 'psid_unique_1',
      dmText: 'Hlo',
    });

    expect(res.status).toBe(200);
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'mid_unique_1' }),
      expect.objectContaining({
        platform: 'facebook',
        recentReplies: expect.any(Array),
      }),
      expect.any(Array),
      1,
      expect.any(String),
      true
    );
  });

  it('skips duplicate in-flight processing Facebook outbound jobs within 45 seconds', async () => {
    dbState.existingJob = {
      status: 'processing',
      updated_at: new Date(Date.now() - 5_000).toISOString(),
      retry_count: 1,
      max_retries: 3,
    };

    const res = await processFacebookOutboundJob({
      jobId: 'job_inflight_dup',
      jobType: 'messenger_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      messageId: 'mid_dup_1',
      senderId: 'psid_dup_1',
      dmText: 'Hey hi',
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.message).toBe('Already processing');
    expect(mockSendMessengerMessage).not.toHaveBeenCalled();
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });

  it('auto-hides spam comments like "50 followers for 50 rs" without replying or sending a DM', async () => {
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'spam',
      intent: 'SPAM',
      confidence: 0.98,
      suggestedReply: 'SKIP',
      suggestedDM: null,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: 'Suspected fake engagement / follower-selling spam.',
      leadScore: 0,
    });

    const res = await processFacebookOutboundJob({
      jobId: 'job_fb_spam_hide',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_spam_followers',
      postId: 'post_1',
      commentText: '50 followers for 50 rs',
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.action).toBe('spam_hidden');
    expect(mockHideComment).toHaveBeenCalledWith('fb_page_token', 'cmt_spam_followers', true);
    expect(mockPostCommentReply).not.toHaveBeenCalled();
    expect(mockSendPrivateReplyFromComment).not.toHaveBeenCalled();
  });

  it('auto-DMs post-attached resource on positive/general comments, deduplicates follow-up replies, and sends nothing when unattached', async () => {
    // 1) Positive comment on a post WITH an attached resource -> unique public reply + auto-DM
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.96,
      suggestedReply: 'Appreciate the energy — which frame stood out most?',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Positive comment',
    });

    const res1 = await processFacebookOutboundJob({
      jobId: 'job_fb_pos_dm',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_pos_1',
      postId: 'post_attached_1',
      commenterId: 'fb_fan_1',
      commenterName: 'Asha',
      commentText: 'Love this post!',
    });
    expect(res1.status).toBe(200);
    expect(mockResolveCreatorDeliveryLink).toHaveBeenCalledWith(
      WS_ID,
      expect.objectContaining({ mediaId: 'post_attached_1', strictPostAttached: true })
    );
    expect(mockPostCommentReply).toHaveBeenCalledWith(
      'fb_page_token',
      'cmt_pos_1',
      'Appreciate the energy, which frame stood out most?'
    );
    expect(mockSendPrivateReplyFromComment).toHaveBeenCalledWith(
      'fb_page_token',
      'page_123',
      'cmt_pos_1',
      'Here is the resource: https://creator.unool.co/kit'
    );

    // 2) Follow-up comment (thread continuity) by SAME commenter on SAME post -> public reply ONLY, NO second DM
    vi.clearAllMocks();
    mockIsAutomationEnabledServer.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('fb_user_token');
    mockGetPageAccessToken.mockResolvedValue('fb_page_token');
    mockPostCommentReply.mockResolvedValue({ id: 'fb_reply_2' });
    mockResolveCreatorDeliveryLink.mockResolvedValue('https://creator.unool.co/kit');
    mockHasCommenterReceivedPostResourceDm.mockResolvedValueOnce(true);
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.94,
      suggestedReply: 'That third shot was my favorite too!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Follow-up reply',
    });

    await processFacebookOutboundJob({
      jobId: 'job_fb_followup',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_pos_2',
      postId: 'post_attached_1',
      commenterId: 'fb_fan_1',
      commenterName: 'Asha',
      commentText: 'The third shot!',
    });
    expect(mockClassifyAndGenerateReply).toHaveBeenCalledWith(
      expect.anything(),
      '',
      expect.objectContaining({ linkUrl: undefined, promotionalSubdomainUrl: null }),
      expect.any(Array)
    );
    expect(mockPostCommentReply).toHaveBeenCalledTimes(1);
    expect(mockSendPrivateReplyFromComment).not.toHaveBeenCalled();

    // 3) Comment on a post with NO attached resource -> public reply ONLY, NO DM, NO promo link
    vi.clearAllMocks();
    mockIsAutomationEnabledServer.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('fb_user_token');
    mockGetPageAccessToken.mockResolvedValue('fb_page_token');
    mockPostCommentReply.mockResolvedValue({ id: 'fb_reply_3' });
    mockResolveCreatorDeliveryLink.mockResolvedValue(undefined);
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.95,
      suggestedReply: 'Glad it clicked for you!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Unattached post comment',
    });

    await processFacebookOutboundJob({
      jobId: 'job_fb_unattached',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_unatt_1',
      postId: 'post_no_resource',
      commenterId: 'fb_fan_2',
      commentText: 'Super helpful!',
    });
    expect(mockClassifyAndGenerateReply).toHaveBeenCalledWith(
      expect.anything(),
      '',
      expect.objectContaining({ linkUrl: undefined, promotionalSubdomainUrl: null }),
      expect.any(Array)
    );
    expect(mockPostCommentReply).toHaveBeenCalledTimes(1);
    expect(mockSendPrivateReplyFromComment).not.toHaveBeenCalled();
  });

  it('prompts for email on Facebook comment when Brand & Materials funnel enables capture_email, then captures email and delivers resource in Messenger', async () => {
    mockResolvePostAttachedResource.mockResolvedValueOnce({
      url: 'https://creator.unool.co/fb-kit',
      slug: 'fb-kit',
      title: 'FB Kit',
      funnel: {
        capture_email: true,
        capture_prompt: 'Drop your email for the FB kit!',
        send_email_delivery: false,
      },
    });
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.95,
      suggestedReply: 'Awesome — check your inbox!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Positive comment on lead-capture page',
    });

    const commentRes = await processFacebookOutboundJob({
      jobId: 'job_fb_bm_capture_prompt',
      jobType: 'comment_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      commentId: 'cmt_fb_cap_1',
      postId: 'post_fb_cap_1',
      commenterId: 'fb_lead_1',
      commenterName: 'Meera',
      commentText: 'Love this!',
    });
    expect(commentRes.status).toBe(200);
    expect(mockSendPrivateReplyFromComment).toHaveBeenCalledWith(
      'fb_page_token',
      'page_123',
      'cmt_fb_cap_1',
      'Drop your email for the FB kit!'
    );

    // Follow-up Messenger reply with email -> captures lead & sends resource link
    vi.clearAllMocks();
    mockIsAutomationEnabledServer.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('fb_user_token');
    mockGetPageAccessToken.mockResolvedValue('fb_page_token');
    mockSendMessengerMessage.mockResolvedValue({ message_id: 'fb_cap_reply' });
    dbState.contactRecord = {
      id: 'contact_fb_1',
      workspace_id: WS_ID,
      platform: 'facebook',
      platform_user_id: 'fb_lead_1',
      full_name: 'Meera',
      tags: [],
      custom_fields: {},
      total_comments: 1,
      total_dms: 0,
      total_clicks: 0,
      intent_score: 40,
      opted_out: false,
      lead_capture_state: {
        campaignId: 'brand_materials:fb-kit',
        awaiting: 'email',
        deliveryMessage: 'Here is your FB kit!',
        ctaUrl: 'https://creator.unool.co/fb-kit',
        sendEmailDelivery: false,
        attempts: 0,
        startedAt: new Date().toISOString(),
      },
    };

    const dmRes = await processFacebookOutboundJob({
      jobId: 'job_fb_bm_capture_dm',
      jobType: 'messenger_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      messageId: 'mid_fb_email_1',
      senderId: 'fb_lead_1',
      senderName: 'Meera',
      dmText: 'meera@example.com',
    });
    expect(dmRes.status).toBe(200);
    const dmJson = await dmRes.json();
    expect(dmJson.leadCaptured).toBe(true);
    expect(mockSendMessengerMessage).toHaveBeenCalledWith(
      'fb_page_token',
      'page_123',
      'fb_lead_1',
      expect.stringContaining('https://creator.unool.co/fb-kit')
    );
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });

  it('persists sanitized reasoning in facebook_dm_logs without updated_at when a Messenger DM is escalated', async () => {
    mockClassifyAndReplyDM.mockResolvedValueOnce({
      classification: 'link_request',
      confidence: 0.9,
      suggestedReply: '',
      leadScore: 2,
      shouldAutoReply: false,
      shouldEscalate: true,
      requiresHumanReview: true,
      reviewReason: 'Requested product detail is not in verified context — routed for review.',
      reasoning: 'Missing context',
    });

    const res = await processFacebookOutboundJob({
      jobId: 'job_dm_esc_reason',
      jobType: 'messenger_reply',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      pageId: 'page_123',
      messageId: 'mid_esc_reason_1',
      senderId: 'psid_esc_1',
      dmText: 'Can you share the custom quote?',
    });

    expect(res.status).toBe(200);
    const dmUpsert = supabaseCalls.find((c) => c.table === 'facebook_dm_logs' && c.op === 'upsert');
    expect(dmUpsert).toBeDefined();
    expect((dmUpsert?.data as any)?.escalated).toBe(true);
    expect((dmUpsert?.data as any)?.updated_at).toBeUndefined();
    expect((dmUpsert?.data as any)?.reasoning).toBe(
      'Requested product detail is not in verified context — routed for review.'
    );
  });
});
