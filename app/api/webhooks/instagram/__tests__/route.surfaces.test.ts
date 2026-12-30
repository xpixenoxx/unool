/**
 * route.surfaces.test.ts
 *
 * Verifies the new official Meta webhook surfaces & safeguards in /api/webhooks/instagram:
 * - is_echo (creator replies from Instagram phone app) -> pauses AI for humanTakeoverHours & records adaptive voice feedback
 * - Explicit "STOP" opt-out -> marks contact opted_out & suppresses AI reply
 * - DM image/screenshot attachment -> escalates to Human Triage instead of hallucinating
 * - Voice note attachment (when voiceNoteTranscriptionEnabled is true) -> transcribes via Whisper & replies
 * - Default-OFF workspaces preserve 100% existing behavior
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { recordAutomatedOutboundMid } from '@/lib/services/automation/echoTracker';

const {
  mockVerifyMetaSignature,
  mockUpsertWorkspaceContact,
  mockGetContactAutomationStatus,
  mockRecordAiReplyFeedback,
  mockTranscribeVoiceNote,
  mockClassifyAndReplyDM,
  mockSendPrivateMessage,
  mockExecuteMatchedCampaign,
  mockLoadedCampaigns,
  supabaseInserts,
  supabaseUpdates,
  cfgState,
} = vi.hoisted(() => ({
  mockVerifyMetaSignature: vi.fn(),
  mockUpsertWorkspaceContact: vi.fn(),
  mockGetContactAutomationStatus: vi.fn(),
  mockRecordAiReplyFeedback: vi.fn(),
  mockTranscribeVoiceNote: vi.fn(),
  mockClassifyAndReplyDM: vi.fn(),
  mockSendPrivateMessage: vi.fn(),
  mockExecuteMatchedCampaign: vi.fn(),
  mockLoadedCampaigns: { current: [] as unknown[] },
  supabaseInserts: [] as Array<{ table: string; data: unknown }>,
  supabaseUpdates: [] as Array<{ table: string; data: unknown }>,
  cfgState: {
    dmAutoReplyEnabled: true,
    voiceNoteTranscriptionEnabled: false,
    adaptiveVoiceEnabled: true,
    humanTakeoverHours: 24,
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
    enqueueInstagramOutboundTask: async () => ({ queued: false }),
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
  getHumanizedDelaySeconds: (min = 25, max = 120) => Math.max(min, Math.min(max, Math.round((min + max) / 2))),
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

vi.mock('@/lib/services/automation/leadCapture', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/automation/leadCapture')>(
    '@/lib/services/automation/leadCapture'
  );
  return {
    ...actual,
    upsertWorkspaceContact: (...args: unknown[]) => mockUpsertWorkspaceContact(...args),
    getContactAutomationStatus: (...args: unknown[]) => mockGetContactAutomationStatus(...args),
  };
});

vi.mock('@/lib/services/automation/voiceContextLoader', () => ({
  loadAdaptiveAiContext: async () => ({
    voiceContextText: '',
    combinedPromptBlock: '',
    allowedFactsText: '',
    exemplarsUsed: 0,
  }),
  recordAiReplyFeedback: (...args: unknown[]) => mockRecordAiReplyFeedback(...args),
}));

vi.mock('@/lib/services/automation/voiceTranscriber', () => ({
  transcribeInstagramVoiceNote: (...args: unknown[]) => mockTranscribeVoiceNote(...args),
}));

vi.mock('@/lib/services/automation/campaignMatcher', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/automation/campaignMatcher')>(
    '@/lib/services/automation/campaignMatcher'
  );
  return {
    ...actual,
    loadActiveWorkspaceCampaigns: async () => mockLoadedCampaigns.current,
  };
});

vi.mock('@/lib/services/automation/campaignExecutor', () => ({
  executeMatchedCampaign: (...args: unknown[]) => mockExecuteMatchedCampaign(...args),
  scheduleCampaignNudge: vi.fn().mockResolvedValue(null),
}));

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
      async fetchMessagingUserProfile() {
        return null;
      }
      async sendSenderAction() {
        return true;
      }
      async resolveIgUsername() {
        return 'tester_user';
      }
      async processDmFollowGate() {
        return { action: 'not_required' };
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
                username: 'creator_brand',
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
                dm_auto_reply_enabled: cfgState.dmAutoReplyEnabled,
                dm_escalation_enabled: true,
                auto_reply_positive: true,
                auto_reply_questions: true,
                auto_reply_link_requests: true,
                auto_reply_purchase_intent: true,
                flag_negative: true,
                flag_spam: true,
                voice_note_transcription_enabled: cfgState.voiceNoteTranscriptionEnabled,
                adaptive_voice_enabled: cfgState.adaptiveVoiceEnabled,
                human_takeover_hours: cfgState.humanTakeoverHours,
              },
              error: null,
            };
          }
          if (table === 'instagram_campaigns') {
            return {
              data: {
                id: 'camp_pb_1',
                workspace_id: 'ws_1',
                name: 'Playbook #1',
                trigger_surface: 'comment',
                trigger_mode: 'fuzzy',
                keywords: ['GUIDE'],
                dm_message: 'Here is your guide!',
                dm_opening_enabled: true,
                require_follow: true,
                capture_email: true,
                is_active: true,
                total_sends: 1,
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        insert: async (data: unknown) => {
          supabaseInserts.push({ table, data });
          return { data: null, error: null };
        },
        upsert: async (data: unknown) => {
          supabaseInserts.push({ table, data });
          return { data: null, error: null };
        },
        update: (data: unknown) => {
          supabaseUpdates.push({ table, data });
          return chain;
        },
        then: (resolve: (val: unknown) => void) => {
          if (table === 'platform_connections') {
            resolve({
              data: [
                {
                  id: 'conn_1',
                  workspace_id: 'ws_1',
                  platform: 'instagram',
                  platform_user_id: 'ig_biz_999',
                  username: 'creator_brand',
                  access_token_encrypted: 'enc_tok',
                  status: 'connected',
                },
              ],
              error: null,
            });
          } else if (table === 'instagram_automation_config') {
            resolve({
              data: [
                {
                  workspace_id: 'ws_1',
                  enabled: true,
                  dm_auto_reply_enabled: cfgState.dmAutoReplyEnabled,
                  dm_escalation_enabled: true,
                  auto_reply_positive: true,
                  auto_reply_questions: true,
                  auto_reply_link_requests: true,
                  auto_reply_purchase_intent: true,
                  flag_negative: true,
                  flag_spam: true,
                  voice_note_transcription_enabled: cfgState.voiceNoteTranscriptionEnabled,
                  adaptive_voice_enabled: cfgState.adaptiveVoiceEnabled,
                  human_takeover_hours: cfgState.humanTakeoverHours,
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

function buildWebhookRequest(payload: unknown): NextRequest {
  return new NextRequest('https://app.unool.co/api/webhooks/instagram', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': 'sha256=valid',
    },
    body: JSON.stringify(payload),
  });
}

describe('Instagram Webhook New Surfaces & Safeguards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    supabaseInserts.length = 0;
    supabaseUpdates.length = 0;
    mockLoadedCampaigns.current = [];
    cfgState.dmAutoReplyEnabled = true;
    cfgState.voiceNoteTranscriptionEnabled = false;
    cfgState.adaptiveVoiceEnabled = true;
    cfgState.humanTakeoverHours = 24;
    mockExecuteMatchedCampaign.mockResolvedValue({
      executed: true,
      publicReplySent: false,
      dmSent: true,
      enrollmentId: 'enroll_pb_99',
    });
    mockVerifyMetaSignature.mockReturnValue(true);
    mockUpsertWorkspaceContact.mockResolvedValue(null);
    mockGetContactAutomationStatus.mockResolvedValue({
      optedOut: false,
      aiPaused: false,
      leadCaptureState: null,
    });
    mockRecordAiReplyFeedback.mockResolvedValue(undefined);
    mockSendPrivateMessage.mockResolvedValue({ messageId: 'mid_sent_1' });
    mockClassifyAndReplyDM.mockResolvedValue({
      classification: 'question',
      confidence: 0.92,
      suggestedReply: 'Hey! Yes, the workshop starts next Tuesday at 5pm IST.',
      leadScore: 2,
      shouldAutoReply: true,
      shouldEscalate: false,
      reasoning: 'Answered from knowledge base',
    });
  });

  it('pauses AI for configured humanTakeoverHours and learns creator voice on manual phone reply (is_echo)', async () => {
    cfgState.humanTakeoverHours = 12;
    const beforeMs = Date.now();
    const req = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'ig_biz_999' },
              recipient: { id: 'fan_123' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_echo_1',
                text: 'Haha yes bro, just sent the Notion link to your email!',
                is_echo: true,
              },
            },
          ],
        },
      ],
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockUpsertWorkspaceContact).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws_1',
        platform: 'instagram',
        platformUserId: 'fan_123',
        aiPausedUntil: expect.any(String),
      })
    );
    const pauseIso = mockUpsertWorkspaceContact.mock.calls[0]?.[0]?.aiPausedUntil as string;
    const pauseDiffHours = (Date.parse(pauseIso) - beforeMs) / (60 * 60 * 1000);
    expect(pauseDiffHours).toBeGreaterThan(11.9);
    expect(pauseDiffHours).toBeLessThan(12.2);
    expect(mockRecordAiReplyFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws_1',
        action: 'phone_echo',
        creatorFinalReply: 'Haha yes bro, just sent the Notion link to your email!',
      })
    );
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });

  it('does NOT pause AI on automated outbound DM echoes and allows normal follow-up DMs ("hey hi")', async () => {
    await recordAutomatedOutboundMid('mid_bot_recorded_1');

    // 1. Echo with Meta app_id (Graph API automated send)
    const apiEchoReq = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'ig_biz_999' },
              recipient: { id: 'fan_swiha' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_bot_app_echo',
                app_id: '1669649600933861',
                text: 'Hey! Tap below and I will send it right over 👇',
                is_echo: true,
              },
            },
          ],
        },
      ],
    });
    expect((await POST(apiEchoReq)).status).toBe(200);

    // 2. Echo matching recorded outbound mid (even without app_id)
    const recordedMidEchoReq = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'ig_biz_999' },
              recipient: { id: 'fan_swiha' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_bot_recorded_1',
                text: 'Here is your custom AI reply.',
                is_echo: true,
              },
            },
          ],
        },
      ],
    });
    expect((await POST(recordedMidEchoReq)).status).toBe(200);

    // 3. Echo matching Follow-Gate unlock signature (even if cold isolate / missing app_id)
    const templateEchoReq = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'ig_biz_999' },
              recipient: { id: 'fan_swiha' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_bot_follow_unlock',
                text: "Thanks for following @avadika_senakkay! 🎉 You're all set! Here is your exclusive access: https://example.unool.co/kit ✨ Let me know if you need anything else!",
                is_echo: true,
              },
            },
          ],
        },
      ],
    });
    expect((await POST(templateEchoReq)).status).toBe(200);

    expect(mockUpsertWorkspaceContact).not.toHaveBeenCalled();
    expect(mockRecordAiReplyFeedback).not.toHaveBeenCalled();

    // 4. Subsequent normal DM ("hey hi") from end user receives normal AI DM reply
    const normalDmReq = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'fan_swiha', username: 'swiha_sri' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_fan_hi_1',
                text: 'hey hi',
              },
            },
          ],
        },
      ],
    });

    const normalRes = await POST(normalDmReq);
    expect(normalRes.status).toBe(200);
    expect(mockClassifyAndReplyDM).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'mid_fan_hi_1',
        senderId: 'fan_swiha',
        text: 'hey hi',
      }),
      expect.any(Object),
      expect.any(Array),
      expect.any(Number),
      expect.any(String),
      true
    );
    expect(mockSendPrivateMessage).toHaveBeenCalledWith(
      expect.any(String),
      'ig_biz_999',
      'fan_swiha',
      expect.any(String)
    );
  });

  it('immediately honors STOP opt-out and suppresses automated DM reply', async () => {
    const req = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'fan_stop_1' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_stop_1',
                text: 'STOP',
              },
            },
          ],
        },
      ],
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockUpsertWorkspaceContact).toHaveBeenCalledWith(
      expect.objectContaining({
        platformUserId: 'fan_stop_1',
        optedOut: true,
      })
    );
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
    expect(mockSendPrivateMessage).not.toHaveBeenCalled();
  });

  it('escalates image/screenshot DM attachments directly to Human Triage without AI guessing', async () => {
    const req = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'fan_img_1' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_img_1',
                attachments: [{ type: 'image', payload: { url: 'https://cdn.instagram.com/receipt.jpg' } }],
              },
            },
          ],
        },
      ],
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(supabaseInserts.some((i) => i.table === 'instagram_flagged_dms')).toBe(true);
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });

  it('transcribes DM voice notes via Whisper when voiceNoteTranscriptionEnabled is enabled', async () => {
    cfgState.voiceNoteTranscriptionEnabled = true;
    mockTranscribeVoiceNote.mockResolvedValue({
      ok: true,
      transcript: 'Hey when does your workshop start next week?',
    });

    const req = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'fan_audio_1' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_audio_1',
                attachments: [{ type: 'audio', payload: { url: 'https://cdn.instagram.com/voice.mp4' } }],
              },
            },
          ],
        },
      ],
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockTranscribeVoiceNote).toHaveBeenCalledWith(
      'https://cdn.instagram.com/voice.mp4',
      'groq_key',
      { metaAccessToken: 'decrypted_ig_token', languageHint: 'auto' }
    );
    expect(mockClassifyAndReplyDM).toHaveBeenCalled();
    expect(mockSendPrivateMessage).toHaveBeenCalled();
  });

  it('updates campaign_enrollments.lead_captured=true when an active email capture DM is answered', async () => {
    mockGetContactAutomationStatus.mockResolvedValueOnce({
      contact: {
        id: 'contact_lead_1',
        workspace_id: 'ws_1',
        platform: 'instagram',
        platform_user_id: 'fan_lead_1',
        username: 'lead_fan',
        is_following_business: true,
        is_vip: false,
        total_dms: 1,
        total_clicks: 2,
        total_comments: 1,
        lead_capture_state: {
          campaignId: 'camp_pb_1',
          enrollmentId: 'enroll_lead_1',
          awaiting: 'email',
          deliveryMessage: 'Here is your guide!',
          ctaUrl: 'https://unool.co/go/xyz',
          sendEmailDelivery: false,
          attempts: 0,
          startedAt: new Date().toISOString(),
        },
      },
      optedOut: false,
      aiPaused: false,
      aiPausedUntil: null,
    });

    const req = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'fan_lead_1', username: 'lead_fan' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_lead_email_1',
                text: 'sure it is raj@unool.co',
              },
            },
          ],
        },
      ],
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockSendPrivateMessage).toHaveBeenCalled();
    expect(mockUpsertWorkspaceContact).toHaveBeenCalledWith(
      expect.objectContaining({
        platformUserId: 'fan_lead_1',
        email: 'raj@unool.co',
        intentScore: expect.any(Number),
      })
    );
    const emailUpsert = mockUpsertWorkspaceContact.mock.calls.find(
      (c) => c[0]?.email === 'raj@unool.co'
    );
    expect(emailUpsert?.[0]?.intentScore).toBeGreaterThanOrEqual(80);
    expect(supabaseUpdates).toContainEqual({
      table: 'campaign_enrollments',
      data: expect.objectContaining({
        lead_captured: true,
        stage: 'delivered',
      }),
    });
  });

  it('executes OPEN_CAMPAIGN postbacks with existingEnrollmentId even when AI dmAutoReplyEnabled is false', async () => {
    cfgState.dmAutoReplyEnabled = false;

    const req = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'fan_pb_1', username: 'pb_fan' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              postback: {
                mid: 'mid_pb_1',
                title: 'Send it to me',
                payload: 'OPEN_CAMPAIGN:camp_pb_1:enroll_pb_99',
              },
            },
          ],
        },
      ],
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockExecuteMatchedCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        existingEnrollmentId: 'enroll_pb_99',
        surface: 'dm_keyword',
        platformUserId: 'fan_pb_1',
      })
    );
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });

  it('classifies shared post DM attachment as post_share with [Shared Post] and triggers matching campaign', async () => {
    mockLoadedCampaigns.current = [
      {
        id: 'camp_post_share_1',
        workspace_id: 'ws_1',
        name: 'Shared Post Funnel',
        trigger_surface: 'post_share',
        trigger_surfaces: ['comment', 'post_share'],
        trigger_mode: 'fuzzy',
        keywords: ['LINK'],
        exclude_keywords: [],
        ignore_sub_comments: false,
        ignore_tag_only_comments: false,
        dedup_user_post_hours: 24,
        total_sends: 0,
        public_replies: [],
        dm_opening_enabled: false,
        dm_message: 'Here is the link for that post!',
        dm_extra_bubbles: [],
        require_follow: false,
        max_follow_reminders: 1,
        capture_email: false,
        capture_phone: false,
        skip_if_already_captured: true,
        send_email_delivery: false,
        ab_split_pct: 50,
        nudge_enabled: false,
        nudge_delay_minutes: 180,
        priority: 100,
        is_active: true,
      },
    ];

    const req = buildWebhookRequest({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_999',
          time: Date.now(),
          messaging: [
            {
              sender: { id: 'fan_post_share_1', username: 'post_sharer' },
              recipient: { id: 'ig_biz_999' },
              timestamp: Date.now(),
              message: {
                mid: 'mid_post_share_1',
                attachments: [
                  {
                    type: 'share',
                    payload: { url: 'https://www.instagram.com/p/ABC123/' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockExecuteMatchedCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'post_share',
        inboundText: '[Shared Post]',
        platformUserId: 'fan_post_share_1',
      })
    );
    expect(mockClassifyAndReplyDM).not.toHaveBeenCalled();
  });
});
