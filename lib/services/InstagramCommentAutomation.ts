import { z } from 'zod';
import { logger } from '@/lib/logger';
import { GroqProvider } from '@/lib/ai/providers/GroqProvider';
import { fetchWithRetry } from '@/lib/utils/retry';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import { config } from '@/lib/config/schema';
import { resolveCommentReviewFlag } from '@/lib/services/automation/reviewPolicy';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';
import {
  detectReplyNaturalnessIssues,
  evaluateAiReplyQuality,
} from '@/lib/services/automation/aiReplyQuality';
import {
  buildMultilingualPromptBlock,
  buildNaturalCommentSystemPrompt,
  deriveConversationLanguageContext,
  normalizeMultilingualPreferences,
  type MultilingualResponseStyle,
  type MultilingualWritingScript,
  type SupportedResponseLanguage,
} from '@/lib/services/automation/multilingualEngine';
import {
  COLLAB_PROMO_REASON,
  COMMENT_ACTIONS,
  COMMENT_INTENTS,
  COMMENT_RESPONSE_STRATEGIES,
  COMMENT_SENTIMENTS,
  StructuredCommentDecisionSchema,
  buildCommentAutomationTelemetry,
  classifyCommentRootCause,
  detectSocialSpamSignal,
  ensureUnoolCoAttributionReply,
  hasFabricatedConversationReference,
  hasGenuineComplaintOrNegativeCue,
  hasSubstantiveConversationContext,
  isBareUnspecifiedLinkRequest,
  isCollabOrPromotionInquiry,
  isExplicitDmLinkOrPurchaseAsk,
  isOffContextDefinitionQuestion,
  isPersonalCreatorQuestion,
  isSensitiveOrDisputeMessage,
  isSkippableLowValueComment,
  isToolAttributionQuestion,
  isUnspecifiedDeicticProductRequest,
  mapLanguageNameToCode,
  resolveCommentDecision,
  runDeSlopHumanizationLayer,
  type CommentDecisionAction,
  type CommentIntent,
  type CommentResponseStrategy,
  type CommentRootCauseCategory,
  type CommentSentiment,
  type StructuredCommentDecision,
} from '@/lib/services/automation/commentIntentEngine';
import { recordAutomatedOutboundMid } from '@/lib/services/automation/echoTracker';
import { lexicalEntropyGuard } from '@/lib/services/automation/lexical';
import { classifyStoryEmojiReaction } from '@/lib/stories/storyEngagement';
import { isValidUnoolSubdomainUrl } from '@/lib/services/automation/linkResolver';
import {
  PROMOTIONAL_INTENT_CATEGORIES,
  composeEligiblePromotionalReply,
  detectPromotionalIntentSignals,
  evaluatePromotionalLinkEligibility,
  type PromotionalLinkResult,
} from '@/lib/services/automation/promotionalLinkEngine';
import {
  PUBLIC_REPLY_URL_REGEX,
  ensureFollowerLinkPublicReply,
  isExplicitCommentLinkOrResourceRequest,
} from '@/lib/services/automation/followGatePolicy';

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * The media comments edge always lives on graph.instagram.com regardless of auth method.
 * This is used as the fallback when the comment-level reply endpoint fails.
 */
const INSTAGRAM_MEDIA_HOST = 'https://graph.instagram.com';

// ─── Types ───────────────────────────────────────────────────────────────────

export type CommentClassification =
  | 'positive'
  | 'question'
  | 'link_request'
  | 'purchase_intent'
  | 'negative'
  | 'spam'
  | 'harmful'
  | 'unrelated';

export type DmClassification =
  | 'greeting'
  | 'question'
  | 'link_request'
  | 'purchase_intent'
  | 'support'
  | 'negative'
  | 'spam'
  | 'harmful'
  | 'unrelated';

export interface ConversationMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface ClassifiedComment {
  classification: CommentClassification;
  confidence: number;
  suggestedReply: string;
  suggestedDM: string | null;
  threadHook: string | null;
  leadScore: number;
  shouldAutoReply: boolean;
  shouldSendDM: boolean;
  shouldFlagForReview: boolean;
  reasoning: string;
  qualityScore?: number;
  qualityIssues?: string[];
  stoppedByQualityGate?: boolean;
  stopReason?: string | null;
  detectedLanguage?: string;
  detectedScript?: string;
  isCodeMixed?: boolean;
  intent?: CommentIntent;
  secondaryIntent?: CommentIntent | null;
  interpretation?: string | null;
  emotion?: string | null;
  humorDetected?: boolean;
  humorType?: string | null;
  sarcasmMeaning?: string | null;
  customerExpectation?: string | null;
  recommendedTone?: string | null;
  sentiment?: CommentSentiment;
  isSarcastic?: boolean;
  sarcasmConfidence?: number;
  infoFoundInContext?: boolean | null;
  responseStrategy?: CommentResponseStrategy;
  action?: CommentDecisionAction;
  requiresHumanReview?: boolean;
  reviewReason?: string | null;
  translatedInterpretation?: string | null;
  deSlopApplied?: boolean;
  deSlopReasons?: string[];
  regenerationCount?: number;
  apiLatencyMs?: number;
  rootCauseCategory?: CommentRootCauseCategory;
  structuredOutput?: StructuredCommentDecision;
  promotionalLink?: PromotionalLinkResult;
}

export interface ClassifiedDM {
  classification: DmClassification;
  confidence: number;
  suggestedReply: string;
  leadScore: number;
  shouldAutoReply: boolean;
  shouldEscalate: boolean;
  reasoning: string;
  qualityScore?: number;
  qualityIssues?: string[];
  stoppedByQualityGate?: boolean;
  stopReason?: string | null;
  detectedLanguage?: string;
  detectedScript?: string;
  isCodeMixed?: boolean;
  intent?: CommentIntent;
  secondaryIntent?: CommentIntent | null;
  interpretation?: string | null;
  sentiment?: CommentSentiment;
  isSarcastic?: boolean;
  sarcasmConfidence?: number;
  infoFoundInContext?: boolean | null;
  responseStrategy?: CommentResponseStrategy;
  action?: CommentDecisionAction;
  requiresHumanReview?: boolean;
  reviewReason?: string | null;
  translatedInterpretation?: string | null;
  deSlopApplied?: boolean;
  deSlopReasons?: string[];
  structuredOutput?: StructuredCommentDecision;
}

export interface CommentEvent {
  commentId: string;
  mediaId: string;
  text: string;
  username: string;
  timestamp: string;
  parentId?: string; // set if this is a reply to another comment
}

export interface DmEvent {
  messageId: string;
  senderId: string;
  senderUsername?: string;
  text: string;
  timestamp: string;
  threadId?: string;
  storyId?: string;
  storyUrl?: string;
}

export interface AutomationConfig {
  platform?: 'instagram' | 'threads' | 'facebook' | 'linkedin';
  eventType?: 'comment' | 'reply' | 'mention';
  enabled: boolean;
  autoReplyPositive: boolean;
  autoReplyQuestions: boolean;
  autoReplyLinkRequests: boolean;
  autoReplyPurchaseIntent?: boolean;
  linkUrl?: string;
  customInstructions?: string;
  brandPersona?: string;
  flagNegative: boolean;
  flagSpam: boolean;
  autoHideSpam?: boolean;
  maxRepliesPerHour?: number;
  jitterMinSeconds?: number;
  jitterMaxSeconds?: number;
  threadChainingEnabled?: boolean;
  dmTemplate?: string;
  // Inbound DM automation
  dmAutoReplyEnabled?: boolean;
  dmWelcomeMessage?: string;
  dmKnowledgeBase?: string;
  dmEscalationEnabled?: boolean;
  dmMaxRepliesPerHour?: number;
  // Follow-to-unlock gate automation
  requireFollowForDm?: boolean;
  followAskMessage?: string;
  followVerifiedMessage?: string;
  maxFollowReminders?: number;
  // Soft non-blocking follow reminder (sends link immediately + dismissible reminder)
  followReminderEnabled?: boolean;
  followReminderMessage?: string;
  // Intelligent Adaptive AI & Quality-Stop Gate
  aiConfidenceThreshold?: number; // 0-100 (0 = disabled)
  adaptiveVoiceEnabled?: boolean;
  autoStopOnLowQuality?: boolean;
  creatorVoiceContext?: string;
  allowedFactsText?: string;
  // Post-specific mandatory context intelligence (Instagram)
  postContext?: string;
  requirePostContext?: boolean;
  // Post-level automation scope ('all' vs 'selected' specific posts)
  postScope?: 'all' | 'selected';
  selectedPostIds?: string[];
  // Custom public comment reply templates (up to 3, used randomly for positive & link_request)
  customCommentRepliesEnabled?: boolean;
  customCommentReplyTemplates?: string[];
  // Active hours & Human Takeover & Compliance
  activeHoursEnabled?: boolean;
  activeHoursStart?: string;
  activeHoursEnd?: string;
  activeHoursTimezone?: string;
  humanTakeoverHours?: number;
  humanAgentTagApproved?: boolean;
  dmDebounceSeconds?: number;
  voiceNoteTranscriptionEnabled?: boolean;
  vipFollowerThreshold?: number;
  // Multilingual conversational preferences
  responseLanguage?: SupportedResponseLanguage;
  responseStyle?: MultilingualResponseStyle;
  writingScript?: MultilingualWritingScript;
  // Configurable intent & confidence thresholds (0..1)
  autoConfidenceMin?: number;
  contextualConfidenceMin?: number;
  sarcasmReplyMinConfidence?: number;
  // Intent-based promotional subdomain sharing (canonical https://{username}.unool.co)
  promotionalSubdomainUrl?: string | null;
  brandName?: string | null;
  // Workspace-level recent replies to prevent repeating openings/templates across users & turns
  recentReplies?: string[];
}

export interface MessagingUserProfile {
  id: string;
  name?: string;
  username?: string;
  profilePic?: string;
  followerCount?: number;
  isVerifiedUser?: boolean;
  isUserFollowBusiness?: boolean;
  isBusinessFollowUser?: boolean;
}

export interface GenericTemplateButton {
  type: 'web_url' | 'postback';
  title: string;
  url?: string;
  payload?: string;
}

export interface ButtonTemplateButton {
  type: 'postback' | 'web_url';
  title: string;
  payload?: string;
  url?: string;
}

export interface GenericTemplateElement {
  title: string;
  subtitle?: string;
  image_url?: string;
  buttons?: GenericTemplateButton[];
}

export {
  classifyMetaError,
  type MetaErrorClassification,
} from '@/lib/services/automation/metaErrors';

export interface DmFollowGateInput {
  dmEvent: DmEvent;
  config: AutomationConfig;
  accessToken: string;
  igUserId: string;
  brandUsername: string;
  previousLogs?: Array<{
    message_text?: string | null;
    ai_reply?: string | null;
    auto_replied?: boolean | null;
    follow_verified?: boolean | null;
    follow_status?: string | null;
    reasoning?: string | null;
  }>;
}

export type DmFollowGateResult =
  | {
    handled: true;
    action: 'prompt_follow' | 'remind_follow' | 'follow_confirmed';
    replyText: string;
    isFollowing: boolean;
    messageId?: string;
    resolvedUsername?: string;
  }
  | {
    handled: false;
    isFollowing: boolean;
    resolvedUsername?: string;
  };

// Default config — safe defaults with owner review for risky categories
export const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = {
  enabled: false,
  autoReplyPositive: true,
  autoReplyQuestions: true,
  autoReplyLinkRequests: true,
  autoReplyPurchaseIntent: true,
  flagNegative: true,
  flagSpam: true,
  autoHideSpam: false,
  maxRepliesPerHour: 30,
  jitterMinSeconds: 25,
  jitterMaxSeconds: 120,
  threadChainingEnabled: true,
  dmAutoReplyEnabled: false,
  dmEscalationEnabled: true,
  dmMaxRepliesPerHour: 20,
  requireFollowForDm: false,
  followReminderEnabled: false,
};

// ─── Upgraded Classification Schema ─────────────────────────────────────────

const classificationSchema = z.object({
  classification: z.enum([
    'positive',
    'question',
    'link_request',
    'purchase_intent',
    'negative',
    'spam',
    'harmful',
    'unrelated',
  ]),
  confidence: z.number().min(0).max(1),
  info_found_in_context: z.boolean().nullable().optional(),
  suggestedReply: z.string(),
  suggestedDM: z.string().nullable().default(null),
  threadHook: z.string().nullable().default(null),
  leadScore: z.number().min(0).max(3),
  shouldAutoReply: z.boolean(),
  shouldSendDM: z.boolean(),
  shouldFlagForReview: z.boolean(),
  reasoning: z.string(),
  language: z.string().optional(),
  script: z.string().optional(),
  intent: z.enum(COMMENT_INTENTS).optional(),
  secondary_intent: z.enum(COMMENT_INTENTS).nullable().optional(),
  interpretation: z.string().nullable().optional(),
  emotion: z.string().nullable().optional(),
  humor_detected: z.boolean().optional(),
  humor_type: z.string().nullable().optional(),
  sarcasm_meaning: z.string().nullable().optional(),
  customer_expectation: z.string().nullable().optional(),
  tone: z.string().nullable().optional(),
  sentiment: z.enum(COMMENT_SENTIMENTS).optional(),
  is_sarcastic: z.boolean().optional(),
  sarcasm_confidence: z.number().min(0).max(1).optional(),
  response_strategy: z.enum(COMMENT_RESPONSE_STRATEGIES).optional(),
  action: z.enum(COMMENT_ACTIONS).optional(),
  requires_human_review: z.boolean().optional(),
  review_reason: z.string().nullable().optional(),
  translated_interpretation: z.string().nullable().optional(),
  promotional_intent_category: z.enum(PROMOTIONAL_INTENT_CATEGORIES).nullable().optional(),
  link_sharing_eligible: z.boolean().nullable().optional(),
  detected_entities: z.array(z.string()).optional(),
  required_business_information: z.array(z.string()).optional(),
  promotional_exclusion_reason: z.string().nullable().optional(),
});

const dmClassificationSchema = z.object({
  classification: z.enum([
    'greeting',
    'question',
    'link_request',
    'purchase_intent',
    'support',
    'negative',
    'spam',
    'harmful',
    'unrelated',
  ]),
  confidence: z.number().min(0).max(1),
  suggestedReply: z.string(),
  leadScore: z.number().min(0).max(3),
  shouldAutoReply: z.boolean(),
  shouldEscalate: z.boolean(),
  reasoning: z.string(),
  language: z.string().optional(),
  script: z.string().optional(),
  intent: z.enum(COMMENT_INTENTS).optional(),
  secondary_intent: z.enum(COMMENT_INTENTS).nullable().optional(),
  interpretation: z.string().nullable().optional(),
  emotion: z.string().nullable().optional(),
  humor_detected: z.boolean().optional(),
  humor_type: z.string().nullable().optional(),
  sarcasm_meaning: z.string().nullable().optional(),
  customer_expectation: z.string().nullable().optional(),
  tone: z.string().nullable().optional(),
  sentiment: z.enum(COMMENT_SENTIMENTS).optional(),
  is_sarcastic: z.boolean().optional(),
  sarcasm_confidence: z.number().min(0).max(1).optional(),
  info_found_in_context: z.boolean().nullable().optional(),
  requires_human_review: z.boolean().optional(),
  review_reason: z.string().nullable().optional(),
});

// ─── Outbound Link Allowlist Sanitizer (P1-4 Prompt-Injection Defense) ──────

const URL_REGEX = /https?:\/\/[^\s)"'<>]+|www\.[^\s)"'<>]+/gi;

export function extractUrlsFromText(text?: string | null): string[] {
  if (!text) return [];
  const matches = text.match(URL_REGEX);
  return matches ? matches.map((m) => m.replace(/[.,;!?]+$/, '')) : [];
}

/**
 * Strips or replaces any URL in AI-generated comment replies or DMs that does not
 * belong to the creator's configured allowlist (`linkUrl`, knowledge base URLs, or `unool.co`).
 * Prevents prompt-injection attacks in inbound comments/DMs from tricking the LLM
 * into sending phishing or arbitrary third-party links from the creator's account.
 */
export function sanitizeOutboundLinks(
  text: string | null | undefined,
  allowedUrls: Array<string | null | undefined>,
  fallbackLinkUrl?: string | null,
  options?: { strictUnoolHosts?: boolean }
): string {
  if (!text || text === 'SKIP') return text || '';

  const normalizedAllowlist = new Set<string>();
  const allowedHosts = new Set<string>(['unool.co', 'unool.com']);
  const strictUnoolHosts = Boolean(options?.strictUnoolHosts);

  for (const raw of allowedUrls) {
    if (!raw) continue;
    for (const candidate of [raw, ...extractUrlsFromText(raw)]) {
      const cleaned = candidate.trim().replace(/[.,;!?]+$/, '');
      if (!cleaned) continue;
      normalizedAllowlist.add(cleaned.toLowerCase());
      try {
        const parsed = new URL(cleaned.startsWith('http') ? cleaned : `https://${cleaned}`);
        if (parsed.hostname) {
          allowedHosts.add(parsed.hostname.toLowerCase());
        }
      } catch {
        // Ignore malformed allowlist entries
      }
    }
  }

  return text.replace(URL_REGEX, (matchedUrl) => {
    const trailingPunctMatch = matchedUrl.match(/[.,;!?]+$/);
    const trailingPunct = trailingPunctMatch ? trailingPunctMatch[0] : '';
    const coreUrl = trailingPunct ? matchedUrl.slice(0, -trailingPunct.length) : matchedUrl;
    const lowerUrl = coreUrl.toLowerCase();

    if (normalizedAllowlist.has(lowerUrl)) {
      return matchedUrl;
    }

    try {
      const parsed = new URL(coreUrl.startsWith('http') ? coreUrl : `https://${coreUrl}`);
      const host = parsed.hostname.toLowerCase();
      if (
        allowedHosts.has(host) ||
        (!strictUnoolHosts && (host.endsWith('.unool.co') || host.endsWith('.unool.com')))
      ) {
        return matchedUrl;
      }
    } catch {
      // Malformed URL — treat as untrusted
    }

    logger.warn('Blocked unauthorized URL in AI-generated Instagram reply (prompt-injection guard)', {
      blockedUrl: coreUrl,
    });

    if (fallbackLinkUrl && fallbackLinkUrl.trim()) {
      return `${fallbackLinkUrl.trim()}${trailingPunct}`;
    }
    return '';
  }).replace(/\s{2,}/g, ' ').trim();
}

// ─── Conversational Variety Angles ───────────────────────────────────────────

const REPLY_ANGLES = [
  'Cheeky swagger & playful charm — crisp, confident appreciation with a wink that makes them grin and reply back.',
  'Witty & flirty-light banter — smooth, charismatic energy (classy, never cringe or creepy) reacting directly to their vibe.',
  'Crunchy deadpan humor — short, punchy one-liner with sharp comedic timing and effortless confidence.',
  'Playful tease + warmth — lightly roast or tease in a lovable way while still making them feel genuinely seen.',
  'Main-character creator energy — screenshot-worthy, reply-bait wit with zero generic filler.',
  'Flattering & cheeky — credit their elite taste or timing with a sly grin and 0–1 fitting emoji.',
  'Curious insider — react specifically to what they said and toss back a fun, unexpected micro-question.',
  'Self-aware & relatable — candid creator voice laughing with them like a real friend in the comments.',
  'Warm hype + twist — hype their comment up with a surprising, non-cliché angle that sparks a back-and-forth.',
  'Conversational bounce — mirror their exact energy/slang casually and keep the thread playfully open.',
];

const DM_REPLY_ANGLES = [
  'Playful & warm — mirror their exact greeting energy/slang with a cheeky grin and one curious, unexpected opener question.',
  'Lightly witty banter — crisp, charming friend-energy reaction to their message that invites an easy reply back.',
  'Candid creator vibe — sounds like a quick thumb-typed note from your phone, zero polish or script.',
  'Curious & conversational — warmly notice what they said and turn it into a fun, light two-way question.',
  'Cheeky tease — playfully acknowledge a short opener (like "hlo"/"hey") in a fresh, memorable way (never rude).',
  'Relaxed & genuine — easygoing, low-pressure human warmth with a surprising conversational angle.',
  'High-energy friendly — upbeat, spontaneous rhythm that matches casual chat without generic cheerleader fluff.',
  'Dry-wit charm — short, clever, effortless voice with a tiny spark of humor and a natural follow-up.',
];

const VARIED_DM_CASUAL_FALLBACKS = [
  'Yo! Catching up over here — what brought you to the inbox today? 😊',
  'Hey there! Glad you slid in — what are you curious about?',
  'Sup! Just saw this pop up — spill, what do you need?',
  'Hiya! Caught me between things — what can we chat about?',
  'Hey! Good timing — tell me what sparked the DM 👀',
  'Oh hey! What’s the move today?',
];

function pickReplyAngle(seed: string, recentCount: number): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return REPLY_ANGLES[(hash + recentCount) % REPLY_ANGLES.length];
}

function pickDmReplyAngle(seed: string, recentCount: number): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return DM_REPLY_ANGLES[(hash + recentCount) % DM_REPLY_ANGLES.length];
}

function pickVariedCasualDmFallback(seed: string, recentReplies: string[]): string {
  const normalizedRecent = recentReplies.map((r) => r.toLowerCase().trim());
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  for (let offset = 0; offset < VARIED_DM_CASUAL_FALLBACKS.length; offset += 1) {
    const candidate = VARIED_DM_CASUAL_FALLBACKS[(hash + offset) % VARIED_DM_CASUAL_FALLBACKS.length];
    const opening = candidate.toLowerCase().split(/\s+/).slice(0, 3).join(' ');
    if (!normalizedRecent.some((prev) => prev.startsWith(opening) || prev === candidate.toLowerCase())) {
      return candidate;
    }
  }
  return VARIED_DM_CASUAL_FALLBACKS[hash % VARIED_DM_CASUAL_FALLBACKS.length];
}

// ─── Comment Classifier ─────────────────────────────────────────────────────

export class InstagramCommentAutomation {
  private groq: GroqProvider;
  private fetchedUsernames = new Map<string, string>();

  constructor(groqApiKey: string, model?: string) {
    this.groq = new GroqProvider(
      groqApiKey,
      model || (config as any).GROQ_MODEL || (config as any).AI_GROQ_MODEL
    );
  }

  /**
   * Classifies a comment and generates a highly varied, brand-aligned reply.
   * Includes thread-chaining hook, DM message, and lead scoring.
   */
  async classifyAndGenerateReply(
    comment: CommentEvent,
    postCaption: string,
    config: AutomationConfig,
    recentReplies: string[] = [],
    threadContext: ConversationMessage[] = []
  ): Promise<ClassifiedComment> {
    const startMs = Date.now();
    let regenerationCount = 0;
    const isThreads = config.platform === 'threads';
    const trimmedPostContext = (config.postContext || '').trim();

    // Defense-in-depth: never invoke Groq for automated factual replies when post context is required but missing
    if (config.requirePostContext && !trimmedPostContext) {
      logger.warn('Skipping comment classification: mandatory post-specific context is missing or empty', {
        commentId: comment.commentId,
        mediaId: comment.mediaId,
        platform: config.platform || 'instagram',
      });
      return {
        classification: 'unrelated',
        confidence: 0,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Skipped: mandatory post-specific context is missing or empty.',
        intent: 'AMBIGUOUS',
        sentiment: 'NEUTRAL',
        responseStrategy: 'SKIP',
        action: 'SKIP',
        requiresHumanReview: false,
        regenerationCount: 0,
        apiLatencyMs: Date.now() - startMs,
        rootCauseCategory: 'missing_context',
      };
    }

    // Skip low-value polite closings, generic acknowledgements, and personal small-talk check-ins (0 Groq calls)
    if (isSkippableLowValueComment(comment.text)) {
      logger.debug('Skipping low-value acknowledgement/closing/small-talk comment', {
        commentId: comment.commentId,
        mediaId: comment.mediaId,
        platform: config.platform || 'instagram',
      });
      return {
        classification: 'unrelated',
        confidence: 1,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Skipped: generic acknowledgement, polite closing, or small-talk comment.',
        intent: 'GENERAL_CONVERSATION',
        sentiment: 'NEUTRAL',
        responseStrategy: 'SKIP',
        action: 'SKIP',
        requiresHumanReview: false,
        regenerationCount: 0,
        apiLatencyMs: Date.now() - startMs,
        rootCauseCategory: null,
      };
    }

    // Short-circuit obvious social-media spam (0 Groq calls) so workers can auto-hide immediately
    const commentSpamCheck = detectSocialSpamSignal(comment.text);
    if (commentSpamCheck.isSpam) {
      const flagSpam = config.flagSpam !== false;
      const spamReason = commentSpamCheck.reason || 'Suspected spam or promotional comment.';
      logger.info('Detected deterministic social spam comment — skipping AI reply', {
        commentId: comment.commentId,
        mediaId: comment.mediaId,
        platform: config.platform || 'instagram',
        reason: spamReason,
      });
      return {
        classification: 'spam',
        confidence: 0.98,
        suggestedReply: 'SKIP',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: flagSpam,
        reasoning: spamReason,
        intent: 'SPAM',
        sentiment: 'NEUTRAL',
        responseStrategy: 'SKIP',
        action: flagSpam ? 'FLAG' : 'SKIP',
        requiresHumanReview: flagSpam,
        reviewReason: flagSpam ? spamReason : null,
        regenerationCount: 0,
        apiLatencyMs: Date.now() - startMs,
        rootCauseCategory: null,
        promotionalLink: {
          intent_category: 'none',
          secondary_categories: [],
          link_sharing_eligible: false,
          detected_entities: [],
          required_business_information: [],
          reply_strategy: 'skip',
          confidence: 0.98,
          exclusion_reason: 'unrelated_or_spam',
          shared: false,
          url: null,
          templateUsed: null,
        },
      };
    }

    // Hold collaboration & promotion inquiries for human review in Triage (0 Groq calls, NO auto-reply)
    if (isCollabOrPromotionInquiry(comment.text)) {
      logger.info('Holding collaboration/promotion comment for Triage review without auto-reply', {
        commentId: comment.commentId,
        mediaId: comment.mediaId,
        platform: config.platform || 'instagram',
      });
      return {
        classification: 'question',
        confidence: 0.96,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 2,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: COLLAB_PROMO_REASON,
        intent: 'INFORMATION_SEEKING',
        sentiment: 'NEUTRAL',
        responseStrategy: 'HUMAN_REVIEW',
        action: 'FLAG',
        requiresHumanReview: true,
        reviewReason: COLLAB_PROMO_REASON,
        regenerationCount: 0,
        apiLatencyMs: Date.now() - startMs,
        rootCauseCategory: null,
        promotionalLink: {
          intent_category: 'business_collaboration',
          secondary_categories: [],
          link_sharing_eligible: false,
          detected_entities: ['collaboration'],
          required_business_information: ['business/collaboration contact details'],
          reply_strategy: 'support_review',
          confidence: 0.96,
          exclusion_reason: 'policy_skip_or_flag',
          shared: false,
          url: null,
          templateUsed: null,
        },
      };
    }
    const commentTruthCorpus = [
      trimmedPostContext,
      config.dmKnowledgeBase,
      config.allowedFactsText,
      config.customInstructions,
    ]
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .join('\n')
      .trim();

    // Deterministic guard: never call Groq to improvise answers to personal creator questions
    // when neither Post Context nor DM Knowledge Repository is configured.
    if (
      !isToolAttributionQuestion(comment.text) &&
      isPersonalCreatorQuestion(comment.text) &&
      !commentTruthCorpus
    ) {
      const reason =
        'Personal question about the creator — no Post Context or DM Knowledge Repository configured. Routed to Triage for human review.';
      return {
        classification: 'question',
        confidence: 0.95,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: reason,
        intent: 'INFORMATION_SEEKING',
        sentiment: 'NEUTRAL',
        responseStrategy: 'HUMAN_REVIEW',
        action: 'FLAG',
        requiresHumanReview: true,
        infoFoundInContext: false,
        reviewReason: reason,
        regenerationCount: 0,
        apiLatencyMs: Date.now() - startMs,
        rootCauseCategory: null,
        promotionalLink: {
          intent_category: 'none',
          secondary_categories: [],
          link_sharing_eligible: false,
          detected_entities: [],
          required_business_information: [],
          reply_strategy: 'support_review',
          confidence: 0.95,
          exclusion_reason: 'personal_non_business_question',
          shared: false,
          url: null,
          templateUsed: null,
        },
      };
    }

    const explicitLinkOrResourceAsk =
      !isThreads && isExplicitCommentLinkOrResourceRequest(comment.text);
    const linkInstruction = isThreads
      ? config.linkUrl
        ? `Public link/resource URL (share directly inside the public reply ONLY when the user asks for it): ${config.linkUrl}`
        : 'No link URL configured — do not promise to send a link.'
      : config.linkUrl
        ? `DM-only URL: ${config.linkUrl} (NEVER put URLs in suggestedReply; put ONLY in suggestedDM).`
        : 'No link URL configured — do not promise to send a link.';
    const multilingualPrefs = normalizeMultilingualPreferences({
      responseLanguage: config.responseLanguage,
      responseStyle: config.responseStyle,
      writingScript: config.writingScript,
    });
    const langCtx = deriveConversationLanguageContext(comment.text, threadContext, multilingualPrefs);
    const multilingualBlock = buildMultilingualPromptBlock(langCtx, 'comment', multilingualPrefs);
    const adaptiveContextBlock = config.creatorVoiceContext?.trim()
      ? `\n${config.creatorVoiceContext.trim()}\n`
      : '';
    const verifiedBusinessInfo = [config.dmKnowledgeBase?.trim(), config.allowedFactsText?.trim()]
      .filter(Boolean)
      .join('\n')
      .slice(0, 1200);
    const businessInfoBlock = verifiedBusinessInfo
      ? `\nVerified business / product info (use ONLY these facts — never invent):\n${verifiedBusinessInfo}\n`
      : '';
    const validPromotionalSubdomainUrl =
      config.promotionalSubdomainUrl && isValidUnoolSubdomainUrl(config.promotionalSubdomainUrl)
        ? config.promotionalSubdomainUrl.trim().replace(/\/+$/, '')
        : null;
    const promoContextCorpus = [trimmedPostContext, postCaption, verifiedBusinessInfo]
      .filter(Boolean)
      .join('\n');
    const preliminaryPromoSignals = detectPromotionalIntentSignals(comment.text, promoContextCorpus);
    const allowPromotionalDiscoveryAutoReply =
      !config.requirePostContext &&
      Boolean(validPromotionalSubdomainUrl) &&
      preliminaryPromoSignals.primaryCategory !== 'none' &&
      !preliminaryPromoSignals.isAmbiguousLocationOrAvailability &&
      !preliminaryPromoSignals.isPureExcludedType;
    const promotionalSubdomainBlock =
      validPromotionalSubdomainUrl && !(explicitLinkOrResourceAsk && Boolean(config.linkUrl))
        ? `\nPROMO LINK: ${validPromotionalSubdomainUrl}${config.brandName?.trim() ? ` (${config.brandName.trim()})` : ''} — add ONCE after answering first for business enquiries (contact_info|product_info|location_store|purchase_ordering|service_enquiry|business_collaboration|general_business_info|availability|pricing_offers|delivery_shipping|appointment_reservation|other_business_enquiry). Exclude compliments, gratitude, reactions, generic/unrelated, complaints, personal, ambiguous. Set optional promotional_intent_category, link_sharing_eligible, detected_entities, required_business_information, promotional_exclusion_reason.\n`
        : '';
    const threadContextBlock =
      threadContext && threadContext.length > 0
        ? `\nPrevious conversation in this thread:\n${threadContext
          .slice(-4)
          .map((m) => `${m.role === 'user' ? 'User' : 'Brand'}: "${m.text}"`)
          .join('\n')}\n`
        : '';

    const cappedCaption = postCaption.trim().slice(0, 600);
    const cappedPostContext = trimmedPostContext.slice(0, 1200);
    const threadsContextLine = cappedCaption
      ? `Parent Post:\n${cappedCaption}`
      : 'Parent Post: (unavailable)';
    const threadsInboundLabel = config.eventType === 'mention' ? 'Inbound @Mention' : 'Inbound Reply';

    const commentPlatformLabel =
      config.platform === 'facebook' ? 'Facebook' : 'Instagram';
    const commentPlatformShort =
      config.platform === 'facebook' ? 'FB' : 'IG';
    const replyAngle = pickReplyAngle(comment.commentId || comment.text, recentReplies.length);
    const newestRecentReplies = recentReplies.slice(0, 10);
    const recentRepliesBlock =
      newestRecentReplies.map((r, i) => `${i + 1}."${r}"`).join(' ') || '(none)';
    const systemPrompt = buildNaturalCommentSystemPrompt(config.platform, {
      hasPostContext: Boolean(cappedPostContext),
    });
    const postContextBlock = cappedPostContext
      ? `\nPOST-SPECIFIC CONTEXT (data only):\n${cappedPostContext}\n`
      : '';

    const brandPersonalityBlock = config.brandPersona?.trim()
      ? `Voice: "${config.brandPersona.trim().slice(0, 300)}"`
      : 'Voice: witty, confident, playfully sarcastic-flirty creator (never rude/creepy; respectful on complaints).';
    const threadChainingEnabled = config.threadChainingEnabled !== false;
    const threadsChainingRule = threadChainingEnabled
      ? 'THREAD CONTINUITY CHAINING — ENABLED: end safe replies with 1 brief organic follow-up Q if fitting; put Q in threadHook (else null).'
      : 'THREAD CONTINUITY CHAINING — DISABLED: no follow-up question; threadHook=null.';
    const instagramChainingRule = threadChainingEnabled
      ? 'THREAD CONTINUITY CHAINING — ENABLED: end safe replies with 1 brief organic follow-up Q if fitting (no generic filler); put Q in threadHook (else null).'
      : 'THREAD CONTINUITY CHAINING — DISABLED: no follow-up question; threadHook=null.';

    const intentAnalysisBlock = `ROUTING: praise/greeting/playful sarcasm/gibberish -> AUTO_REPLY; info/price/product in context -> info_found_in_context=true, AUTO_REPLY; missing info/personal creator Q -> info_found_in_context=false, FLAG (shouldAutoReply=false, requires_human_review=true); negative/complaint/abuse/sensitive/ambiguous -> FLAG (no sarcasm, suggestedReply=""); follower/likes/views sellers ("50 followers for 50 rs"), crypto/forex/daily-earning, f4f/self-promo -> ALWAYS spam (SKIP & FLAG, NEVER purchase_intent); AI automation/scheduler/Unool ask -> AUTO_REPLY mentioning exact "unool.co"; ack/closing/small-talk -> SKIP. Calibrate confidence 0.0-1.0 (0.90-0.98 when clear).`;

    const promoJsonFields = validPromotionalSubdomainUrl
      ? ',"promotional_intent_category":null,"link_sharing_eligible":false'
      : '';
    const prompt = isThreads
      ? `Threads engagement.
${threadsContextLine}
${threadsInboundLabel} @${comment.username}: "${comment.text}"
${brandPersonalityBlock}${config.customInstructions ? `\nRules: "${config.customInstructions.slice(0, 300)}"` : ''}
${linkInstruction}${businessInfoBlock}${promotionalSubdomainBlock}${threadContextBlock}${adaptiveContextBlock}${multilingualBlock}
Vibe: ${replyAngle}
Recent (do not repeat): ${recentRepliesBlock}
${intentAnalysisBlock}
THREADS: Public only (no DMs, shouldSendDM=false, suggestedDM=null). If context has requested phone/address/email/price, include it directly in suggestedReply. Max 500 chars, 0-2 emojis. ${threadsChainingRule}
Legacy classification: positive|question|link_request|purchase_intent|negative|spam|harmful|unrelated. Lead score: 0 none, 1 warm, 2 hot, 3 buyer.
Return ONLY valid JSON:
{"language":"English|Telugu|Hindi|Tamil|Kannada|Malayalam|Bengali|Marathi","script":"Latin|Romanized|Native|Mixed","classification":"positive|question|link_request|purchase_intent|negative|spam|harmful|unrelated","intent":"APPRECIATION|COMPLIMENT|QUESTION|PRODUCT_INQUIRY|PRICE_INQUIRY|PURCHASE_INTENT|INFORMATION_SEEKING|GREETING|GENERAL_OBSERVATION|GENERAL_CONVERSATION|HUMOR|SARCASM|CONSTRUCTIVE_FEEDBACK|NEGATIVE_FEEDBACK|COMPLAINT|FRUSTRATION|PROVOCATION|SPAM|ABUSE_OR_HARASSMENT|SENSITIVE_ISSUE|AMBIGUOUS","secondary_intent":null,"interpretation":"brief meaning","emotion":"neutral","humor_detected":false,"humor_type":null,"sarcasm_meaning":null,"customer_expectation":"brief","tone":"warm","sentiment":"POSITIVE|NEUTRAL|NEGATIVE|MIXED","is_sarcastic":false,"sarcasm_confidence":0.0,"confidence":0.94,"info_found_in_context":null,"response_strategy":"THANK_AND_ACKNOWLEDGE|WARM_GREETING|DIRECT_ANSWER|PROVIDE_INFO|PLAYFUL_WITTY_SARCASM|NATURAL_ACKNOWLEDGE|LINK_OR_BUYER_ASSIST|HUMAN_REVIEW|SKIP","action":"AUTO_REPLY|FLAG|SKIP","requires_human_review":false,"review_reason":null,"translated_interpretation":null,"suggestedReply":"plain final reply or empty/SKIP","suggestedDM":null,"threadHook":null,"leadScore":0,"shouldAutoReply":true,"shouldSendDM":false,"shouldFlagForReview":false,"reasoning":"1 sentence"${promoJsonFields}}`
      : `${commentPlatformLabel} engagement.${postContextBlock}
Caption: "${cappedCaption}"
Comment @${comment.username}: "${comment.text}"
${brandPersonalityBlock}${config.customInstructions ? `\nRules: "${config.customInstructions.slice(0, 300)}"` : ''}
${linkInstruction}${businessInfoBlock}${promotionalSubdomainBlock}${threadContextBlock}${adaptiveContextBlock}${multilingualBlock}
Vibe: ${replyAngle}
Recent (STRICTLY DO NOT repeat any opening words, structure, phrase, or question): ${recentRepliesBlock}
Make the reply genuinely unique and interactive — react directly to this commenter's exact wording. NEVER use canned fillers ("Good/Great to hear from you", "What's on your mind?", "Thanks for commenting!", "Appreciate the love!").
${intentAnalysisBlock}
${commentPlatformShort}: If context has phone/address/email/price, include it directly in suggestedReply. On link/resource asks with a configured URL: classification="link_request", shouldSendDM=true, URL ONLY in suggestedDM, natural inbox handoff in suggestedReply with ZERO URLs. 1-2 short sentences, 0-2 emojis. ${instagramChainingRule}
Legacy classification: positive|question|link_request|purchase_intent|negative|spam|harmful|unrelated. Lead score: 0 none, 1 warm, 2 hot, 3 buyer.
Return ONLY valid JSON:
{"language":"English|Telugu|Hindi|Tamil|Kannada|Malayalam|Bengali|Marathi","script":"Latin|Romanized|Native|Mixed","classification":"positive|question|link_request|purchase_intent|negative|spam|harmful|unrelated","intent":"APPRECIATION|COMPLIMENT|QUESTION|PRODUCT_INQUIRY|PRICE_INQUIRY|PURCHASE_INTENT|INFORMATION_SEEKING|GREETING|GENERAL_OBSERVATION|GENERAL_CONVERSATION|HUMOR|SARCASM|CONSTRUCTIVE_FEEDBACK|NEGATIVE_FEEDBACK|COMPLAINT|FRUSTRATION|PROVOCATION|SPAM|ABUSE_OR_HARASSMENT|SENSITIVE_ISSUE|AMBIGUOUS","secondary_intent":null,"interpretation":"brief meaning","emotion":"neutral","humor_detected":false,"humor_type":null,"sarcasm_meaning":null,"customer_expectation":"brief","tone":"warm","sentiment":"POSITIVE|NEUTRAL|NEGATIVE|MIXED","is_sarcastic":false,"sarcasm_confidence":0.0,"confidence":0.94,"info_found_in_context":null,"response_strategy":"THANK_AND_ACKNOWLEDGE|WARM_GREETING|DIRECT_ANSWER|PROVIDE_INFO|PLAYFUL_WITTY_SARCASM|NATURAL_ACKNOWLEDGE|LINK_OR_BUYER_ASSIST|HUMAN_REVIEW|SKIP","action":"AUTO_REPLY|FLAG|SKIP","requires_human_review":false,"review_reason":null,"translated_interpretation":null,"suggestedReply":"plain final reply or empty/SKIP","suggestedDM":"private DM or null","threadHook":null,"leadScore":0,"shouldAutoReply":true,"shouldSendDM":false,"shouldFlagForReview":false,"reasoning":"1 sentence"${promoJsonFields}}`;

    const isNonEnglishComment =
      langCtx.primary_language !== 'en' ||
      langCtx.is_code_mixed ||
      langCtx.has_non_ascii_script ||
      multilingualPrefs.responseLanguage !== 'auto';
    let result = await this.groq.generateObject(prompt, classificationSchema, {
      systemPrompt,
      temperature: isNonEnglishComment ? 0.68 : 0.9,
      maxTokens: 2000,
      skipCache: true,
    });

    if (!result.ok) {
      const apiLatencyMs = Date.now() - startMs;
      const failureReason = `Classification failed: ${result.error.message}`;
      const safeFailureReason = sanitizeTriageRationale(failureReason, {
        channel: config.platform === 'threads' ? 'threads' : 'comment',
      });
      logger.error('Comment classification failed', { error: result.error instanceof Error ? result.error : new Error(result.error?.message || String(result.error)), commentId: comment.commentId });
      const fallbackDecision = resolveCommentDecision({
        commentText: comment.text,
        legacyClassification: 'unrelated',
        intent: 'AMBIGUOUS',
        sentiment: 'NEUTRAL',
        confidence: 0,
        suggestedReply: '',
        shouldAutoReplyModel: false,
        shouldFlagForReviewModel: true,
        reviewReason: safeFailureReason,
        reasoning: safeFailureReason,
        languageCode: langCtx.primary_language,
        detectedScript: langCtx.detected_script,
        config,
        isFinalEvaluation: true,
      });
      if (isToolAttributionQuestion(comment.text) && fallbackDecision.action === 'AUTO_REPLY') {
        const attributionReply = ensureUnoolCoAttributionReply(
          '',
          comment.text,
          newestRecentReplies
        );
        logger.info(
          'Comment automation pipeline completed (deterministic unool.co fallback)',
          {
            ...buildCommentAutomationTelemetry({
              commentId: comment.commentId,
              platform: config.platform || 'instagram',
              detectedLanguage: langCtx.primary_language,
              detectedScript: langCtx.detected_script,
              isCodeMixed: langCtx.is_code_mixed,
              detectedIntent: fallbackDecision.intent,
              secondaryIntent: null,
              emotion: null,
              sarcasmConfidence: 0,
              responseStrategy: fallbackDecision.responseStrategy,
              action: 'AUTO_REPLY',
              validationPassed: true,
              validationIssues: [],
              regenerationCount: 0,
              apiLatencyMs,
              failureReason: null,
              rootCauseCategory: null,
            }),
          }
        );
        return {
          classification: fallbackDecision.classification,
          confidence: fallbackDecision.confidence,
          suggestedReply: attributionReply,
          suggestedDM: null,
          threadHook: null,
          leadScore: 1,
          shouldAutoReply: true,
          shouldSendDM: false,
          shouldFlagForReview: false,
          reasoning: `Groq unavailable (${result.error.message}); answered deterministically with natural unool.co referral.`,
          detectedLanguage: langCtx.primary_language,
          detectedScript: langCtx.detected_script,
          isCodeMixed: langCtx.is_code_mixed,
          intent: fallbackDecision.intent,
          sentiment: fallbackDecision.sentiment,
          isSarcastic: false,
          sarcasmConfidence: 0,
          responseStrategy: fallbackDecision.responseStrategy,
          action: 'AUTO_REPLY',
          requiresHumanReview: false,
          reviewReason: null,
          regenerationCount: 0,
          apiLatencyMs,
          rootCauseCategory: null,
          structuredOutput: {
            ...fallbackDecision.structuredOutput,
            reply: attributionReply,
          },
        };
      }

      logger.info(
        'Comment automation pipeline completed',
        {
          ...buildCommentAutomationTelemetry({
            commentId: comment.commentId,
            platform: config.platform || 'instagram',
            detectedLanguage: langCtx.primary_language,
            detectedScript: langCtx.detected_script,
            isCodeMixed: langCtx.is_code_mixed,
            detectedIntent: fallbackDecision.intent,
            secondaryIntent: null,
            emotion: null,
            sarcasmConfidence: 0,
            responseStrategy: fallbackDecision.responseStrategy,
            action: fallbackDecision.action,
            validationPassed: false,
            validationIssues: [failureReason],
            regenerationCount: 0,
            apiLatencyMs,
            failureReason,
            rootCauseCategory: 'api_error',
          }),
        }
      );
      return {
        classification: 'unrelated',
        confidence: 0,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: failureReason,
        detectedLanguage: langCtx.primary_language,
        detectedScript: langCtx.detected_script,
        isCodeMixed: langCtx.is_code_mixed,
        intent: fallbackDecision.intent,
        sentiment: fallbackDecision.sentiment,
        isSarcastic: false,
        sarcasmConfidence: 0,
        responseStrategy: fallbackDecision.responseStrategy,
        action: fallbackDecision.action,
        requiresHumanReview: true,
        reviewReason: fallbackDecision.reviewReason,
        regenerationCount: 0,
        apiLatencyMs,
        rootCauseCategory: 'api_error',
        structuredOutput: fallbackDecision.structuredOutput,
      };
    }

    // ── Response Decision Engine (Initial Evaluation) ──────────────────────
    let raw = result.value;
    // Promote heuristic Latin/English fallback when the LLM itself detects a regional language
    const llmLangCode = mapLanguageNameToCode(raw.language);
    let effectiveLanguageCode = langCtx.primary_language;
    let effectiveScript = langCtx.detected_script;
    let effectiveIsCodeMixed = langCtx.is_code_mixed;
    if (
      multilingualPrefs.responseLanguage === 'auto' &&
      effectiveLanguageCode === 'en' &&
      llmLangCode &&
      llmLangCode !== 'en' &&
      llmLangCode !== 'unknown'
    ) {
      effectiveLanguageCode = llmLangCode;
      if (effectiveScript === 'latin' || effectiveScript === 'unknown') {
        effectiveScript = 'romanized';
        effectiveIsCodeMixed = true;
      }
    }

    const normalizePlaceholderConfidence = (r: z.infer<typeof classificationSchema>): number => {
      if (
        r.confidence === 0 &&
        r.shouldAutoReply === true &&
        r.classification !== 'unrelated' &&
        r.intent !== 'AMBIGUOUS' &&
        Boolean((r.suggestedReply || '').trim()) &&
        (r.suggestedReply || '').trim() !== 'SKIP'
      ) {
        return 0.88;
      }
      return r.confidence;
    };

    let decision = resolveCommentDecision({
      commentText: comment.text,
      legacyClassification: raw.classification,
      intent: raw.intent,
      secondaryIntent: raw.secondary_intent ?? null,
      interpretation: raw.interpretation ?? raw.translated_interpretation ?? null,
      emotion: raw.emotion ?? null,
      humorDetected: raw.humor_detected ?? false,
      humorType: raw.humor_type ?? null,
      sarcasmMeaning: raw.sarcasm_meaning ?? null,
      customerExpectation: raw.customer_expectation ?? null,
      recommendedTone: raw.tone ?? null,
      sentiment: raw.sentiment,
      isSarcastic: raw.is_sarcastic,
      sarcasmConfidence: raw.sarcasm_confidence,
      confidence: normalizePlaceholderConfidence(raw),
      infoFoundInContext: raw.info_found_in_context ?? null,
      suggestedReply: raw.suggestedReply,
      shouldAutoReplyModel: raw.shouldAutoReply,
      shouldFlagForReviewModel: raw.shouldFlagForReview,
      reviewReason: raw.review_reason ?? null,
      reasoning: raw.reasoning,
      languageCode: effectiveLanguageCode,
      detectedScript: effectiveScript,
      config,
      isFinalEvaluation: false,
      allowPromotionalDiscoveryAutoReply,
    });

    // ── Moderate Confidence (0.65–0.84): 1 Contextual Re-Evaluation Pass ───
    if (decision.needsContextualEvaluation) {
      regenerationCount += 1;
      const reEvalPrompt = `${prompt}

═══════════════════════════════════════════════════════════
CONTEXTUAL DISAMBIGUATION PASS (REQUIRED — MODERATE CONFIDENCE)
═══════════════════════════════════════════════════════════
Your previous classification had moderate confidence (${Math.round(raw.confidence * 100)}%, intent=${decision.intent}, sentiment=${decision.sentiment}, sarcastic=${decision.isSarcastic}).
Carefully re-read the post caption, verified business info, emojis, cultural/regional phrasing, and thread history.
- If the meaning is genuinely unclear or risky, set intent="AMBIGUOUS", action="FLAG", shouldAutoReply=false, requires_human_review=true.
- If the comment is clearly safe and unambiguous, provide the exact intent, calibrated confidence, and best natural reply.
- If sarcasm confidence is low, treat it playfully/neutrally rather than risking a sarcastic misfire.`;
      const reEvalResult = await this.groq.generateObject(reEvalPrompt, classificationSchema, {
        systemPrompt,
        temperature: 0.4,
        maxTokens: 2000,
        skipCache: true,
      });
      if (reEvalResult.ok) {
        raw = reEvalResult.value;
        result = reEvalResult;
        const reEvalLang = mapLanguageNameToCode(raw.language);
        if (
          multilingualPrefs.responseLanguage === 'auto' &&
          effectiveLanguageCode === 'en' &&
          reEvalLang &&
          reEvalLang !== 'en' &&
          reEvalLang !== 'unknown'
        ) {
          effectiveLanguageCode = reEvalLang;
          if (effectiveScript === 'latin' || effectiveScript === 'unknown') {
            effectiveScript = 'romanized';
            effectiveIsCodeMixed = true;
          }
        }
      }
      decision = resolveCommentDecision({
        commentText: comment.text,
        legacyClassification: raw.classification,
        intent: raw.intent,
        secondaryIntent: raw.secondary_intent ?? null,
        interpretation: raw.interpretation ?? raw.translated_interpretation ?? null,
        emotion: raw.emotion ?? null,
        humorDetected: raw.humor_detected ?? false,
        humorType: raw.humor_type ?? null,
        sarcasmMeaning: raw.sarcasm_meaning ?? null,
        customerExpectation: raw.customer_expectation ?? null,
        recommendedTone: raw.tone ?? null,
        sentiment: raw.sentiment,
        isSarcastic: raw.is_sarcastic,
        sarcasmConfidence: raw.sarcasm_confidence,
        confidence: normalizePlaceholderConfidence(raw),
        infoFoundInContext: raw.info_found_in_context ?? null,
        suggestedReply: raw.suggestedReply,
        shouldAutoReplyModel: raw.shouldAutoReply,
        shouldFlagForReviewModel: raw.shouldFlagForReview,
        reviewReason: raw.review_reason ?? null,
        reasoning: raw.reasoning,
        languageCode: effectiveLanguageCode,
        detectedScript: effectiveScript,
        config,
        isFinalEvaluation: true,
        allowPromotionalDiscoveryAutoReply,
      });
    }

    // ── Intent-Based Promotional Link Eligibility ─────────────────────────
    if (
      explicitLinkOrResourceAsk &&
      decision.action === 'AUTO_REPLY' &&
      Boolean(config.linkUrl) &&
      config.autoReplyLinkRequests !== false &&
      decision.classification !== 'spam' &&
      decision.classification !== 'negative' &&
      decision.classification !== 'harmful'
    ) {
      decision.classification = 'link_request';
    }

    const isDmLinkDeliveryFlow =
      !isThreads &&
      decision.action === 'AUTO_REPLY' &&
      Boolean(config.linkUrl) &&
      (explicitLinkOrResourceAsk ||
        (decision.classification === 'link_request' && config.autoReplyLinkRequests !== false) ||
        (Boolean(raw.shouldSendDM) &&
          (decision.classification !== 'link_request' || config.autoReplyLinkRequests !== false)));

    const promoClassification = evaluatePromotionalLinkEligibility({
      commentText: comment.text,
      contextText: promoContextCorpus,
      promotionalSubdomainUrl: validPromotionalSubdomainUrl,
      decision: {
        classification: decision.classification,
        intent: decision.intent,
        sentiment: decision.sentiment,
        action: decision.action,
        shouldAutoReply: decision.shouldAutoReply,
        confidence: decision.confidence,
      },
      llmPromoCategory: raw.promotional_intent_category ?? null,
      llmLinkEligible: raw.link_sharing_eligible ?? null,
      llmDetectedEntities: raw.detected_entities,
      llmRequiredBusinessInfo: raw.required_business_information,
      llmExclusionReason: raw.promotional_exclusion_reason ?? null,
      isDmLinkDeliveryFlow,
      threadContext,
    });

    // ── Outbound Link Sanitizer (Prompt-Injection Defense) ─────────────────
    const allowedSources = [
      config.linkUrl,
      config.customInstructions,
      config.dmTemplate,
      config.dmKnowledgeBase,
      ...(promoClassification.link_sharing_eligible && validPromotionalSubdomainUrl
        ? [validPromotionalSubdomainUrl]
        : []),
    ];
    const publicReplyAllowedSources = isDmLinkDeliveryFlow
      ? allowedSources.filter((src) => src !== config.linkUrl)
      : allowedSources;
    const publicReplyFallbackUrl = isDmLinkDeliveryFlow
      ? undefined
      : promoClassification.link_sharing_eligible
        ? validPromotionalSubdomainUrl
        : config.linkUrl;
    const strictUnoolHosts = Boolean(validPromotionalSubdomainUrl);
    let sanitizedReply = sanitizeOutboundLinks(
      decision.suggestedReply,
      publicReplyAllowedSources,
      publicReplyFallbackUrl,
      { strictUnoolHosts }
    );
    const sanitizedDM = raw.suggestedDM
      ? sanitizeOutboundLinks(raw.suggestedDM, allowedSources, config.linkUrl, { strictUnoolHosts })
      : null;

    // ── De-Slop Humanization Layer (0 extra LLM calls when already natural) ─
    const allowedFactsCombined = [
      trimmedPostContext,
      postCaption,
      config.allowedFactsText,
      config.dmKnowledgeBase,
      config.customInstructions,
      config.linkUrl,
      ...(promoClassification.link_sharing_eligible && validPromotionalSubdomainUrl
        ? [validPromotionalSubdomainUrl]
        : []),
    ]
      .filter(Boolean)
      .join('\n');

    let deSlopApplied = false;
    let deSlopReasons: string[] = [];

    if (
      decision.action === 'AUTO_REPLY' &&
      sanitizedReply &&
      sanitizedReply !== 'SKIP'
    ) {
      const effectiveExpectedLanguage =
        multilingualPrefs.responseLanguage !== 'auto'
          ? multilingualPrefs.responseLanguage
          : effectiveLanguageCode;
      const effectiveExpectedScript: 'native' | 'romanized' | 'latin' =
        multilingualPrefs.writingScript === 'native'
          ? 'native'
          : multilingualPrefs.writingScript === 'romanized'
            ? 'romanized'
            : effectiveScript === 'native' || effectiveScript === 'mixed_script'
              ? 'native'
              : effectiveScript === 'romanized'
                ? 'romanized'
                : effectiveExpectedLanguage === 'en'
                  ? 'latin'
                  : 'romanized';
      const deSlopRes = await runDeSlopHumanizationLayer({
        groq: this.groq,
        replyText: sanitizedReply,
        commentText: comment.text,
        channel: 'comment',
        intent: decision.intent,
        sentiment: decision.sentiment,
        responseStrategy: decision.responseStrategy,
        languageCode: effectiveLanguageCode,
        detectedScript: effectiveScript,
        expectedLanguage: effectiveExpectedLanguage,
        expectedScript: effectiveExpectedScript,
        responseStyle: multilingualPrefs.responseStyle,
        brandPersona: config.brandPersona,
        customInstructions: config.customInstructions,
        threadChainingEnabled,
        allowedFactsText: allowedFactsCombined,
        recentReplies: newestRecentReplies,
        legacyClassification: decision.classification,
        sanitizeLinks: (text) =>
          sanitizeOutboundLinks(
            text,
            publicReplyAllowedSources,
            publicReplyFallbackUrl,
            { strictUnoolHosts }
          ),
      });
      sanitizedReply = deSlopRes.replyText;
      deSlopApplied = deSlopRes.deSlopApplied;
      deSlopReasons = deSlopRes.deSlopReasons;
      if (deSlopRes.llmCalled) {
        regenerationCount += 1;
      }
    }

    // Guarantee exact "unool.co" (never bare "unool") and energetic variety on AI/automation attribution comments
    if (decision.action === 'AUTO_REPLY' && isToolAttributionQuestion(comment.text)) {
      sanitizedReply = ensureUnoolCoAttributionReply(
        sanitizedReply,
        comment.text,
        newestRecentReplies
      );
    }

    // ── Apply Intent-Based Promotional Subdomain Link (Part 1 + 2 + 3) ───
    const composedPromo = composeEligiblePromotionalReply({
      replyText: sanitizedReply,
      classification: promoClassification,
      promotionalSubdomainUrl: validPromotionalSubdomainUrl,
      configuredLinkUrl: config.linkUrl,
      brandName: config.brandName,
      platform: config.platform,
      seed: comment.commentId || comment.text,
      recentReplies: newestRecentReplies,
    });
    sanitizedReply = composedPromo.replyText;
    const promotionalLinkResult: PromotionalLinkResult = composedPromo.result;

    if (
      isDmLinkDeliveryFlow &&
      sanitizedReply &&
      sanitizedReply !== 'SKIP' &&
      PUBLIC_REPLY_URL_REGEX.test(sanitizedReply)
    ) {
      sanitizedReply = ensureFollowerLinkPublicReply(
        sanitizedReply,
        newestRecentReplies,
        comment.text
      );
    }

    // Apply auto-reply & review flags deterministically
    const classified: ClassifiedComment = {
      ...raw,
      classification: decision.classification,
      confidence: decision.confidence,
      suggestedReply: sanitizedReply,
      suggestedDM: sanitizedDM,
      threadHook: threadChainingEnabled ? raw.threadHook : null,
      shouldAutoReply: decision.shouldAutoReply,
      shouldSendDM: isDmLinkDeliveryFlow,
      shouldFlagForReview: decision.shouldFlagForReview,
      detectedLanguage: effectiveLanguageCode,
      detectedScript: effectiveScript,
      isCodeMixed: effectiveIsCodeMixed,
      intent: decision.intent,
      secondaryIntent: decision.secondaryIntent,
      interpretation: decision.interpretation,
      emotion: decision.emotion,
      humorDetected: decision.humorDetected,
      humorType: decision.humorType,
      sarcasmMeaning: decision.sarcasmMeaning,
      customerExpectation: decision.customerExpectation,
      recommendedTone: decision.recommendedTone,
      sentiment: decision.sentiment,
      isSarcastic: decision.isSarcastic,
      sarcasmConfidence: decision.sarcasmConfidence,
      infoFoundInContext: decision.infoFoundInContext ?? null,
      responseStrategy: decision.responseStrategy,
      action: decision.action,
      requiresHumanReview: decision.requiresHumanReview,
      reviewReason: decision.reviewReason,
      translatedInterpretation: raw.translated_interpretation ?? null,
      deSlopApplied,
      deSlopReasons,
      regenerationCount,
      promotionalLink: promotionalLinkResult,
    };

    classified.shouldFlagForReview = resolveCommentReviewFlag(classified, config);
    if (isThreads) {
      classified.shouldSendDM = false;
      classified.suggestedDM = null;
    }

    // ── Final Quality & Safety Validation Gate ─────────────────────────────
    if (classified.suggestedReply && classified.suggestedReply !== 'SKIP') {
      const qualityEval = evaluateAiReplyQuality({
        replyText: classified.suggestedReply,
        inboundText: comment.text,
        channel: 'comment',
        modelConfidence: classified.confidence,
        allowedFactsText: allowedFactsCombined,
        recentReplies,
        minConfidencePct: config.aiConfidenceThreshold ?? 0,
        enforceStopOnLowQuality: Boolean(config.autoStopOnLowQuality),
        // Link / resource asks: the public reply only points to the DM, so its wording
        // must never block delivery of the link (public text is varied separately).
        isLinkDelivery: !isThreads && Boolean(classified.shouldSendDM),
      });
      classified.qualityScore = qualityEval.score;
      classified.qualityIssues = qualityEval.issues;
      classified.suggestedReply = qualityEval.cleanedReply;
      if (qualityEval.shouldStop && classified.shouldAutoReply) {
        classified.shouldAutoReply = false;
        classified.shouldSendDM = false;
        classified.shouldFlagForReview = true;
        classified.requiresHumanReview = true;
        classified.action = 'FLAG';
        classified.responseStrategy = 'HUMAN_REVIEW';
        classified.reviewReason = qualityEval.stopReason;
        classified.stoppedByQualityGate = true;
        classified.stopReason = qualityEval.stopReason;
        classified.reasoning = `${classified.reasoning} [AI Quality Gate Stopped: ${qualityEval.stopReason}]`;
        classified.promotionalLink = {
          ...promotionalLinkResult,
          link_sharing_eligible: false,
          shared: false,
          url: null,
          templateUsed: null,
          exclusion_reason: 'policy_skip_or_flag',
        };
      }
    }

    const structuredCandidate: StructuredCommentDecision = {
      ...decision.structuredOutput,
      response_strategy: classified.responseStrategy || decision.responseStrategy,
      action: classified.action || decision.action,
      reply:
        classified.action === 'AUTO_REPLY' &&
          classified.suggestedReply &&
          classified.suggestedReply !== 'SKIP'
          ? classified.suggestedReply
          : null,
      requires_human_review: Boolean(classified.requiresHumanReview || classified.shouldFlagForReview),
      review_reason: classified.reviewReason ?? decision.reviewReason ?? null,
    };
    const parsedStructured = StructuredCommentDecisionSchema.safeParse(structuredCandidate);
    classified.structuredOutput = parsedStructured.success
      ? parsedStructured.data
      : decision.structuredOutput;

    const apiLatencyMs = Date.now() - startMs;
    const rootCauseCategory = classifyCommentRootCause({
      stoppedByQualityGate: classified.stoppedByQualityGate,
      validationIssues: classified.qualityIssues,
      deSlopReasons: classified.deSlopReasons,
      intent: classified.intent,
      postCaptionAvailable: Boolean(postCaption && postCaption.trim()),
      failureReason: classified.stopReason ?? classified.reviewReason ?? null,
    });
    classified.apiLatencyMs = apiLatencyMs;
    classified.rootCauseCategory = rootCauseCategory;

    logger.info(
      'Comment automation pipeline completed',
      {
        ...buildCommentAutomationTelemetry({
          commentId: comment.commentId,
          platform: config.platform || 'instagram',
          detectedLanguage: effectiveLanguageCode,
          detectedScript: effectiveScript,
          isCodeMixed: effectiveIsCodeMixed,
          detectedIntent: classified.intent || decision.intent,
          secondaryIntent: classified.secondaryIntent ?? null,
          emotion: classified.emotion ?? null,
          sarcasmConfidence: classified.sarcasmConfidence ?? 0,
          responseStrategy: classified.responseStrategy || decision.responseStrategy,
          action: classified.action || decision.action,
          validationPassed: !classified.stoppedByQualityGate,
          validationIssues: classified.qualityIssues || [],
          regenerationCount,
          apiLatencyMs,
          failureReason: classified.stopReason ?? null,
          rootCauseCategory,
          promotionalIntentCategory: classified.promotionalLink?.intent_category,
          promotionalLinkEligible: classified.promotionalLink?.link_sharing_eligible,
          promotionalLinkShared: classified.promotionalLink?.shared,
          promotionalExclusionReason: classified.promotionalLink?.exclusion_reason,
        }),
      }
    );

    return classified;
  }

  /**
   * Classifies an inbound DM and generates a natural, human-sounding reply
   * powered by Groq. The AI responds as the real person behind the brand — never
   * as a bot or "representative". Handles greetings naturally, answers product
   * questions authentically, and gently steers off-topic messages back to the product
   * without revealing AI involvement. Supports up to 4 conversation turns per 24-hour window.
   */
  async classifyAndReplyDM(
    dm: DmEvent,
    config: AutomationConfig,
    conversationHistory: ConversationMessage[] = [],
    conversationTurn = 1,
    productName = 'UNOOL',
    isFollowing = true
  ): Promise<ClassifiedDM> {
    if (!config.dmAutoReplyEnabled) {
      return {
        classification: 'unrelated',
        confidence: 1,
        suggestedReply: '',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: false,
        reasoning: 'DM automation disabled',
      };
    }

    // Never generate a text DM reply for standalone emoji-only reactions (e.g. ❤️, 😍, 🔥)
    const emojiCheck = classifyStoryEmojiReaction(dm.text || '');
    if (emojiCheck.isEmojiOnly) {
      if (emojiCheck.sentiment === 'negative') {
        return {
          classification: 'negative',
          confidence: 0.95,
          suggestedReply: '',
          leadScore: 1,
          shouldAutoReply: false,
          shouldEscalate: true,
          reasoning: 'Negative emoji-only reaction — flagged for human review without auto-reply',
        };
      }
      return {
        classification: emojiCheck.sentiment === 'positive' ? 'greeting' : 'unrelated',
        confidence: 0.95,
        suggestedReply: '',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: false,
        reasoning: 'Emoji-only reaction — no text DM reply dispatched',
      };
    }

    // Short-circuit obvious social-media spam DMs (0 Groq calls)
    const dmSpamCheck = detectSocialSpamSignal(dm.text);
    if (dmSpamCheck.isSpam) {
      return {
        classification: 'spam',
        intent: 'SPAM',
        confidence: 0.98,
        suggestedReply: 'SKIP',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: false,
        reasoning: dmSpamCheck.reason || 'Deterministic spam DM detected.',
      };
    }

    // Never auto-reply to collaboration, sponsorship, or paid-promotion DMs — route to Triage "Collabs & Promotions"
    if (isCollabOrPromotionInquiry(dm.text)) {
      return {
        classification: 'question',
        confidence: 0.96,
        suggestedReply: '',
        leadScore: 2,
        shouldAutoReply: false,
        shouldEscalate: true,
        requiresHumanReview: true,
        reviewReason: COLLAB_PROMO_REASON,
        reasoning: COLLAB_PROMO_REASON,
      };
    }

    const brandName = productName || 'our product';
    const brandPersonaInstruction = config.brandPersona?.trim()
      ? `Brand Editorial Persona / Voice (adopt this tone & voice naturally): "${config.brandPersona.trim()}"`
      : '';
    // Use only the creator's configured link. Never fall back to the UNOOL platform URL —
    // that would send followers to the wrong product entirely.
    const targetLink = config.linkUrl?.trim() || null;
    const hasLink = !!targetLink;
    const currentTurn = Math.max(1, conversationTurn);

    const priorAiReplies = conversationHistory
      .filter((m) => m.role === 'assistant' && m.text && m.text !== 'SKIP')
      .map((m) => m.text)
      .reverse();
    const allRecentDmReplies = Array.from(
      new Set([
        ...priorAiReplies,
        ...(Array.isArray(config.recentReplies) ? config.recentReplies : [])
          .filter((r): r is string => typeof r === 'string' && r.trim().length > 0 && r !== 'SKIP')
          .map((r) => r.trim()),
      ])
    ).slice(0, 12);

    const dmAccountLabel =
      config.platform === 'facebook' ? 'Facebook Page' : 'Instagram account';
    const dmChannelLabel =
      config.platform === 'facebook' ? 'Facebook Messenger' : 'Instagram DMs';
    const dmReplyAngle = pickDmReplyAngle(
      `${dm.messageId || ''}:${dm.text}`,
      allRecentDmReplies.length
    );
    const recentDmBlock =
      allRecentDmReplies.length > 0
        ? allRecentDmReplies.map((r, i) => `  ${i + 1}. "${r}"`).join('\n')
        : '  (none yet)';

    // Format previous conversation turns so Groq maintains memory and avoids repetition
    const formattedHistory =
      conversationHistory && conversationHistory.length > 0
        ? conversationHistory
          .slice(-10)
          .map((msg) => `${msg.role === 'user' ? 'Follower' : 'You'}: "${msg.text}"`)
          .join('\n')
        : '(No previous messages — this is the first turn in this DM interaction)';

    const dmTruthCorpus = [
      config.dmKnowledgeBase,
      config.postContext,
      config.allowedFactsText,
      config.customInstructions,
    ]
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .join('\n')
      .trim();

    // Deterministic guard: never call the LLM to improvise answers to personal creator questions
    // when the creator has not configured any Knowledge Repository or Post Context.
    if (isPersonalCreatorQuestion(dm.text) && !dmTruthCorpus) {
      const reason =
        'Personal question about the creator — no DM Knowledge Repository or Post Context configured. Routed to Triage for human review.';
      return {
        classification: 'question',
        confidence: 0.95,
        suggestedReply: '',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: true,
        requiresHumanReview: true,
        infoFoundInContext: false,
        reviewReason: reason,
        reasoning: reason,
      };
    }

    const multilingualPrefs = normalizeMultilingualPreferences({
      responseLanguage: config.responseLanguage,
      responseStyle: config.responseStyle,
      writingScript: config.writingScript,
    });
    const dmLangCtx = deriveConversationLanguageContext(dm.text, conversationHistory, multilingualPrefs);

    // Deterministic guard: never let the LLM answer general/encyclopedia definitions
    // ("define machine learning", "ppython means", "what is X") from pretrained knowledge
    // when the subject is missing from the DM Knowledge Repository / Post Context.
    const offContextDef = isOffContextDefinitionQuestion(dm.text, dmTruthCorpus, productName);
    if (offContextDef.isOffContext) {
      const reason = `Definition or general-knowledge question about "${offContextDef.subject}" is not present in the DM Knowledge Repository or Post Context — routed to Triage for human review.`;
      return {
        classification: 'question',
        intent: 'QUESTION',
        confidence: 0.95,
        suggestedReply: '',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: true,
        requiresHumanReview: true,
        infoFoundInContext: false,
        reviewReason: reason,
        reasoning: `${reason} [Grounding Guard: Definition not present in provided knowledge base]`,
        detectedLanguage: dmLangCtx.primary_language,
        detectedScript: dmLangCtx.detected_script,
        isCodeMixed: dmLangCtx.is_code_mixed,
      };
    }

    const knowledgeParts: string[] = [];
    if (config.dmKnowledgeBase?.trim()) {
      knowledgeParts.push(`DM Knowledge Repository:\n${config.dmKnowledgeBase.trim()}`);
    }
    if (config.postContext?.trim()) {
      knowledgeParts.push(
        `Account Post Context (general catalog/post background — do NOT assume this DM sender referenced a specific post unless they explicitly mention it in Recent Conversation History):\n${config.postContext.trim()}`
      );
    }
    const productKnowledge =
      knowledgeParts.length > 0
        ? knowledgeParts.join('\n\n')
        : '(No product knowledge configured by the account owner. Do NOT invent products, personal details, locations, or links. Flag personal or factual questions for human review.)';

    // dmWelcomeMessage & dmTemplate: inject into prompt for Turn 1
    const welcomeText = config.dmWelcomeMessage?.trim();
    const templateText = config.dmTemplate?.trim();
    const dmWelcomeInstruction =
      currentTurn === 1 && welcomeText
        ? `WELCOME MESSAGE (Turn 1): Naturally weave this welcome message into your opening Turn 1 reply (keep it warm and authentic): "${welcomeText}"`
        : '';
    const dmTemplateInstruction = templateText
      ? `TEMPLATE FOR FIRST MESSAGE (Turn 1): If this is the very first message (Turn 1), you MUST start your reply with this exact template text then continue naturally: "${templateText}"`
      : '';
    const dmMultilingualBlock = buildMultilingualPromptBlock(dmLangCtx, 'dm', multilingualPrefs);
    const adaptiveDmContext = config.creatorVoiceContext?.trim()
      ? `\n${config.creatorVoiceContext.trim()}\n`
      : '';

    const prompt = `You are ${brandName} — the real person behind this ${dmAccountLabel} — responding directly to a DM.
Write naturally in the creator's warm, direct, human voice — NEVER sound robotic ("hardwired", "representative", "as an AI language model").
Exception: if the follower directly asks whether an AI/bot/automation is helping reply (e.g. "Is there any AI talking to me?", "I thought AI", "is this a bot?"), NEVER lie or deny it ("Nope, just me typing back") — follow the warm, honest unool.co referral rule in Section 3 below.
Write exactly the way a real, busy, warm, and direct human would type in ${dmChannelLabel}.

═══════════════════════════════════════════════════════════
CONVERSATION CONTEXT & PROGRESSION
═══════════════════════════════════════════════════════════
Current Turn: Turn ${currentTurn} of 4 (24-hour DM window)
Brand / Account: ${brandName}
Creative Vibe / Angle for THIS reply: ${dmReplyAngle}
${brandPersonaInstruction ? `${brandPersonaInstruction}\n` : ''}Follower Relationship: ${isFollowing ? 'Confirmed Follower (follows our account)' : 'Visitor (not yet following)'}
${hasLink ? `Creator's product link (share this when asked): ${targetLink}` : 'NO PRODUCT LINK CONFIGURED — do NOT share any URL. If asked for a link, ask a clarifying question instead (e.g. "which one are you looking for?" or "tell me more about what you need!").'}
${config.customInstructions ? `Owner's personal instructions: "${config.customInstructions}"` : ''}
${dmWelcomeInstruction ? dmWelcomeInstruction : ''}
${dmTemplateInstruction ? dmTemplateInstruction : ''}${adaptiveDmContext}${dmMultilingualBlock}

RECENT DM REPLIES ALREADY SENT (STRICTLY FORBIDDEN TO REPEAT ANY OPENING, PHRASE, OR QUESTION):
${recentDmBlock}

Recent Conversation History:
${formattedHistory}

New DM from @${dm.senderUsername || dm.senderId}: "${dm.text}"

Product & Brand Knowledge:
${productKnowledge}

═══════════════════════════════════════════════════════════
STRICT GROUNDING & ANTI-HALLUCINATION RULES (NON-NEGOTIABLE)
═══════════════════════════════════════════════════════════
- ONLY state facts explicitly written in DM Knowledge Repository (Product & Brand Knowledge), Post Context, or Creator's Configured Link / Instructions.
- NEVER invent or roleplay personal whereabouts, cities, studios, birthplaces, travel, daily activities, relationships, prices, specs, materials, or shipping policies (e.g. NEVER say "I'm in my Mumbai studio", "born in Paris", "juggling a few projects", etc. unless explicitly written in the supplied knowledge).
- If the DM asks a personal question about the creator (where they are, which studio/city/country, what they're doing, biography, age, personal life), an informational/factual question (product specs, location, contact info, shipping, pricing, availability, schedule), OR a general textbook/encyclopedia definition ("define X", "what is X", "X means") whose answer is NOT explicitly present in the supplied Knowledge Repository or Post Context:
  * Set "info_found_in_context": false, "requires_human_review": true, "shouldAutoReply": false, "shouldEscalate": true, "suggestedReply": "", "review_reason": "<short reason>".
- If the answer IS explicitly present in the supplied Knowledge Repository or Post Context, set "info_found_in_context": true and answer using only those exact facts.
- CLARIFICATION BEFORE LINK RULE: If the follower uses a vague/unspecified reference like "I need that one", "I want this", "send me that", or a standalone bare "link" / "send link" WITHOUT naming which product/post/item they want (and Recent Conversation History does not already identify a specific item), DO NOT share ${hasLink ? targetLink : 'any link'}, guess a product, or flag for review. Ask ONE short, warm clarifying question first (no URL) asking which specific post/item/product they mean. Once they clarify: if that item/detail IS explicitly in DM Knowledge Repository or Account Post Context, answer/share the relevant link; if it is NOT in your knowledge base, DO NOT guess — set "info_found_in_context": false, "requires_human_review": true, "shouldAutoReply": false, "shouldEscalate": true, "suggestedReply": "".
- STRICT HISTORY TRUTH RULE: NEVER claim the follower "described", "mentioned", "shared details about", or "discussed" any item or spec unless those exact details literally appear in Recent Conversation History above.

═══════════════════════════════════════════════════════════
HOW TO WRITE (CRITICAL — READ CAREFULLY)
═══════════════════════════════════════════════════════════
1. SOUND LIKE A REAL PERSON (UNDERSTAND FIRST, DECIDE SECOND, RESPOND THIRD):
   - First interpret what the sender actually meant (literal vs implied meaning, sarcasm, frustration, primary & secondary intent) before replying.
   - Magnetic, crunchy, sharp-witted, humorously sarcastic, and effortlessly playful-flirty on casual/greeting/playful turns — like a viral founder or creator typing from their phone (classy and charming, NEVER rude, insulting, creepy, or cringe). Never let brand personality override intent (stay empathetic/serious/escalate on real complaints, support issues, refund/payment/delivery disputes, threats, or medical/legal/financial issues).
   - Short and mobile-native: 1 to 3 sentences max. 1 or 2 natural emojis max. No emoji walls.
   - ZERO corporate boilerplate: never say "Thank you for reaching out", "Thank you for sharing your thoughts!", "We truly appreciate your feedback.", "We're delighted to hear that!", "That's a great question!", "We understand your concern.", "We value your support.", "I hope this helps", "Feel free to reach out for further assistance", "Let me know if you need anything else", "Let me know if you need any more info", or "I'm here to assist you".
   - Strip all AI slop: "delve", "leverage", "seamlessly", "game-changer", "robust", "transformative", "elevate", "tapestry".
   - Never fabricate product durability, material, warranty, care claims, prices, or offers not present in Product & Brand Knowledge.

2. GREETINGS — UNIQUE, HUMAN & INTERACTIVE (ZERO CANNED TEMPLATES):
   - If someone says "Hi", "Hey", "Hlo", "Hey hi", "Yo", "What's up" or similar: respond warmly, uniquely, and interactively. Mirror their exact energy/slang/rhythm in a fresh way every single time.
   - DO NOT immediately push product on a greeting. Just react to their vibe like a real person and ask one light, playful, specific, or genuinely curious question to spark a real two-way chat.
   - STRICTLY FORBIDDEN canned openings and questions — NEVER use: "Good to hear from you", "Great to hear from you", "What's on your mind?", "Great to connect", "Hey hey! What's up?", or "How can I help you today?".
   - NEVER repeat the same greeting pattern, opening words, or question across consecutive turns or across different followers (check RECENT DM REPLIES ALREADY SENT above).

3. PRODUCT QUESTIONS & TOOL ATTRIBUTION — ANSWER NATURALLY WITH CURIOSITY LOOPS:
   - TOOL / AI AUTOMATION / CONTENT PUBLISHING ATTRIBUTION (STRICT BOUNDARY): ONLY when they ask about or notice AI/automation (auto-replies, DM/comment automation, bots, "Is there any AI talking to me?", "I thought AI", "Are you using any automation tool?", "Ai right .. automation", "is this AI?", "auto reply?", "dm automation", "bot right?", "which AI?"), content publishing/scheduling/cross-posting ("which tool for content publishing?", "what scheduler do you use?"), or Unool itself:
     * NEVER lie or deny it (NEVER say "Nope, just me typing back" or "lol nah, just me").
     * NEVER claim Unool runs everything or handles your whole account.
     * Reply warmly and honestly as the creator — casually refer to using exact **unool.co** as a helpful quick assist so nobody gets left waiting while you still personally stay in the loop / jump in whenever needed, leaving a positive impression for you, the follower, and **unool.co** (NEVER bare "unool", NO generic templates, NO ad-copy slogans like "Powered by...", "shouldAutoReply": true, "shouldEscalate": false).
     * NEVER mention "unool.co" on normal compliments, general product questions, video/photo editing or AI-video-creation questions, or unrelated chats.
   - Answer questions about ${brandName} like you built it and love it.
   - ${hasLink ? `STRICT LINK RULE: ONLY share the link (${targetLink}) when the follower EXPLICITLY asks for a link, URL, website, price, product details, or how to buy/order. NEVER share any link or say "Here's the link you asked for" on greetings or casual chat (e.g. "hey", "hey gurl", "whats u", "how are you").` : 'If asked for a link, DO NOT send any URL. Ask a warm clarifying question: "Which of my things are you after? Want to make sure I send you the right one!"'}
   - COLLABS & PROMOTIONS RULE: If the follower pitches a collaboration, sponsorship, paid promotion, brand deal, shoutout, PR package, or joint video/reel/post, DO NOT reply — set "shouldAutoReply": false, "shouldEscalate": true, "requires_human_review": true, "suggestedReply": "", "review_reason": "${COLLAB_PROMO_REASON}".
   - Curiosity Loop / Hook: Unless it is the final 4th turn or spam/harmful, every reply on product turns should end with an engaging question or curiosity gap to keep the conversation going naturally.

4. OFF-TOPIC QUESTIONS & ANTI-LOOP RULE:
   - ONLY redirect obvious general-world trivia (weather, homework, sports scores, politics, random trivia) — NEVER treat personal creator questions (where you are, studio, city, bio, daily activity) or unanswered business/product questions as casual chat/deflection. Flag those with info_found_in_context=false, requires_human_review=true, shouldAutoReply=false, shouldEscalate=true, suggestedReply="".
   - For genuine general-world trivia only:
   - DO NOT answer the off-topic question.
   - Redirect casually and warmly — like a human who just doesn't know that stuff: "Ha, not my department! But hey, while I have you..."
   - NEVER say "I'm hardwired for", "I only know about", "I'm an AI", "my brain is for X", or anything that sounds robotic.
   - Examples of natural human redirections:
     * User: "What's the weather in New York?" → "Ha, I wish I had time to check the weather 😄 Been heads-down on [brandName] all day. What brought you here — something you're working on?"
     * User: "Help me with my homework" → "Ha not really my thing! I'm way more useful when it comes to [brandName] stuff 😄 What can I help you with there?"
     * User: "Who's winning the elections?" → "Honestly I've been so deep in building mode I'm the last person to ask 😅 What's going on with you though — something I can actually help with?"
   - ANTI-LOOP DEFLECTION CAP: Check conversation history above. If you have already redirected them away from off-topic subjects 2 or more times in this conversation, DO NOT keep deflecting in circles!
     After 2 redirections, warmly sign off: "Honestly, I'm heads-down focusing on [brandName] right now! If you ever have any questions on that, I'm here. Otherwise I'll let our team take it from here 😊"
     Return classification="unrelated", shouldAutoReply=false, shouldEscalate=true.

5. EMOTION MIRRORING (CRITICAL):
   - READ the energy of the follower's message before replying.
   - Excited/hype message → match with high energy, exclamation, enthusiasm.
   - Calm/curious message → match with measured, thoughtful, slightly warmer tone.
   - Frustrated/negative message → open with empathy first ("That sounds genuinely frustrating—"), lower temperature, never escalate.
   - Confused message → be clear and reassuring, no jargon.
   - NEVER reply with generic enthusiasm to a frustrated or confused user.

6. EMOTIONAL HOOK RULE (Turn 1 only):
   - On the VERY FIRST message (Turn 1), before anything else, acknowledge what the user is FEELING or trying to achieve, not just what they asked.
   - Example: If they ask "How does pricing work?", don't start with "Great question!"—start with "Sounds like you're evaluating if this fits your budget—totally fair." Then answer.

═══════════════════════════════════════════════════════════
MULTI-TURN CONVERSATION ROADMAP
═══════════════════════════════════════════════════════════
- Turn 1 (Opening): Warm, human, get to know them. For greetings, just say hi back and ask a genuine question. Don't push product yet.
- Turns 2–3 (Engagement & Value): Naturally bring in helpful insight and product value. Answer questions clearly and keep it conversational.
- Turn 4 (Wrap-up): Warm sign-off, invite them to reach out or let them know our team can help further (only share ${hasLink ? targetLink : 'a link'} if they explicitly ask for it).

═══════════════════════════════════════════════════════════
CLASSIFICATION CATEGORIES
═══════════════════════════════════════════════════════════
- "greeting": Simple opener — "Hi", "Hey", "Hello", "What's up", emoji wave. Respond warmly as a person. No product push yet.
- "question": Genuine question about the product, features, pricing, or getting started.
- "link_request": Asking for the link, URL, access, or how to sign up.
  ${hasLink ? `ONLY share the creator's link ("${targetLink}") if the follower has specified what item/product they want (or explicitly asked for the main store/website link). If they just say "I need that one" or "send me that" with no product identified in the message or history, ask ONE warm clarifying question first with NO URL.` : 'NO link configured — ask a friendly clarifying question instead (e.g. "Which of my things are you looking for? I want to make sure I send you the right one 😊"). NEVER send any URL.'}
- "purchase_intent": Inquiring about plans, pricing, or buying.
  ${hasLink ? `ONLY share the creator's link ("${targetLink}") if the follower has specified what item/product they want. If the item is unspecified, ask which item they mean first with NO URL.` : 'NO link configured — ask what they are interested in and offer to share more details personally.'}
- "support": Legitimate technical issue or complaint about their account.
- "negative": Angry criticism, insults, disgust, or rhetorical insulting questions about the product (even if phrased as a question like "Do you only sell such pathetic/trash shirts?" or in Telugu/Hindi such as "ఇలాంటి దరిద్రమైన షర్ట్స్ ఏ దొరుకుతాయా?"). NEVER classify insulting/sarcastic criticism as "question" and NEVER send a cheerful sales pitch or smiling emoji (😊). Note: [Voice Note] transcripts may have minor phonetic speech-to-text typos (e.g. శేర్ట్సే for షర్ట్స్, చత for చెత్త) — judge intent from the spoken meaning. (Respond with empathy, offer to help personally).
- "unrelated": Off-topic question. (Redirect warmly and naturally — no robotic deflection).
- "spam": Bot links, scams, crypto spam. (Set suggestedReply to "SKIP" and shouldAutoReply to false).
- "harmful": Harassment, threats, abuse. (Set suggestedReply to "SKIP", shouldAutoReply to false, shouldEscalate to true).

LEAD SCORING:
- 0: Casual chat, greeting, or off-topic
- 1: Warm — asked a genuine product question
- 2: Hot — requested link, asked about pricing, mentioned team/business
- 3: Ready to buy — asked for checkout, invoice, or how to pay

Return ONLY valid JSON:
{
  "language": "English|Telugu|Hindi|Tamil|Kannada|Malayalam|Bengali|Marathi|...",
  "script": "Latin|Romanized|Native|Mixed",
  "classification": "greeting|question|link_request|purchase_intent|support|negative|unrelated|spam|harmful",
  "intent": "APPRECIATION|COMPLIMENT|QUESTION|PRODUCT_INQUIRY|PRICE_INQUIRY|PURCHASE_INTENT|INFORMATION_SEEKING|GREETING|GENERAL_OBSERVATION|GENERAL_CONVERSATION|HUMOR|SARCASM|CONSTRUCTIVE_FEEDBACK|NEGATIVE_FEEDBACK|COMPLAINT|FRUSTRATION|PROVOCATION|SPAM|ABUSE_OR_HARASSMENT|SENSITIVE_ISSUE|AMBIGUOUS",
  "secondary_intent": null,
  "interpretation": "concise meaning of what the sender actually intends before replying",
  "sentiment": "POSITIVE|NEUTRAL|NEGATIVE|MIXED",
  "is_sarcastic": false,
  "sarcasm_confidence": 0.0,
  "confidence": 0.94,
  "info_found_in_context": null,
  "requires_human_review": false,
  "review_reason": null,
  "suggestedReply": "the DM reply text (empty string if flagged for review, or SKIP)",
  "leadScore": 0-3,
  "shouldAutoReply": true/false,
  "shouldEscalate": true/false,
  "reasoning": "1-sentence explanation"
}`;

    const isNonEnglishDm =
      dmLangCtx.primary_language !== 'en' ||
      dmLangCtx.is_code_mixed ||
      dmLangCtx.has_non_ascii_script ||
      multilingualPrefs.responseLanguage !== 'auto';
    const dmSystemPrompt = `You are ${brandName}'s native multilingual social DM assistant replying like the real creator on ${dmChannelLabel}. Understand regional slang, phonetic SMS spellings, code-switching (Tenglish, Hinglish, Tanglish, Kanglish, Manglish, Banglish, Minglish), and implied intent in "interpretation" BEFORE drafting "suggestedReply". Match the follower's exact language and script naturally (never literal Google-Translate phrasing, never switch script unexpectedly). Output strict JSON only.`;
    const result = await this.groq.generateObject(prompt, dmClassificationSchema, {
      systemPrompt: dmSystemPrompt,
      temperature: isNonEnglishDm ? 0.68 : 0.9,
      maxTokens: 1800,
      skipCache: true,
    });

    if (!result.ok) {
      logger.error('DM classification failed', {
        error: result.error instanceof Error ? result.error : new Error(result.error?.message || String(result.error)),
        messageId: dm.messageId,
      });
      if (isToolAttributionQuestion(dm.text)) {
        return {
          classification: 'question',
          confidence: 0.9,
          suggestedReply: ensureUnoolCoAttributionReply('', dm.text, allRecentDmReplies),
          leadScore: 1,
          shouldAutoReply: true,
          shouldEscalate: false,
          reasoning: 'Handled AI/tool attribution question with warm unool.co referral.',
          detectedLanguage: dmLangCtx.primary_language,
          detectedScript: dmLangCtx.detected_script,
          isCodeMixed: dmLangCtx.is_code_mixed,
        };
      }
      return {
        classification: 'unrelated',
        confidence: 0,
        suggestedReply: '',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: config.dmEscalationEnabled ?? true,
        reasoning: sanitizeTriageRationale(`DM classification failed: ${result.error.message}`, {
          channel: 'dm',
        }),
        detectedLanguage: dmLangCtx.primary_language,
        detectedScript: dmLangCtx.detected_script,
        isCodeMixed: dmLangCtx.is_code_mixed,
      };
    }

    const rawDm = result.value;
    const dmLlmLangCode = mapLanguageNameToCode(rawDm.language);
    let effectiveDmLang = dmLangCtx.primary_language;
    let effectiveDmScript = dmLangCtx.detected_script;
    let effectiveDmCodeMixed = dmLangCtx.is_code_mixed;
    if (
      multilingualPrefs.responseLanguage === 'auto' &&
      effectiveDmLang === 'en' &&
      dmLlmLangCode &&
      dmLlmLangCode !== 'en' &&
      dmLlmLangCode !== 'unknown'
    ) {
      effectiveDmLang = dmLlmLangCode;
      if (effectiveDmScript === 'latin' || effectiveDmScript === 'unknown') {
        effectiveDmScript = 'romanized';
        effectiveDmCodeMixed = true;
      }
    }

    const isSensitiveDm =
      isSensitiveOrDisputeMessage(dm.text) ||
      rawDm.intent === 'SENSITIVE_ISSUE' ||
      rawDm.intent === 'ABUSE_OR_HARASSMENT' ||
      rawDm.classification === 'harmful';
    const hasNegativeCriticismCue = hasGenuineComplaintOrNegativeCue(dm.text);

    const classifiedDm: ClassifiedDM = {
      ...rawDm,
      detectedLanguage: effectiveDmLang,
      detectedScript: effectiveDmScript,
      isCodeMixed: effectiveDmCodeMixed,
      intent: isSensitiveDm && rawDm.intent !== 'ABUSE_OR_HARASSMENT' ? 'SENSITIVE_ISSUE' : rawDm.intent,
      secondaryIntent: rawDm.secondary_intent ?? null,
      interpretation: rawDm.interpretation ?? null,
      sentiment: isSensitiveDm ? 'NEGATIVE' : rawDm.sentiment,
      isSarcastic: isSensitiveDm ? false : Boolean(rawDm.is_sarcastic),
      sarcasmConfidence: isSensitiveDm ? 0 : (rawDm.sarcasm_confidence ?? 0),
      infoFoundInContext: rawDm.info_found_in_context ?? null,
      requiresHumanReview: rawDm.requires_human_review ?? false,
      reviewReason: rawDm.review_reason ?? null,
    };

    const isDmToolAsk = isToolAttributionQuestion(dm.text);

    if (isSensitiveDm) {
      classifiedDm.shouldAutoReply = false;
      classifiedDm.shouldEscalate = true;
      classifiedDm.requiresHumanReview = true;
      classifiedDm.reasoning = `${classifiedDm.reasoning} [Safety Escalation: sensitive medical/legal/payment/refund/delivery dispute]`;
    } else if (
      hasNegativeCriticismCue &&
      rawDm.classification !== 'harmful' &&
      rawDm.classification !== 'spam'
    ) {
      classifiedDm.classification = 'negative';
      classifiedDm.sentiment = 'NEGATIVE';
      classifiedDm.isSarcastic = false;
      classifiedDm.sarcasmConfidence = 0;
      classifiedDm.leadScore = Math.min(classifiedDm.leadScore ?? 0, 1);
      if (
        !['COMPLAINT', 'NEGATIVE_FEEDBACK', 'FRUSTRATION', 'SENSITIVE_ISSUE', 'ABUSE_OR_HARASSMENT'].includes(
          String(classifiedDm.intent || '')
        )
      ) {
        classifiedDm.intent = 'NEGATIVE_FEEDBACK';
      }

      const llmMissedNegative =
        rawDm.classification !== 'negative' && rawDm.sentiment !== 'NEGATIVE';
      if (llmMissedNegative) {
        classifiedDm.suggestedReply = 'SKIP';
        classifiedDm.shouldAutoReply = false;
        classifiedDm.shouldEscalate = config.dmEscalationEnabled ?? true;
        classifiedDm.reasoning = `${classifiedDm.reasoning} [Negative Criticism Guard: overrode ${rawDm.classification} -> negative and routed to Triage instead of sending mismatched reply]`;
      } else if ((config.flagNegative ?? true) && (config.dmEscalationEnabled ?? true)) {
        classifiedDm.shouldEscalate = true;
      }
    } else if (
      isDmToolAsk &&
      rawDm.classification !== 'spam' &&
      rawDm.classification !== 'harmful'
    ) {
      classifiedDm.shouldAutoReply = true;
      classifiedDm.shouldEscalate = false;
      classifiedDm.suggestedReply = ensureUnoolCoAttributionReply(
        classifiedDm.suggestedReply,
        dm.text,
        allRecentDmReplies
      );
    }

    if (!isDmToolAsk) {
      if (rawDm.info_found_in_context === false || rawDm.requires_human_review === true) {
        const missingReason =
          rawDm.review_reason ||
          'Requested information is not explicitly present in the DM Knowledge Repository or Post Context — routed to Triage for human review.';
        classifiedDm.shouldAutoReply = false;
        classifiedDm.shouldEscalate = true;
        classifiedDm.requiresHumanReview = true;
        classifiedDm.infoFoundInContext = false;
        classifiedDm.reviewReason = missingReason;
        classifiedDm.suggestedReply = '';
        classifiedDm.reasoning = `${classifiedDm.reasoning} [Grounding Guard: ${missingReason}]`;
      } else if (isPersonalCreatorQuestion(dm.text) && rawDm.info_found_in_context !== true) {
        const personalReason =
          rawDm.review_reason ||
          'Personal question about the creator not explicitly covered in the DM Knowledge Repository or Post Context — routed to Triage for human review.';
        classifiedDm.shouldAutoReply = false;
        classifiedDm.shouldEscalate = true;
        classifiedDm.requiresHumanReview = true;
        classifiedDm.infoFoundInContext = false;
        classifiedDm.reviewReason = personalReason;
        classifiedDm.suggestedReply = '';
        classifiedDm.reasoning = `${classifiedDm.reasoning} [Personal Question Guard: ${personalReason}]`;
      }
    }

    if (
      classifiedDm.classification === 'negative' &&
      (config.flagNegative ?? true)
    ) {
      classifiedDm.shouldAutoReply = false;
      classifiedDm.shouldEscalate = true;
    }

    const allowedDmSources = [
      targetLink,
      config.customInstructions,
      config.dmTemplate,
      config.dmKnowledgeBase,
      config.dmWelcomeMessage,
      config.allowedFactsText,
    ];
    classifiedDm.suggestedReply = sanitizeOutboundLinks(
      classifiedDm.suggestedReply,
      allowedDmSources,
      targetLink
    );

    const hasAttachedContext = Boolean(dm.storyId || dm.storyUrl);
    const isUnspecifiedRef = isUnspecifiedDeicticProductRequest(dm.text, conversationHistory, {
      hasAttachedPostOrStoryContext: hasAttachedContext,
    });
    const isBareLinkAsk =
      !isUnspecifiedRef &&
      isBareUnspecifiedLinkRequest(dm.text, conversationHistory, {
        hasAttachedPostOrStoryContext: hasAttachedContext,
      });
    const hasPriorProductCtx = hasSubstantiveConversationContext(conversationHistory);

    // Deterministic Clarification-Before-Link Guard:
    // - For vague demonstrative asks ("I need that one", "send me that"), always ask for
    //   clarification instead of guessing a link, fabricating context, or flagging.
    // - For bare standalone link asks ("link", "send link"), if the LLM refused/skipped/flagged
    //   or fabricated prior context, ask which post/item they want instead of silently flagging SKIP.
    //   If the LLM returned a grounded configured link (shouldAutoReply=true), let it deliver.
    if (
      (isUnspecifiedRef || isBareLinkAsk) &&
      !isDmToolAsk &&
      classifiedDm.classification !== 'spam' &&
      classifiedDm.classification !== 'harmful' &&
      classifiedDm.classification !== 'negative'
    ) {
      const replyText = (classifiedDm.suggestedReply || '').trim();
      const hasUrlOrLinkPitch =
        /https?:\/\/|www\./i.test(replyText) ||
        /\b(?:here'?s\s+the\s+link|link\s+to\s+order|link\s+you\s+asked\s+for|check\s+out\s+this\s+link|dropping\s+the\s+link|sending\s+the\s+link)\b/i.test(
          replyText
        );
      const hasFabricatedRef = hasFabricatedConversationReference(replyText);
      const isEmptyOrFlagged = !replyText || replyText === 'SKIP' || !classifiedDm.shouldAutoReply;

      const shouldClarify = isUnspecifiedRef
        ? hasUrlOrLinkPitch || hasFabricatedRef || isEmptyOrFlagged
        : isEmptyOrFlagged || hasFabricatedRef;

      if (shouldClarify) {
        classifiedDm.classification = 'question';
        classifiedDm.intent = 'AMBIGUOUS';
        classifiedDm.shouldAutoReply = true;
        classifiedDm.shouldEscalate = false;
        classifiedDm.requiresHumanReview = false;
        classifiedDm.leadScore = Math.min(classifiedDm.leadScore ?? 1, 1);
        const isBareLinkMsg = /\b(?:link|links|url)\b|(?:లింక్|लिंक)/i.test(dm.text);
        if (isBareLinkMsg) {
          const linkClarifyOptions = [
            "Which post or item are you looking for the link to? Tell me the name or share the post and I'll send the right one over 😊",
            'Happy to send it over! Which post or product link are you looking for?',
            "Sure thing — which post or item's link do you need?",
            "Got you! Just let me know which post or product you're after so I send the right link 😊",
          ];
          const recentLower = new Set(allRecentDmReplies.map((r) => r.trim().toLowerCase()));
          const unusedOptions = linkClarifyOptions.filter((opt) => !recentLower.has(opt.toLowerCase()));
          const pool = unusedOptions.length > 0 ? unusedOptions : linkClarifyOptions;
          const seed = `${dm.messageId || ''}:${dm.text}`;
          let hash = 0;
          for (let i = 0; i < seed.length; i++) {
            hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
          }
          classifiedDm.suggestedReply = pool[hash % pool.length];
        } else {
          classifiedDm.suggestedReply =
            'Which item or product are you looking for? Tell me the name or share the post so I can help with the right one 😊';
        }
        classifiedDm.reasoning = `${classifiedDm.reasoning} [Clarification Guard: unspecified reference — asked for clarification before sharing any link]`;
      }
    }

    // Deterministic Fabricated History Guard:
    // Block AI claims that the follower "described"/"shared"/"discussed" details when there is
    // no substantive prior product context in the conversation history.
    if (
      !isUnspecifiedRef &&
      !isBareLinkAsk &&
      !hasPriorProductCtx &&
      !hasAttachedContext &&
      classifiedDm.shouldAutoReply &&
      classifiedDm.suggestedReply &&
      classifiedDm.suggestedReply !== 'SKIP' &&
      hasFabricatedConversationReference(classifiedDm.suggestedReply)
    ) {
      const fabricatedReason =
        'AI attempted to reference prior product details not present in conversation history — flagged for human review.';
      classifiedDm.shouldAutoReply = false;
      classifiedDm.shouldEscalate = true;
      classifiedDm.requiresHumanReview = true;
      classifiedDm.infoFoundInContext = false;
      classifiedDm.suggestedReply = '';
      classifiedDm.reviewReason = fabricatedReason;
      classifiedDm.reasoning = `${classifiedDm.reasoning} [Fabricated History Guard: blocked ungrounded claim about prior discussion]`;
    }

    // Deterministic unsolicited-link guard: never send a product URL or "here's the link you asked for"
    // on greetings/casual chat when the follower did not explicitly ask for a link, price, or product.
    if (
      classifiedDm.shouldAutoReply &&
      !isDmToolAsk &&
      !isExplicitDmLinkOrPurchaseAsk(dm.text) &&
      classifiedDm.suggestedReply &&
      classifiedDm.suggestedReply !== 'SKIP'
    ) {
      const dmReplyHasUrl = /https?:\/\/|www\./i.test(classifiedDm.suggestedReply);
      const dmReplyHasUnsolicitedLinkPhrase =
        /\b(?:here'?s\s+the\s+link|link\s+you\s+asked\s+for|check\s+out\s+this\s+link|dropping\s+the\s+link|sending\s+the\s+link)\b/i.test(
          classifiedDm.suggestedReply
        );
      if (dmReplyHasUrl || dmReplyHasUnsolicitedLinkPhrase) {
        const stripped = classifiedDm.suggestedReply
          .replace(/https?:\/\/[^\s)"'<>]+|www\.[^\s)"'<>]+/gi, '')
          .replace(
            /(?:hey[!.,]?\s*)?(?:here'?s\s+the\s+link(?:\s+you\s+asked\s+for)?|check\s+out\s+this\s+link|dropping\s+the\s+link|sending\s+the\s+link)\s*[→:\-—–,.!]*/gi,
            ''
          )
          .replace(/[→]+/g, '')
          .replace(/\s{2,}/g, ' ')
          .trim();
        const remainingWords = stripped.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
        classifiedDm.suggestedReply =
          remainingWords.length >= 4
            ? stripped
            : pickVariedCasualDmFallback(`${dm.messageId || ''}:${dm.text}`, allRecentDmReplies);
        if (classifiedDm.classification === 'link_request' || classifiedDm.classification === 'purchase_intent') {
          classifiedDm.classification = 'greeting';
          classifiedDm.leadScore = 0;
        }
        classifiedDm.reasoning = `${classifiedDm.reasoning} [Unsolicited Link Guard: stripped unrequested link]`;
      }
    }

    const dmFactsCorpus = [
      config.dmKnowledgeBase,
      config.postContext,
      config.allowedFactsText,
      config.customInstructions,
      config.dmWelcomeMessage,
      config.dmTemplate,
      targetLink,
    ]
      .filter(Boolean)
      .join('\n');
    // Pre-De-Slop hard safety guard (0 extra LLM calls on identity leaks, raw JSON, low confidence, or hallucinated prices/codes)
    if (classifiedDm.suggestedReply && classifiedDm.suggestedReply !== 'SKIP') {
      const preQuality = evaluateAiReplyQuality({
        replyText: classifiedDm.suggestedReply,
        inboundText: dm.text,
        channel: 'dm',
        modelConfidence: classifiedDm.confidence,
        allowedFactsText: dmFactsCorpus,
        recentReplies: allRecentDmReplies,
        minConfidencePct: config.aiConfidenceThreshold ?? 0,
        enforceStopOnLowQuality: false,
      });
      classifiedDm.qualityScore = preQuality.score;
      classifiedDm.qualityIssues = preQuality.issues;
      classifiedDm.suggestedReply = preQuality.cleanedReply;

      const hasHardHallucination =
        Boolean(config.autoStopOnLowQuality) && preQuality.hallucinatedFacts.length > 0;
      if ((preQuality.shouldStop || hasHardHallucination) && classifiedDm.shouldAutoReply) {
        const stopReason = preQuality.stopReason || preQuality.hallucinatedFacts[0];
        classifiedDm.shouldAutoReply = false;
        classifiedDm.shouldEscalate = true;
        classifiedDm.requiresHumanReview = true;
        classifiedDm.stoppedByQualityGate = true;
        classifiedDm.stopReason = stopReason;
        classifiedDm.reasoning = `${classifiedDm.reasoning} [AI Quality Gate Stopped: ${stopReason}]`;
      }
    }

    // De-Slop Humanization Layer BEFORE final quality score cutoff so robotic closers / repetition
    // (e.g. "Let me know if you need anything else.", "Good to hear from you") get rewritten instead of repeating or escalating.
    if (
      classifiedDm.shouldAutoReply &&
      !classifiedDm.stoppedByQualityGate &&
      classifiedDm.suggestedReply &&
      classifiedDm.suggestedReply !== 'SKIP'
    ) {
      const dmIntent =
        classifiedDm.classification === 'greeting'
          ? 'GREETING'
          : classifiedDm.intent || 'GENERAL_CONVERSATION';
      const dmStrategy =
        classifiedDm.isSarcastic &&
          classifiedDm.sentiment !== 'NEGATIVE' &&
          (classifiedDm.sarcasmConfidence ?? 0) >= 0.72
          ? 'PLAYFUL_WITTY_SARCASM'
          : classifiedDm.classification === 'greeting'
            ? 'WARM_GREETING'
            : 'NATURAL_ACKNOWLEDGE';
      const effectiveDmExpectedLanguage =
        multilingualPrefs.responseLanguage !== 'auto'
          ? multilingualPrefs.responseLanguage
          : effectiveDmLang;
      const effectiveDmExpectedScript: 'native' | 'romanized' | 'latin' =
        multilingualPrefs.writingScript === 'native'
          ? 'native'
          : multilingualPrefs.writingScript === 'romanized'
            ? 'romanized'
            : effectiveDmScript === 'native' || effectiveDmScript === 'mixed_script'
              ? 'native'
              : effectiveDmScript === 'romanized'
                ? 'romanized'
                : effectiveDmExpectedLanguage === 'en'
                  ? 'latin'
                  : 'romanized';
      const dmDeSlop = await runDeSlopHumanizationLayer({
        groq: this.groq,
        replyText: classifiedDm.suggestedReply,
        commentText: dm.text,
        channel: 'dm',
        intent: dmIntent,
        sentiment: classifiedDm.sentiment || 'NEUTRAL',
        responseStrategy: dmStrategy,
        languageCode: effectiveDmLang,
        detectedScript: effectiveDmScript,
        expectedLanguage: effectiveDmExpectedLanguage,
        expectedScript: effectiveDmExpectedScript,
        responseStyle: multilingualPrefs.responseStyle,
        brandPersona: config.brandPersona,
        customInstructions: config.customInstructions,
        threadChainingEnabled: config.threadChainingEnabled !== false,
        allowedFactsText: dmFactsCorpus,
        recentReplies: allRecentDmReplies,
        sanitizeLinks: (text) => sanitizeOutboundLinks(text, allowedDmSources, targetLink),
      });
      classifiedDm.suggestedReply = dmDeSlop.replyText;
      classifiedDm.deSlopApplied = dmDeSlop.deSlopApplied;
      classifiedDm.deSlopReasons = dmDeSlop.deSlopReasons;
    }

    // Final Quality-Stop Gate AFTER De-Slop (matches comment pipeline order)
    if (
      classifiedDm.shouldAutoReply &&
      !classifiedDm.stoppedByQualityGate &&
      classifiedDm.suggestedReply &&
      classifiedDm.suggestedReply !== 'SKIP'
    ) {
      const finalDmQuality = evaluateAiReplyQuality({
        replyText: classifiedDm.suggestedReply,
        inboundText: dm.text,
        channel: 'dm',
        modelConfidence: classifiedDm.confidence,
        allowedFactsText: dmFactsCorpus,
        recentReplies: allRecentDmReplies,
        minConfidencePct: config.aiConfidenceThreshold ?? 0,
        enforceStopOnLowQuality: Boolean(config.autoStopOnLowQuality),
      });
      classifiedDm.qualityScore = finalDmQuality.score;
      classifiedDm.qualityIssues = finalDmQuality.issues;
      classifiedDm.suggestedReply = finalDmQuality.cleanedReply;
      if (finalDmQuality.shouldStop) {
        classifiedDm.shouldAutoReply = false;
        classifiedDm.shouldEscalate = true;
        classifiedDm.requiresHumanReview = true;
        classifiedDm.stoppedByQualityGate = true;
        classifiedDm.stopReason = finalDmQuality.stopReason;
        classifiedDm.reasoning = `${classifiedDm.reasoning} [AI Quality Gate Stopped: ${finalDmQuality.stopReason}]`;
      }
    }

    return classifiedDm;
  }

  /**
   * Resolves whether the comment should be auto-replied based on config toggles.
   */
  private resolveAutoReplyFlag(
    classified: ClassifiedComment,
    config: AutomationConfig
  ): boolean {
    if (classified.suggestedReply === 'SKIP') return false;
    if (classified.classification === 'harmful' || classified.classification === 'spam') return false;

    switch (classified.classification) {
      case 'positive':
        return config.autoReplyPositive && classified.shouldAutoReply;
      case 'question':
        return config.autoReplyQuestions && classified.shouldAutoReply;
      case 'link_request':
        return config.autoReplyLinkRequests && classified.shouldAutoReply;
      case 'purchase_intent':
        return (config.autoReplyPurchaseIntent ?? true) && classified.shouldAutoReply;
      case 'negative':
        return false; // Always flag negative for human review
      default:
        return false;
    }
  }

  /**
   * Posts a public reply to an Instagram comment.
   *
   * Selects the Graph API host based on the access token's authentication method:
   *   - Instagram Login tokens (IG...) → graph.instagram.com
   *   - Facebook Business Login tokens (EAA...) → graph.facebook.com
   *
   * Does NOT fall back across hosts — using the wrong host for a given token type
   * returns a persistent 400/OAuthException that retrying on the other host cannot fix.
   *
   * Endpoint for comment reply: POST /{commentId}/replies
   * IMPORTANT: When replying to a comment, this function NEVER falls back to /{mediaId}/comments.
   * Posting to /{mediaId}/comments creates a detached top-level comment on the root post
   * rather than a threaded reply to the commenter.
   *
   * If commenterUsername is provided, ensures the reply starts with `@{username} ` so
   * Instagram properly threads and notifies the commenter.
   *
   * fetchWithRetry() throws on 4xx/5xx — all calls are wrapped in try/catch so the
   * exception is converted to a structured log entry and null return, never a thrown error.
   */
  async postPublicReply(
    accessToken: string,
    mediaId: string,
    commentId: string,
    message: string,
    commenterUsername?: string
  ): Promise<{ replyId: string } | null> {
    if (!commentId && !mediaId) {
      logger.warn('postPublicReply: both commentId and mediaId are empty — cannot post reply');
      return null;
    }

    // Determine the correct API host from the token type (no cross-host fallback).
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;

    // Ensure the reply tags the user directly (e.g. "@username ...") so Instagram threads and notifies them properly
    let formattedMessage = message.trim();
    if (commenterUsername) {
      const cleanUsername = commenterUsername.replace(/^@/, '').trim();
      if (cleanUsername && !formattedMessage.toLowerCase().startsWith(`@${cleanUsername.toLowerCase()}`)) {
        formattedMessage = `@${cleanUsername} ${formattedMessage}`;
      }
    }

    // 1. Reply directly under the specific comment (nested reply).
    if (commentId && !commentId.startsWith('test_')) {
      const replyParams = new URLSearchParams({
        message: formattedMessage,
        access_token: accessToken,
      });

      try {
        // Pass access_token and message in both search params and form body for maximum gateway compatibility
        const replyUrl = new URL(`${apiHost}/${apiVersion}/${commentId}/replies`);
        replyUrl.searchParams.set('access_token', accessToken);
        replyUrl.searchParams.set('message', formattedMessage);

        const data = await fetchWithRetry(replyUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: replyParams.toString(),
        });

        // fetchWithRetry returns the Response object only on 2xx — it throws on error codes.
        const responseData = await data.json();
        logger.info('Instagram comment reply posted successfully via replies edge', {
          commentId,
          replyId: responseData.id,
          apiHost,
          commenterUsername,
        });
        return { replyId: responseData.id };
      } catch (replyErr) {
        const err = replyErr instanceof Error ? replyErr : new Error(String(replyErr));
        // Extract structured Meta error info where possible.
        const metaCode = (replyErr as any)?.statusCode;
        logger.error('Failed to post nested comment reply to Instagram', {
          commentId,
          apiHost,
          errorType: err.name,
          errorMessage: err.message,
          httpStatus: metaCode,
        });
        // CRITICAL: Do NOT fall back to media comments edge (/{mediaId}/comments) when replying to a comment.
        // Posting to /{mediaId}/comments creates an unthreaded root comment on the media post, disconnected from the user.
        return null;
      }
    }

    // 2. Standalone media post comment (ONLY when NO commentId is provided).
    if (!commentId && mediaId && !mediaId.startsWith('test_')) {
      const mediaParams = new URLSearchParams({
        message: formattedMessage,
        access_token: accessToken,
      });
      const mediaUrl = new URL(`${INSTAGRAM_MEDIA_HOST}/${apiVersion}/${mediaId}/comments`);
      mediaUrl.searchParams.set('access_token', accessToken);
      mediaUrl.searchParams.set('message', formattedMessage);

      try {
        const mediaData = await fetchWithRetry(mediaUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: mediaParams.toString(),
        });

        const responseData = await mediaData.json();
        logger.info('Instagram comment posted via media comments edge', {
          mediaId,
          replyId: responseData.id,
        });
        return { replyId: responseData.id };
      } catch (mediaErr) {
        const err = mediaErr instanceof Error ? mediaErr : new Error(String(mediaErr));
        const metaCode = (mediaErr as any)?.statusCode;
        logger.error('Failed to post comment via media comments edge', {
          mediaId,
          errorType: err.name,
          errorMessage: err.message,
          httpStatus: metaCode,
        });
        return null;
      }
    }

    logger.warn('No valid commentId or mediaId provided for public reply', { commentId, mediaId });
    return null;
  }

  /**
   * Sends a private DM to a user (commenter or inbound DM sender).
   *
   * Uses the correct Instagram Messaging API host based on the token's authentication method:
   *   - Instagram Login tokens → graph.instagram.com/{igUserId}/messages
   *   - Facebook Business Login tokens → graph.facebook.com/{igUserId}/messages
   *
   * The access_token is transported in the JSON body (not Authorization header) per Meta docs.
   *
   * IMPORTANT: This endpoint requires the recipient to be inside the 24-hour standard
   * messaging window (they must have messaged the account first).  For comment-triggered DMs
   * use sendPrivateReplyToComment() instead — that uses the Private Replies API which
   * covers any commenter within 7 days without a prior conversation.
   *
   * fetchWithRetry() throws on 4xx/5xx; the outer catch converts that to null + structured log.
   */
  async sendPrivateMessage(
    accessToken: string,
    igUserId: string,
    recipientIgScopedId: string,
    message: string
  ): Promise<{ messageId: string } | null> {
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const targetAccount = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';

    try {
      // access_token must be in the JSON body for the Messaging API (not Authorization header).
      const data = await (await fetchWithRetry(
        `${apiHost}/${apiVersion}/${targetAccount}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: { id: recipientIgScopedId },
            message: { text: message },
            access_token: accessToken,
          }),
        }
      )).json();

      await recordAutomatedOutboundMid(data.message_id);
      logger.info('Instagram DM sent via Messaging API', {
        recipientIgScopedId,
        messageId: data.message_id,
        apiHost,
      });
      return { messageId: data.message_id };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const metaCode = (error as any)?.statusCode;
      logger.error('Failed to send Instagram DM via Messaging API', {
        recipientIgScopedId,
        apiHost,
        errorType: err.name,
        errorMessage: err.message,
        httpStatus: metaCode,
      });
      return null;
    }
  }

  /**
   * Checks if an Instagram user (IGSID) follows the business account and returns
   * a tri-state result so callers can distinguish verified non-followers from
   * Meta consent/API lookup errors (`unknown`).
   */
  async checkUserFollowStatus(
    accessToken: string,
    recipientIgScopedId: string
  ): Promise<'following' | 'not_following' | 'unknown'> {
    if (!accessToken || !recipientIgScopedId) return 'unknown';
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    try {
      const res = await fetch(
        `${apiHost}/${apiVersion}/${encodeURIComponent(recipientIgScopedId)}?fields=name,username,is_user_follow_business&access_token=${encodeURIComponent(accessToken)}`,
        { signal: AbortSignal.timeout(3000) }
      );
      if (res.ok) {
        const data = await res.json();
        if (typeof data?.username === 'string' && data.username.trim()) {
          this.fetchedUsernames.set(
            recipientIgScopedId,
            data.username.replace(/^@/, '').trim()
          );
        }
        if (data?.is_user_follow_business === true) {
          logger.info('Follow verification result', {
            recipientIgScopedId,
            apiHost,
            isFollowing: true,
          });
          return 'following';
        }
        if (data?.is_user_follow_business === false) {
          logger.info('Follow verification result', {
            recipientIgScopedId,
            apiHost,
            isFollowing: false,
          });
          return 'not_following';
        }
        logger.warn('Meta response missing is_user_follow_business field', {
          recipientIgScopedId,
          apiHost,
          responseKeys: Object.keys(data || {}),
        });
        return 'unknown';
      }

      const errText = await res.text();
      logger.warn('Could not query is_user_follow_business from Meta', {
        recipientIgScopedId,
        apiHost,
        status: res.status,
        error: errText.substring(0, 300),
      });
      return 'unknown';
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.warn('Error verifying follow status via Meta Graph API', {
        recipientIgScopedId,
        error: errorMsg,
      });
      return 'unknown';
    }
  }

  /**
   * Checks if an Instagram user (IGSID) follows the business account.
   * Uses the correct API host based on the token type.
   * Best-effort: returns false on any error rather than blocking the caller.
   */
  async checkUserFollowsBusiness(
    accessToken: string,
    recipientIgScopedId: string
  ): Promise<boolean> {
    return (await this.checkUserFollowStatus(accessToken, recipientIgScopedId)) === 'following';
  }

  /**
   * Sends an interactive DM with Instagram Quick Reply buttons.
   *
   * Uses the correct Messaging API host based on the token type.
   * Falls back to plain text DM via sendPrivateMessage() if Quick Replies are rejected
   * (e.g., account not eligible). Does NOT fall back across API hosts.
   */
  async sendQuickReplyMessage(
    accessToken: string,
    igUserId: string,
    recipientIgScopedId: string,
    text: string,
    quickReplies: Array<{ title: string; payload: string }>
  ): Promise<{ messageId: string } | null> {
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const targetAccount = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';

    const body = JSON.stringify({
      recipient: { id: recipientIgScopedId },
      message: {
        text,
        quick_replies: quickReplies.map(qr => ({
          content_type: 'text',
          title: qr.title,
          payload: qr.payload,
        })),
      },
      access_token: accessToken,
    });

    try {
      const data = await (await fetchWithRetry(
        `${apiHost}/${apiVersion}/${targetAccount}/messages`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        }
      )).json();

      await recordAutomatedOutboundMid(data.message_id);
      logger.info('Instagram Quick Reply DM sent successfully', {
        recipientIgScopedId,
        messageId: data.message_id,
        apiHost,
      });
      return { messageId: data.message_id || 'sent' };
    } catch (err) {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      const metaCode = (err as any)?.statusCode;
      logger.warn('Quick reply send failed — falling back to plain text DM', {
        recipientIgScopedId,
        apiHost,
        errorType: errorObj.name,
        errorMessage: errorObj.message,
        httpStatus: metaCode,
      });
      return await this.sendPrivateMessage(accessToken, igUserId, recipientIgScopedId, text);
    }
  }

  /**
   * Sends an Instagram Button Template DM (`template_type: 'button'`, Layout B).
   *
   * Renders persistent full-width stacked buttons inside the message bubble (up to 640 chars,
   * max 3 buttons). Falls back cleanly to Quick Replies (for postback buttons) and then to
   * plain text DM if Meta rejects the button template for an account or API version.
   */
  async sendButtonTemplateMessage(
    accessToken: string,
    igUserId: string,
    recipientIgScopedId: string,
    text: string,
    buttons: ButtonTemplateButton[]
  ): Promise<{ messageId: string } | null> {
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const targetAccount = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';
    const cleanButtons = buttons.slice(0, 3).map((b) =>
      b.type === 'web_url'
        ? { type: 'web_url' as const, title: b.title.slice(0, 20), url: b.url || '' }
        : {
          type: 'postback' as const,
          title: b.title.slice(0, 20),
          payload: b.payload || b.title.slice(0, 20),
        }
    );

    const body = JSON.stringify({
      recipient: { id: recipientIgScopedId },
      message: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: text.slice(0, 640),
            buttons: cleanButtons,
          },
        },
      },
      access_token: accessToken,
    });

    try {
      const data = await (
        await fetchWithRetry(`${apiHost}/${apiVersion}/${targetAccount}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        })
      ).json();

      const messageId = data.message_id || data.id || 'sent';
      await recordAutomatedOutboundMid(messageId);
      logger.info('Instagram Button Template DM sent successfully', {
        recipientIgScopedId,
        messageId,
        apiHost,
      });
      return { messageId };
    } catch (err) {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      const metaCode = (err as any)?.statusCode;
      logger.warn('Button template send failed — falling back to quick reply / plain text DM', {
        recipientIgScopedId,
        apiHost,
        errorType: errorObj.name,
        errorMessage: errorObj.message,
        httpStatus: metaCode,
      });
      const postbackButtons = cleanButtons.filter(
        (b): b is { type: 'postback'; title: string; payload: string } => b.type === 'postback'
      );
      if (postbackButtons.length > 0) {
        return await this.sendQuickReplyMessage(
          accessToken,
          igUserId,
          recipientIgScopedId,
          text,
          postbackButtons.map((b) => ({ title: b.title, payload: b.payload }))
        );
      }
      return await this.sendPrivateMessage(accessToken, igUserId, recipientIgScopedId, text);
    }
  }

  /**
   * Verifies whether an incoming DM sender follows the creator/brand Instagram account.
   *
   * Flow:
   * 1. If requireFollowForDm is disabled, returns handled: false (bypass).
   * 2. Checks Meta Graph API for live follower status using checkUserFollowsBusiness().
   * 3. If NOT following:
   *    - If they tapped "I Followed! ✅" or replied saying they followed, sends a friendly retry reminder.
   *    - Otherwise sends the initial follow prompt with an "I Followed! ✅" Quick Reply button.
   * 4. If FOLLOWED:
   *    - If responding to a follow prompt / confirmation tap, delivers the celebratory unlocked message.
   *    - If already an existing follower, returns handled: false so the normal conversational AI proceeds.
   */
  async processDmFollowGate(input: DmFollowGateInput): Promise<DmFollowGateResult> {
    const { dmEvent, config, accessToken, igUserId, brandUsername, previousLogs } = input;

    if (!config.requireFollowForDm) {
      return { handled: false, isFollowing: true };
    }

    // Query Meta Graph API for live follow status
    const isFollowing = await this.checkUserFollowsBusiness(accessToken, dmEvent.senderId);

    // Enrich missing senderUsername from Meta profile lookup when available
    if (!dmEvent.senderUsername) {
      const cachedUsername = this.fetchedUsernames.get(dmEvent.senderId);
      if (cachedUsername) {
        dmEvent.senderUsername = cachedUsername;
      }
    }
    const resolvedUsername = dmEvent.senderUsername;
    const cleanSenderUsername = (dmEvent.senderUsername || '').replace(/^@+/, '').trim();

    const interpolateFollowTemplate = (
      template: string,
      opts: { username?: string; fallbackName: string; brand: string; link?: string }
    ): string =>
      template
        .replace(/@\{\{?username\}?\}/gi, opts.username ? `@${opts.username}` : opts.fallbackName)
        .replace(/\{\{?username\}?\}/gi, opts.username || opts.fallbackName)
        .replace(/@?\{\{?(?:brand|author)\}?\}/gi, opts.brand)
        .replace(/\{\{?link\}?\}/gi, opts.link || '');

    const text = (dmEvent.text || '').trim();
    const isConfirmationText =
      /^(i(?:'ve|’ve|ve|\s+have)?\s*followed|confirm_follow|done\s*following|already\s*followed|followed\s*you|followed)/i.test(text) ||
      /i(?:'ve|’ve|ve|\s+have)?\s*followed/i.test(text) ||
      text === 'CONFIRM_FOLLOW';

    const logs = previousLogs || [];
    const lastLogWithReply = [...logs].reverse().find(l => l.ai_reply && l.ai_reply !== 'SKIP');
    const lastAiReply = lastLogWithReply?.ai_reply || '';

    const isVerifiedUnlockReply = (reply: string): boolean => {
      const lower = reply.toLowerCase();
      if (
        lower.includes('thanks for following') ||
        lower.includes('thanks for the follow') ||
        lower.includes('your follow is verified') ||
        lower.includes('officially part of the crew') ||
        lower.includes('officially unlocked') ||
        lower.includes("you're all set") ||
        lower.includes("you're officially in") ||
        lower.includes('welcome to the inner circle') ||
        lower.includes('verified!') ||
        lower.includes('exclusive access') ||
        lower.includes('vip link')
      ) {
        return true;
      }
      if (config.followVerifiedMessage?.trim()) {
        const staticChunks = config.followVerifiedMessage
          .trim()
          .split(/\{\{?(?:username|brand|author|link)\}?\}/gi)
          .map(s => s.trim().toLowerCase())
          .filter(s => s.length >= 6);
        if (staticChunks.some(chunk => lower.includes(chunk))) {
          return true;
        }
      }
      return false;
    };

    const isFollowAskReply = (reply: string): boolean => {
      if (!reply || isVerifiedUnlockReply(reply)) return false;
      const lower = reply.toLowerCase();
      if (config.followAskMessage?.trim()) {
        const customAskChunks = config.followAskMessage
          .trim()
          .split(/\{\{?(?:username|brand|author)\}?\}/gi)
          .map(s => s.trim().toLowerCase())
          .filter(s => s.length >= 6);
        if (customAskChunks.some(chunk => lower.includes(chunk))) {
          return true;
        }
      }
      return (
        lower.includes('make sure you hit "follow"') ||
        lower.includes("couldn't verify your follow") ||
        lower.includes("couldn't spot your follow") ||
        lower.includes('are you following') ||
        lower.includes("i've followed") ||
        lower.includes("i’ve followed") ||
        lower.includes('confirm_follow') ||
        reply.includes('I Followed') ||
        lower.includes('follow')
      );
    };

    const lastFollowStatus = lastLogWithReply?.follow_status;
    const lastReasoning = lastLogWithReply?.reasoning || '';

    const wasAwaitingFollow =
      !!lastLogWithReply &&
      (lastFollowStatus === 'not_following' ||
        lastReasoning.includes('Follow gate prompt_follow') ||
        lastReasoning.includes('Follow gate remind_follow') ||
        (!lastFollowStatus && isFollowAskReply(lastAiReply)));

    const alreadyUnlocked = logs.some(
      l =>
        l.reasoning?.includes('Follow gate follow_confirmed') ||
        (l.follow_verified === true && l.follow_status === 'following' && !!l.ai_reply) ||
        (!!l.ai_reply && isVerifiedUnlockReply(l.ai_reply))
    );

    const isLinkOrDetailsRequest =
      /(?:send|share|give|get|need|want|drop|dm|unlock|where|what(?:'s| is))\b.*\b(link|access|details|resource|template|slug|url|page|guide|pdf)\b|^\s*(?:send\s*(?:me\s*)?(?:the\s*)?)?(?:link|url|details|access|slug|info|template|guide|pdf|resource|send\s*it|send)(?:\s+(?:please|pls|plz|now))?\s*[?!.]*\s*$/i.test(
        text
      );

    const cleanBrand = brandUsername.startsWith('@') ? brandUsername : `@${brandUsername}`;

    // ── Case 1: User has NOT followed yet ──────────────────────────────────
    if (!isFollowing) {
      if (isConfirmationText || wasAwaitingFollow) {
        // Respect maxFollowReminders cap when configured so we never spam a non-follower
        const maxReminders = config.maxFollowReminders;
        if (typeof maxReminders === 'number' && maxReminders > 0) {
          const priorRemindCount = logs.filter((l) =>
            l.reasoning?.includes('Follow gate remind_follow')
          ).length;
          if (priorRemindCount >= maxReminders) {
            return {
              handled: false,
              isFollowing: false,
              resolvedUsername,
            };
          }
        }

        // User claimed they followed or clicked confirmation, or sent another DM while still not following
        const remindText =
          `Hold on, detective! 🕵️ We couldn't spot your follow just yet!\n\nMake sure you're following ${cleanBrand} and give it another try. Hit I've Followed! once you're in. 👀`;
        const sendRes = await this.sendButtonTemplateMessage(
          accessToken,
          igUserId,
          dmEvent.senderId,
          remindText,
          [{ type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' }]
        );
        return {
          handled: true,
          action: 'remind_follow',
          replyText: remindText,
          isFollowing: false,
          messageId: sendRes?.messageId,
          resolvedUsername,
        };
      }

      // Initial follow prompt
      const defaultPrompt =
        `Hey ${cleanSenderUsername ? `@${cleanSenderUsername}` : 'there'}! 👋 Before we unlock the good stuff, we have one tiny question… 👀\n\nAre you following ${cleanBrand} yet? 💜\n\nHit the Follow button if you haven't already, then tap I've Followed! below so we can check!`;
      const promptText = config.followAskMessage?.trim()
        ? interpolateFollowTemplate(config.followAskMessage.trim(), {
          username: cleanSenderUsername,
          fallbackName: 'there',
          brand: cleanBrand,
        })
        : defaultPrompt;

      const sendRes = await this.sendButtonTemplateMessage(
        accessToken,
        igUserId,
        dmEvent.senderId,
        promptText,
        [{ type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' }]
      );

      return {
        handled: true,
        action: 'prompt_follow',
        replyText: promptText,
        isFollowing: false,
        messageId: sendRes?.messageId,
        resolvedUsername,
      };
    }

    // ── Case 2: User IS following ──────────────────────────────────────────
    const shouldDeliverUnlock =
      isConfirmationText ||
      (wasAwaitingFollow && !alreadyUnlocked) ||
      (!alreadyUnlocked && (config.dmAutoReplyEnabled === false || isLinkOrDetailsRequest));

    if (shouldDeliverUnlock) {
      const targetLink = config.linkUrl?.trim() || '';
      const usernameMention = cleanSenderUsername ? `@${cleanSenderUsername}` : 'friend';
      const baseVerified =
        `Yayyy! You're officially part of the crew! 🥳💜\n\nThanks for the follow, ${usernameMention}! Your follow is verified, and the good stuff is officially unlocked. 🔓`;
      const defaultVerified = targetLink ? `${baseVerified}\n\n${targetLink}` : baseVerified;

      const customVerifiedTemplate = config.followVerifiedMessage?.trim();
      let verifiedText = customVerifiedTemplate
        ? interpolateFollowTemplate(customVerifiedTemplate, {
          username: cleanSenderUsername,
          fallbackName: 'friend',
          brand: cleanBrand,
          link: targetLink,
        })
        : defaultVerified;

      // If creator set a custom verified message without a {link}/{{link}} placeholder, append the resolved link automatically
      if (
        customVerifiedTemplate &&
        targetLink &&
        !/\{\{?link\}?\}/i.test(customVerifiedTemplate) &&
        !verifiedText.includes(targetLink)
      ) {
        verifiedText = `${verifiedText.trim()}\n\n${targetLink}`;
      }

      const sendRes = await this.sendPrivateMessage(
        accessToken,
        igUserId,
        dmEvent.senderId,
        verifiedText
      );

      const confirmedMessageId = sendRes
        ? (typeof sendRes === 'object' && 'messageId' in sendRes && sendRes.messageId
          ? sendRes.messageId
          : 'sent')
        : undefined;

      return {
        handled: true,
        action: 'follow_confirmed',
        replyText: verifiedText,
        isFollowing: true,
        messageId: confirmedMessageId,
        resolvedUsername,
      };
    }

    // Existing verified follower sending a normal message — proceed with normal DM pipeline
    return { handled: false, isFollowing: true, resolvedUsername };
  }

  /**
   * Sends a private DM reply to a specific comment using Meta's Private Replies API.
   *
   * This is the CORRECT way to DM someone who left a public comment but has
   * never messaged the brand's account. The standard messaging endpoint
   * (/{igUserId}/messages) requires the recipient to be inside the 24-hour
   * conversation window, which doesn't exist for random commenters.
   *
   * Meta Private Replies API: POST /{comment_id}/private_replies
   * - Works for comments made within the last 7 days.
   * - Only one private reply per comment is allowed by Meta.
   * - Requires `instagram_business_manage_messages` permission.
   *
   * Uses the correct API host based on the token type. Does NOT fall back
   * across hosts — a wrong-host error is a persistent OAuth mismatch.
   *
   * fetchWithRetry() throws on 4xx/5xx; the outer catch converts to null + log.
   */
  async sendPrivateReplyToComment(
    accessToken: string,
    commentId: string,
    message: string,
    igUserId?: string
  ): Promise<{ messageId: string } | null> {
    if (!commentId || commentId.startsWith('test_')) {
      logger.debug('Skipping private reply for test/empty comment ID', { commentId });
      return null;
    }

    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const targetEndpoint = `${apiHost}/${apiVersion}/${igUserId || 'me'}/messages`;

    try {
      const data = await (await fetchWithRetry(
        targetEndpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: { comment_id: commentId },
            message: { text: message },
            access_token: accessToken,
          }),
        }
      )).json();

      const messageId = data.message_id || data.id || 'sent';
      await recordAutomatedOutboundMid(messageId);
      logger.info('Private reply sent to comment via Instagram Messaging API', {
        commentId,
        messageId,
        apiHost,
        igUserId: igUserId || 'me',
      });
      return { messageId };
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const metaCode = (error as any)?.statusCode;
      logger.error('Failed to send private reply to comment', {
        commentId,
        apiHost,
        errorType: err.name,
        errorMessage: err.message,
        httpStatus: metaCode,
      });
      return null;
    }
  }

  /**
   * DM dispatcher for comment-triggered private messages.
   *
   * Uses ONLY the Private Replies API (POST /{commentId}/private_replies).
   * This is the only Meta-supported way to DM a commenter who may not be
   * inside the 24-hour standard messaging window.
   *
   * Does NOT fall back to the ordinary Messaging API if the private reply is
   * rejected — that would violate Meta's messaging policies and produce
   * unexpected DMs outside the private-reply context.  Callers must handle
   * the null return and log/flag the failure.
   */
  async sendDmForComment(
    accessToken: string,
    igUserId: string,
    commentId: string,
    _recipientIgScopedId: string | undefined,
    message: string
  ): Promise<{ messageId: string } | null> {
    // Comment-triggered private reply via Instagram Messaging API (recipient: { comment_id }).
    // The 7-day eligibility window is enforced by Meta — if rejected, we do not
    // fall back to ordinary messaging which would bypass the window check.
    const result = await this.sendPrivateReplyToComment(accessToken, commentId, message, igUserId);
    if (!result) {
      logger.warn('Private reply rejected — not falling back to ordinary DM (policy)', {
        commentId,
      });
    }
    return result;
  }

  /**
   * Fetches the consented Instagram Messaging User Profile for an IGSID.
   * Official Meta fields only: name, username, profile_pic, follower_count,
   * is_verified_user, is_user_follow_business, is_business_follow_user.
   * Never scrapes public profiles or bios.
   */
  async fetchMessagingUserProfile(
    accessToken: string,
    igScopedUserId: string
  ): Promise<MessagingUserProfile | null> {
    if (!accessToken || !igScopedUserId) return null;
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const fields =
      'name,username,profile_pic,follower_count,is_verified_user,is_user_follow_business,is_business_follow_user';
    try {
      const res = await fetch(
        `${apiHost}/${apiVersion}/${encodeURIComponent(igScopedUserId)}?fields=${fields}&access_token=${encodeURIComponent(accessToken)}`
      );
      if (!res.ok) return null;
      const data = await res.json();
      const username =
        typeof data?.username === 'string' ? data.username.replace(/^@/, '').trim() : undefined;
      if (username) {
        this.fetchedUsernames.set(igScopedUserId, username);
      }
      return {
        id: igScopedUserId,
        name: typeof data?.name === 'string' ? data.name : undefined,
        username,
        profilePic: typeof data?.profile_pic === 'string' ? data.profile_pic : undefined,
        followerCount: typeof data?.follower_count === 'number' ? data.follower_count : undefined,
        isVerifiedUser: Boolean(data?.is_verified_user),
        isUserFollowBusiness:
          typeof data?.is_user_follow_business === 'boolean' ? data.is_user_follow_business : undefined,
        isBusinessFollowUser:
          typeof data?.is_business_follow_user === 'boolean' ? data.is_business_follow_user : undefined,
      };
    } catch (err) {
      logger.debug('fetchMessagingUserProfile failed (non-blocking)', {
        igScopedUserId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  /**
   * Sends a standalone Instagram sender_action (`mark_seen`, `typing_on`, `typing_off`).
   * Per Meta docs, `sender_action` MUST be sent as its own request without a `message` body.
   */
  async sendSenderAction(
    accessToken: string,
    igUserId: string,
    recipientIgScopedId: string,
    action: 'mark_seen' | 'typing_on' | 'typing_off'
  ): Promise<boolean> {
    if (!accessToken || !recipientIgScopedId) return false;
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    try {
      const res = await fetch(`${apiHost}/${apiVersion}/${igUserId || 'me'}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: recipientIgScopedId },
          sender_action: action,
          access_token: accessToken,
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Sends a reaction to an inbound Instagram message (e.g. a Story reaction).
   *
   * Meta API gating:
   * - Heart emojis (`❤️`, `❤`, `♥️`, `♥`, `love`) use the officially documented
   *   native `sender_action: "react"` with `payload.reaction = "love"`.
   * - Custom non-heart UTF-8 emojis are NOT guaranteed across all Instagram Login
   *   API versions, so native `sender_action: "react"` is gated behind
   *   `ENABLE_IG_CUSTOM_NATIVE_EMOJI_REACT === 'true'` (default false). When disabled
   *   or rejected by Meta, delivers the creator's exact emoji as an emoji-only DM
   *   reply on the thread and reports `mode: 'emoji_dm_reply'` honestly.
   */
  async sendMessageReaction(
    accessToken: string,
    igUserId: string,
    recipientIgScopedId: string,
    messageId: string,
    emoji: string,
    options?: { allowCustomNativeReaction?: boolean; allowDmFallback?: boolean }
  ): Promise<{
    ok: boolean;
    mode: 'native_reaction' | 'emoji_dm_reply';
    reactionSent: string;
    messageId?: string;
    error?: string;
    fallbackFromNative?: boolean;
  }> {
    const cleaned = (emoji || '❤️').trim();
    const isHeart = ['❤️', '❤', '♥️', '♥', 'love'].includes(cleaned.toLowerCase());
    let nativeFailed = false;
    if (!accessToken || !recipientIgScopedId) {
      return {
        ok: false,
        mode: isHeart ? 'native_reaction' : 'emoji_dm_reply',
        reactionSent: cleaned,
        error: 'Missing accessToken or recipientIgScopedId',
      };
    }

    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const targetAccount = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';
    const allowCustomNative =
      options?.allowCustomNativeReaction ?? process.env.ENABLE_IG_CUSTOM_NATIVE_EMOJI_REACT === 'true';
    const isSyntheticMid =
      !messageId ||
      messageId.startsWith('react_') ||
      messageId.startsWith('sync_') ||
      messageId.startsWith('dm_');

    if (!isSyntheticMid && (isHeart || allowCustomNative)) {
      const reactionPayload = isHeart ? 'love' : cleaned;
      try {
        const res = await fetch(`${apiHost}/${apiVersion}/${targetAccount}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: { id: recipientIgScopedId },
            sender_action: 'react',
            payload: {
              message_id: messageId,
              reaction: reactionPayload,
            },
            access_token: accessToken,
          }),
        });

        if (res.ok) {
          return {
            ok: true,
            mode: 'native_reaction',
            reactionSent: isHeart ? '❤️' : cleaned,
          };
        }

        const errText = await res.text().catch(() => '');
        nativeFailed = true;
        logger.warn('Instagram native sender_action react rejected — falling back to emoji DM reply', {
          status: res.status,
          isHeart,
          error: errText.slice(0, 200),
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        nativeFailed = true;
        logger.warn('Instagram native sender_action react failed — falling back to emoji DM reply', {
          isHeart,
          error: msg,
        });
      }
    }

    if (options?.allowDmFallback === false) {
      return {
        ok: false,
        mode: 'native_reaction',
        reactionSent: isHeart ? '❤️' : cleaned,
        error: 'Native reaction unavailable (DM text fallback disabled)',
        ...(nativeFailed ? { fallbackFromNative: true } : {}),
      };
    }

    const dmSent = await this.sendPrivateMessage(
      accessToken,
      igUserId,
      recipientIgScopedId,
      isHeart ? '❤️' : cleaned
    );
    if (dmSent) {
      return {
        ok: true,
        mode: 'emoji_dm_reply',
        reactionSent: isHeart ? '❤️' : cleaned,
        messageId: dmSent.messageId,
        ...(nativeFailed ? { fallbackFromNative: true } : {}),
      };
    }

    return {
      ok: false,
      mode: 'emoji_dm_reply',
      reactionSent: isHeart ? '❤️' : cleaned,
      error: 'Failed to send emoji reply via Meta Messaging API',
      ...(nativeFailed ? { fallbackFromNative: true } : {}),
    };
  }

  /**
   * Sends a Private Message with optional HUMAN_AGENT tag (7-day human support window).
   * HUMAN_AGENT is ONLY sent when `options.useHumanAgentTag === true` (workspace has Meta approval).
   */
  async sendPrivateMessageWithTag(
    accessToken: string,
    igUserId: string,
    recipientIgScopedId: string,
    message: string,
    options?: { useHumanAgentTag?: boolean; allowStandardFallback?: boolean }
  ): Promise<{ messageId: string } | null> {
    if (!options?.useHumanAgentTag) {
      return this.sendPrivateMessage(accessToken, igUserId, recipientIgScopedId, message);
    }

    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const targetAccount = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';
    try {
      const response = await fetchWithRetry(`${apiHost}/${apiVersion}/${targetAccount}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: recipientIgScopedId },
          message: { text: message },
          messaging_type: 'MESSAGE_TAG',
          tag: 'HUMAN_AGENT',
          access_token: accessToken,
        }),
      });
      const data = await response.json().catch(() => ({} as Record<string, any>));
      if (!response.ok || data?.error || !data?.message_id) {
        const metaErr =
          data?.error?.message ||
          `HTTP ${response.status} without message_id`;
        throw new Error(`Meta HUMAN_AGENT DM rejected: ${metaErr}`);
      }
      await recordAutomatedOutboundMid(data.message_id);
      return { messageId: data.message_id };
    } catch (error) {
      logger.warn('HUMAN_AGENT tagged DM failed', {
        recipientIgScopedId,
        targetAccount,
        allowStandardFallback: options?.allowStandardFallback !== false,
        error: error instanceof Error ? error.message : String(error),
      });
      if (options?.allowStandardFallback === false) {
        return null;
      }
      return this.sendPrivateMessage(accessToken, igUserId, recipientIgScopedId, message);
    }
  }

  /**
   * Sends a Meta Instagram Generic Template CTA card or carousel (up to 10 cards, 3 buttons/card).
   * Supports both 24h DM (`recipient: { id }`) and Comment Private Reply (`recipient: { comment_id }`).
   * Automatically falls back to plain text DM/Private Reply if template delivery is rejected.
   */
  async sendGenericTemplateCard(
    accessToken: string,
    igUserId: string,
    recipient: { id?: string; commentId?: string },
    elements: GenericTemplateElement[],
    fallbackPlainText: string
  ): Promise<{ messageId: string; usedFallback?: boolean } | null> {
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const targetAccount = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';
    const recipientObj = recipient.commentId
      ? { comment_id: recipient.commentId }
      : recipient.id
        ? { id: recipient.id }
        : null;

    if (!recipientObj) return null;

    const cleanElements = elements.slice(0, 10).map((el) => ({
      title: el.title.slice(0, 80),
      ...(el.subtitle ? { subtitle: el.subtitle.slice(0, 80) } : {}),
      ...(el.image_url ? { image_url: el.image_url } : {}),
      ...(el.buttons && el.buttons.length > 0
        ? {
          buttons: el.buttons.slice(0, 3).map((b) =>
            b.type === 'web_url'
              ? { type: 'web_url', title: b.title.slice(0, 20), url: b.url }
              : { type: 'postback', title: b.title.slice(0, 20), payload: b.payload }
          ),
        }
        : {}),
    }));

    try {
      const data = await (
        await fetchWithRetry(`${apiHost}/${apiVersion}/${targetAccount}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recipient: recipientObj,
            message: {
              attachment: {
                type: 'template',
                payload: {
                  template_type: 'generic',
                  elements: cleanElements,
                },
              },
            },
            access_token: accessToken,
          }),
        })
      ).json();

      const templateMessageId = data.message_id || data.id || 'sent';
      await recordAutomatedOutboundMid(templateMessageId);
      return { messageId: templateMessageId, usedFallback: false };
    } catch (err) {
      logger.warn('Generic template card rejected — falling back to plain text', {
        error: err instanceof Error ? err.message : String(err),
      });
      if (recipient.commentId) {
        const res = await this.sendPrivateReplyToComment(
          accessToken,
          recipient.commentId,
          fallbackPlainText,
          igUserId
        );
        return res ? { ...res, usedFallback: true } : null;
      }
      if (recipient.id) {
        const res = await this.sendPrivateMessage(accessToken, igUserId, recipient.id, fallbackPlainText);
        return res ? { ...res, usedFallback: true } : null;
      }
      return null;
    }
  }

  /**
   * Sends a Comment Private Reply with an Opening DM Postback Button (`Send it to me`).
   * Tapping the button opens the full 24h multi-turn messaging window so Follow-Gate,
   * Email/Phone Lead Capture, and CTA cards can run without violating the 1-shot Private Reply limit.
   */
  async sendOpeningDmButton(
    accessToken: string,
    igUserId: string,
    commentId: string,
    promptText: string,
    buttonTitle: string,
    buttonPayload: string
  ): Promise<{ messageId: string; usedFallback?: boolean } | null> {
    if (!commentId || commentId.startsWith('test_')) return null;
    return this.sendGenericTemplateCard(
      accessToken,
      igUserId,
      { commentId },
      [
        {
          title: promptText.slice(0, 80),
          subtitle: promptText.length > 80 ? promptText.slice(80, 160) : undefined,
          buttons: [
            {
              type: 'postback',
              title: (buttonTitle || 'Send it to me').slice(0, 20),
              payload: buttonPayload,
            },
          ],
        },
      ],
      `${promptText}\n\nReply "YES" to get instant access!`
    );
  }

  /**
   * Syncs Instagram DM Ice Breakers (max 4 starter questions) via Meta Messenger Profile API.
   */
  async syncIceBreakers(
    accessToken: string,
    igUserId: string,
    iceBreakers: Array<{ question: string; payload: string }>
  ): Promise<{ ok: boolean; error?: string }> {
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const cleaned = iceBreakers
      .filter((ib) => ib.question?.trim())
      .slice(0, 4)
      .map((ib) => ({
        question: ib.question.trim().slice(0, 80),
        payload: (ib.payload || ib.question).trim().slice(0, 100),
      }));

    try {
      const target = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';
      const url = `${apiHost}/${apiVersion}/${target}/messenger_profile?platform=instagram`;
      const res = await fetch(url, {
        method: cleaned.length > 0 ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          cleaned.length > 0
            ? {
              platform: 'instagram',
              ice_breakers: [{ call_to_actions: cleaned, locale: 'default' }],
              access_token: accessToken,
            }
            : {
              platform: 'instagram',
              fields: ['ice_breakers'],
              access_token: accessToken,
            }
        ),
      });
      if (!res.ok) {
        const txt = await res.text();
        return { ok: false, error: txt.slice(0, 300) };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Syncs Instagram Persistent Menu via Meta Messenger Profile API.
   * Explicitly omits `composer_input_disabled` and `webview_height_ratio` (unsupported on IG).
   */
  async syncPersistentMenu(
    accessToken: string,
    igUserId: string,
    menuItems: Array<{ type: 'web_url' | 'postback'; title: string; url?: string; payload?: string }>
  ): Promise<{ ok: boolean; error?: string }> {
    const apiHost = resolveInstagramApiHost(accessToken);
    const apiVersion = API_VERSIONS.instagram;
    const cleaned = menuItems
      .filter((m) => m.title?.trim())
      .slice(0, 5)
      .map((m) =>
        m.type === 'web_url'
          ? { type: 'web_url', title: m.title.trim().slice(0, 30), url: m.url }
          : { type: 'postback', title: m.title.trim().slice(0, 30), payload: m.payload || m.title.trim() }
      );

    try {
      const target = apiHost.includes('graph.instagram.com') ? 'me' : igUserId || 'me';
      const url = `${apiHost}/${apiVersion}/${target}/messenger_profile?platform=instagram`;
      const res = await fetch(url, {
        method: cleaned.length > 0 ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          cleaned.length > 0
            ? {
              platform: 'instagram',
              persistent_menu: [{ locale: 'default', call_to_actions: cleaned }],
              access_token: accessToken,
            }
            : {
              platform: 'instagram',
              fields: ['persistent_menu'],
              access_token: accessToken,
            }
        ),
      });
      if (!res.ok) {
        const txt = await res.text();
        return { ok: false, error: txt.slice(0, 300) };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Subscribes a user's Instagram account to the app's webhook fields.
   * Attempts the full modern surface set first (comments, messages, live_comments,
   * messaging_postbacks, messaging_referral, messaging_reactions, message_edit),
   * and gracefully falls back to core (`comments,messages`) if an app has not yet
   * enabled the extended fields in Meta Developer Portal.
   */
  static async subscribeAccountToWebhook(
    accessToken: string,
    igUserId: string
  ): Promise<boolean> {
    try {
      const apiVersion = API_VERSIONS.instagram;
      const fieldSets = [
        'comments,messages,live_comments,messaging_postbacks,messaging_referral,message_reactions,message_edit',
        'comments,messages,live_comments,messaging_postbacks,messaging_referral,message_reactions',
        'comments,messages,message_reactions,messaging_postbacks',
        'comments,messages,messaging_reactions,messaging_postbacks',
        'comments,messages,message_reactions',
        'comments,messages,messaging_reactions',
        'comments,messages,messaging_postbacks',
        'comments,messages',
        'comments,live_comments',
        'comments',
      ];

      // Priority list of subscription hosts — ordered by token type likelihood.
      // Instagram Login tokens (IGqx…) work on graph.instagram.com.
      // Facebook Business Login tokens (EAA…) work on graph.facebook.com.
      const baseEndpoints = [
        `https://graph.instagram.com/${apiVersion}/me/subscribed_apps`,
        `https://graph.instagram.com/${apiVersion}/${igUserId}/subscribed_apps`,
        `https://graph.facebook.com/${apiVersion}/${igUserId}/subscribed_apps`,
        `https://graph.facebook.com/${apiVersion}/me/subscribed_apps`,
      ];

      for (const subscribedFields of fieldSets) {
        const params = new URLSearchParams({
          subscribed_fields: subscribedFields,
          access_token: accessToken,
        });

        for (const baseEndpoint of baseEndpoints) {
          const endpoint = `${baseEndpoint}?${params.toString()}`;
          try {
            const response = await fetchWithRetry(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: params.toString(),
            });

            const respText = await response.text();
            let data: any = null;
            try { data = JSON.parse(respText); } catch { }

            if (response.ok && (data?.success === true || respText.includes('"success":true'))) {
              logger.info('Instagram account subscribed to webhook successfully', {
                igUserId,
                endpoint: baseEndpoint,
                subscribedFields,
                success: true,
              });
              return true;
            } else {
              logger.warn('Webhook subscription attempt returned non-success', {
                igUserId,
                endpoint: baseEndpoint,
                subscribedFields,
                status: response.status,
                body: respText.substring(0, 300),
              });
            }
          } catch (attemptErr) {
            logger.warn('Webhook subscription attempt failed with network error', {
              igUserId,
              endpoint: baseEndpoint,
              subscribedFields,
              error: attemptErr instanceof Error ? attemptErr.message : String(attemptErr),
            });
          }
        }
      }

      logger.error('All Instagram webhook subscription endpoints failed', { igUserId });
      return false;
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Error subscribing Instagram account to webhook', { igUserId, error: err });
      return false;
    }
  }
}
