import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockResolveCreatorDeliveryLink,
  mockResolvePostAttachedResource,
  mockHasCommenterReceivedPostResourceDm,
  mockResolveWorkspaceSubdomainUrl,
  mockLoadActiveWorkspaceCampaigns,
  mockMatchCampaignWaterfall,
  mockExecuteMatchedCampaign,
  mockPreparePostResourceDmDelivery,
  mockGetContactAutomationStatus,
  mockUpsertWorkspaceContact,
  mockEvaluateLeadCaptureTurn,
  mockSendLeadDeliveryEmail,
  mockDispatchWorkspaceWebhooks,
  mockRecordBudgetedNotification,
  mockVelocityRecordReply,
  mockLexicalGetRecent,
  mockLexicalRecord,
  mockLexicalTooSimilar,
  mockLoadThreadContext,
  mockGetPostContext,
  mockListPostContexts,
  mockLoadAdaptiveAiContext,
  mockRecordAiReplyFeedback,
} = vi.hoisted(() => ({
  mockResolveCreatorDeliveryLink: vi.fn(),
  mockResolvePostAttachedResource: vi.fn(),
  mockHasCommenterReceivedPostResourceDm: vi.fn(),
  mockResolveWorkspaceSubdomainUrl: vi.fn(),
  mockLoadActiveWorkspaceCampaigns: vi.fn(),
  mockMatchCampaignWaterfall: vi.fn(),
  mockExecuteMatchedCampaign: vi.fn(),
  mockPreparePostResourceDmDelivery: vi.fn(),
  mockGetContactAutomationStatus: vi.fn(),
  mockUpsertWorkspaceContact: vi.fn(),
  mockEvaluateLeadCaptureTurn: vi.fn(),
  mockSendLeadDeliveryEmail: vi.fn(),
  mockDispatchWorkspaceWebhooks: vi.fn(),
  mockRecordBudgetedNotification: vi.fn(),
  mockVelocityRecordReply: vi.fn(),
  mockLexicalGetRecent: vi.fn(),
  mockLexicalRecord: vi.fn(),
  mockLexicalTooSimilar: vi.fn(),
  mockLoadThreadContext: vi.fn(),
  mockGetPostContext: vi.fn(),
  mockListPostContexts: vi.fn(),
  mockLoadAdaptiveAiContext: vi.fn(),
  mockRecordAiReplyFeedback: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }) }) }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  },
}));

vi.mock('../velocity', () => ({
  velocityThrottle: {
    recordReply: (...args: unknown[]) => mockVelocityRecordReply(...args),
  },
}));

vi.mock('../lexical', () => ({
  lexicalEntropyGuard: {
    getRecentReplies: (...args: unknown[]) => mockLexicalGetRecent(...args),
    recordReply: (...args: unknown[]) => mockLexicalRecord(...args),
    isTooSimilar: (...args: unknown[]) => mockLexicalTooSimilar(...args),
  },
}));

vi.mock('../linkResolver', () => ({
  resolveCreatorDeliveryLink: (...args: unknown[]) => mockResolveCreatorDeliveryLink(...args),
  resolvePostAttachedResource: (...args: unknown[]) => mockResolvePostAttachedResource(...args),
  hasCommenterReceivedPostResourceDm: (...args: unknown[]) => mockHasCommenterReceivedPostResourceDm(...args),
  resolveWorkspaceSubdomainUrl: (...args: unknown[]) => mockResolveWorkspaceSubdomainUrl(...args),
  buildPostResourceDmMessage: ({ url }: { url: string }) => `Resource: ${url}`,
}));

vi.mock('../postResourceFunnel', () => ({
  preparePostResourceDmDelivery: (...args: unknown[]) => mockPreparePostResourceDmDelivery(...args),
}));

vi.mock('../promotionalLinkEngine', () => ({
  trackPromotionalCommentEvent: vi.fn(),
}));

vi.mock('../commentIntentEngine', () => ({
  loadCommentThreadContext: (...args: unknown[]) => mockLoadThreadContext(...args),
}));

vi.mock('../postContextService', () => ({
  getPostAutomationContext: (...args: unknown[]) => mockGetPostContext(...args),
  listWorkspacePostContexts: (...args: unknown[]) => mockListPostContexts(...args),
}));

vi.mock('../voiceContextLoader', () => ({
  loadAdaptiveAiContext: (...args: unknown[]) => mockLoadAdaptiveAiContext(...args),
  recordAiReplyFeedback: (...args: unknown[]) => mockRecordAiReplyFeedback(...args),
}));

vi.mock('../campaignMatcher', () => ({
  loadActiveWorkspaceCampaigns: (...args: unknown[]) => mockLoadActiveWorkspaceCampaigns(...args),
  matchCampaignWaterfall: (...args: unknown[]) => mockMatchCampaignWaterfall(...args),
}));

vi.mock('../campaignExecutor', () => ({
  executeMatchedCampaign: (...args: unknown[]) => mockExecuteMatchedCampaign(...args),
  scheduleCampaignNudge: vi.fn().mockResolvedValue(null),
}));

vi.mock('../leadCapture', () => ({
  getContactAutomationStatus: (...args: unknown[]) => mockGetContactAutomationStatus(...args),
  upsertWorkspaceContact: (...args: unknown[]) => mockUpsertWorkspaceContact(...args),
  evaluateLeadCaptureTurn: (...args: unknown[]) => mockEvaluateLeadCaptureTurn(...args),
  sendLeadDeliveryEmail: (...args: unknown[]) => mockSendLeadDeliveryEmail(...args),
}));

vi.mock('../leadSync', () => ({
  dispatchWorkspaceWebhooks: (...args: unknown[]) => mockDispatchWorkspaceWebhooks(...args),
}));

vi.mock('../notificationBudget', () => ({
  recordBudgetedNotification: (...args: unknown[]) => mockRecordBudgetedNotification(...args),
}));

import {
  getMetaLexicalKey,
  getMetaVelocityKey,
  isInFlightProcessingJob,
  normalizeMetaAutomationConfig,
  runUnifiedMetaCommentPipeline,
  runUnifiedMetaDmPipeline,
  type MetaAutomationPlatform,
} from '../unifiedMetaEngine';

const WS_ID = '11111111-1111-4111-8111-111111111111';

describe('unifiedMetaEngine (shared Facebook + Instagram orchestration)', () => {
  const mockAutomation = {
    classifyAndGenerateReply: vi.fn(),
    classifyAndReplyDM: vi.fn(),
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveCreatorDeliveryLink.mockResolvedValue('https://creator.unool.co/kit');
    mockResolvePostAttachedResource.mockResolvedValue({ url: 'https://creator.unool.co/kit', funnel: null });
    mockHasCommenterReceivedPostResourceDm.mockResolvedValue(false);
    mockResolveWorkspaceSubdomainUrl.mockResolvedValue(undefined);
    mockLoadActiveWorkspaceCampaigns.mockResolvedValue([]);
    mockMatchCampaignWaterfall.mockReturnValue(null);
    mockExecuteMatchedCampaign.mockResolvedValue({ executed: false, publicReplySent: false, dmSent: false });
    mockGetContactAutomationStatus.mockResolvedValue({
      contact: null,
      optedOut: false,
      aiPaused: false,
      aiPausedUntil: null,
    });
    mockUpsertWorkspaceContact.mockResolvedValue(null);
    mockLexicalGetRecent.mockResolvedValue([]);
    mockLexicalTooSimilar.mockReturnValue(false);
    mockLoadThreadContext.mockResolvedValue([]);
    mockGetPostContext.mockResolvedValue({ ok: false });
    mockListPostContexts.mockResolvedValue([]);
    mockLoadAdaptiveAiContext.mockResolvedValue(null);
    mockVelocityRecordReply.mockResolvedValue(undefined);
    mockAutomation.classifyAndGenerateReply.mockResolvedValue({
      classification: 'positive',
      confidence: 0.95,
      suggestedReply: 'Glad it resonated — which tip are you trying first?',
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Positive engagement',
    });
    mockAutomation.classifyAndReplyDM.mockResolvedValue({
      classification: 'question',
      confidence: 0.92,
      suggestedReply: 'Happy to share — here is how it works!',
      leadScore: 1,
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'Direct question',
    });
  });

  it('derives canonical velocity and lexical keys and detects 45s in-flight processing jobs', () => {
    expect(getMetaVelocityKey('instagram', 'comment', WS_ID)).toBe(WS_ID);
    expect(getMetaVelocityKey('instagram', 'dm', WS_ID)).toBe(`dm:${WS_ID}`);
    expect(getMetaVelocityKey('facebook', 'comment', WS_ID)).toBe(`fb:${WS_ID}`);
    expect(getMetaVelocityKey('facebook', 'dm', WS_ID)).toBe(`fb-dm:${WS_ID}`);

    expect(getMetaLexicalKey('instagram', 'comment', WS_ID)).toBe(WS_ID);
    expect(getMetaLexicalKey('instagram', 'dm', WS_ID)).toBe(`ig-dm:${WS_ID}`);
    expect(getMetaLexicalKey('facebook', 'comment', WS_ID)).toBe(`fb:${WS_ID}`);
    expect(getMetaLexicalKey('facebook', 'dm', WS_ID)).toBe(`fb-dm:${WS_ID}`);

    expect(
      isInFlightProcessingJob({ status: 'processing', updated_at: new Date(Date.now() - 5_000).toISOString() })
    ).toBe(true);
    expect(
      isInFlightProcessingJob({ status: 'processing', updated_at: new Date(Date.now() - 60_000).toISOString() })
    ).toBe(false);
    expect(isInFlightProcessingJob({ status: 'queued', updated_at: new Date().toISOString() })).toBe(false);
  });

  it.each<MetaAutomationPlatform>(['instagram', 'facebook'])(
    'runs identical spam auto-hide, humanization, post-attached auto-DM, and thread-continuity dedup for %s',
    async (platform) => {
      const cfg = normalizeMetaAutomationConfig({ auto_hide_spam: true, flag_spam: true }, platform);
      const hideSpamComment = vi.fn().mockResolvedValue(undefined);
      const postPublicReply = vi.fn().mockResolvedValue({ ok: true, replyId: 'rep_1' });
      const sendCommentPrivateReply = vi.fn().mockResolvedValue({ ok: true, messageId: 'dm_1' });

      // 1) Spam short-circuit hides comment before replying
      mockAutomation.classifyAndGenerateReply.mockResolvedValueOnce({
        classification: 'spam',
        confidence: 0.99,
        suggestedReply: 'SKIP',
        suggestedDM: null,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: 'Follower spam',
        leadScore: 0,
      });

      const spamRes = await runUnifiedMetaCommentPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        comment: { commentId: 'c_spam', mediaId: 'm_1', text: '50 followers for 50 rs' },
        transport: { postPublicReply, sendCommentPrivateReply, hideSpamComment },
      });

      expect(spamRes.outcome).toBe('spam_hidden');
      expect(hideSpamComment).toHaveBeenCalledTimes(1);
      expect(postPublicReply).not.toHaveBeenCalled();
      expect(sendCommentPrivateReply).not.toHaveBeenCalled();

      // 2) Eligible positive comment gets humanized reply (em-dash stripped) + auto-DM
      mockAutomation.classifyAndGenerateReply.mockResolvedValueOnce({
        classification: 'positive',
        confidence: 0.96,
        suggestedReply: 'Love that energy — which step stood out?',
        suggestedDM: null,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Positive',
        leadScore: 1,
      });

      const okRes = await runUnifiedMetaCommentPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        comment: { commentId: 'c_pos', mediaId: 'm_1', text: 'Awesome breakdown!', commenterId: 'u_1' },
        transport: { postPublicReply, sendCommentPrivateReply, hideSpamComment },
      });

      expect(okRes.outcome).toBe('replied');
      if (okRes.outcome === 'replied') {
        expect(okRes.finalReply).toBe('Love that energy, which step stood out?');
        expect(okRes.didSendDm).toBe(true);
      }
      expect(sendCommentPrivateReply).toHaveBeenCalledWith('Resource: https://creator.unool.co/kit');

      // 3) Thread-continuity dedup skips sending duplicate resource DM
      sendCommentPrivateReply.mockClear();
      mockHasCommenterReceivedPostResourceDm.mockResolvedValueOnce(true);

      const followUpRes = await runUnifiedMetaCommentPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        comment: { commentId: 'c_pos_2', mediaId: 'm_1', text: 'Step 2!', commenterId: 'u_1' },
        transport: { postPublicReply, sendCommentPrivateReply, hideSpamComment },
      });

      expect(followUpRes.outcome).toBe('replied');
      expect(sendCommentPrivateReply).not.toHaveBeenCalled();
    }
  );

  it.each<MetaAutomationPlatform>(['instagram', 'facebook'])(
    'applies 3-tier Campaign matching with hasPostAttachedBrandMaterials on %s comments',
    async (platform) => {
      const cfg = normalizeMetaAutomationConfig({}, platform);
      const mockCampaign = { id: 'camp_1', name: 'Launch Drop' };
      mockLoadActiveWorkspaceCampaigns.mockResolvedValueOnce([mockCampaign]);
      mockMatchCampaignWaterfall.mockReturnValueOnce({
        campaign: mockCampaign,
        matchedKeyword: 'link',
        matchType: 'exact',
        tier: 1,
      });
      mockExecuteMatchedCampaign.mockResolvedValueOnce({
        executed: true,
        publicReplySent: true,
        publicReplyText: 'Sent it over!',
        dmSent: true,
        dmText: 'Here is your drop!',
      });

      const res = await runUnifiedMetaCommentPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        comment: { commentId: 'c_camp', mediaId: 'post_1', text: 'LINK', commenterId: 'u_2' },
        enableCampaignMatch: true,
        transport: {
          postPublicReply: vi.fn().mockResolvedValue({ ok: true, replyId: 'r_1' }),
          sendCommentPrivateReply: vi.fn().mockResolvedValue({ ok: true, messageId: 'd_1' }),
        },
      });

      expect(res.outcome).toBe('campaign_executed');
      expect(mockMatchCampaignWaterfall).toHaveBeenCalledWith(
        [mockCampaign],
        expect.objectContaining({
          surface: 'comment',
          mediaId: 'post_1',
          hasPostAttachedBrandMaterials: true,
        })
      );
      expect(mockExecuteMatchedCampaign).toHaveBeenCalledWith(
        expect.objectContaining({ platform, workspaceId: WS_ID, campaign: mockCampaign })
      );
      expect(mockAutomation.classifyAndGenerateReply).not.toHaveBeenCalled();
    }
  );

  it.each<MetaAutomationPlatform>(['instagram', 'facebook'])(
    'handles DM lead capture, 24h AI pause, and 15-turn handoff identically for %s',
    async (platform) => {
      const cfg = normalizeMetaAutomationConfig({}, platform);
      const sendDirectMessage = vi.fn().mockResolvedValue({ ok: true, messageId: 'msg_1' });

      // 1) Lead capture turn
      mockGetContactAutomationStatus.mockResolvedValueOnce({
        contact: {
          id: 'contact_1',
          lead_capture_state: { campaignId: 'brand_materials:kit', awaiting: 'email', ctaUrl: 'https://creator.unool.co/kit' },
        },
        optedOut: false,
        aiPaused: false,
        aiPausedUntil: null,
      });
      mockEvaluateLeadCaptureTurn.mockReturnValueOnce({
        status: 'captured',
        email: 'user@example.com',
        phone: null,
        replyText: 'Got it! Here is your kit: https://creator.unool.co/kit',
      });

      const leadRes = await runUnifiedMetaDmPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        dm: { messageId: 'm_lead', senderId: 's_1', text: 'user@example.com' },
        conversationHistory: [],
        priorTurnCount: 0,
        transport: { sendDirectMessage },
      });

      expect(leadRes.outcome).toBe('lead_capture_handled');
      expect(sendDirectMessage).toHaveBeenCalledWith('Got it! Here is your kit: https://creator.unool.co/kit');
      expect(mockAutomation.classifyAndReplyDM).not.toHaveBeenCalled();

      // 2) 24h AI pause skips reply
      sendDirectMessage.mockClear();
      mockGetContactAutomationStatus.mockResolvedValueOnce({
        contact: null,
        optedOut: false,
        aiPaused: true,
        aiPausedUntil: new Date(Date.now() + 3600_000).toISOString(),
      });
      const pausedRes = await runUnifiedMetaDmPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        dm: { messageId: 'm_pause', senderId: 's_2', text: 'Hello?' },
        conversationHistory: [],
        priorTurnCount: 1,
        transport: { sendDirectMessage },
      });
      expect(pausedRes.outcome).toBe('contact_paused_or_opted_out');
      expect(sendDirectMessage).not.toHaveBeenCalled();

      // 3) 4-DM / 24h ceiling: 3 prior turns still replies, 4 prior turns sends warm handoff once
      mockGetContactAutomationStatus.mockResolvedValueOnce({
        contact: null,
        optedOut: false,
        aiPaused: false,
        aiPausedUntil: null,
      });
      const turn4Res = await runUnifiedMetaDmPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        dm: { messageId: 'm_4', senderId: 's_3', text: 'Fourth message' },
        conversationHistory: [],
        priorTurnCount: 3,
        alreadyEscalated: false,
        transport: { sendDirectMessage },
      });
      expect(turn4Res.outcome).toBe('replied');

      sendDirectMessage.mockClear();
      mockGetContactAutomationStatus.mockResolvedValueOnce({
        contact: null,
        optedOut: false,
        aiPaused: false,
        aiPausedUntil: null,
      });
      const turnRes = await runUnifiedMetaDmPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        dm: { messageId: 'm_5', senderId: 's_3', text: 'One more question' },
        conversationHistory: [],
        priorTurnCount: 4,
        alreadyEscalated: false,
        transport: { sendDirectMessage },
      });
      expect(turnRes.outcome).toBe('turn_limit_reached');
      if (turnRes.outcome === 'turn_limit_reached') {
        expect(turnRes.handoffSent).toBe(true);
      }
      expect(sendDirectMessage).toHaveBeenCalledTimes(1);
    }
  );

  it.each<MetaAutomationPlatform>(['instagram', 'facebook'])(
    'strips leaked URLs from public comment reply while sending the resource URL via DM on "link" / resource asks for %s',
    async (platform) => {
      const cfg = normalizeMetaAutomationConfig({}, platform);
      const postPublicReply = vi.fn().mockResolvedValue({ ok: true, replyId: 'rep_link_1' });
      const sendCommentPrivateReply = vi.fn().mockResolvedValue({ ok: true, messageId: 'dm_link_1' });

      mockAutomation.classifyAndGenerateReply.mockResolvedValueOnce({
        classification: 'link_request',
        confidence: 0.96,
        suggestedReply: 'Dropped it in your inbox https://creator.unool.co/kit',
        suggestedDM: null,
        shouldAutoReply: true,
        shouldSendDM: true,
        shouldFlagForReview: false,
        reasoning: 'User asked for link',
        leadScore: 2,
      });

      const res = await runUnifiedMetaCommentPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        comment: { commentId: 'c_link_1', mediaId: 'm_1', text: 'link', commenterId: 'u_link' },
        transport: { postPublicReply, sendCommentPrivateReply },
      });

      expect(res.outcome).toBe('replied');
      expect(postPublicReply).toHaveBeenCalledTimes(1);
      const sentPublic = postPublicReply.mock.calls[0][0] as string;
      expect(sentPublic).toMatch(/inbox/i);
      expect(sentPublic).not.toMatch(/https?:\/\/|www\.|unool\.co/i);
      expect(sendCommentPrivateReply).toHaveBeenCalledWith('Resource: https://creator.unool.co/kit');
    }
  );

  it.each<MetaAutomationPlatform>(['instagram', 'facebook'])(
    'forces all 4 core comment intent flags to true on %s even when legacy DB rows store false',
    async (platform) => {
      const cfg = normalizeMetaAutomationConfig(
        {
          auto_reply_positive: false,
          auto_reply_questions: false,
          auto_reply_link_requests: false,
          auto_reply_purchase_intent: false,
          adaptive_voice_enabled: false,
          auto_stop_on_low_quality: false,
        },
        platform
      );
      expect(cfg.autoReplyPositive).toBe(true);
      expect(cfg.autoReplyQuestions).toBe(true);
      expect(cfg.autoReplyLinkRequests).toBe(true);
      expect(cfg.autoReplyPurchaseIntent).toBe(true);
      expect(cfg.adaptiveVoiceEnabled).toBe(true);
      expect(cfg.autoStopOnLowQuality).toBe(true);

      const postPublicReply = vi.fn().mockResolvedValue({ ok: true, replyId: 'rep_mandatory_on' });
      const sendCommentPrivateReply = vi.fn().mockResolvedValue({ ok: true, messageId: 'dm_mandatory_on' });

      mockResolvePostAttachedResource.mockResolvedValueOnce({
        url: 'https://unool.unool.co/kit',
        slug: 'kit',
        title: 'Kit',
        funnel: null,
      });
      mockAutomation.classifyAndGenerateReply.mockResolvedValueOnce({
        classification: 'link_request',
        confidence: 0.96,
        suggestedReply: 'Sent it over!',
        suggestedDM: null,
        shouldAutoReply: true,
        shouldSendDM: true,
        shouldFlagForReview: false,
        reasoning: 'Resource request',
        leadScore: 2,
      });

      const res = await runUnifiedMetaCommentPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        comment: { commentId: 'c_on_1', mediaId: 'm_1', text: 'Send link!', commenterId: 'u_on' },
        transport: { postPublicReply, sendCommentPrivateReply },
      });

      expect(res.outcome).toBe('replied');
      expect(postPublicReply).toHaveBeenCalledTimes(1);
      expect(sendCommentPrivateReply).toHaveBeenCalledTimes(1);
    }
  );

  it.each<MetaAutomationPlatform>(['instagram', 'facebook'])(
    'respects dmEscalationEnabled=false by suppressing escalation handoff DMs on %s',
    async (platform) => {
      const cfg = normalizeMetaAutomationConfig({ dm_escalation_enabled: false }, platform);
      const sendDirectMessage = vi.fn().mockResolvedValue({ ok: true, messageId: 'msg_no' });

      mockAutomation.classifyAndReplyDM.mockResolvedValueOnce({
        classification: 'unrelated',
        confidence: 0.85,
        suggestedReply: 'Let me have our team follow up shortly.',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: true,
        requiresHumanReview: false,
        reasoning: 'Escalated without auto-reply',
      });

      const res = await runUnifiedMetaDmPipeline({
        platform,
        workspaceId: WS_ID,
        connectionId: 'conn_1',
        brandUsername: 'unool',
        automation: mockAutomation,
        config: cfg,
        dm: { messageId: 'm_esc_off', senderId: 's_esc', text: 'Off topic' },
        conversationHistory: [],
        priorTurnCount: 1,
        alreadyEscalated: false,
        transport: { sendDirectMessage },
      });

      expect(res.outcome).toBe('skipped_by_policy');
      if (res.outcome === 'skipped_by_policy') {
        expect(res.handoffSent).toBe(false);
      }
      expect(sendDirectMessage).not.toHaveBeenCalled();
    }
  );

  it('uses custom comment reply templates verbatim on positive and link_request, sends attached DM, and keeps AI for questions', async () => {
    const cfg = normalizeMetaAutomationConfig(
      {
        custom_comment_replies_enabled: true,
        custom_comment_reply_templates: [
          'Custom template reply one!',
          'Custom template reply two!',
        ],
      },
      'instagram'
    );
    const postPublicReply = vi.fn().mockResolvedValue({ ok: true, replyId: 'rep_custom' });
    const sendCommentPrivateReply = vi.fn().mockResolvedValue({ ok: true, messageId: 'dm_custom' });
    mockLexicalTooSimilar.mockReturnValue(true); // Must be bypassed for custom templates

    // 1. link_request with attached resource — uses custom template verbatim AND still dispatches DM
    mockResolvePostAttachedResource.mockResolvedValueOnce({
      url: 'https://unool.unool.co/kit',
      slug: 'kit',
      title: 'Kit',
      funnel: null,
    });
    mockAutomation.classifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'link_request',
      confidence: 0.95,
      suggestedReply: 'AI generated reply that should be replaced',
      suggestedDM: null,
      shouldAutoReply: true,
      shouldSendDM: true,
      shouldFlagForReview: false,
      reasoning: 'Link ask',
      leadScore: 2,
    });

    const linkRes = await runUnifiedMetaCommentPipeline({
      platform: 'instagram',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      brandUsername: 'unool',
      automation: mockAutomation,
      config: cfg,
      comment: { commentId: 'c_tpl_link', mediaId: 'm_1', text: 'Send link pls', commenterId: 'u_tpl' },
      transport: { postPublicReply, sendCommentPrivateReply },
    });

    expect(linkRes.outcome).toBe('replied');
    expect(postPublicReply).toHaveBeenCalledTimes(1);
    const sentLinkPublicText = postPublicReply.mock.calls[0][0];
    expect(['Custom template reply one!', 'Custom template reply two!']).toContain(sentLinkPublicText);
    expect(sendCommentPrivateReply).toHaveBeenCalledTimes(1);
    expect(mockLexicalTooSimilar).not.toHaveBeenCalled();

    // 2. positive comment — uses custom template verbatim
    postPublicReply.mockClear();
    mockAutomation.classifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'positive',
      confidence: 0.95,
      suggestedReply: 'AI positive reply to override',
      suggestedDM: null,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Praise',
      leadScore: 1,
    });

    const posRes = await runUnifiedMetaCommentPipeline({
      platform: 'instagram',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      brandUsername: 'unool',
      automation: mockAutomation,
      config: cfg,
      comment: { commentId: 'c_tpl_pos', mediaId: 'm_1', text: 'Love this!', commenterId: 'u_tpl2' },
      transport: { postPublicReply },
    });

    expect(posRes.outcome).toBe('replied');
    expect(['Custom template reply one!', 'Custom template reply two!']).toContain(
      postPublicReply.mock.calls[0][0]
    );

    // 3. question comment — custom templates do NOT apply; normal entropy/AI path runs
    mockLexicalTooSimilar.mockReturnValue(false);
    postPublicReply.mockClear();
    mockAutomation.classifyAndGenerateReply.mockResolvedValueOnce({
      classification: 'question',
      confidence: 0.92,
      suggestedReply: 'AI factual answer to question',
      suggestedDM: null,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Question',
      leadScore: 1,
    });

    const qRes = await runUnifiedMetaCommentPipeline({
      platform: 'instagram',
      workspaceId: WS_ID,
      connectionId: 'conn_1',
      brandUsername: 'unool',
      automation: mockAutomation,
      config: cfg,
      comment: { commentId: 'c_tpl_q', mediaId: 'm_1', text: 'Does it work on iOS?', commenterId: 'u_tpl3' },
      transport: { postPublicReply },
    });

    expect(qRes.outcome).toBe('replied');
    expect(postPublicReply.mock.calls[0][0]).toContain('AI factual answer to question');
    expect(mockLexicalTooSimilar).toHaveBeenCalled();
  });
});
