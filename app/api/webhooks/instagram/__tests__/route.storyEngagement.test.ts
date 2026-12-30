import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockVerifyMetaSignature,
  mockGenerateObject,
  mockSendPrivateMessage,
  mockSendMessageReaction,
  mockClassifyAndReplyDM,
  supabaseUpserts,
  storyFixture,
} = vi.hoisted(() => ({
  mockVerifyMetaSignature: vi.fn(),
  mockGenerateObject: vi.fn(),
  mockSendPrivateMessage: vi.fn(),
  mockSendMessageReaction: vi.fn(),
  mockClassifyAndReplyDM: vi.fn(),
  supabaseUpserts: [] as Array<{ table: string; data: any }>,
  storyFixture: {
    positiveReactionEmoji: '❤️',
    enabled: true,
    autoReplyStoryMessages: true,
    title: 'New UI Reveal',
    headline: 'We just shipped Stories Studio!',
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: 'verify_tok',
    INSTAGRAM_WEBHOOK_SECRET: 'secret_tok',
    INSTAGRAM_CLIENT_SECRET: 'client_sec',
    META_WEBHOOK_SECRET: 'secret_tok',
    FACEBOOK_WEBHOOK_SECRET: 'secret_tok',
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'srv_key',
    NODE_ENV: 'test',
    GROQ_API_KEY: 'groq_key',
  },
}));

vi.mock('@/lib/webhooks/verify', () => ({
  verifyMetaSignature: (...args: unknown[]) => mockVerifyMetaSignature(...args),
}));

vi.mock('@/lib/middleware/plan-enforcement-middleware', () => ({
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

vi.mock('@/lib/feature-flags-server', () => ({
  isAutomationEnabledServer: async () => true,
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: async () => 'decrypted_ig_token',
}));

vi.mock('@/lib/services/QueueService', () => ({
  queueService: {
    isAvailable: () => false,
    enqueueInstagramOutboundTask: async () => null,
  },
}));

vi.mock('@/lib/services/automation/velocity', () => ({
  velocityThrottle: {
    canReply: async () => true,
    recordReply: async () => undefined,
  },
}));

vi.mock('@/lib/services/automation/lexical', () => ({
  lexicalEntropyGuard: {
    getRecentReplies: async () => [],
    isTooSimilar: () => false,
    recordReply: () => {},
  },
}));

vi.mock('@/lib/services/automation/jitter', () => ({
  humanizedSleep: async () => undefined,
}));

vi.mock('@/lib/services/automation/linkResolver', () => ({
  resolveCreatorDeliveryLink: async () => 'https://unool.co/link',
  resolvePostAttachedResource: async () => null,
  resolveWorkspaceSubdomainUrl: async () => undefined,
  isValidUnoolSubdomainUrl: () => false,
  hasCommenterReceivedPostResourceDm: async () => false,
  buildPostResourceDmMessage: ({ url }: { url: string }) => `Here is your resource: ${url}`,
}));

vi.mock('@/lib/ai/ContentGuard', () => ({
  ContentGuard: {
    validateComment: () => ({
      safe: true,
      violation: { level: 'none', code: '', message: '', internal: '' },
    }),
    sanitizeOutput: (text: string) => text,
  },
}));

vi.mock('@/lib/ai/engines/ContentHumanizer', () => ({
  ContentHumanizer: {
    humanize: (text: string) => ({ humanized: text }),
  },
}));

vi.mock('@/lib/ai/providers/GroqProvider', () => ({
  GroqProvider: class {
    async generateObject(...args: unknown[]) {
      return mockGenerateObject(...args);
    }
  },
}));

vi.mock('@/lib/services/automation/leadCapture', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/automation/leadCapture')>(
    '@/lib/services/automation/leadCapture'
  );
  return {
    ...actual,
    upsertWorkspaceContact: async () => null,
    getContactAutomationStatus: async () => ({
      optedOut: false,
      aiPaused: false,
      leadCaptureState: null,
    }),
  };
});

vi.mock('@/lib/services/automation/voiceContextLoader', () => ({
  loadAdaptiveAiContext: async () => ({
    voiceContextText: '',
    combinedPromptBlock: '',
    allowedFactsText: '',
    exemplarsUsed: 0,
  }),
  recordAiReplyFeedback: async () => undefined,
}));

vi.mock('@/lib/services/automation/campaignMatcher', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/automation/campaignMatcher')>(
    '@/lib/services/automation/campaignMatcher'
  );
  return {
    ...actual,
    loadActiveWorkspaceCampaigns: async () => [],
  };
});

vi.mock('@/lib/services/InstagramCommentAutomation', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/InstagramCommentAutomation')>(
    '@/lib/services/InstagramCommentAutomation'
  );
  return {
    ...actual,
    InstagramCommentAutomation: class {
      async classifyAndReplyDM(...args: unknown[]) {
        return mockClassifyAndReplyDM(...args);
      }
      async sendPrivateMessage(...args: unknown[]) {
        return mockSendPrivateMessage(...args);
      }
      async sendMessageReaction(...args: unknown[]) {
        return mockSendMessageReaction(...args);
      }
      async fetchMessagingUserProfile() {
        return null;
      }
      async sendSenderAction() {
        return true;
      }
      async resolveIgUsername() {
        return 'story_viewer';
      }
      async processDmFollowGate() {
        return { handled: false };
      }
    },
  };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        gte: () => chain,
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        single: () => chain.maybeSingle(),
        maybeSingle: async () => {
          if (table === 'platform_connections') {
            return {
              data: {
                id: 'conn_1',
                workspace_id: 'ws_1',
                platform: 'instagram',
                platform_user_id: 'ig_biz_999',
                username: 'unool_creator',
                access_token_encrypted: 'enc_tok',
                status: 'connected',
              },
              error: null,
            };
          }
          if (table === 'instagram_automation_config') {
            return {
              data: {
                workspace_id: 'ws_1',
                enabled: true,
                dm_auto_reply_enabled: true,
                dm_escalation_enabled: true,
                auto_reply_positive: true,
                auto_reply_questions: true,
                auto_reply_link_requests: true,
                auto_reply_purchase_intent: true,
                flag_negative: true,
                flag_spam: true,
              },
              error: null,
            };
          }
          if (table === 'story_publish_jobs') {
            return {
              data: {
                id: 'job_1',
                story_draft_id: 'draft_1',
                story_slide_id: 'slide_1',
                destination: 'instagram_story',
                platform_media_id: 'ig_story_777',
              },
              error: null,
            };
          }
          if (table === 'story_drafts') {
            return {
              data: {
                id: 'draft_1',
                workspace_id: 'ws_1',
                title: storyFixture.title,
                brand_style: {},
                engagement_config: {
                  enabled: storyFixture.enabled,
                  positiveReactionEmoji: storyFixture.positiveReactionEmoji,
                  customReactions: [],
                  flagNegativeReactions: true,
                  autoReplyStoryMessages: storyFixture.autoReplyStoryMessages,
                  flagNegativeMessages: true,
                },
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        insert: async (data: unknown) => {
          supabaseUpserts.push({ table, data });
          return { data: null, error: null };
        },
        upsert: async (data: unknown) => {
          supabaseUpserts.push({ table, data });
          return { data: null, error: null };
        },
        update: () => chain,
        then: (resolve: (val: unknown) => void) => {
          if (table === 'platform_connections') {
            resolve({
              data: [
                {
                  id: 'conn_1',
                  workspace_id: 'ws_1',
                  platform: 'instagram',
                  platform_user_id: 'ig_biz_999',
                  username: 'unool_creator',
                  access_token_encrypted: 'enc_tok',
                  status: 'connected',
                },
              ],
              error: null,
            });
          } else if (table === 'story_slides') {
            resolve({
              data: [
                {
                  id: 'slide_1',
                  order_index: 0,
                  source_media_type: 'image',
                  layers: [
                    {
                      id: 't1',
                      type: 'text',
                      role: 'headline',
                      text: storyFixture.headline,
                      zIndex: 1,
                      visible: true,
                    },
                  ],
                },
              ],
              error: null,
            });
          } else {
            resolve({ data: [], error: null });
          }
        },
      };
      return chain;
    },
  }),
}));

import { POST } from '@/app/api/webhooks/instagram/route';

function buildStoryWebhook(mid: string, text: string, storyId = 'ig_story_777'): NextRequest {
  return new NextRequest('https://app.unool.co/api/webhooks/instagram', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': 'sha256=valid',
    },
    body: JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'viewer_42' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              message: {
                mid,
                text,
                reply_to: {
                  story: {
                    id: storyId,
                    url: 'https://cdn.instagram.com/story.jpg',
                  },
                },
              },
            },
          ],
        },
      ],
    }),
  });
}

describe('Instagram Webhook Story Reactions & Context-Aware Replies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    supabaseUpserts.length = 0;
    storyFixture.positiveReactionEmoji = '❤️';
    storyFixture.enabled = true;
    storyFixture.autoReplyStoryMessages = true;
    storyFixture.title = 'New UI Reveal';
    storyFixture.headline = 'We just shipped Stories Studio!';
    mockVerifyMetaSignature.mockReturnValue(true);
    mockSendPrivateMessage.mockResolvedValue({ messageId: 'mid_out_1' });
    mockSendMessageReaction.mockResolvedValue({
      ok: true,
      mode: 'native_reaction',
      reactionSent: '❤️',
    });
  });

  it('auto-reacts with creator configured emoji on positive Story emoji reaction', async () => {
    storyFixture.positiveReactionEmoji = '🙌';
    mockSendMessageReaction.mockResolvedValue({
      ok: true,
      mode: 'emoji_dm_reply',
      reactionSent: '🙌',
      messageId: 'mid_react_1',
    });

    const res = await POST(buildStoryWebhook('mid_story_pos_1', '🔥'));
    expect(res.status).toBe(200);
    expect(mockSendMessageReaction).toHaveBeenCalledWith(
      'decrypted_ig_token',
      'ig_biz_999',
      'viewer_42',
      'mid_story_pos_1',
      '🙌',
      { allowDmFallback: true }
    );
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
    expect(supabaseUpserts.some((u) => u.table === 'instagram_flagged_dms')).toBe(false);
    const dmLog = supabaseUpserts.find((u) => u.table === 'instagram_dm_logs');
    expect(dmLog?.data?.auto_replied).toBe(true);
  });

  it('flags negative Story emoji reaction into Triage Queue without auto-reacting', async () => {
    const res = await POST(buildStoryWebhook('mid_story_neg_1', '😡'));
    expect(res.status).toBe(200);
    expect(mockSendMessageReaction).not.toHaveBeenCalled();
    expect(mockSendPrivateMessage).not.toHaveBeenCalled();

    const flagged = supabaseUpserts.find((u) => u.table === 'instagram_flagged_dms');
    expect(flagged).toBeDefined();
    expect(flagged?.data?.classification).toBe('negative');
    expect(flagged?.data?.status).toBe('pending');
    expect(flagged?.data?.reasoning).toContain('[Story Reaction]');
  });

  it('replies contextually to Story "Send message" ("Excellent") without calling generic DM funnel', async () => {
    mockGenerateObject.mockResolvedValue({
      ok: true,
      value: {
        sentiment: 'positive',
        intent: 'story_compliment',
        confidence: 0.95,
        suggestedReply: 'Thanks so much! Really excited to finally ship Stories Studio 🙌',
        shouldAutoReply: true,
        shouldFlagForTriage: false,
        leadScore: 1,
        reasoning: 'Viewer praised the Stories Studio reveal story.',
      },
    });

    const res = await POST(buildStoryWebhook('mid_story_msg_1', 'Excellent'));
    expect(res.status).toBe(200);
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
    expect(mockGenerateObject).toHaveBeenCalledTimes(1);
    const promptSent = mockGenerateObject.mock.calls[0][0] as string;
    expect(promptSent).toContain('We just shipped Stories Studio!');
    expect(mockSendPrivateMessage).toHaveBeenCalledWith(
      'decrypted_ig_token',
      'ig_biz_999',
      'viewer_42',
      'Thanks so much! Really excited to finally ship Stories Studio 🙌'
    );
  });

  it('drops negative Story text message into Triage Queue without auto-replying', async () => {
    const res = await POST(buildStoryWebhook('mid_story_msg_neg', 'This looks terrible and awful'));
    expect(res.status).toBe(200);
    expect(mockSendPrivateMessage).not.toHaveBeenCalled();
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();

    const flagged = supabaseUpserts.find((u) => u.table === 'instagram_flagged_dms');
    expect(flagged).toBeDefined();
    expect(flagged?.data?.classification).toBe('negative');
    expect(flagged?.data?.status).toBe('pending');
    expect(flagged?.data?.reasoning).toContain('New UI Reveal');
  });

  it('handles messaging.reaction Story quick-reaction event (positive 😍)', async () => {
    const req = new NextRequest('https://app.unool.co/api/webhooks/instagram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=valid',
      },
      body: JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: 'ig_biz_999',
            time: Date.now(),
            messaging: [
              {
                sender: { id: 'viewer_42' },
                recipient: { id: 'ig_biz_999' },
                timestamp: Date.now(),
                reaction: {
                  mid: 'ig_story_777',
                  action: 'react',
                  emoji: '😍',
                },
              },
            ],
          },
        ],
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockSendMessageReaction).toHaveBeenCalledWith(
      'decrypted_ig_token',
      'ig_biz_999',
      'viewer_42',
      'react_ig_story_777_viewer_42',
      '❤️',
      { allowDmFallback: true }
    );
  });

  it('flags negative messaging.reaction Story emoji (😡) to Triage Queue', async () => {
    const req = new NextRequest('https://app.unool.co/api/webhooks/instagram', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=valid',
      },
      body: JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: 'ig_biz_999',
            time: Date.now(),
            messaging: [
              {
                sender: { id: 'viewer_42' },
                recipient: { id: 'ig_biz_999' },
                timestamp: Date.now(),
                reaction: {
                  mid: 'ig_story_777',
                  action: 'react',
                  emoji: '😡',
                },
              },
            ],
          },
        ],
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockSendMessageReaction).not.toHaveBeenCalled();
    const flagged = supabaseUpserts.find((u) => u.table === 'instagram_flagged_dms');
    expect(flagged?.data?.classification).toBe('negative');
    expect(flagged?.data?.status).toBe('pending');
  });

  it('handles localized Story quick-reaction text ("Reacted 😍 to your story")', async () => {
    const res = await POST(buildStoryWebhook('mid_story_loc_1', 'Reacted 😍 to your story'));
    expect(res.status).toBe(200);
    expect(mockSendMessageReaction).toHaveBeenCalledWith(
      'decrypted_ig_token',
      'ig_biz_999',
      'viewer_42',
      'mid_story_loc_1',
      '❤️',
      { allowDmFallback: true }
    );
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });
});
