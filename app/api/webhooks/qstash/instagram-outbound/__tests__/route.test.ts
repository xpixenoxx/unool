import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockPostPublicReply,
  mockSendPrivateMessage,
  mockSendDmForComment,
  mockClassifyAndGenerateReply,
  mockClassifyAndReplyDM,
  mockProcessDmFollowGate,
  mockCheckUserFollowStatus,
  mockProcessStoryReplyInbound,
  mockDecryptToken,
  mockCanReply,
  mockRecordReply,
  mockReceiverVerify,
  mockUpsertWorkspaceContact,
  mockGetContactAutomationStatus,
  mockDispatchWorkspaceWebhooks,
  supabaseCalls,
  jobControlState,
} = vi.hoisted(() => {
  const mockPostPublicReply = vi.fn();
  const mockSendPrivateMessage = vi.fn();
  const mockSendDmForComment = vi.fn();
  const mockClassifyAndGenerateReply = vi.fn();
  const mockClassifyAndReplyDM = vi.fn();
  const mockProcessDmFollowGate = vi.fn();
  const mockCheckUserFollowStatus = vi.fn().mockResolvedValue('unknown');
  const mockProcessStoryReplyInbound = vi.fn();
  const mockDecryptToken = vi.fn();
  const mockCanReply = vi.fn();
  const mockRecordReply = vi.fn();
  const mockReceiverVerify = vi.fn();
  const mockUpsertWorkspaceContact = vi.fn().mockResolvedValue(null);
  const mockGetContactAutomationStatus = vi.fn().mockResolvedValue({
    contact: null,
    optedOut: false,
    aiPaused: false,
    aiPausedUntil: null,
  });
  const mockDispatchWorkspaceWebhooks = vi.fn().mockResolvedValue({ delivered: 0, failed: 0 });
  const supabaseCalls: Array<{ table: string; op: string; data?: unknown }> = [];

  const jobControlState = {
    jobStatus: 'queued' as string,
    retryCount: 0,
    maxRetries: 3,
    commentLogsAutoReplied: false,
    commentLogsDmSent: false,
    commentLogsExist: true,
    dmLogsAutoReplied: false,
    dmHistoryLogs: [] as any[],
    dmEscalationEnabled: true,
    requireFollowForDm: false,
    dmAutoReplyEnabled: true,
    configuredLinkUrl: 'https://unool.co/link' as string | null,
    threadChainingEnabled: true,
    flagSpam: true,
    autoHideSpam: false,
    brandPersona: null as string | null,
    customInstructions: null as string | null,
    profiles: [] as any[],
    brandPages: [] as any[],
  };

  return {
    mockPostPublicReply,
    mockSendPrivateMessage,
    mockSendDmForComment,
    mockClassifyAndGenerateReply,
    mockClassifyAndReplyDM,
    mockProcessDmFollowGate,
    mockCheckUserFollowStatus,
    mockProcessStoryReplyInbound,
    mockDecryptToken,
    mockCanReply,
    mockRecordReply,
    mockReceiverVerify,
    mockUpsertWorkspaceContact,
    mockGetContactAutomationStatus,
    mockDispatchWorkspaceWebhooks,
    supabaseCalls,
    jobControlState,
  };
});

vi.mock('@/lib/services/automation/leadCapture', () => ({
  upsertWorkspaceContact: (...args: unknown[]) => mockUpsertWorkspaceContact(...args),
  getContactAutomationStatus: (...args: unknown[]) => mockGetContactAutomationStatus(...args),
}));

vi.mock('@/lib/services/automation/leadSync', () => ({
  dispatchWorkspaceWebhooks: (...args: unknown[]) => mockDispatchWorkspaceWebhooks(...args),
}));

vi.mock('@upstash/qstash', () => ({
  Receiver: vi.fn().mockImplementation(() => ({
    verify: mockReceiverVerify,
  })),
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    NEXT_PUBLIC_APP_URL: 'https://app.unool.co',
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test_service_key',
    GROQ_API_KEY: 'test_groq_key',
    QSTASH_CURRENT_SIGNING_KEY: undefined,
    QSTASH_NEXT_SIGNING_KEY: undefined,
  },
}));

vi.mock('@/lib/entitlements', () => ({
  getPlanContext: async () => ({
    plan: 'pro',
    planStatus: 'active',
    limits: {
      ig_comments_per_month: -1,
      human_ai_replies_per_month: -1,
      voice_notes_per_month: -1,
    },
  }),
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/services/automation/velocity', () => ({
  velocityThrottle: {
    canReply: (...args: unknown[]) => mockCanReply(...args),
    recordReply: (...args: unknown[]) => mockRecordReply(...args),
  },
}));

vi.mock('@/lib/services/automation/lexical', () => ({
  lexicalEntropyGuard: {
    getRecentReplies: vi.fn().mockResolvedValue([]),
    isTooSimilar: vi.fn().mockReturnValue(false),
    recordReply: vi.fn(),
  },
}));

vi.mock('@/lib/ai/engines/ContentHumanizer', () => ({
  ContentHumanizer: {
    humanize: vi.fn().mockImplementation((t: string) => ({ humanized: t })),
  },
}));

vi.mock('@/lib/stories/storyEngagement', async () => {
  const actual = await vi.importActual<typeof import('@/lib/stories/storyEngagement')>(
    '@/lib/stories/storyEngagement'
  );
  return {
    ...actual,
    processStoryReplyInbound: (...args: unknown[]) => mockProcessStoryReplyInbound(...args),
  };
});

vi.mock('@/lib/services/InstagramCommentAutomation', () => ({
  InstagramCommentAutomation: class {
    async postPublicReply(...args: unknown[]) { return mockPostPublicReply(...args); }
    async sendPrivateMessage(...args: unknown[]) { return mockSendPrivateMessage(...args); }
    async sendDmForComment(...args: unknown[]) { return mockSendDmForComment(...args); }
    async classifyAndGenerateReply(...args: unknown[]) { return mockClassifyAndGenerateReply(...args); }
    async classifyAndReplyDM(...args: unknown[]) { return mockClassifyAndReplyDM(...args); }
    async processDmFollowGate(...args: unknown[]) { return mockProcessDmFollowGate(...args); }
    async checkUserFollowStatus(...args: unknown[]) { return mockCheckUserFollowStatus(...args); }
  },
}));

const MOCK_CONN = {
  id: 'conn_test_1',
  workspace_id: 'ws_test_1',
  platform: 'instagram',
  platform_user_id: 'ig_user_1',
  username: 'brand_account',
  access_token_encrypted: 'enc_token_1',
  status: 'connected',
};

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      function makeChain(result: any) {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          limit: () => chain,
          order: () => chain,
          update: (data: unknown) => {
            supabaseCalls.push({ table, op: 'update', data });
            return chain;
          },
          upsert: (data: unknown) => {
            supabaseCalls.push({ table, op: 'upsert', data });
            return Promise.resolve({ error: null });
          },
          insert: (data: unknown) => {
            supabaseCalls.push({ table, op: 'insert', data });
            return Promise.resolve({ error: null });
          },
          single: () => Promise.resolve(result),
          maybeSingle: () => Promise.resolve(result),
          then: (res: (val: any) => any, rej?: (reason: any) => any) => Promise.resolve(result).then(res, rej),
        };
        return chain;
      }

      if (table === 'instagram_outbound_jobs') {
        return makeChain({
          data: {
            id: 'job_row_1',
            status: jobControlState.jobStatus,
            retry_count: jobControlState.retryCount,
            max_retries: jobControlState.maxRetries,
          },
          error: null,
        });
      }

      if (table === 'platform_connections') {
        return makeChain({ data: [MOCK_CONN], error: null });
      }

      if (table === 'instagram_automation_config') {
        return makeChain({
          data: {
            enabled: true,
            max_replies_per_hour: 30,
            dm_auto_reply_enabled: jobControlState.dmAutoReplyEnabled,
            dm_escalation_enabled: jobControlState.dmEscalationEnabled,
            dm_max_replies_per_hour: 20,
            require_follow_for_dm: jobControlState.requireFollowForDm,
            thread_chaining_enabled: jobControlState.threadChainingEnabled,
            flag_spam: jobControlState.flagSpam,
            auto_hide_spam: jobControlState.autoHideSpam,
            brand_persona: jobControlState.brandPersona,
            custom_instructions: jobControlState.customInstructions,
            link_url: jobControlState.configuredLinkUrl,
          },
          error: null,
        });
      }

      if (table === 'instagram_post_automation_contexts') {
        return makeChain({
          data: {
            id: 'ctx_1',
            workspace_id: 'ws_1',
            user_id: 'user_1',
            social_account_id: 'conn_1',
            platform: 'instagram',
            platform_media_id: 'media_1',
            post_context: 'This Reel showcases our creator automation guide and resource link.',
            automation_enabled: true,
            created_at: '2026-12-26T00:00:00Z',
            updated_at: '2026-12-26T00:00:00Z',
          },
          error: null,
        });
      }

      if (table === 'profiles') {
        return makeChain({ data: jobControlState.profiles, error: null });
      }

      if (table === 'brand_materials_pages') {
        return makeChain({ data: jobControlState.brandPages, error: null });
      }

      if (table === 'instagram_comment_logs') {
        return makeChain({
          data: jobControlState.commentLogsExist
            ? [{ auto_replied: jobControlState.commentLogsAutoReplied, dm_sent: jobControlState.commentLogsDmSent }]
            : [],
          error: null,
        });
      }

      if (table === 'instagram_dm_logs') {
        let requestedLimit = 1;
        let gteCutoff: string | null = null;
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          gte: (col: string, val: unknown) => {
            if (col === 'created_at' && typeof val === 'string') {
              gteCutoff = val;
            }
            return chain;
          },
          order: () => chain,
          limit: (n?: number) => {
            if (typeof n === 'number') requestedLimit = n;
            return chain;
          },
          update: (data: unknown) => {
            supabaseCalls.push({ table, op: 'update', data });
            return chain;
          },
          upsert: (data: unknown) => {
            supabaseCalls.push({ table, op: 'upsert', data });
            return Promise.resolve({ error: null });
          },
          insert: (data: unknown) => {
            supabaseCalls.push({ table, op: 'insert', data });
            return Promise.resolve({ error: null });
          },
          single: () => Promise.resolve({ data: [{ auto_replied: jobControlState.dmLogsAutoReplied }], error: null }),
          maybeSingle: () => Promise.resolve({ data: [{ auto_replied: jobControlState.dmLogsAutoReplied }], error: null }),
          then: (res: (val: any) => any, rej?: (reason: any) => any) => {
            if (requestedLimit >= 10) {
              const cutoffMs = gteCutoff ? Date.parse(gteCutoff) : NaN;
              const filtered = Number.isFinite(cutoffMs)
                ? jobControlState.dmHistoryLogs.filter((row: any) => {
                    if (!row?.created_at) return true;
                    const rowMs = Date.parse(row.created_at);
                    return !Number.isFinite(rowMs) || rowMs >= cutoffMs;
                  })
                : jobControlState.dmHistoryLogs;
              supabaseCalls.push({ table, op: 'select_history', data: { gteCutoff } });
              return Promise.resolve({ data: filtered, error: null }).then(res, rej);
            }
            const payload = { data: [{ auto_replied: jobControlState.dmLogsAutoReplied }], error: null };
            return Promise.resolve(payload).then(res, rej);
          },
        };
        return chain;
      }

      return makeChain({ data: null, error: null });
    },
  }),
}));

import { POST } from '../route';

function makeRequest(body: object): NextRequest {
  return new NextRequest('https://app.unool.co/api/webhooks/qstash/instagram-outbound', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('/api/webhooks/qstash/instagram-outbound route', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    supabaseCalls.length = 0;
    jobControlState.jobStatus = 'queued';
    jobControlState.retryCount = 0;
    jobControlState.maxRetries = 3;
    jobControlState.commentLogsAutoReplied = false;
    jobControlState.commentLogsExist = true;
    jobControlState.dmLogsAutoReplied = false;
    jobControlState.dmHistoryLogs = [];
    jobControlState.dmEscalationEnabled = true;
    jobControlState.requireFollowForDm = false;
    jobControlState.dmAutoReplyEnabled = true;
    jobControlState.configuredLinkUrl = 'https://unool.co/link';
    jobControlState.threadChainingEnabled = true;
    jobControlState.flagSpam = true;
    jobControlState.autoHideSpam = false;
    jobControlState.brandPersona = null;
    jobControlState.customInstructions = null;
    jobControlState.profiles = [];
    jobControlState.brandPages = [];

    mockDecryptToken.mockResolvedValue('IGqx_VALID_TOKEN');
    mockCanReply.mockResolvedValue(true);
    mockRecordReply.mockResolvedValue(undefined);
    mockProcessDmFollowGate.mockResolvedValue({ handled: false, isFollowing: true });
    mockUpsertWorkspaceContact.mockResolvedValue(null);
    mockGetContactAutomationStatus.mockResolvedValue({
      contact: null,
      optedOut: false,
      aiPaused: false,
      aiPausedUntil: null,
    });
    mockDispatchWorkspaceWebhooks.mockResolvedValue({ delivered: 0, failed: 0 });

    const { lexicalEntropyGuard } = await import('@/lib/services/automation/lexical');
    vi.mocked(lexicalEntropyGuard.getRecentReplies).mockResolvedValue([]);
    vi.mocked(lexicalEntropyGuard.isTooSimilar).mockReturnValue(false);

    mockClassifyAndGenerateReply.mockResolvedValue({
      classification: 'question',
      suggestedReply: 'Thanks for reaching out!',
      shouldAutoReply: true,
      shouldFlagForReview: false,
      reasoning: 'Product query',
    });

    mockClassifyAndReplyDM.mockResolvedValue({
      classification: 'question',
      suggestedReply: 'Hello! How can we help?',
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'Direct inquiry',
    });

    mockPostPublicReply.mockResolvedValue({ replyId: 'meta_reply_123' });
    mockSendPrivateMessage.mockResolvedValue({ messageId: 'meta_dm_456' });
  });

  it('skips execution if job status is already sent (idempotency)', async () => {
    jobControlState.jobStatus = 'sent';

    const res = await POST(makeRequest({
      jobId: 'job_1',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_already_sent',
      commentText: 'Hi',
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.message).toBe('Already sent');
    expect(mockPostPublicReply).not.toHaveBeenCalled();
  });

  it('processes comment_reply successfully and updates status to sent', async () => {
    const res = await POST(makeRequest({
      jobId: 'job_2',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_new_1',
      mediaId: 'media_1',
      commentText: 'How much does it cost?',
      commenterUsername: 'customer_1',
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.replyId).toBe('meta_reply_123');

    expect(mockPostPublicReply).toHaveBeenCalledWith(
      'IGqx_VALID_TOKEN',
      'media_1',
      'cmt_new_1',
      'Thanks for reaching out!',
      'customer_1'
    );

    // Verify job status updated to sent
    const jobUpdates = supabaseCalls.filter(c => c.table === 'instagram_outbound_jobs' && c.op === 'update');
    const sentUpdate = jobUpdates.find(u => (u.data as any)?.status === 'sent');
    expect(sentUpdate).toBeDefined();

    // Verify comment_logs updated with auto_replied = true
    const commentUpdates = supabaseCalls.filter(c => c.table === 'instagram_comment_logs' && c.op === 'update');
    const autoRepliedUpdate = commentUpdates.find(u => (u.data as any)?.auto_replied === true);
    expect(autoRepliedUpdate).toBeDefined();
  });

  it('processes dm_reply successfully and updates status to sent', async () => {
    const res = await POST(makeRequest({
      jobId: 'job_3',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_new_1',
      senderId: 'sender_111',
      dmText: 'Can I get a demo?',
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.messageId).toBe('meta_dm_456');

    expect(mockSendPrivateMessage).toHaveBeenCalledWith(
      'IGqx_VALID_TOKEN',
      'ig_user_1',
      'sender_111',
      'Hello! How can we help?'
    );

    // Verify dm_logs updated with auto_replied = true
    const dmUpdates = supabaseCalls.filter(c => c.table === 'instagram_dm_logs' && c.op === 'update');
    const autoRepliedDm = dmUpdates.find(u => (u.data as any)?.auto_replied === true);
    expect(autoRepliedDm).toBeDefined();
  });

  it('dead-letters a job with permanent Meta error and flags for human review', async () => {
    mockPostPublicReply.mockRejectedValue(new Error('Meta OAuthException: Error validating access token: Session has expired.'));

    const res = await POST(makeRequest({
      jobId: 'job_4',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_token_expired',
      mediaId: 'media_1',
      commentText: 'Hello',
    }));

    // Must return 200 so QStash halts retries on dead letter
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deadLetter).toBe(true);

    // Verify job status updated to needs_review
    const jobUpdates = supabaseCalls.filter(c => c.table === 'instagram_outbound_jobs' && c.op === 'update');
    const deadLetterJob = jobUpdates.find(u => (u.data as any)?.status === 'needs_review');
    expect(deadLetterJob).toBeDefined();

    // Verify comment was inserted into instagram_flagged_comments for operator review
    const flaggedComments = supabaseCalls.filter(c => c.table === 'instagram_flagged_comments' && c.op === 'upsert');
    expect(flaggedComments.length).toBeGreaterThan(0);
  });

  it('returns 500 for retryable transient error when retryCount < maxRetries', async () => {
    jobControlState.retryCount = 0;
    jobControlState.maxRetries = 3;
    mockPostPublicReply.mockRejectedValue(new Error('500 Internal Server Error: transient network timeout'));

    const res = await POST(makeRequest({
      jobId: 'job_5',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_transient',
      mediaId: 'media_1',
      commentText: 'Need support',
    }));

    // 500 tells QStash to retry with exponential backoff
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.retryable).toBe(true);
  });

  it('dead-letters when retries are exhausted (retryCount >= maxRetries)', async () => {
    jobControlState.retryCount = 2; // will become 3 (= maxRetries)
    jobControlState.maxRetries = 3;
    mockPostPublicReply.mockRejectedValue(new Error('Server unavailable'));

    const res = await POST(makeRequest({
      jobId: 'job_6',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_exhausted',
      mediaId: 'media_1',
      commentText: 'Final retry',
    }));

    // Returns 200 to halt QStash
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.deadLetter).toBe(true);

    const flagged = supabaseCalls.filter(c => c.table === 'instagram_flagged_comments' && c.op === 'upsert');
    expect(flagged.length).toBeGreaterThan(0);
  });

  it('enforces 15-turn DM ceiling with one-time handoff notice and prevents infinite loops', async () => {
    jobControlState.dmHistoryLogs = Array.from({ length: 15 }, (_, idx) => ({
      message_text: `Msg ${idx + 1}`,
      ai_reply: `Reply ${idx + 1}`,
      escalated: false,
      created_at: new Date().toISOString(),
    }));

    const res16 = await POST(makeRequest({
      jobId: 'job_turn16',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_turn16',
      senderId: 'sender_loop_test',
      dmText: 'One more question',
    }));

    expect(res16.status).toBe(200);
    const json16 = await res16.json();
    expect(json16.handoffSent).toBe(true);
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
    expect(mockSendPrivateMessage).toHaveBeenCalledTimes(1);

    // Turn 17 when already escalated -> silent, no repeat handoff
    vi.clearAllMocks();
    supabaseCalls.length = 0;
    jobControlState.dmHistoryLogs = [
      ...jobControlState.dmHistoryLogs,
      { message_text: 'One more question', ai_reply: 'Handoff', escalated: true, created_at: new Date().toISOString() },
    ];

    const res17 = await POST(makeRequest({
      jobId: 'job_turn17',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_turn17',
      senderId: 'sender_loop_test',
      dmText: 'Hello again',
    }));

    expect(res17.status).toBe(200);
    const json17 = await res17.json();
    expect(json17.handoffSent).toBe(false);
    expect(mockSendPrivateMessage).not.toHaveBeenCalled();
  });

  it('sends one-time warm wind-down reply when AI escalates with shouldAutoReply=false', async () => {
    jobControlState.dmHistoryLogs = [
      { message_text: 'Whats the weather?', ai_reply: 'Ha not my department!', escalated: false },
      { message_text: 'Who won the game?', ai_reply: 'Busy building!', escalated: false },
    ];

    mockClassifyAndReplyDM.mockResolvedValueOnce({
      classification: 'unrelated',
      confidence: 0.9,
      suggestedReply: "Honestly, I'll let our team take it from here 😊",
      leadScore: 0,
      shouldAutoReply: false,
      shouldEscalate: true,
      reasoning: 'Off-topic deflection cap reached',
    });

    const res = await POST(makeRequest({
      jobId: 'job_deflect_cap',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_deflect_cap',
      senderId: 'sender_offtopic',
      dmText: 'Tell me a joke',
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.action).toBe('escalated_with_handoff');
    // Both user and assistant turns passed cleanly + turn count is priorTurnCount + 1 = 3
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      [
        { role: 'user', text: 'Whats the weather?' },
        { role: 'assistant', text: 'Ha not my department!' },
        { role: 'user', text: 'Who won the game?' },
        { role: 'assistant', text: 'Busy building!' },
      ],
      3,
      '@brand_account',
      true
    );
    expect(mockSendPrivateMessage).toHaveBeenCalledTimes(1);
    const flagged = supabaseCalls.filter(c => c.table === 'instagram_flagged_dms');
    expect(flagged.length).toBeGreaterThan(0);
  });

  it('does NOT send handoff DM when requiresHumanReview is true and routes directly to flagged inbox', async () => {
    mockClassifyAndReplyDM.mockResolvedValueOnce({
      classification: 'question',
      confidence: 0.95,
      suggestedReply: "I'm in my tiny Mumbai studio!",
      leadScore: 0,
      shouldAutoReply: false,
      shouldEscalate: true,
      requiresHumanReview: true,
      infoFoundInContext: false,
      reasoning: 'Personal creator question routed to Triage',
    });

    const res = await POST(makeRequest({
      jobId: 'job_personal_triage',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_personal_triage',
      senderId: 'sender_personal',
      dmText: 'Where are u',
    }));

    expect(res.status).toBe(200);
    expect(mockSendPrivateMessage).not.toHaveBeenCalled();
    const flagged = supabaseCalls.filter(c => c.table === 'instagram_flagged_dms');
    expect(flagged.length).toBeGreaterThan(0);
  });

  it('uses public comment reply for follow-gate in comment_reply job to preserve private reply slot', async () => {
    jobControlState.requireFollowForDm = true;
    jobControlState.profiles = [{ subdomain: 'creatorhub', deleted_at: null }];
    jobControlState.brandPages = [
      { slug: 'fg-kit', theme: { linked_posts: [{ id: 'media_fg_1' }] }, is_published: true },
    ];
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'link_request',
      suggestedReply: 'Just dropped it!',
      suggestedDM: 'Here is your link!',
      shouldAutoReply: true,
      shouldSendDM: true,
      shouldFlagForReview: false,
      reasoning: 'User requested link',
    });

    const res = await POST(makeRequest({
      jobId: 'job_cmt_follow_gate',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_fg_qstash',
      mediaId: 'media_fg_1',
      commentText: 'link please',
      commenterUsername: 'follower_hopeful',
    }));

    expect(res.status).toBe(200);
    // B-07: Single follow-gate public ask reply preserves private DM slot without double-replying
    expect(mockPostPublicReply).toHaveBeenCalledTimes(1);
    const gateReplyText = String(mockPostPublicReply.mock.calls[0]?.[3] ?? '');
    expect(gateReplyText).toContain('Follow @brand_account');
    expect(mockSendDmForComment).not.toHaveBeenCalled();
  });

  it('sends link DM and replies with natural inbox cue (no "Check your DM") when commenter IS a verified follower', async () => {
    jobControlState.requireFollowForDm = true;
    jobControlState.profiles = [{ subdomain: 'creatorhub', deleted_at: null }];
    jobControlState.brandPages = [
      { slug: 'fg-kit', theme: { linked_posts: [{ id: 'media_fg_1' }] }, is_published: true },
    ];
    mockCheckUserFollowStatus.mockResolvedValueOnce('following');
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'link_request',
      suggestedReply: 'DM us "link" and we will send it!',
      suggestedDM: 'Hey! Here is your link: https://creatorhub.unool.co/fg-kit',
      shouldAutoReply: true,
      shouldSendDM: true,
      shouldFlagForReview: false,
      reasoning: 'User requested link',
    });
    mockSendDmForComment.mockResolvedValueOnce({ messageId: 'dm_priv_1' });

    const res = await POST(makeRequest({
      jobId: 'job_cmt_verified_follower',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_follower_1',
      mediaId: 'media_fg_1',
      commentText: 'link please',
      commenterUsername: 'loyal_fan',
      commenterId: 'igsid_loyal_1',
    }));

    expect(res.status).toBe(200);
    expect(mockCheckUserFollowStatus).toHaveBeenCalledWith('IGqx_VALID_TOKEN', 'igsid_loyal_1');
    expect(mockPostPublicReply).toHaveBeenCalledTimes(1);
    const pubText = String(mockPostPublicReply.mock.calls[0]?.[3] ?? '');
    expect(pubText.toLowerCase()).toContain('inbox');
    expect(pubText.toLowerCase()).not.toContain('check your dm');
    expect(pubText.toLowerCase()).not.toContain('dm us');
    expect(mockSendDmForComment).toHaveBeenCalledTimes(1);
    expect(mockSendDmForComment).toHaveBeenCalledWith(
      'IGqx_VALID_TOKEN',
      'ig_user_1',
      'cmt_follower_1',
      'igsid_loyal_1',
      'Hey! Here is your link: https://creatorhub.unool.co/fg-kit'
    );
  });

  it('passes resolved subdomain/slug linkUrl to classifyAndReplyDM when link_url is null', async () => {
    jobControlState.configuredLinkUrl = null;
    jobControlState.profiles = [{ subdomain: 'creatorhub', deleted_at: null }];
    jobControlState.brandPages = [{ slug: 'launch-kit', theme: {}, is_published: true }];

    const res = await POST(makeRequest({
      jobId: 'job_dm_link_fallback',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_dm_link_1',
      senderId: 'sender_link_1',
      dmText: 'Where can I get the guide?',
    }));

    expect(res.status).toBe(200);
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'msg_dm_link_1', senderId: 'sender_link_1' }),
      expect.objectContaining({ linkUrl: 'https://creatorhub.unool.co/launch-kit' }),
      [],
      1,
      '@brand_account',
      true
    );
  });

  it('resolves post-linked brand_materials_pages slug before classifyAndGenerateReply in comment_reply', async () => {
    jobControlState.configuredLinkUrl = null;
    jobControlState.profiles = [{ subdomain: 'creatorhub', deleted_at: null }];
    jobControlState.brandPages = [
      { slug: 'launch-kit', theme: { linked_posts: [{ id: 'media_post_launch' }] }, is_published: true },
    ];

    const res = await POST(makeRequest({
      jobId: 'job_cmt_post_slug',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_post_slug_1',
      mediaId: 'media_post_launch',
      commentText: 'link please!',
      commenterUsername: 'curious_dev',
    }));

    expect(res.status).toBe(200);
    expect(mockClassifyAndGenerateReply).toHaveBeenCalledWith(
      expect.objectContaining({ commentId: 'cmt_post_slug_1', mediaId: 'media_post_launch' }),
      '',
      expect.objectContaining({ linkUrl: 'https://creatorhub.unool.co/launch-kit' }),
      []
    );
  });

  it('auto-DMs post-attached resource on positive comments while keeping the unique public reply, deduplicates thread follow-ups, and skips unattached posts', async () => {
    jobControlState.commentLogsDmSent = false;
    jobControlState.configuredLinkUrl = 'https://creatorhub.unool.co/global';
    jobControlState.profiles = [{ subdomain: 'creatorhub', deleted_at: null }];
    jobControlState.brandPages = [
      { slug: 'post-kit', theme: { linked_posts: ['media_with_res'] }, is_published: true },
    ];

    // 1) Positive comment on attached post -> unique reply untouched + auto-DM sent
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.96,
      suggestedReply: 'Love the taste — what made that part click?',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Positive comment',
    });
    mockPostPublicReply.mockResolvedValueOnce({ replyId: 'ig_pub_pos_1' });
    mockSendDmForComment.mockResolvedValueOnce({ messageId: 'ig_dm_pos_1' });

    const res1 = await POST(makeRequest({
      jobId: 'job_ig_pos_attach',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_ig_pos_1',
      mediaId: 'media_with_res',
      commentText: 'So good!',
      commenterUsername: 'repeat_fan',
    }));
    expect(res1.status).toBe(200);
    expect(mockPostPublicReply).toHaveBeenCalledWith(
      'IGqx_VALID_TOKEN',
      'media_with_res',
      'cmt_ig_pos_1',
      'Love the taste — what made that part click?',
      'repeat_fan'
    );
    expect(mockSendDmForComment).toHaveBeenCalledTimes(1);
    expect(mockSendDmForComment.mock.calls[0]?.[4]).toContain('https://creatorhub.unool.co/post-kit');

    // 2) Follow-up comment (already has dm_sent = true) -> interactive reply ONLY, NO second DM
    vi.clearAllMocks();
    mockCanReply.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('IGqx_VALID_TOKEN');
    jobControlState.commentLogsDmSent = true;
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.94,
      suggestedReply: 'Totally agree — that breakdown saves hours!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Follow-up thread reply',
    });
    mockPostPublicReply.mockResolvedValueOnce({ replyId: 'ig_pub_pos_2' });

    const res2 = await POST(makeRequest({
      jobId: 'job_ig_pos_dup',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_ig_pos_2',
      mediaId: 'media_with_res',
      commentText: 'Yeah the setup part!',
      commenterUsername: 'repeat_fan',
    }));
    expect(res2.status).toBe(200);
    expect(mockClassifyAndGenerateReply).toHaveBeenCalledWith(
      expect.anything(),
      '',
      expect.objectContaining({ linkUrl: undefined, promotionalSubdomainUrl: null }),
      []
    );
    expect(mockPostPublicReply).toHaveBeenCalledTimes(1);
    expect(mockSendDmForComment).not.toHaveBeenCalled();

    // 3) Unattached post (even with global configuredLinkUrl) -> NO link, NO promo link, NO DM
    vi.clearAllMocks();
    mockCanReply.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('IGqx_VALID_TOKEN');
    jobControlState.commentLogsDmSent = false;
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.95,
      suggestedReply: 'Glad it landed!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Unattached post',
    });
    mockPostPublicReply.mockResolvedValueOnce({ replyId: 'ig_pub_unatt' });

    const res3 = await POST(makeRequest({
      jobId: 'job_ig_unattached',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_ig_unatt_1',
      mediaId: 'media_without_resource',
      commentText: 'Nice post!',
      commenterUsername: 'new_fan',
    }));
    expect(res3.status).toBe(200);
    expect(mockClassifyAndGenerateReply).toHaveBeenCalledWith(
      expect.anything(),
      '',
      expect.objectContaining({ linkUrl: undefined, promotionalSubdomainUrl: null }),
      []
    );
    expect(mockPostPublicReply).toHaveBeenCalledTimes(1);
    expect(mockSendDmForComment).not.toHaveBeenCalled();
  });

  it('enforces processDmFollowGate inside QStash dm_reply for prompt_follow and follow_confirmed', async () => {
    jobControlState.requireFollowForDm = true;
    jobControlState.configuredLinkUrl = null;
    jobControlState.profiles = [{ subdomain: 'creatorhub', deleted_at: null }];
    jobControlState.brandPages = [{ slug: 'vip-kit', theme: {}, is_published: true }];

    // 1) Unfollowed sender -> prompt_follow
    mockProcessDmFollowGate.mockResolvedValueOnce({
      handled: true,
      action: 'prompt_follow',
      replyText: 'Please follow @brand_account first! 👇',
      isFollowing: false,
      messageId: 'qr_qstash_1',
      resolvedUsername: 'qstash_fan',
    });

    const res1 = await POST(makeRequest({
      jobId: 'job_fg_prompt',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_fg_prompt_1',
      senderId: 'sender_fg_1',
      dmText: 'Send link',
    }));

    expect(res1.status).toBe(200);
    const json1 = await res1.json();
    expect(json1.followGateAction).toBe('prompt_follow');
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();

    const promptGateCall = mockProcessDmFollowGate.mock.calls[0][0];
    expect(promptGateCall.config.linkUrl).toBe('https://creatorhub.unool.co/vip-kit');

    const dmPromptUpdate = supabaseCalls.find(c => c.table === 'instagram_dm_logs' && c.op === 'update');
    expect((dmPromptUpdate?.data as any)?.follow_verified).toBe(false);
    expect((dmPromptUpdate?.data as any)?.follow_status).toBe('not_following');
    expect((dmPromptUpdate?.data as any)?.sender_username).toBe('qstash_fan');

    // 2) Verified follower -> follow_confirmed delivers subdomain/slug link
    vi.clearAllMocks();
    supabaseCalls.length = 0;
    mockDecryptToken.mockResolvedValue('IGqx_VALID_TOKEN');
    mockCanReply.mockResolvedValue(true);
    mockRecordReply.mockResolvedValue(undefined);
    const { lexicalEntropyGuard } = await import('@/lib/services/automation/lexical');
    vi.mocked(lexicalEntropyGuard.getRecentReplies).mockResolvedValue([]);
    vi.mocked(lexicalEntropyGuard.isTooSimilar).mockReturnValue(false);
    mockProcessDmFollowGate.mockResolvedValueOnce({
      handled: true,
      action: 'follow_confirmed',
      replyText: 'Thanks for following! https://creatorhub.unool.co/vip-kit',
      isFollowing: true,
      messageId: 'dm_qstash_unlock_1',
    });

    const res2 = await POST(makeRequest({
      jobId: 'job_fg_confirm',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_fg_confirm_1',
      senderId: 'sender_fg_1',
      dmText: 'I Followed! ✅',
    }));

    expect(res2.status).toBe(200);
    const json2 = await res2.json();
    expect(json2.followGateAction).toBe('follow_confirmed');
    const dmUnlockUpdate = supabaseCalls.find(c => c.table === 'instagram_dm_logs' && c.op === 'update');
    expect((dmUnlockUpdate?.data as any)?.follow_verified).toBe(true);
    expect((dmUnlockUpdate?.data as any)?.follow_status).toBe('following');
    expect((dmUnlockUpdate?.data as any)?.auto_replied).toBe(true);
  });

  it('retries via 500 when QStash follow-gate send fails (!messageId) and queues human review when dm_auto_reply_enabled=false', async () => {
    jobControlState.requireFollowForDm = true;
    jobControlState.retryCount = 0;
    jobControlState.maxRetries = 3;
    mockProcessDmFollowGate.mockResolvedValueOnce({
      handled: true,
      action: 'prompt_follow',
      replyText: 'Please follow!',
      isFollowing: false,
      messageId: undefined,
    });

    const retryRes = await POST(makeRequest({
      jobId: 'job_fg_retry',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_fg_retry_1',
      senderId: 'sender_fg_2',
      dmText: 'link?',
    }));

    expect(retryRes.status).toBe(500);
    const retryJson = await retryRes.json();
    expect(retryJson.retryable).toBe(true);

    // When follow-gate bypasses (already unlocked) and dm_auto_reply_enabled=false -> queued for human review
    vi.clearAllMocks();
    supabaseCalls.length = 0;
    jobControlState.dmAutoReplyEnabled = false;
    mockDecryptToken.mockResolvedValue('IGqx_VALID_TOKEN');
    mockCanReply.mockResolvedValue(true);
    mockRecordReply.mockResolvedValue(undefined);
    const { lexicalEntropyGuard } = await import('@/lib/services/automation/lexical');
    vi.mocked(lexicalEntropyGuard.getRecentReplies).mockResolvedValue([]);
    vi.mocked(lexicalEntropyGuard.isTooSimilar).mockReturnValue(false);
    mockProcessDmFollowGate.mockResolvedValueOnce({ handled: false, isFollowing: true });

    const pausedRes = await POST(makeRequest({
      jobId: 'job_dm_paused',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_dm_paused_1',
      senderId: 'sender_fg_2',
      dmText: 'Thank you!',
    }));

    expect(pausedRes.status).toBe(200);
    const pausedJson = await pausedRes.json();
    expect(pausedJson.action).toBe('queued_for_human_review');
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
    const flagged = supabaseCalls.find(c => c.table === 'instagram_flagged_dms' && c.op === 'upsert');
    expect(flagged).toBeDefined();
    const logUpdate = supabaseCalls.find(c => c.table === 'instagram_dm_logs' && c.op === 'update');
    expect((logUpdate?.data as any)?.delivery_status).toBe('needs_review');
  });

  it('falls back to upsert into instagram_comment_logs when no pre-existing row matches update', async () => {
    jobControlState.commentLogsExist = false;
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'link_request',
      confidence: 0.95,
      suggestedReply: "Sounds like you're ready to grab it!",
      suggestedDM: 'https://unool.co/link',
      threadHook: 'Which part are you excited to try?',
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'User asked for link',
    });

    const res = await POST(makeRequest({
      jobId: 'job_missing_row',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_missing_preinsert',
      mediaId: 'media_99',
      commentText: 'hey i want it',
      commenterUsername: 'swiha_sri',
    }));

    expect(res.status).toBe(200);
    const upserts = supabaseCalls.filter(c => c.table === 'instagram_comment_logs' && c.op === 'upsert');
    expect(upserts).toHaveLength(1);
    expect(upserts[0].data).toMatchObject({
      workspace_id: 'ws_test_1',
      comment_id: 'cmt_missing_preinsert',
      comment_text: 'hey i want it',
      commenter_username: 'swiha_sri',
      auto_replied: true,
      lead_score: 2,
      thread_hook: 'Which part are you excited to try?',
    });
  });

  it('bypasses the 15-turn DM conversation limit for Story emoji reactions and Story text replies', async () => {
    // Seed 20 prior regular DM turns for this sender (well past the 15-turn limit)
    jobControlState.dmHistoryLogs = Array.from({ length: 20 }, (_, i) => ({
      message_text: `dm ${i}`,
      ai_reply: `reply ${i}`,
      escalated: false,
      reasoning: 'Regular DM reply',
      created_at: new Date(Date.now() - (20 - i) * 60_000).toISOString(),
    }));

    // 1) Standalone Story emoji reaction (🔥)
    mockProcessStoryReplyInbound.mockResolvedValueOnce({
      outcome: 'reaction_sent',
      reactionMode: 'native_reaction',
    });

    const reactionRes = await POST(makeRequest({
      jobId: 'job_story_reaction_unlimited',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_story_react_21',
      senderId: 'sender_story_1',
      dmText: '🔥',
      triggerSurface: 'story_reply',
      storyId: 'story_123',
    }));

    expect(reactionRes.status).toBe(200);
    const reactionJson = await reactionRes.json();
    expect(reactionJson.reason).not.toBe('turn_limit_reached');
    expect(reactionJson.outcome).toBe('reaction_sent');
    expect(mockProcessStoryReplyInbound).toHaveBeenCalledTimes(1);
    const flaggedAfterReaction = supabaseCalls.filter(
      c => c.table === 'instagram_flagged_dms' && c.op === 'upsert'
    );
    expect(flaggedAfterReaction).toHaveLength(0);

    // 2) Story text reply ("Love this!")
    mockProcessStoryReplyInbound.mockResolvedValueOnce({
      outcome: 'story_reply_sent',
      reactionMode: 'ai_text_reply',
    });

    const replyRes = await POST(makeRequest({
      jobId: 'job_story_reply_unlimited',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_story_reply_22',
      senderId: 'sender_story_1',
      dmText: 'Love this!',
      triggerSurface: 'story_reply',
      storyId: 'story_123',
    }));

    expect(replyRes.status).toBe(200);
    const replyJson = await replyRes.json();
    expect(replyJson.reason).not.toBe('turn_limit_reached');
    expect(replyJson.outcome).toBe('story_reply_sent');
    expect(mockProcessStoryReplyInbound).toHaveBeenCalledTimes(2);
    expect(mockSendPrivateMessage).not.toHaveBeenCalled();
  });

  it('excludes prior Story reaction and Story reply logs from the regular DM 15-turn ceiling', async () => {
    // 10 regular DM turns + 10 Story logs (total 20 rows, only 10 regular DM turns)
    jobControlState.dmHistoryLogs = [
      ...Array.from({ length: 10 }, (_, i) => ({
        message_text: `dm ${i}`,
        ai_reply: `reply ${i}`,
        escalated: false,
        reasoning: 'Regular DM reply',
        created_at: new Date(Date.now() - (20 - i) * 60_000).toISOString(),
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        message_text: i % 2 === 0 ? '🔥' : 'Nice story',
        ai_reply: i % 2 === 0 ? '❤️' : 'Thanks!',
        escalated: i === 0,
        reasoning: i % 2 === 0
          ? '[Story Reaction] Auto-reacted'
          : '[Story Reply — "My Story"] Sent context-aware reply',
        created_at: new Date(Date.now() - (10 - i) * 60_000).toISOString(),
      })),
    ];

    mockClassifyAndReplyDM.mockResolvedValueOnce({
      classification: 'question',
      confidence: 0.9,
      suggestedReply: 'Happy to help with that!',
      leadScore: 1,
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'User asked a question',
    });
    mockSendPrivateMessage.mockResolvedValueOnce('ig_msg_regular_dm');

    const res = await POST(makeRequest({
      jobId: 'job_regular_dm_under_limit',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_regular_dm_11',
      senderId: 'sender_story_1',
      dmText: 'Quick question about pricing?',
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.reason).not.toBe('turn_limit_reached');
    expect(mockClassifyAndReplyDM).toHaveBeenCalledTimes(1);
    expect(mockSendPrivateMessage).toHaveBeenCalledTimes(1);
  });

  it('passes brandPersona and customInstructions into classifyAndReplyDM on dm_reply jobs', async () => {
    jobControlState.brandPersona = 'Warm, direct founder voice';
    jobControlState.customInstructions = 'Keep replies under 2 sentences';
    mockClassifyAndReplyDM.mockResolvedValueOnce({
      classification: 'question',
      confidence: 0.92,
      suggestedReply: 'Happy to help!',
      leadScore: 1,
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'Product query',
    });
    mockSendPrivateMessage.mockResolvedValueOnce('ig_msg_persona_1');

    const res = await POST(makeRequest({
      jobId: 'job_dm_persona_1',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_dm_persona_1',
      senderId: 'sender_persona_1',
      dmText: 'What is included?',
    }));

    expect(res.status).toBe(200);
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'msg_dm_persona_1' }),
      expect.objectContaining({
        brandPersona: 'Warm, direct founder voice',
        customInstructions: 'Keep replies under 2 sentences',
      }),
      expect.any(Array),
      expect.any(Number),
      expect.any(String),
      true
    );
  });

  it('skips queued nested comment replies when thread_chaining_enabled is false', async () => {
    jobControlState.threadChainingEnabled = false;
    const res = await POST(makeRequest({
      jobId: 'job_nested_skip_1',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_nested_1',
      mediaId: 'media_1',
      parentId: 'cmt_parent_0',
      commentText: 'Thanks for replying!',
      commenterUsername: 'viewer1',
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.action).toBe('skipped_thread_chaining_disabled');
    expect(mockClassifyAndGenerateReply).not.toHaveBeenCalled();
    expect(mockPostPublicReply).not.toHaveBeenCalled();
  });

  it('hides spam comments via Graph API when flag_spam and auto_hide_spam are true, and skips hiding when flag_spam is false', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    try {
      jobControlState.flagSpam = true;
      jobControlState.autoHideSpam = true;
      mockClassifyAndGenerateReply.mockResolvedValueOnce({
        classification: 'spam',
        confidence: 0.99,
        suggestedReply: 'SKIP',
        shouldAutoReply: false,
        shouldFlagForReview: true,
        reasoning: 'Crypto bot spam',
      });

      const resHide = await POST(makeRequest({
        jobId: 'job_spam_hide_1',
        jobType: 'comment_reply',
        workspaceId: 'ws_test_1',
        connectionId: 'conn_test_1',
        commentId: 'cmt_spam_99',
        mediaId: 'media_1',
        commentText: 'Free crypto 100x!',
        commenterUsername: 'spambot',
      }));
      expect(resHide.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/cmt_spam_99'),
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('hide=true'),
        })
      );

      fetchSpy.mockClear();
      jobControlState.flagSpam = false;
      jobControlState.autoHideSpam = true;
      mockClassifyAndGenerateReply.mockResolvedValueOnce({
        classification: 'spam',
        confidence: 0.99,
        suggestedReply: 'SKIP',
        shouldAutoReply: false,
        shouldFlagForReview: false,
        reasoning: 'Crypto bot spam',
      });

      const resNoHide = await POST(makeRequest({
        jobId: 'job_spam_nohide_2',
        jobType: 'comment_reply',
        workspaceId: 'ws_test_1',
        connectionId: 'conn_test_1',
        commentId: 'cmt_spam_100',
        mediaId: 'media_1',
        commentText: 'Free crypto 100x!',
        commenterUsername: 'spambot2',
      }));
      expect(resNoHide.status).toBe(200);
      expect(fetchSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('/cmt_spam_100'),
        expect.anything()
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('skips queued dm_reply when contact is AI-paused in Audience Vault', async () => {
    mockGetContactAutomationStatus.mockResolvedValueOnce({
      contact: { id: 'c_paused', platform_user_id: 'sender_paused' },
      optedOut: false,
      aiPaused: true,
      aiPausedUntil: new Date(Date.now() + 3600_000).toISOString(),
    });

    const res = await POST(makeRequest({
      jobId: 'job_dm_paused_1',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'mid_paused_1',
      senderId: 'sender_paused',
      dmText: 'Hey price?',
    }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.action).toBe('contact_paused_or_opted_out');
    expect(mockSendPrivateMessage).not.toHaveBeenCalled();
  });

  it('upserts Audience Vault contact and fires dm.replied webhook when QStash dm_reply succeeds', async () => {
    mockGetContactAutomationStatus.mockResolvedValueOnce({
      contact: null,
      optedOut: false,
      aiPaused: false,
      aiPausedUntil: null,
    });
    mockClassifyAndReplyDM.mockResolvedValueOnce({
      classification: 'purchase_intent',
      confidence: 0.94,
      suggestedReply: 'Yes, it is available for ₹999!',
      leadScore: 3,
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'Pricing question',
    });
    mockSendPrivateMessage.mockResolvedValueOnce({ messageId: 'sent_crm_1' });

    const res = await POST(makeRequest({
      jobId: 'job_dm_crm_1',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'mid_crm_1',
      senderId: 'sender_crm_1',
      senderUsername: 'buyer_fan',
      dmText: 'How much is the price?',
    }));

    expect(res.status).toBe(200);
    expect(mockUpsertWorkspaceContact).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws_test_1',
        platform: 'instagram',
        platformUserId: 'sender_crm_1',
        username: 'buyer_fan',
        incrementDms: true,
      })
    );
    expect(mockDispatchWorkspaceWebhooks).toHaveBeenCalledWith(
      'ws_test_1',
      'dm.replied',
      expect.objectContaining({
        messageId: 'mid_crm_1',
        senderId: 'sender_crm_1',
        username: 'buyer_fan',
      })
    );
  });

  it('upserts Audience Vault contact when QStash comment_reply succeeds', async () => {
    mockGetContactAutomationStatus.mockResolvedValueOnce({
      contact: null,
      optedOut: false,
      aiPaused: false,
      aiPausedUntil: null,
    });
    mockClassifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.95,
      suggestedReply: 'Glad you liked it!',
      leadScore: 1,
      shouldAutoReply: true,
      shouldFlagForReview: false,
      reasoning: 'Positive comment',
    });
    mockPostPublicReply.mockResolvedValueOnce({ replyId: 'reply_crm_1' });

    const res = await POST(makeRequest({
      jobId: 'job_cmt_crm_1',
      jobType: 'comment_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      commentId: 'cmt_crm_1',
      mediaId: 'media_1',
      commentText: 'Love this post!',
      commenterUsername: 'comment_fan',
      commenterId: 'igsid_cmt_1',
    }));

    expect(res.status).toBe(200);
    expect(mockUpsertWorkspaceContact).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws_test_1',
        platform: 'instagram',
        platformUserId: 'igsid_cmt_1',
        username: 'comment_fan',
        incrementComments: true,
      })
    );
  });

  it('scopes DM turn-limit history to a rolling 48-hour window', async () => {
    const now = Date.now();
    const hourMs = 60 * 60 * 1000;

    // 1) 15+ replies older than 48 hours must NOT trigger turn_limit_reached
    jobControlState.dmHistoryLogs = Array.from({ length: 16 }, (_, i) => ({
      message_text: `old dm ${i}`,
      ai_reply: `old reply ${i}`,
      escalated: i === 15,
      reasoning: 'Regular DM reply',
      created_at: new Date(now - (49 + i) * hourMs).toISOString(),
    }));
    mockClassifyAndReplyDM.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.9,
      suggestedReply: 'Hey! Welcome back!',
      leadScore: 0,
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'Fresh greeting after 48h window',
    });

    const freshRes = await POST(makeRequest({
      jobId: 'job_dm_window_expired',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_dm_after_48h',
      senderId: 'sender_window_1',
      dmText: 'Hi',
    }));

    expect(freshRes.status).toBe(200);
    const freshJson = await freshRes.json();
    expect(freshJson.reason).not.toBe('turn_limit_reached');
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      [],
      1,
      expect.any(String),
      expect.anything()
    );
    const historySelect = supabaseCalls.find(c => c.table === 'instagram_dm_logs' && c.op === 'select_history');
    const cutoffIso = (historySelect?.data as { gteCutoff?: string | null })?.gteCutoff;
    expect(cutoffIso).toBeTruthy();
    const ageHours = (now - Date.parse(cutoffIso!)) / hourMs;
    expect(ageHours).toBeGreaterThan(47.9);
    expect(ageHours).toBeLessThan(48.1);

    // 2) 15 replies within the last 48 hours MUST still trigger turn_limit_reached
    mockClassifyAndReplyDM.mockClear();
    jobControlState.dmHistoryLogs = Array.from({ length: 15 }, (_, i) => ({
      message_text: `recent dm ${i}`,
      ai_reply: `recent reply ${i}`,
      escalated: false,
      reasoning: 'Regular DM reply',
      created_at: new Date(now - (1 + i) * hourMs).toISOString(),
    }));

    const cappedRes = await POST(makeRequest({
      jobId: 'job_dm_window_capped',
      jobType: 'dm_reply',
      workspaceId: 'ws_test_1',
      connectionId: 'conn_test_1',
      messageId: 'msg_dm_within_48h',
      senderId: 'sender_window_1',
      dmText: 'Hi again',
    }));

    expect(cappedRes.status).toBe(200);
    const cappedJson = await cappedRes.json();
    expect(cappedJson.reason).toBe('turn_limit_reached');
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });
});

