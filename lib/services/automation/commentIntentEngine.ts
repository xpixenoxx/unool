import { z } from 'zod';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { lexicalEntropyGuard } from './lexical';
import { detectReplyNaturalnessIssues } from './aiReplyQuality';
import {
  LANGUAGE_DISPLAY_NAMES,
  analyzeMessageLanguage,
  type DetectedLanguageCode,
  type DetectedScriptType,
} from './multilingualEngine';

// ─── Core Constants & Enums (Spec Sections 4, 5, 6, 9, 10) ──────────────────

export const COMMENT_INTENTS = [
  'APPRECIATION',
  'GREETING',
  'QUESTION',
  'INFORMATION_SEEKING',
  'COMPLIMENT',
  'GENERAL_CONVERSATION',
  'HUMOR',
  'SARCASM',
  'CONSTRUCTIVE_FEEDBACK',
  'NEGATIVE_FEEDBACK',
  'COMPLAINT',
  'ABUSE_OR_HARASSMENT',
  'SPAM',
  'AMBIGUOUS',
] as const;

export type CommentIntent = (typeof COMMENT_INTENTS)[number];

export const COMMENT_SENTIMENTS = [
  'POSITIVE',
  'NEUTRAL',
  'NEGATIVE',
  'MIXED',
] as const;

export type CommentSentiment = (typeof COMMENT_SENTIMENTS)[number];

export const COMMENT_RESPONSE_STRATEGIES = [
  'THANK_AND_ACKNOWLEDGE',
  'WARM_GREETING',
  'DIRECT_ANSWER',
  'PROVIDE_INFO',
  'PLAYFUL_WITTY_SARCASM',
  'NATURAL_ACKNOWLEDGE',
  'LINK_OR_BUYER_ASSIST',
  'HUMAN_REVIEW',
  'SKIP',
] as const;

export type CommentResponseStrategy = (typeof COMMENT_RESPONSE_STRATEGIES)[number];

export const COMMENT_ACTIONS = ['AUTO_REPLY', 'FLAG', 'SKIP'] as const;

export type CommentDecisionAction = (typeof COMMENT_ACTIONS)[number];

export type LegacyCommentClassification =
  | 'positive'
  | 'question'
  | 'link_request'
  | 'purchase_intent'
  | 'negative'
  | 'spam'
  | 'harmful'
  | 'unrelated';

// ─── Zod Schemas (Spec Section 9) ───────────────────────────────────────────

export const StructuredCommentDecisionSchema = z.object({
  language: z.string(),
  script: z.string(),
  intent: z.enum(COMMENT_INTENTS),
  sentiment: z.enum(COMMENT_SENTIMENTS),
  is_sarcastic: z.boolean(),
  sarcasm_confidence: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  response_strategy: z.enum(COMMENT_RESPONSE_STRATEGIES),
  action: z.enum(COMMENT_ACTIONS),
  reply: z.string().nullable(),
  requires_human_review: z.boolean(),
  review_reason: z.string().nullable(),
});

export type StructuredCommentDecision = z.infer<typeof StructuredCommentDecisionSchema>;

export const deSlopRefinementSchema = z.object({
  refinedReply: z.string(),
  preservedMeaning: z.boolean().optional().default(true),
});

export interface ConfidenceThresholds {
  autoApproveMin: number;
  contextualEvalMin: number;
  sarcasmReplyMinConfidence: number;
}

export interface ThresholdConfigInput {
  autoConfidenceMin?: number;
  contextualConfidenceMin?: number;
  sarcasmReplyMinConfidence?: number;
  aiConfidenceThreshold?: number;
}

function clampThreshold(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0.4, Math.min(0.99, value));
}

function parseEnvThreshold(name: string): number | undefined {
  const raw = typeof process !== 'undefined' ? process.env?.[name] : undefined;
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Resolves configurable confidence thresholds (Spec Section 10).
 * Defaults: autoApproveMin=0.85, contextualEvalMin=0.65, sarcasmReplyMinConfidence=0.72.
 */
export function resolveConfidenceThresholds(
  cfg?: ThresholdConfigInput | null
): ConfidenceThresholds {
  const baseAuto =
    cfg?.autoConfidenceMin ??
    parseEnvThreshold('AUTOMATION_CONFIDENCE_AUTO_MIN') ??
    0.85;
  const baseContextual =
    cfg?.contextualConfidenceMin ??
    parseEnvThreshold('AUTOMATION_CONFIDENCE_REVIEW_MIN') ??
    0.65;
  const baseSarcasm =
    cfg?.sarcasmReplyMinConfidence ??
    parseEnvThreshold('AUTOMATION_SARCASM_MIN_CONFIDENCE') ??
    0.72;

  let autoApproveMin = clampThreshold(baseAuto, 0.85);
  if (cfg?.aiConfidenceThreshold && cfg.aiConfidenceThreshold > 0) {
    autoApproveMin = Math.max(
      autoApproveMin,
      clampThreshold(cfg.aiConfidenceThreshold / 100, 0.85)
    );
  }
  const contextualEvalMin = Math.min(
    clampThreshold(baseContextual, 0.65),
    autoApproveMin
  );
  const sarcasmReplyMinConfidence = clampThreshold(baseSarcasm, 0.72);

  return {
    autoApproveMin,
    contextualEvalMin,
    sarcasmReplyMinConfidence,
  };
}

// ─── Legacy Mapping Helpers ──────────────────────────────────────────────────

const GREETING_ONLY_REGEX =
  /^\s*(?:hi+|hello+|hey+|gm|good\s+(?:morning|afternoon|evening)|namaste|namaskaram|vanakkam|hola|salut|assalam[\s-]*o[\s-]*alaikum|yo|sup|hiya)[\s!.,👋😊🙂🙏✨❤️]*$/i;

const COMPLIMENT_REGEX =
  /\b(?:beautiful|gorgeous|stunning|handsome|cute|pretty|stylish|classy|clean|sleek|bavundi|baagundi|bagundi|sundar|achha|achi|badiya|badhiya|semma|chennagide|adipoli|chhan|shundor|bhari|kadak|masthu|keka|thopu|looks?\s+(?:great|amazing|good|fire|crazy|sick))\b/i;

const HUMOR_REGEX =
  /\b(?:haha+|hahaha+|lol|lmao|rofl|dead\s+😂|joke|funny|hilarious|bro\s+really)\b/i;

const GENUINE_COMPLAINT_CUE_REGEX =
  /\b(?:worst|terrible|horrible|pathetic|scam|fraud|cheat|cheated|fake|broken|damaged|defective|useless|garbage|trash|waste\s+of\s+money|never\s+buying\s+again|want\s+(?:a\s+)?refund|refund\s+now|no\s+response|late\s+delivery|delayed|order\s+not\s+received|bad\s+experience|very\s+disappointed|disappointed|pathetic\s+service|bakwas|ghatiya|bekar|faltu|assalu\s+baledu|baledu|baledhu|kevalam|mosham|baje|go\s+to\s+hell)\b/i;

const ABUSE_CUE_REGEX =
  /\b(?:idiot|moron|stupid\s+(?:account|brand|people)|kill\s+yourself|fuck\s+(?:you|off)|bastard|asshole|scammer\s+bitch|die\s+you|hate\s+crime)\b/i;

const AGGRESSIVE_INSULT_IN_REPLY_REGEX =
  /\b(?:idiot|moron|stupid|dumb|shut\s+up|cry\s+more|clown|loser|pathetically|get\s+a\s+life|go\s+away|don'?t\s+care\s+about\s+you|your\s+fault|mind\s+your\s+own|f\*\*k|fuck|bastard|asshole)\b/i;

const SARCASM_PLAYFUL_CONSUMER_REGEX =
  /\b(?:apparently\s+need|didn'?t\s+need|wishlist|wallet\s+(?:hates|crying)|bank\s+account|rip\s+(?:my\s+)?wallet|take\s+my\s+money|my\s+budget|forcing\s+me\s+to\s+buy|here\s+we\s+go\s+again|oh\s+great[,.]?\s+(?:now\s+)?my)\b/i;

/**
 * Infers one of the 14 fine-grained intents when a caller/mock provides only
 * the legacy 8-category classification.
 */
export function inferIntentFromLegacyClassification(
  classification: LegacyCommentClassification,
  text: string
): CommentIntent {
  const trimmed = (text || '').trim();
  switch (classification) {
    case 'harmful':
      return 'ABUSE_OR_HARASSMENT';
    case 'spam':
      return 'SPAM';
    case 'negative':
      if (ABUSE_CUE_REGEX.test(trimmed)) return 'ABUSE_OR_HARASSMENT';
      if (/\b(?:order|refund|delivery|charged|broken|damaged|experience|never\s+buying)\b/i.test(trimmed)) {
        return 'COMPLAINT';
      }
      return 'NEGATIVE_FEEDBACK';
    case 'link_request':
    case 'purchase_intent':
      return 'INFORMATION_SEEKING';
    case 'question':
      if (/\b(?:price|cost|rate|entha|enta|dhara|kitna|kitne|evlo|eshtu|ethra|koto|kiti|link|details|available|shipping|delivery|size)\b/i.test(trimmed)) {
        return 'INFORMATION_SEEKING';
      }
      return 'QUESTION';
    case 'positive':
      if (GREETING_ONLY_REGEX.test(trimmed)) return 'GREETING';
      if (HUMOR_REGEX.test(trimmed)) return 'HUMOR';
      if (COMPLIMENT_REGEX.test(trimmed)) return 'COMPLIMENT';
      return 'APPRECIATION';
    case 'unrelated':
    default:
      return trimmed.length <= 2 ? 'AMBIGUOUS' : 'GENERAL_CONVERSATION';
  }
}

export function inferSentimentFromIntent(
  intent: CommentIntent,
  legacyClassification?: LegacyCommentClassification
): CommentSentiment {
  if (legacyClassification === 'harmful' || legacyClassification === 'negative') {
    return 'NEGATIVE';
  }
  switch (intent) {
    case 'APPRECIATION':
    case 'COMPLIMENT':
    case 'GREETING':
    case 'HUMOR':
      return 'POSITIVE';
    case 'NEGATIVE_FEEDBACK':
    case 'COMPLAINT':
    case 'ABUSE_OR_HARASSMENT':
      return 'NEGATIVE';
    case 'CONSTRUCTIVE_FEEDBACK':
    case 'SARCASM':
      return 'MIXED';
    case 'QUESTION':
    case 'INFORMATION_SEEKING':
    case 'GENERAL_CONVERSATION':
    case 'SPAM':
    case 'AMBIGUOUS':
    default:
      return 'NEUTRAL';
  }
}

export function mapIntentToLegacyClassification(
  intent: CommentIntent,
  legacyClassification?: LegacyCommentClassification
): LegacyCommentClassification {
  switch (intent) {
    case 'ABUSE_OR_HARASSMENT':
      return 'harmful';
    case 'SPAM':
      return 'spam';
    case 'NEGATIVE_FEEDBACK':
    case 'COMPLAINT':
      return 'negative';
    case 'QUESTION':
      return legacyClassification === 'link_request' || legacyClassification === 'purchase_intent'
        ? legacyClassification
        : 'question';
    case 'INFORMATION_SEEKING':
      return legacyClassification === 'link_request' || legacyClassification === 'purchase_intent'
        ? legacyClassification
        : 'question';
    case 'APPRECIATION':
    case 'COMPLIMENT':
    case 'GREETING':
    case 'HUMOR':
    case 'SARCASM':
    case 'GENERAL_CONVERSATION':
      return 'positive';
    case 'CONSTRUCTIVE_FEEDBACK':
      return legacyClassification === 'negative' ? 'negative' : 'positive';
    case 'AMBIGUOUS':
    default:
      return 'unrelated';
  }
}

// ─── Response Decision Engine (Spec Sections 5, 6, 9, 10) ───────────────────

export interface CommentDecisionInput {
  commentText: string;
  legacyClassification: LegacyCommentClassification;
  intent?: CommentIntent;
  sentiment?: CommentSentiment;
  isSarcastic?: boolean;
  sarcasmConfidence?: number;
  confidence: number;
  suggestedReply: string;
  shouldAutoReplyModel: boolean;
  shouldFlagForReviewModel: boolean;
  reviewReason?: string | null;
  reasoning?: string;
  languageCode: DetectedLanguageCode;
  detectedScript: DetectedScriptType;
  config: {
    autoReplyPositive?: boolean;
    autoReplyQuestions?: boolean;
    autoReplyLinkRequests?: boolean;
    autoReplyPurchaseIntent?: boolean;
    flagNegative?: boolean;
    flagSpam?: boolean;
    autoConfidenceMin?: number;
    contextualConfidenceMin?: number;
    sarcasmReplyMinConfidence?: number;
    aiConfidenceThreshold?: number;
  };
  isFinalEvaluation?: boolean;
}

export interface ResolvedCommentDecision {
  classification: LegacyCommentClassification;
  intent: CommentIntent;
  sentiment: CommentSentiment;
  isSarcastic: boolean;
  sarcasmConfidence: number;
  confidence: number;
  responseStrategy: CommentResponseStrategy;
  action: CommentDecisionAction;
  shouldAutoReply: boolean;
  shouldFlagForReview: boolean;
  requiresHumanReview: boolean;
  reviewReason: string | null;
  suggestedReply: string;
  structuredReply: string | null;
  needsContextualEvaluation: boolean;
  thresholds: ConfidenceThresholds;
  structuredOutput: StructuredCommentDecision;
}

function formatLanguageLabel(code: DetectedLanguageCode): string {
  return LANGUAGE_DISPLAY_NAMES[code] || 'Unknown';
}

function formatScriptLabel(script: DetectedScriptType): string {
  switch (script) {
    case 'native':
      return 'Native';
    case 'romanized':
      return 'Romanized';
    case 'mixed_script':
      return 'Mixed';
    case 'latin':
      return 'Latin';
    default:
      return 'Unknown';
  }
}

function isToggleAllowedForClassification(
  classification: LegacyCommentClassification,
  cfg: CommentDecisionInput['config']
): boolean {
  switch (classification) {
    case 'positive':
      return cfg.autoReplyPositive !== false;
    case 'question':
      return cfg.autoReplyQuestions !== false;
    case 'link_request':
      return cfg.autoReplyLinkRequests !== false;
    case 'purchase_intent':
      return cfg.autoReplyPurchaseIntent ?? true;
    default:
      return false;
  }
}

/**
 * Deterministic Response Decision Engine.
 * Safety and escalation rules ALWAYS override model confidence.
 */
export function resolveCommentDecision(input: CommentDecisionInput): ResolvedCommentDecision {
  const thresholds = resolveConfidenceThresholds(input.config);
  const rawConfidence = Number.isFinite(input.confidence)
    ? Math.max(0, Math.min(1, input.confidence))
    : 0;
  const text = (input.commentText || '').trim();

  let intent: CommentIntent =
    input.intent ?? inferIntentFromLegacyClassification(input.legacyClassification, text);
  let sentiment: CommentSentiment =
    input.sentiment ?? inferSentimentFromIntent(intent, input.legacyClassification);
  let isSarcastic = Boolean(input.isSarcastic) || intent === 'SARCASM';
  let sarcasmConfidence = Number.isFinite(input.sarcasmConfidence)
    ? Math.max(0, Math.min(1, input.sarcasmConfidence!))
    : intent === 'SARCASM'
      ? rawConfidence
      : 0;

  const flagNegative = input.config.flagNegative !== false;
  const flagSpam = input.config.flagSpam !== false;
  const hasGenuineComplaintCue = GENUINE_COMPLAINT_CUE_REGEX.test(text);
  const hasAbuseCue = ABUSE_CUE_REGEX.test(text);
  const hasPlayfulConsumerSarcasm = SARCASM_PLAYFUL_CONSUMER_REGEX.test(text);

  // Safeguard 1: Never allow genuine complaint/abuse cues to be misclassified as playful sarcasm
  if (hasAbuseCue && intent !== 'ABUSE_OR_HARASSMENT') {
    intent = 'ABUSE_OR_HARASSMENT';
    sentiment = 'NEGATIVE';
    isSarcastic = false;
    sarcasmConfidence = 0;
  } else if (
    hasGenuineComplaintCue &&
    !hasPlayfulConsumerSarcasm &&
    (intent === 'SARCASM' || intent === 'HUMOR' || sentiment === 'NEGATIVE')
  ) {
    intent = /\b(?:order|refund|delivery|charged|broken|damaged|experience|never\s+buying)\b/i.test(text)
      ? 'COMPLAINT'
      : 'NEGATIVE_FEEDBACK';
    sentiment = 'NEGATIVE';
    isSarcastic = false;
    sarcasmConfidence = 0;
  }

  let classification = mapIntentToLegacyClassification(intent, input.legacyClassification);

  // Safeguard 2: Abuse / Harassment — always flag immediately, never reply (confidence never overrides)
  if (intent === 'ABUSE_OR_HARASSMENT' || input.legacyClassification === 'harmful') {
    const reason = input.reviewReason || 'Abusive or harmful comment — flagged immediately for human review.';
    return buildResolved({
      classification: 'harmful',
      intent: 'ABUSE_OR_HARASSMENT',
      sentiment: 'NEGATIVE',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason: reason,
      suggestedReply: 'SKIP',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
    });
  }

  // Safeguard 3: Spam — never reply, flag per workspace toggle
  if (intent === 'SPAM' || input.legacyClassification === 'spam') {
    const reason = flagSpam ? (input.reviewReason || 'Suspected spam or promotional comment.') : null;
    return buildResolved({
      classification: 'spam',
      intent: 'SPAM',
      sentiment: 'NEUTRAL',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: rawConfidence,
      responseStrategy: 'SKIP',
      action: flagSpam ? 'FLAG' : 'SKIP',
      shouldAutoReply: false,
      shouldFlagForReview: flagSpam,
      requiresHumanReview: flagSpam,
      reviewReason: reason,
      suggestedReply: 'SKIP',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
    });
  }

  // Safeguard 4: Negative feedback & complaints — NEVER auto-reply publicly, NEVER sarcastic
  if (
    intent === 'COMPLAINT' ||
    intent === 'NEGATIVE_FEEDBACK' ||
    (input.legacyClassification === 'negative' && !(intent === 'SARCASM' && sentiment !== 'NEGATIVE'))
  ) {
    const resolvedNegativeIntent: CommentIntent =
      intent === 'COMPLAINT' || intent === 'NEGATIVE_FEEDBACK' ? intent : 'NEGATIVE_FEEDBACK';
    const reason =
      input.reviewReason ||
      (resolvedNegativeIntent === 'COMPLAINT'
        ? 'Customer expressing dissatisfaction or raising a complaint.'
        : 'Negative feedback requires owner review before responding.');
    return buildResolved({
      classification: 'negative',
      intent: resolvedNegativeIntent,
      sentiment: 'NEGATIVE',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: flagNegative,
      requiresHumanReview: true,
      reviewReason: reason,
      suggestedReply: input.suggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
    });
  }

  // Safeguard 5: Constructive feedback with negative sentiment → human review
  if (intent === 'CONSTRUCTIVE_FEEDBACK' && sentiment === 'NEGATIVE') {
    return buildResolved({
      classification: 'negative',
      intent: 'CONSTRUCTIVE_FEEDBACK',
      sentiment: 'NEGATIVE',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: flagNegative,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason || 'Constructive feedback with negative tone — routed for owner review.',
      suggestedReply: input.suggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
    });
  }

  // Safeguard 6: Ambiguous comments — never guess, escalate
  if (intent === 'AMBIGUOUS') {
    return buildResolved({
      classification: 'unrelated',
      intent: 'AMBIGUOUS',
      sentiment,
      isSarcastic: false,
      sarcasmConfidence,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason || 'Comment meaning is ambiguous — escalated to avoid an inappropriate reply.',
      suggestedReply: '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
    });
  }

  // Select response strategy for safe non-escalated intents
  let responseStrategy: CommentResponseStrategy;
  if (intent === 'SARCASM') {
    if (sentiment === 'NEGATIVE') {
      // Negative sarcasm carries escalation risk — send to human review
      return buildResolved({
        classification: 'negative',
        intent: 'SARCASM',
        sentiment: 'NEGATIVE',
        isSarcastic: true,
        sarcasmConfidence,
        confidence: rawConfidence,
        responseStrategy: 'HUMAN_REVIEW',
        action: 'FLAG',
        shouldAutoReply: false,
        shouldFlagForReview: flagNegative,
        requiresHumanReview: true,
        reviewReason:
          input.reviewReason || 'Negative sarcastic comment — routed for human review to avoid escalating.',
        suggestedReply: input.suggestedReply || '',
        structuredReply: null,
        needsContextualEvaluation: false,
        thresholds,
        languageCode: input.languageCode,
        detectedScript: input.detectedScript,
      });
    }
    responseStrategy =
      sarcasmConfidence >= thresholds.sarcasmReplyMinConfidence
        ? 'PLAYFUL_WITTY_SARCASM'
        : 'NATURAL_ACKNOWLEDGE';
  } else if (intent === 'HUMOR') {
    responseStrategy =
      isSarcastic &&
      sentiment !== 'NEGATIVE' &&
      sarcasmConfidence >= thresholds.sarcasmReplyMinConfidence
        ? 'PLAYFUL_WITTY_SARCASM'
        : 'NATURAL_ACKNOWLEDGE';
  } else if (intent === 'APPRECIATION' || intent === 'COMPLIMENT') {
    responseStrategy = 'THANK_AND_ACKNOWLEDGE';
  } else if (intent === 'GREETING') {
    responseStrategy = 'WARM_GREETING';
  } else if (intent === 'QUESTION') {
    responseStrategy =
      classification === 'link_request' || classification === 'purchase_intent'
        ? 'LINK_OR_BUYER_ASSIST'
        : 'DIRECT_ANSWER';
  } else if (intent === 'INFORMATION_SEEKING') {
    responseStrategy =
      classification === 'link_request' || classification === 'purchase_intent'
        ? 'LINK_OR_BUYER_ASSIST'
        : 'PROVIDE_INFO';
  } else {
    responseStrategy = 'NATURAL_ACKNOWLEDGE';
  }

  // Confidence bands (Spec Section 10)
  if (rawConfidence < thresholds.contextualEvalMin) {
    return buildResolved({
      classification,
      intent,
      sentiment,
      isSarcastic,
      sarcasmConfidence,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason ||
        `Low classification confidence (${Math.round(rawConfidence * 100)}%) — routed for human review.`,
      suggestedReply: input.suggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
    });
  }

  if (rawConfidence < thresholds.autoApproveMin) {
    if (!input.isFinalEvaluation) {
      return buildResolved({
        classification,
        intent,
        sentiment,
        isSarcastic,
        sarcasmConfidence,
        confidence: rawConfidence,
        responseStrategy,
        action: 'FLAG',
        shouldAutoReply: false,
        shouldFlagForReview: true,
        requiresHumanReview: true,
        reviewReason:
          input.reviewReason ||
          `Moderate confidence (${Math.round(rawConfidence * 100)}%) — requires contextual evaluation.`,
        suggestedReply: input.suggestedReply || '',
        structuredReply: null,
        needsContextualEvaluation: true,
        thresholds,
        languageCode: input.languageCode,
        detectedScript: input.detectedScript,
      });
    }
    return buildResolved({
      classification,
      intent,
      sentiment,
      isSarcastic,
      sarcasmConfidence,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason ||
        `Confidence remained below ${Math.round(thresholds.autoApproveMin * 100)}% after contextual review.`,
      suggestedReply: input.suggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
    });
  }

  // High confidence (0.85–1.00): check workspace toggle & model reply eligibility
  const cleanReply = (input.suggestedReply || '').trim();
  const toggleAllowed = isToggleAllowedForClassification(classification, input.config);
  const canAutoReply =
    toggleAllowed &&
    Boolean(input.shouldAutoReplyModel) &&
    Boolean(cleanReply) &&
    cleanReply !== 'SKIP';

  const needsReview = !canAutoReply && Boolean(input.shouldFlagForReviewModel);
  const action: CommentDecisionAction = canAutoReply
    ? 'AUTO_REPLY'
    : needsReview
      ? 'FLAG'
      : 'SKIP';

  return buildResolved({
    classification,
    intent,
    sentiment,
    isSarcastic,
    sarcasmConfidence,
    confidence: rawConfidence,
    responseStrategy,
    action,
    shouldAutoReply: canAutoReply,
    shouldFlagForReview: needsReview,
    requiresHumanReview: needsReview,
    reviewReason: needsReview ? (input.reviewReason || input.reasoning || null) : null,
    suggestedReply: cleanReply,
    structuredReply: canAutoReply ? cleanReply : null,
    needsContextualEvaluation: false,
    thresholds,
    languageCode: input.languageCode,
    detectedScript: input.detectedScript,
  });
}

function buildResolved(args: {
  classification: LegacyCommentClassification;
  intent: CommentIntent;
  sentiment: CommentSentiment;
  isSarcastic: boolean;
  sarcasmConfidence: number;
  confidence: number;
  responseStrategy: CommentResponseStrategy;
  action: CommentDecisionAction;
  shouldAutoReply: boolean;
  shouldFlagForReview: boolean;
  requiresHumanReview: boolean;
  reviewReason: string | null;
  suggestedReply: string;
  structuredReply: string | null;
  needsContextualEvaluation: boolean;
  thresholds: ConfidenceThresholds;
  languageCode: DetectedLanguageCode;
  detectedScript: DetectedScriptType;
}): ResolvedCommentDecision {
  const structuredOutput: StructuredCommentDecision = {
    language: formatLanguageLabel(args.languageCode),
    script: formatScriptLabel(args.detectedScript),
    intent: args.intent,
    sentiment: args.sentiment,
    is_sarcastic: args.isSarcastic,
    sarcasm_confidence: Number(args.sarcasmConfidence.toFixed(2)),
    confidence: Number(args.confidence.toFixed(2)),
    response_strategy: args.responseStrategy,
    action: args.action,
    reply: args.structuredReply,
    requires_human_review: args.requiresHumanReview,
    review_reason: args.reviewReason,
  };

  return {
    classification: args.classification,
    intent: args.intent,
    sentiment: args.sentiment,
    isSarcastic: args.isSarcastic,
    sarcasmConfidence: args.sarcasmConfidence,
    confidence: args.confidence,
    responseStrategy: args.responseStrategy,
    action: args.action,
    shouldAutoReply: args.shouldAutoReply,
    shouldFlagForReview: args.shouldFlagForReview,
    requiresHumanReview: args.requiresHumanReview,
    reviewReason: args.reviewReason,
    suggestedReply: args.suggestedReply,
    structuredReply: args.structuredReply,
    needsContextualEvaluation: args.needsContextualEvaluation,
    thresholds: args.thresholds,
    structuredOutput,
  };
}

const LANGUAGE_NAME_TO_CODE: Record<string, DetectedLanguageCode> = {
  english: 'en',
  en: 'en',
  telugu: 'te',
  tenglish: 'te',
  te: 'te',
  hindi: 'hi',
  hinglish: 'hi',
  hi: 'hi',
  tamil: 'ta',
  tanglish: 'ta',
  ta: 'ta',
  kannada: 'kn',
  kanglish: 'kn',
  kn: 'kn',
  malayalam: 'ml',
  manglish: 'ml',
  ml: 'ml',
  bengali: 'bn',
  bangla: 'bn',
  banglish: 'bn',
  bn: 'bn',
  marathi: 'mr',
  mr: 'mr',
  arabic: 'ar',
  ar: 'ar',
  spanish: 'es',
  es: 'es',
  portuguese: 'pt',
  pt: 'pt',
  french: 'fr',
  fr: 'fr',
};

/**
 * Maps an LLM-reported language name (e.g. "Telugu", "Tenglish", "Hinglish")
 * to our normalized DetectedLanguageCode, or null if unrecognized.
 */
export function mapLanguageNameToCode(raw?: string | null): DetectedLanguageCode | null {
  const cleaned = (raw || '').trim().toLowerCase().split(/[\s/+()-]+/)[0];
  if (!cleaned) return null;
  return LANGUAGE_NAME_TO_CODE[cleaned] ?? null;
}

// ─── De-Slop Humanization Layer (Spec Section 8) ────────────────────────────

const SLOP_CORPORATE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bthank\s+you\s+for\s+sharing\s+your\s+thoughts\b/i, reason: 'robotic phrase "thank you for sharing your thoughts"' },
  { pattern: /\bwe\s+truly\s+appreciate\s+your\s+valuable\s+feedback\b/i, reason: 'corporate phrase "we truly appreciate your valuable feedback"' },
  { pattern: /\bthank\s+you\s+for\s+your\s+kind\s+words\b/i, reason: 'template phrase "thank you for your kind words"' },
  { pattern: /\bthank\s+you\s+for\s+your\s+wonderful\s+comment\b/i, reason: 'template phrase "thank you for your wonderful comment"' },
  { pattern: /\bwe\s+appreciate\s+your\s+(?:support|engagement|feedback)\b/i, reason: 'corporate template "we appreciate your support/feedback"' },
  { pattern: /\bthank(?:s| you)\s+for\s+reaching\s+out\b/i, reason: 'corporate support opener' },
  { pattern: /\bi['’]?d\s+be\s+(?:more\s+than\s+)?happy\s+to\s+(?:help|assist)\b/i, reason: 'robotic support phrase' },
  { pattern: /\b(?:feel\s+free|don['’]?t\s+hesitate)\s+to\s+(?:reach\s+out|ask|let\s+me\s+know)\b/i, reason: 'generic support closer' },
  { pattern: /\blet\s+me\s+know\s+if\s+(?:you\s+need\s+anything\s+else|there['’]?s\s+anything\s+else)\b/i, reason: 'support-bot closer' },
  { pattern: /\bhope\s+this\s+helps[!.]?\b/i, reason: 'stock AI closer' },
  { pattern: /\bin\s+today['’]?s\s+(?:fast[- ]paced|digital)\s+(?:world|landscape)\b/i, reason: 'stock AI intro' },
  { pattern: /\b(?:delve|tapestry|seamlessly|game[- ]changer|transformative|synergy|holistic|paradigm|supercharge|leverage)\b/i, reason: 'AI slop vocabulary' },
  { pattern: /ani\s+vinadam\s+cha+la\s+santosham/i, reason: 'literal translated Telugu filler' },
  { pattern: /vishayam\s+meeku\s+interest\s+untundi/i, reason: 'forced generic Telugu question' },
  { pattern: /what\s+else\s+in\s+this\s+post\s+interests\s+you/i, reason: 'forced generic engagement question' },
];

const FORMAL_GREETING_ON_COMPLIMENT_REGEX =
  /^(?:dear\s+\w+|greetings[,!]|hello\s+valued\s+customer|hi\s+there,?\s+thank\s+you\s+for\s+your\s+message)/i;

const NATIVE_SCRIPT_REGEX_BY_LANG: Partial<Record<DetectedLanguageCode, RegExp>> = {
  te: /[\u0C00-\u0C7F]/,
  hi: /[\u0900-\u097F]/,
  mr: /[\u0900-\u097F]/,
  ta: /[\u0B80-\u0BFF]/,
  kn: /[\u0C80-\u0CFF]/,
  ml: /[\u0D00-\u0D7F]/,
  bn: /[\u0980-\u09FF]/,
  ar: /[\u0600-\u06FF]/,
};

const PRICE_EXTRACT_REGEX = /(?:₹|\$|€|£|\bUSD\s*|\bINR\s*|\bRs\.?\s*)\s*\d[\d,]*(?:\.\d{1,2})?/gi;
const URL_EXTRACT_REGEX = /https?:\/\/[^\s)"'<>]+|www\.[^\s)"'<>]+/gi;
const PROMO_EXTRACT_REGEX = /\b(?:code|coupon|promo)\s*[:\-]?\s*["']?([A-Z0-9]{4,18})["']?/g;

function normalizeNumeric(raw: string): string {
  return raw.replace(/[^0-9.]/g, '');
}

function countEmojis(text: string): number {
  const matches = text.match(/\p{Extended_Pictographic}/gu);
  return matches ? matches.length : 0;
}

function stripOuterQuotesAndMarkdown(text: string): string {
  const cleaned = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/!{3,}/g, '!')
    .replace(/\?{2,}/g, '?')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith('“') && cleaned.endsWith('”')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    return cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export interface AnalyzeReplySlopInput {
  replyText: string;
  commentText: string;
  intent: CommentIntent;
  responseStrategy: CommentResponseStrategy;
  languageCode: DetectedLanguageCode;
  detectedScript: DetectedScriptType;
  recentReplies?: string[];
  legacyClassification?: LegacyCommentClassification;
}

/**
 * Deterministic check detecting robotic, repetitive, overly long, script-mismatched,
 * parroted, or unsafe wording that warrants the De-Slop refinement pass.
 */
export function analyzeReplySlop(input: AnalyzeReplySlopInput): string[] {
  const reply = (input.replyText || '').trim();
  if (!reply || reply === 'SKIP') return [];
  const reasons: string[] = [];

  for (const rule of SLOP_CORPORATE_PATTERNS) {
    if (rule.pattern.test(reply)) {
      reasons.push(rule.reason);
    }
  }

  if (
    (input.intent === 'APPRECIATION' || input.intent === 'COMPLIMENT') &&
    FORMAL_GREETING_ON_COMPLIMENT_REGEX.test(reply)
  ) {
    reasons.push('unnecessary formal greeting on simple compliment');
  }

  if (/!{3,}|[?!]{3,}/.test(reply)) {
    reasons.push('excessive punctuation');
  }

  if (countEmojis(reply) > 2) {
    reasons.push('too many emojis (max 2)');
  }

  const isSimpleIntent =
    input.intent === 'APPRECIATION' ||
    input.intent === 'COMPLIMENT' ||
    input.intent === 'GREETING' ||
    input.intent === 'HUMOR' ||
    input.intent === 'SARCASM' ||
    input.intent === 'GENERAL_CONVERSATION';
  if (isSimpleIntent && input.commentText.trim().length <= 40 && reply.length > 220) {
    reasons.push('reply is too long for a simple comment');
  }

  if (input.recentReplies && input.recentReplies.length > 0) {
    if (lexicalEntropyGuard.isTooSimilar(reply, input.recentReplies.slice(0, 10))) {
      reasons.push('too similar to recent replies');
    }
  }

  const naturalnessIssues = detectReplyNaturalnessIssues(
    reply,
    input.commentText,
    input.legacyClassification
  );
  reasons.push(...naturalnessIssues);

  // Native-script mismatch check (customer wrote pure native regional script)
  if (input.detectedScript === 'native' && input.languageCode !== 'en') {
    const scriptRegex = NATIVE_SCRIPT_REGEX_BY_LANG[input.languageCode];
    if (scriptRegex && !scriptRegex.test(reply)) {
      reasons.push(`script mismatch: customer wrote native ${formatLanguageLabel(input.languageCode)} script`);
    }
  }

  // Romanized regional language-mismatch check (e.g. Romanized Telugu answered in pure English)
  if (input.detectedScript === 'romanized' && input.languageCode !== 'en' && input.languageCode !== 'unknown') {
    const replyLang = analyzeMessageLanguage(reply);
    const matchesTarget =
      replyLang.primaryLanguage === input.languageCode ||
      replyLang.detectedLanguages.includes(input.languageCode);
    if (!matchesTarget) {
      const targetLabel = formatLanguageLabel(input.languageCode);
      reasons.push(
        `language mismatch: customer wrote Romanized ${targetLabel} — reply in natural spoken ${targetLabel}+English code-mix, not pure English`
      );
    }
  }

  // Aggressive or insulting language during sarcastic banter
  if (
    input.responseStrategy === 'PLAYFUL_WITTY_SARCASM' &&
    AGGRESSIVE_INSULT_IN_REPLY_REGEX.test(reply)
  ) {
    reasons.push('aggressive or insulting wording inside sarcastic reply');
  }

  return Array.from(new Set(reasons));
}

export interface ValidateDeSlopInput {
  originalReply: string;
  refinedReply: string;
  commentText: string;
  intent: CommentIntent;
  responseStrategy: CommentResponseStrategy;
  languageCode: DetectedLanguageCode;
  detectedScript: DetectedScriptType;
  allowedFactsText?: string;
  recentReplies?: string[];
  originalIssueCount: number;
}

/**
 * Ensures the De-Slop refinement NEVER alters facts, prices, links, or safety.
 */
export function validateDeSlopPreservation(input: ValidateDeSlopInput): {
  valid: boolean;
  reason?: string;
} {
  const refined = (input.refinedReply || '').trim();
  if (!refined || refined === 'SKIP') {
    return { valid: false, reason: 'refined reply is empty' };
  }
  if (refined.length > 320) {
    return { valid: false, reason: 'refined reply exceeds mobile length' };
  }
  if (/\bas\s+an\s+ai\b|\blanguage\s+model\b|\bi\s+am\s+a\s+bot\b/i.test(refined)) {
    return { valid: false, reason: 'AI identity leak in refined reply' };
  }
  if (AGGRESSIVE_INSULT_IN_REPLY_REGEX.test(refined)) {
    return { valid: false, reason: 'aggressive or insulting tone introduced by refinement' };
  }

  // Must preserve every currency/price figure from original reply
  const origPrices = (input.originalReply.match(PRICE_EXTRACT_REGEX) || []).map(normalizeNumeric);
  const refinedPrices = (refined.match(PRICE_EXTRACT_REGEX) || []).map(normalizeNumeric);
  for (const origP of origPrices) {
    if (origP && !refinedPrices.includes(origP)) {
      return { valid: false, reason: `refined reply dropped price figure ${origP}` };
    }
  }

  // Must NOT introduce new unverified prices
  const allowedCorpus = `${input.originalReply}\n${input.commentText}\n${input.allowedFactsText || ''}`;
  const allowedNums = new Set(
    (allowedCorpus.match(/\d[\d,]*(?:\.\d{1,2})?/g) || []).map(normalizeNumeric)
  );
  for (const refP of refinedPrices) {
    if (refP && !allowedNums.has(refP)) {
      return { valid: false, reason: `refined reply invented unverified price ${refP}` };
    }
  }

  // Must NOT invent promo codes
  PROMO_EXTRACT_REGEX.lastIndex = 0;
  const allowedLower = allowedCorpus.toLowerCase();
  let codeMatch: RegExpExecArray | null;
  while ((codeMatch = PROMO_EXTRACT_REGEX.exec(refined)) !== null) {
    const code = codeMatch[1];
    if (code && !allowedLower.includes(code.toLowerCase())) {
      return { valid: false, reason: `refined reply invented promo code ${code}` };
    }
  }

  // Must preserve every URL present in original reply
  const origUrls = (input.originalReply.match(URL_EXTRACT_REGEX) || []).map((u) =>
    u.replace(/[.,;!?]+$/, '').toLowerCase()
  );
  const refinedUrls = (refined.match(URL_EXTRACT_REGEX) || []).map((u) =>
    u.replace(/[.,;!?]+$/, '').toLowerCase()
  );
  for (const origUrl of origUrls) {
    if (!refinedUrls.includes(origUrl)) {
      return { valid: false, reason: 'refined reply dropped required URL' };
    }
  }

  // Verify the refinement actually reduced slop issues
  const refinedIssues = analyzeReplySlop({
    replyText: refined,
    commentText: input.commentText,
    intent: input.intent,
    responseStrategy: input.responseStrategy,
    languageCode: input.languageCode,
    detectedScript: input.detectedScript,
    recentReplies: input.recentReplies,
  });
  if (refinedIssues.length > input.originalIssueCount) {
    return { valid: false, reason: 'refined reply introduced more slop issues than original' };
  }

  return { valid: true };
}

export interface GroqObjectClientLike {
  generateObject<T extends z.ZodTypeAny>(
    prompt: string,
    schema: T,
    options?: {
      systemPrompt?: string;
      temperature?: number;
      maxTokens?: number;
      skipCache?: boolean;
    }
  ): Promise<{ ok: true; value: z.infer<T> } | { ok: false; error: { message: string } }>;
}

export interface DeSlopRunInput {
  groq: GroqObjectClientLike;
  replyText: string;
  commentText: string;
  intent: CommentIntent;
  sentiment: CommentSentiment;
  responseStrategy: CommentResponseStrategy;
  languageCode: DetectedLanguageCode;
  detectedScript: DetectedScriptType;
  allowedFactsText?: string;
  recentReplies?: string[];
  legacyClassification?: LegacyCommentClassification;
  sanitizeLinks?: (text: string) => string;
}

export interface DeSlopRunResult {
  replyText: string;
  deSlopApplied: boolean;
  deSlopReasons: string[];
}

/**
 * Lightweight De-Slop Humanization Layer (Spec Section 8).
 * - If the draft is already natural (0 issues), returns immediately with 0 extra LLM calls.
 * - Otherwise triggers a single constrained refinement pass, validates meaning/fact/safety
 *   preservation, and gracefully falls back to the validated original on any error.
 */
export async function runDeSlopHumanizationLayer(
  input: DeSlopRunInput
): Promise<DeSlopRunResult> {
  const original = (input.replyText || '').trim();
  if (!original || original === 'SKIP') {
    return { replyText: original, deSlopApplied: false, deSlopReasons: [] };
  }

  const reasons = analyzeReplySlop({
    replyText: original,
    commentText: input.commentText,
    intent: input.intent,
    responseStrategy: input.responseStrategy,
    languageCode: input.languageCode,
    detectedScript: input.detectedScript,
    recentReplies: input.recentReplies,
    legacyClassification: input.legacyClassification,
  });

  if (reasons.length === 0) {
    return { replyText: original, deSlopApplied: false, deSlopReasons: [] };
  }

  const fallbackCleaned = stripOuterQuotesAndMarkdown(original);
  const languageLabel = formatLanguageLabel(input.languageCode);
  const scriptLabel = formatScriptLabel(input.detectedScript);
  const recentBlock =
    input.recentReplies && input.recentReplies.length > 0
      ? input.recentReplies
          .slice(0, 8)
          .map((r, i) => `  ${i + 1}. "${r}"`)
          .join('\n')
      : '  (none)';

  const deSlopPrompt = `Refine this social media comment reply so it sounds like a real human brand owner typing from their phone.

Comment: "${input.commentText}"
Detected language/script: ${languageLabel} (${scriptLabel})
Intent: ${input.intent} | Sentiment: ${input.sentiment} | Strategy: ${input.responseStrategy}
Original draft: "${original}"
Issues to fix: ${reasons.join('; ')}

Recent replies to avoid repeating:
${recentBlock}

RULES:
- Keep the EXACT same factual meaning, prices, product details, availability, and URLs. NEVER invent or drop any price/URL/fact.
- Keep the tone matched to strategy "${input.responseStrategy}" (do NOT turn neutral into sarcastic, and keep sarcastic replies mild, playful, witty, never insulting or defensive).
- Match the commenter's language and script (${languageLabel}, ${scriptLabel}). If the customer wrote pure native script, reply in that SAME native script. If the customer wrote Romanized ${languageLabel} (English letters), you MUST reply in natural spoken ${languageLabel} + English code-mix (the way a normal human talks) — NEVER reply in pure English.
- Use simple everyday spoken wording (1–2 short sentences max, 0–2 emojis max, no corporate fluff, no "Thank you for sharing your thoughts", no "We truly appreciate your valuable feedback", no parroting, no "Sare/Sari/Theek hai/Okay" compliment openers).
- Return ONLY valid JSON: { "refinedReply": "the single refined reply text", "preservedMeaning": true }`;

  try {
    const refineRes = await input.groq.generateObject(deSlopPrompt, deSlopRefinementSchema, {
      systemPrompt:
        'You are a human social media editor who removes robotic AI wording while strictly preserving facts, language, script, intent, and safety.',
      temperature: 0.78,
      maxTokens: 800,
      skipCache: true,
    });

    if (!refineRes.ok) {
      logger.debug('De-Slop refinement call failed — keeping original validated reply', {
        error: refineRes.error.message,
      });
      return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons };
    }

    if (refineRes.value.preservedMeaning === false) {
      return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons };
    }

    let refined = stripOuterQuotesAndMarkdown(refineRes.value.refinedReply || '');
    if (input.sanitizeLinks) {
      refined = input.sanitizeLinks(refined);
    }

    const validation = validateDeSlopPreservation({
      originalReply: original,
      refinedReply: refined,
      commentText: input.commentText,
      intent: input.intent,
      responseStrategy: input.responseStrategy,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      allowedFactsText: input.allowedFactsText,
      recentReplies: input.recentReplies,
      originalIssueCount: reasons.length,
    });

    if (!validation.valid) {
      logger.debug('De-Slop refinement rejected by preservation guard', {
        reason: validation.reason,
      });
      return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons };
    }

    return {
      replyText: refined,
      deSlopApplied: refined !== original,
      deSlopReasons: reasons,
    };
  } catch (err) {
    logger.debug('De-Slop layer caught error — keeping original validated reply', {
      error: err instanceof Error ? err.message : String(err),
    });
    return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons };
  }
}

// ─── Thread Context Loader (Spec Section 11) ────────────────────────────────

export interface ThreadTurnMessage {
  role: 'user' | 'assistant';
  text: string;
}

/**
 * Loads recent comment thread turns for the same commenter on the same post
 * so the AI understands prior conversation without leaking other users' history.
 * Strictly fault-tolerant so mocked Supabase clients in tests degrade cleanly to [].
 */
export async function loadCommentThreadContext(
  workspaceId: string,
  mediaId?: string | null,
  commenterUsername?: string | null,
  maxRows = 3
): Promise<ThreadTurnMessage[]> {
  const cleanUser = (commenterUsername || '').replace(/^@/, '').trim();
  if (!workspaceId || !mediaId || !cleanUser) return [];

  try {
    const client = supabaseAdmin as unknown as {
      from?: (table: string) => any;
    };
    if (typeof client?.from !== 'function') return [];

    let query = client.from('instagram_comment_logs');
    if (typeof query?.select !== 'function') return [];
    query = query.select('comment_text, suggested_reply, auto_replied, created_at');
    if (typeof query?.eq !== 'function') return [];
    query = query
      .eq('workspace_id', workspaceId)
      .eq('media_id', mediaId)
      .eq('commenter_username', cleanUser);
    if (typeof query?.order === 'function') {
      query = query.order('created_at', { ascending: false });
    }
    if (typeof query?.limit === 'function') {
      query = query.limit(maxRows);
    }

    const res = await query;
    const rows = Array.isArray(res?.data) ? res.data : [];
    if (rows.length === 0) return [];

    const chronological = [...rows].reverse();
    const turns: ThreadTurnMessage[] = [];
    for (const row of chronological) {
      if (typeof row?.comment_text === 'string' && row.comment_text.trim()) {
        turns.push({ role: 'user', text: row.comment_text.trim() });
      }
      if (
        row?.auto_replied === true &&
        typeof row?.suggested_reply === 'string' &&
        row.suggested_reply.trim() &&
        row.suggested_reply.trim() !== 'SKIP'
      ) {
        turns.push({ role: 'assistant', text: row.suggested_reply.trim() });
      }
    }
    return turns.slice(-6);
  } catch (err) {
    logger.debug('loadCommentThreadContext degraded gracefully', {
      workspaceId,
      mediaId,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}
