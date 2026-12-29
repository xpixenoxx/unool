import { z } from 'zod';

export type DiscordOperatingMode = 'auto' | 'suggestion' | 'monitoring';
export type DiscordCommunityCategory =
  | 'Gaming'
  | 'Developer'
  | 'Education'
  | 'Business'
  | 'Product'
  | 'General'
  | 'Other';
export type DiscordCommunicationStyle = 'casual' | 'balanced' | 'professional';
export type DiscordResponseLength = 'short' | 'medium' | 'detailed';
export type DiscordLowConfidenceBehavior =
  | 'clarify'
  | 'suggest_channel'
  | 'escalate'
  | 'silent';

export type DiscordMessageIntent =
  | 'question'
  | 'help_request'
  | 'assistant_query'
  | 'discussion'
  | 'greeting'
  | 'command'
  | 'spam'
  | 'inappropriate'
  | 'unrelated'
  | 'member_join';

export type DiscordViolationCategory =
  | 'spam'
  | 'repeated_messages'
  | 'harassment'
  | 'abusive_language'
  | 'hate_speech'
  | 'suspicious_link'
  | 'scam_attempt'
  | 'unwanted_self_promotion'
  | 'advertising_violation'
  | 'custom_rule_violation';

export type DiscordModerationSeverity = 'low' | 'medium' | 'high' | 'critical';

export type DiscordModerationSuggestedAction =
  | 'flag_for_review'
  | 'notify_moderators'
  | 'suggested_warning'
  | 'suggest_delete'
  | 'auto_deleted'
  | 'escalate';

export type DiscordResponseType =
  | 'auto_reply'
  | 'contextual_reply'
  | 'faq_answer'
  | 'assistant_answer'
  | 'onboarding_welcome'
  | 'clarification'
  | 'escalation';

export interface DiscordFeatureFlags {
  auto_reply_enabled: boolean;
  contextual_replies_enabled: boolean;
  faq_automation_enabled: boolean;
  moderation_enabled: boolean;
  conversation_summaries_enabled: boolean;
  unanswered_detection_enabled: boolean;
  community_assistant_enabled: boolean;
  onboarding_enabled: boolean;
  moderator_assistant_enabled: boolean;
}

export interface DiscordAIConfig extends DiscordFeatureFlags {
  id?: string;
  workspace_id: string;
  guild_id: string;
  guild_name?: string | null;
  enabled: boolean;
  operating_mode: DiscordOperatingMode;
  confidence_threshold: number;
  community_name: string;
  community_purpose: string;
  community_category: DiscordCommunityCategory;
  community_description: string;
  tone: string;
  communication_style: DiscordCommunicationStyle;
  response_language: string;
  response_length: DiscordResponseLength;
  use_emojis: boolean;
  allowed_content: string;
  restricted_content: string;
  promotion_policy: string;
  spam_policy: string;
  moderation_instructions: string;
  low_confidence_behavior: DiscordLowConfidenceBehavior;
  support_channel_id: string | null;
  auto_delete_high_severity: boolean;
  human_takeover_minutes: number;
  unanswered_wait_minutes: number;
  context_window_messages: number;
  max_replies_per_hour_server: number;
  max_replies_per_hour_channel: number;
  welcome_channel_id: string | null;
  welcome_message_template: string;
  recommended_channels: Array<{ channelId: string; label: string; purpose: string }>;
  onboarding_links: Array<{ label: string; url: string }>;
  ai_model: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface DiscordChannelAIConfig {
  id?: string;
  workspace_id: string;
  guild_id: string;
  channel_id: string;
  channel_name?: string | null;
  connection_id?: string | null;
  ai_enabled: boolean;
  context_authorized: boolean;
  operating_mode: DiscordOperatingMode | null;
  enabled_features: Partial<Record<keyof DiscordFeatureFlags, boolean>>;
  channel_instructions: string;
  authorized_context_sources: string[];
  last_processed_message_id: string | null;
  last_synced_at: string | null;
  human_takeover_until: string | null;
  human_takeover_by: string | null;
}

export interface NormalizedDiscordEventMessage {
  id: string;
  channelId: string;
  guildId: string | null;
  content: string;
  timestamp: string;
  type: number;
  authorId: string;
  authorUsername: string;
  authorDisplayName: string;
  isBot: boolean;
  hasAttachments: boolean;
  hasEmbeds: boolean;
  jumpUrl: string | null;
  referencedMessageId?: string | null;
  referencedMessageAuthor?: string | null;
  referencedMessageContent?: string | null;
}

export interface ContextCitation {
  sourceType: 'faq' | 'knowledge' | 'pin' | 'message';
  id: string;
  title: string;
  snippet: string;
  url?: string | null;
  score: number;
}

export interface RetrievedCommunityContext {
  citations: ContextCitation[];
  recentConversation: Array<{
    id: string;
    authorId: string;
    authorName: string;
    isBot: boolean;
    content: string;
    timestamp: string;
    jumpUrl: string | null;
  }>;
  topFaqScore: number;
  topKnowledgeScore: number;
  maxRetrievalScore: number;
  formattedContext: string;
}

export const DiscordAIConfigUpdateSchema = z.object({
  guildName: z.string().max(120).optional().nullable(),
  enabled: z.boolean().optional(),
  operating_mode: z.enum(['auto', 'suggestion', 'monitoring']).optional(),
  confidence_threshold: z.number().min(0).max(1).optional(),
  community_name: z.string().max(120).optional(),
  community_purpose: z.string().max(4000).optional(),
  community_category: z
    .enum(['Gaming', 'Developer', 'Education', 'Business', 'Product', 'General', 'Other'])
    .optional(),
  community_description: z.string().max(4000).optional(),
  tone: z.string().max(200).optional(),
  communication_style: z.enum(['casual', 'balanced', 'professional']).optional(),
  response_language: z.string().max(60).optional(),
  response_length: z.enum(['short', 'medium', 'detailed']).optional(),
  use_emojis: z.boolean().optional(),
  allowed_content: z.string().max(6000).optional(),
  restricted_content: z.string().max(6000).optional(),
  promotion_policy: z.string().max(3000).optional(),
  spam_policy: z.string().max(3000).optional(),
  moderation_instructions: z.string().max(6000).optional(),
  auto_reply_enabled: z.boolean().optional(),
  contextual_replies_enabled: z.boolean().optional(),
  faq_automation_enabled: z.boolean().optional(),
  moderation_enabled: z.boolean().optional(),
  conversation_summaries_enabled: z.boolean().optional(),
  unanswered_detection_enabled: z.boolean().optional(),
  community_assistant_enabled: z.boolean().optional(),
  onboarding_enabled: z.boolean().optional(),
  moderator_assistant_enabled: z.boolean().optional(),
  low_confidence_behavior: z.enum(['clarify', 'suggest_channel', 'escalate', 'silent']).optional(),
  support_channel_id: z.string().max(32).nullable().optional(),
  auto_delete_high_severity: z.boolean().optional(),
  human_takeover_minutes: z.number().int().min(0).max(1440).optional(),
  unanswered_wait_minutes: z.number().int().min(5).max(1440).optional(),
  context_window_messages: z.number().int().min(3).max(40).optional(),
  max_replies_per_hour_server: z.number().int().min(1).max(200).optional(),
  max_replies_per_hour_channel: z.number().int().min(1).max(100).optional(),
  welcome_channel_id: z.string().max(32).nullable().optional(),
  welcome_message_template: z.string().max(2000).optional(),
  recommended_channels: z
    .array(
      z.object({
        channelId: z.string().max(32),
        label: z.string().max(80),
        purpose: z.string().max(200),
      })
    )
    .max(12)
    .optional(),
  onboarding_links: z
    .array(
      z.object({
        label: z.string().max(80),
        url: z.string().url().max(500),
      })
    )
    .max(10)
    .optional(),
  ai_model: z.string().max(100).nullable().optional(),
});

export const DiscordChannelConfigUpdateSchema = z.object({
  channel_id: z.string().regex(/^\d{15,22}$/),
  channel_name: z.string().max(100).optional().nullable(),
  connection_id: z.string().uuid().optional().nullable(),
  ai_enabled: z.boolean().optional(),
  context_authorized: z.boolean().optional(),
  operating_mode: z.enum(['auto', 'suggestion', 'monitoring']).nullable().optional(),
  enabled_features: z.record(z.boolean()).optional(),
  channel_instructions: z.string().max(1500).optional(),
  authorized_context_sources: z
    .array(z.enum(['messages', 'pins', 'faqs', 'knowledge']))
    .max(4)
    .optional(),
});

export const MessageClassificationSchema = z.object({
  intent: z.enum([
    'question',
    'help_request',
    'assistant_query',
    'discussion',
    'greeting',
    'command',
    'spam',
    'inappropriate',
    'unrelated',
  ]),
  isQuestion: z.boolean(),
  isAutomationEligible: z.boolean(),
  isModerationRelevant: z.boolean(),
  isSpamSuspected: z.boolean(),
  requiresContextRetrieval: z.boolean(),
  requiresHumanReview: z.boolean(),
  topic: z.string().max(120).optional().default(''),
  classificationConfidence: z.number().min(0).max(1).optional().default(0.5),
});

export type MessageClassification = z.infer<typeof MessageClassificationSchema>;

export const ModerationAnalysisSchema = z.object({
  isViolation: z.boolean(),
  category: z
    .enum([
      'spam',
      'repeated_messages',
      'harassment',
      'abusive_language',
      'hate_speech',
      'suspicious_link',
      'scam_attempt',
      'unwanted_self_promotion',
      'advertising_violation',
      'custom_rule_violation',
    ])
    .optional()
    .nullable(),
  severity: z.enum(['low', 'medium', 'high', 'critical']).default('low'),
  matchedRule: z.string().max(300).optional().default(''),
  explanation: z.string().max(600).default(''),
  evidence: z.array(z.string().max(240)).max(5).default([]),
  suggestedAction: z
    .enum(['flag_for_review', 'notify_moderators', 'suggested_warning', 'suggest_delete', 'escalate'])
    .default('flag_for_review'),
  suggestedWarning: z.string().max(400).optional().default(''),
});

export type ModerationAnalysis = z.infer<typeof ModerationAnalysisSchema>;

export const GeneratedResponseSchema = z.object({
  canAnswer: z.boolean(),
  alreadyAnsweredByHuman: z.boolean().default(false),
  reply: z.string().max(2000).default(''),
  groundingScore: z.number().min(0).max(1).default(0),
  responseType: z
    .enum(['auto_reply', 'contextual_reply', 'faq_answer', 'assistant_answer', 'clarification', 'escalation'])
    .default('auto_reply'),
  reason: z.string().max(300).default(''),
  usedCitationIds: z.array(z.string()).max(8).default([]),
});

export type GeneratedResponse = z.infer<typeof GeneratedResponseSchema>;

export function resolveEffectiveMode(
  serverConfig: DiscordAIConfig,
  channelConfig?: DiscordChannelAIConfig | null
): DiscordOperatingMode {
  return channelConfig?.operating_mode || serverConfig.operating_mode || 'suggestion';
}

export function isFeatureEnabledForChannel(
  feature: keyof DiscordFeatureFlags,
  serverConfig: DiscordAIConfig,
  channelConfig?: DiscordChannelAIConfig | null
): boolean {
  if (!serverConfig.enabled) return false;
  if (channelConfig && channelConfig.enabled_features && feature in channelConfig.enabled_features) {
    const override = channelConfig.enabled_features[feature];
    if (typeof override === 'boolean') return override;
  }
  return Boolean(serverConfig[feature]);
}
