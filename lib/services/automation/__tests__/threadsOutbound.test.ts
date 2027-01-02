import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockDecryptToken,
  mockPostReply,
  mockHideReply,
  mockGetMediaContext,
  mockClassifyAndGenerateReply,
  mockCanReply,
  mockRecordReply,
  mockGetSecondsUntilNextHourBucket,
  mockGetRecentReplies,
  mockIsTooSimilar,
  dbState,
} = vi.hoisted(() => {
  const dbState = {
    existingJob: null as any,
    upsertedLogs: [] as Array<{ table: string; data: any }>,
    threadsConfig: {
      workspace_id: 'ws_1',
      threads_user_id: 'th_user_1',
      enabled: true,
      auto_reply_replies: true,
      auto_reply_mentions: true,
      auto_hide_spam: true,
      flag_negative: true,
      flag_spam: true,
      max_replies_per_hour: 30,
    } as any,
    connections: [
      {
        id: 'conn_th_1',
        workspace_id: 'ws_1',
        platform: 'threads',
        platform_user_id: 'th_user_1',
        access_token_encrypted: 'enc_th_tok',
        status: 'connected',
      },
    ],
    replyLog: null as any,
    profiles: [] as any[],
    brandPages: [] as any[],
  };

  return {
    mockDecryptToken: vi.fn(),
    mockPostReply: vi.fn(),
    mockHideReply: vi.fn(),
    mockGetMediaContext: vi.fn(),
    mockClassifyAndGenerateReply: vi.fn(),
    mockCanReply: vi.fn(),
    mockRecordReply: vi.fn(),
    mockGetSecondsUntilNextHourBucket: vi.fn(),
    mockGetRecentReplies: vi.fn(),
    mockIsTooSimilar: vi.fn(),
    dbState,
  };
});

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    GROQ_API_KEY: 'test_groq_key',
    AI_GROQ_MODEL: 'openai/gpt-oss-120b',
  },
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/platforms/ThreadsAdapter', () => ({
  threadsAdapter: {
    postReply: (...args: unknown[]) => mockPostReply(...args),
    hideReply: (...args: unknown[]) => mockHideReply(...args),
    getMediaContext: (...args: unknown[]) => mockGetMediaContext(...args),
  },
  clampThreadsText: (text?: string) => (text || '').trim().slice(0, 500),
}));

vi.mock('@/lib/services/InstagramCommentAutomation', () => ({
  InstagramCommentAutomation: class {
    async classifyAndGenerateReply(...args: unknown[]) {
      return mockClassifyAndGenerateReply(...args);
    }
  },
}));

vi.mock('@/lib/services/automation/velocity', () => ({
  velocityThrottle: {
    canReply: (...args: unknown[]) => mockCanReply(...args),
    recordReply: (...args: unknown[]) => mockRecordReply(...args),
    getSecondsUntilNextHourBucket: (...args: unknown[]) => mockGetSecondsUntilNextHourBucket(...args),
  },
}));

vi.mock('@/lib/services/automation/lexical', () => ({
  lexicalEntropyGuard: {
    getRecentReplies: (...args: unknown[]) => mockGetRecentReplies(...args),
    isTooSimilar: (...args: unknown[]) => mockIsTooSimilar(...args),
    recordReply: vi.fn(),
  },
}));

vi.mock('@/lib/services/QueueService', () => ({
  queueService: {
    isAvailable: () => false,
    enqueueThreadsOutboundTask: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        not: () => chain,
        limit: () => chain,
        order: () => chain,
        update: () => chain,
        upsert: (data: any) => {
          dbState.upsertedLogs.push({ table, data });
          return Promise.resolve({ error: null });
        },
        maybeSingle: () => {
          if (table === 'threads_outbound_jobs') return Promise.resolve({ data: dbState.existingJob, error: null });
          if (table === 'threads_automation_config') return Promise.resolve({ data: dbState.threadsConfig, error: null });
          if (table === 'threads_reply_logs') return Promise.resolve({ data: dbState.replyLog, error: null });
          return Promise.resolve({ data: null, error: null });
        },
        then: (resolve: (val: any) => void) => {
          if (table === 'platform_connections') return resolve({ data: dbState.connections, error: null });
          if (table === 'profiles') return resolve({ data: dbState.profiles, error: null });
          if (table === 'brand_materials_pages') return resolve({ data: dbState.brandPages, error: null });
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  },
}));

import { processThreadsOutboundJob } from '../threadsOutbound';

describe('processThreadsOutboundJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDecryptToken.mockResolvedValue('th_access_token');
    mockHideReply.mockResolvedValue(undefined);
    mockGetMediaContext.mockResolvedValue(null);
    mockPostReply.mockResolvedValue({ id: 'reply_out_1' });
    mockCanReply.mockResolvedValue(true);
    mockRecordReply.mockResolvedValue(undefined);
    mockGetSecondsUntilNextHourBucket.mockReturnValue(60);
    mockGetRecentReplies.mockResolvedValue([]);
    mockIsTooSimilar.mockReturnValue(false);
    dbState.upsertedLogs = [];
    dbState.threadsConfig.auto_hide_spam = true;
    dbState.threadsConfig.flag_negative = true;
    dbState.threadsConfig.flag_spam = true;
    dbState.threadsConfig.link_url = undefined;
    dbState.profiles = [];
    dbState.brandPages = [];
  });

  it('calls threadsAdapter.hideReply for spam even when shouldAutoReply is false', async () => {
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'spam',
      confidence: 0.99,
      suggestedReply: 'SKIP',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: 'Crypto spam link',
    });

    const res = await processThreadsOutboundJob({
      jobId: 'job-spam-1',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'th_reply_spam_1',
      postId: 'th_post_1',
      replyText: 'Free crypto signals bit.ly/scam',
      replierId: 'spammer_1',
      eventType: 'reply',
    });

    const body = await res.json();
    expect(body).toEqual({ success: true, action: 'spam_hidden' });
    expect(mockHideReply).toHaveBeenCalledWith('th_access_token', 'th_reply_spam_1', true);
    expect(mockPostReply).not.toHaveBeenCalled();
  });

  it('skips hideReply when auto_hide_spam is false', async () => {
    dbState.threadsConfig.auto_hide_spam = false;
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'spam',
      confidence: 0.95,
      suggestedReply: 'SKIP',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: 'Spam',
    });

    const res = await processThreadsOutboundJob({
      jobId: 'job-spam-2',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'th_reply_spam_2',
      postId: 'th_post_1',
      replyText: 'Buy followers now',
      replierId: 'spammer_2',
      eventType: 'reply',
    });

    const body = await res.json();
    expect(body).toEqual({ success: true, action: 'skipped_by_policy' });
    expect(mockHideReply).not.toHaveBeenCalled();
    expect(mockPostReply).not.toHaveBeenCalled();
  });

  it('posts public reply for non-spam replies when shouldAutoReply is true', async () => {
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'positive',
      confidence: 0.96,
      suggestedReply: 'Thanks so much for reading!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Positive feedback',
    });

    const res = await processThreadsOutboundJob({
      jobId: 'job-pos-1',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'th_reply_pos_1',
      postId: 'th_post_1',
      replyText: 'Great breakdown!',
      replierId: 'fan_1',
      eventType: 'reply',
    });

    const body = await res.json();
    expect(body).toEqual({ success: true });
    expect(mockHideReply).not.toHaveBeenCalled();
    expect(mockPostReply).toHaveBeenCalledWith('th_access_token', 'th_reply_pos_1', 'Thanks so much for reading!');
  });

  it('flags negative replies for Triage Queue without auto-replying even when classifier sets shouldFlagForReview=false', async () => {
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'negative',
      confidence: 0.94,
      suggestedReply: "I hear you're upset—let's sort this out in DMs.",
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Negative remark',
    });

    const res = await processThreadsOutboundJob({
      jobId: 'job-neg-1',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'th_reply_neg_1',
      postId: 'th_post_1',
      replyText: 'go to hell bro',
      replierId: 'angry_user_1',
      eventType: 'reply',
    });

    const body = await res.json();
    expect(body).toEqual({ success: true, action: 'skipped_by_policy' });
    expect(mockPostReply).not.toHaveBeenCalled();
    const replyLog = dbState.upsertedLogs.find((l) => l.table === 'threads_reply_logs');
    expect(replyLog).toBeDefined();
    expect(replyLog?.data.auto_replied).toBe(false);
    expect(replyLog?.data.flagged_for_review).toBe(true);
  });

  it('fetches root post context for a Threads mention and passes platform=threads and eventType=mention', async () => {
    mockGetMediaContext.mockImplementation(async (_token: string, id: string) => {
      if (id === 'root_post_1') {
        return {
          id: 'root_post_1',
          username: 'alice',
          text: 'How do you handle CSS grid subgrids in Safari 17?',
        };
      }
      return null;
    });
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'question',
      confidence: 0.92,
      suggestedReply: 'In Safari 17, keep subgrid tracks explicit on the parent container first—are you hitting a sizing bug?',
      suggestedDM: null,
      threadHook: 'Are you hitting a sizing bug?',
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Grounded in root post',
    });

    const res = await processThreadsOutboundJob({
      jobId: 'job-mention-ctx-1',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'mention_1',
      postId: 'root_post_1',
      rootPostId: 'root_post_1',
      replyText: '@dino_saur2926 how does this work?',
      replierId: 'alice',
      eventType: 'mention',
    });

    expect((await res.json()).success).toBe(true);
    expect(mockGetMediaContext).toHaveBeenCalledWith('th_access_token', 'root_post_1');
    expect(mockClassifyAndGenerateReply).toHaveBeenCalledWith(
      expect.objectContaining({ commentId: 'mention_1', text: '@dino_saur2926 how does this work?' }),
      'Original Threads post by @alice: "How do you handle CSS grid subgrids in Safari 17?"',
      expect.objectContaining({ platform: 'threads', eventType: 'mention' }),
      []
    );
  });

  it('includes both root post and parent comment text when a nested mention resolves both IDs', async () => {
    mockGetMediaContext.mockImplementation(async (_token: string, id: string) => {
      if (id === 'mention_nested_1') {
        return {
          id: 'mention_nested_1',
          rootPostId: 'root_post_2',
          repliedToId: 'parent_comment_2',
        };
      }
      if (id === 'root_post_2') {
        return {
          id: 'root_post_2',
          username: 'bob',
          text: 'Comparing Supabase vs Neon for edge apps.',
        };
      }
      if (id === 'parent_comment_2') {
        return {
          id: 'parent_comment_2',
          username: 'carol',
          text: 'Does connection pooling work on Cloudflare Workers?',
        };
      }
      return null;
    });
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'question',
      confidence: 0.9,
      suggestedReply: 'On Workers, use Hyperdrive or HTTP drivers to avoid TCP pool exhaustion—which DB are you leaning toward?',
      suggestedDM: null,
      threadHook: 'Which DB are you leaning toward?',
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Nested context resolved',
    });

    await processThreadsOutboundJob({
      jobId: 'job-mention-nested-1',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'mention_nested_1',
      replyText: '@dino_saur2926 thoughts?',
      replierId: 'carol',
      eventType: 'mention',
    });

    const passedContext = mockClassifyAndGenerateReply.mock.calls[0][1];
    expect(passedContext).toContain('Original Threads post by @bob: "Comparing Supabase vs Neon for edge apps."');
    expect(passedContext).toContain('Parent comment by @carol: "Does connection pooling work on Cloudflare Workers?"');
  });

  it('passes post-attached Brand & Materials URL as linkUrl for Threads replies over global link_url', async () => {
    dbState.threadsConfig.link_url = 'https://usha.unool.co/global-fallback';
    dbState.profiles = [{ subdomain: 'usha', deleted_at: null }];
    dbState.brandPages = [
      {
        slug: 'threads-launch-kit',
        title: 'Threads Launch Kit',
        is_published: true,
        theme: { linked_posts: ['root_threads_post_99'] },
      },
    ];
    mockGetMediaContext.mockImplementation(async (_token: string, id: string) => {
      if (id === 'root_threads_post_99') {
        return { id: 'root_threads_post_99', username: 'usha', text: 'Dropped my launch kit!' };
      }
      return null;
    });
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'link_request',
      confidence: 0.95,
      suggestedReply: 'Here is the launch kit: https://usha.unool.co/threads-launch-kit',
      suggestedDM: null,
      threadHook: null,
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Link requested on post with attached Brand & Materials',
    });

    const res = await processThreadsOutboundJob({
      jobId: 'job-brand-link-th-1',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'reply_th_99',
      postId: 'root_threads_post_99',
      rootPostId: 'root_threads_post_99',
      replyText: 'Link please!',
      replierId: 'fan_threads',
      eventType: 'reply',
    });

    expect((await res.json()).success).toBe(true);
    expect(mockClassifyAndGenerateReply).toHaveBeenCalledWith(
      expect.objectContaining({ commentId: 'reply_th_99' }),
      expect.stringContaining('Dropped my launch kit!'),
      expect.objectContaining({
        platform: 'threads',
        linkUrl: 'https://usha.unool.co/threads-launch-kit',
      }),
      []
    );
  });

  it('uses custom comment reply templates verbatim for positive/link_request Threads replies and skips entropy check', async () => {
    dbState.threadsConfig.custom_comment_replies_enabled = true;
    dbState.threadsConfig.custom_comment_reply_templates = [
      'Thanks legend — check the thread!',
      'Appreciate you — link is right here!',
    ];
    mockIsTooSimilar.mockReturnValue(true); // Must be bypassed
    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'positive',
      confidence: 0.94,
      suggestedReply: 'AI generated reply that should be ignored',
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Positive reply',
    });

    const res = await processThreadsOutboundJob({
      jobId: 'job-custom-th-1',
      jobType: 'reply',
      workspaceId: 'ws_1',
      connectionId: 'conn_th_1',
      threadsUserId: 'th_user_1',
      replyId: 'reply_th_custom_1',
      postId: 'root_th_1',
      replyText: 'Love this breakdown!',
      replierId: 'fan_threads',
      eventType: 'reply',
    });

    expect((await res.json()).success).toBe(true);
    expect(mockPostReply).toHaveBeenCalledTimes(1);
    const postedText = mockPostReply.mock.calls[0][2];
    expect([
      'Thanks legend — check the thread!',
      'Appreciate you — link is right here!',
    ]).toContain(postedText);
    expect(mockIsTooSimilar).not.toHaveBeenCalled();

    delete dbState.threadsConfig.custom_comment_replies_enabled;
    delete dbState.threadsConfig.custom_comment_reply_templates;
  });
});
