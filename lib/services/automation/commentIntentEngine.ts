import { z } from 'zod';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { lexicalEntropyGuard } from './lexical';
import {
  detectReplyNaturalnessIssues,
  isEmailAllowedInFacts,
  isPhoneAllowedInFacts,
  isRawJsonOrAnalysisLeak,
  isToolAttributionQuestion,
} from './aiReplyQuality';
export { isToolAttributionQuestion };
import {
  LANGUAGE_DISPLAY_NAMES,
  analyzeMessageLanguage,
  getLanguageSpecificWritingGuide,
  type DetectedLanguageCode,
  type DetectedScriptType,
} from './multilingualEngine';
import type {
  PromotionalExclusionReason,
  PromotionalIntentCategory,
} from './promotionalLinkEngine';

// ─── Core Constants & Enums (Spec Sections 4, 5, 6, 9, 10) ──────────────────

export const COMMENT_INTENTS = [
  'APPRECIATION',
  'GREETING',
  'QUESTION',
  'PRODUCT_INQUIRY',
  'PRICE_INQUIRY',
  'PURCHASE_INTENT',
  'INFORMATION_SEEKING',
  'COMPLIMENT',
  'GENERAL_OBSERVATION',
  'GENERAL_CONVERSATION',
  'HUMOR',
  'SARCASM',
  'CONSTRUCTIVE_FEEDBACK',
  'NEGATIVE_FEEDBACK',
  'COMPLAINT',
  'FRUSTRATION',
  'PROVOCATION',
  'ABUSE_OR_HARASSMENT',
  'SPAM',
  'SENSITIVE_ISSUE',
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
  secondary_intent: z.enum(COMMENT_INTENTS).nullable().optional(),
  interpretation: z.string().nullable().optional(),
  emotion: z.string().nullable().optional(),
  humor_detected: z.boolean().optional(),
  humor_type: z.string().nullable().optional(),
  sarcasm_meaning: z.string().nullable().optional(),
  customer_expectation: z.string().nullable().optional(),
  tone: z.string().nullable().optional(),
  sentiment: z.enum(COMMENT_SENTIMENTS),
  is_sarcastic: z.boolean(),
  sarcasm_confidence: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  info_found_in_context: z.boolean().nullable().optional(),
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
    const thresholdFraction =
      cfg.aiConfidenceThreshold <= 1
        ? cfg.aiConfidenceThreshold
        : cfg.aiConfidenceThreshold / 100;
    autoApproveMin = Math.max(
      autoApproveMin,
      clampThreshold(thresholdFraction, 0.85)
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
  /\b(?:worst|terrible|horrible|pathetic|scam|fraud|cheat|cheated|fake|broken|damaged|defective|useless|garbage|trash|waste\s+of\s+money|waste\s+product|cheap\s+quality|poor\s+quality|not\s+satisfied|this\s+is\s+not\s+good|very\s+bad|never\s+buying\s+again|want\s+(?:a\s+)?refund|refund\s+now|no\s+response|late\s+delivery|delivery\s+(?:was|is)\s+(?:very\s+|too\s+|so\s+|extremely\s+)?late|delayed|order\s+not\s+received|still\s+waiting\s+for\s+(?:my\s+)?order|bad\s+experience|very\s+disappointed|disappointed|pathetic\s+service|doesn'?t\s+work|does\s+not\s+work|not\s+working|stopped\s+working|bakwas|ghatiya|bekar|faltu|assalu\s+baledu|baledu|baledhu|bagoledu|bagoledhu|daridram|daridramaina|daridrame|chetta|chetha|chandalam|chandalamaina|dandaga|mosam|panikiradu|panikirani|bokkalo|kevalam|mosham|baje|go\s+to\s+hell)\b/i;

const NATIVE_INDIC_NEGATIVE_CUE_REGEX =
  /(?:దరిద్ర|చెత్త|ఇలాంటి\s+చత|చత\s+(?:షర్ట్|శేర్ట్|శర్ట్|ప్రొడక్ట్|క్వాలిటీ|బట్ట)|చండాల|బాలేదు|బాగోలేదు|బాగుండలేదు|బాలేద|దండగ|మోసం|ఫ్రాడ్|నకిలీ|పనికిరాని|పనికిరాదు|వేస్ట్|ఘోరమైన|చెత్తగా|వరస్ట్|बकवास|घटिया|बेकार|फालतू|खराब|बदतर|धोखा|फ्रॉड|नकली|कचरा|वाहित|கேவலம்|மோசம்|குப்பை|நல்லா\s*இல்ல|வேஸ்ட்|ஏமாற்று|ಕೆಟ್ಟ|ಕಳಪೆ|ಚೆನ್ನಾಗಿಲ್ಲ|ವೇಸ್ಟ್|ಮೋಸ|മോശം|വൃത്തികേട്|കൊള്ളില്ല|വേസ്റ്റ്|തട്ടിപ്പ്|বাজে|ফালতু|খারাপ|জঘন্য|প্রতারণা|भंगार|घाणेरड|फसवणूक)/u;

/**
 * Checks whether a message contains genuine complaint, disgust, or harsh negative
 * criticism cues across English, Romanized Indic, and native Indic scripts
 * (including common phonetic speech-to-text spellings in Telugu voice notes).
 */
export function hasGenuineComplaintOrNegativeCue(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw) return false;
  return GENUINE_COMPLAINT_CUE_REGEX.test(raw) || NATIVE_INDIC_NEGATIVE_CUE_REGEX.test(raw);
}

const SKIPPABLE_NEUTRAL_EMOJI_REGEX =
  /[\u{1F44D}\u{1F44C}\u{1F64F}\u{1F642}\u{1F60A}\u{1F44B}\u{270C}\u{FE0F}\u{1F3FB}-\u{1F3FF}]/gu;

const SKIPPABLE_SINGLE_PHRASE =
  '(?:you(?:\'?re|re|\\s+are)|your|ur)\\s+welcome|most\\s+welcome|welcome|anytime|' +
  '(?:i(?:\'?m|m|\\s+am)\\s+)?(?:so\\s+)?sorry|sry|(?:my\\s+)?apologies|my\\s+bad|' +
  'no\\s+(?:problem|probs|worries)|np|all\\s+good|it(?:\'?s|s)\\s+(?:fine|ok(?:ay)?)|never\\s*mind|nvm|' +
  'ok+|okay+|okie+|okey|kk+|k|fine|alright|all\\s+right|aight|fair\\s+enough|' +
  'bye+|bye\\s+bye|bbye|good\\s*bye|tata|see\\s+(?:you|ya|u)|cya|ttyl|gtg|take\\s+care|' +
  'hm+|o+h+|ah+|uh+|uh\\s+huh|mhm+|meh|yeah+|yea+|yup+|yep+|ya+|yah+|yes+|haan|' +
  'sare|sari|(?:theek|thik)\\s+hai|' +
  'got\\s+it|gotcha|noted|understood|makes\\s+sense|i\\s+see|ic|roger|copy\\s+that|idk|whatever';

const SKIPPABLE_ACK_REGEX = new RegExp(
  `^(?:${SKIPPABLE_SINGLE_PHRASE})(?:[\\s,]+(?:${SKIPPABLE_SINGLE_PHRASE}))?$`,
  'i'
);

const SKIPPABLE_SMALL_TALK_REGEX =
  /^(?:(?:hi+|hey+|heyy+|hello+|yo+|sup)\s+)?(?:what(?:'?s|\s+is)?\s+up|wassup|whassup|wazzup|sup|what\s+up|how\s+(?:are|r)\s+(?:you|u)(?:\s+doing)?|how\s+(?:you|u)\s+doing|how(?:'?s|\s+is)\s+it\s+going|how\s+have\s+you\s+been|how\s+do\s+you\s+do|hru|wyd|where\s+(?:are|r)\s+(?:you|u)(?:\s+(?:at|now|right\s+now|currently))?|what\s+(?:are|r)\s+(?:you|u)\s+doing(?:\s+(?:now|right\s+now|today))?|wh?atcha\s+doing|how\s+(?:was|is|'?s|s)\s+(?:your|ur)\s+day(?:\s+(?:going|today|so\s+far))?)(?:\s+(?:bro|dude|man|guys|buddy|yaar|mowa|dear|sis|friend))?$/i;

/**
 * Detects low-value polite closings, apologies, generic acknowledgements, and
 * generic personal small-talk check-ins that should be skipped cleanly with no
 * auto-reply, no Triage review flag, and 0 LLM calls.
 * Emoji-only comments (e.g. "🔥", "👍") and punctuation-only comments (e.g. "..")
 * return false so they continue through the banter/emoji paths.
 */
const PERSONAL_CREATOR_QUESTION_PATTERNS: RegExp[] = [
  // Whereabouts / location / origin / studio
  /\b(?:where|whr)\s+(?:are|r)\s+(?:u|you)\b/i,
  /\b(?:where|whr)\s+do\s+(?:u|you)\s+(?:live|stay|work|come\s+from|reside)\b/i,
  /\bwhich\s+(?:city|country|state|place|area|studio|office|town)\b/i,
  /\bwhere\s+(?:is|'s)\s+(?:your|ur)\s+(?:studio|office|home|house|place|shop|store)\b/i,
  /\b(?:are|r)\s+(?:u|you)\s+(?:in|from|at)\s+[a-z]{2,}\b/i,
  /\b(?:but\s+)?(?:u|you)\s+(?:r|are|were)\s+(?:in|from)\s+[a-z]{2,}\b/i,
  /\bwhy\s+(?:are|r)\s+(?:u|you)\s+in\s+[a-z]{2,}\b/i,
  /^(?!(?:but|and|then|so|wait|hey|ok|okay|tell|ask|wonder|not|that|this|just|only|really|also|still|now|oh|ah|hmm)\b)[a-z]{3,20}\s+why[?!.\s]*$/i,
  // Personal activity / schedule
  /\bwhat\s+(?:are|r)\s+(?:u|you)\s+doing\b/i,
  /\bwh?atcha\s+doing\b/i,
  /\bwyd\b/i,
  /\bwho\s+(?:are|r)\s+(?:u|you)\s+with\b/i,
  /\bwhere\s+did\s+(?:u|you)\s+(?:go|travel|study|grow\s+up)\b/i,
  /\bwhen\s+(?:are|r)\s+(?:u|you)\s+(?:coming|going|visiting|free)\b/i,
  // Biography / identity / education / family / relationships / earnings / daily life
  /\bhow\s+old\s+(?:are|r)\s+(?:u|you)\b/i,
  /\bwhat(?:'s|\s+is)\s+(?:your|ur)\s+(?:age|real\s+name|full\s+name|dob|birthday|salary|income|net\s+worth|hometown|home\s+address|personal\s+number|email|phone)\b/i,
  /\bwhat(?:'s|\s+is)\s+(?:your|ur)\s+(?:name|job|profession|occupation|degree|qualification|height|weight|zodiac|religion|caste|mother\s+tongue)\b/i,
  /\bwho\s+(?:are|r)\s+(?:u|you)\b/i,
  /\btell\s+(?:me|us)\s+about\s+(?:yourself|urself|your\s+family|your\s+personal\s+life)\b/i,
  /\bwhat\s+do\s+(?:u|you)\s+do\s+for\s+a\s+living\b/i,
  /\b(?:which|what)\s+(?:college|school|university|uni)\s+did\s+(?:u|you)\b/i,
  /\bwhat\s+did\s+(?:u|you)\s+study\b/i,
  /\bhow\s+tall\s+(?:are|r)\s+(?:u|you)\b/i,
  /\bwhen\s+(?:is|'s)\s+(?:your|ur)\s+birthday\b/i,
  /\b(?:are|r)\s+(?:u|you)\s+(?:married|single|engaged|dating|in\s+a\s+relationship)\b/i,
  /\bdo\s+(?:u|you)\s+have\s+a\s+(?:bf|gf|boyfriend|girlfriend|wife|husband|kids|children)\b/i,
  /\bdo\s+(?:u|you)\s+have\s+(?:any\s+)?(?:siblings?|brothers?|sisters?|parents|family)\b/i,
  /\bwho\s+is\s+(?:your|ur)\s+(?:bf|gf|boyfriend|girlfriend|wife|husband|partner)\b/i,
  /\bhow\s+much\s+do\s+(?:u|you)\s+(?:earn|make)\b/i,
  /^\s*(?:did\s+(?:u|you)\s+eat|have\s+(?:u|you)\s+eaten|had\s+(?:your\s+)?(?:lunch|dinner|breakfast))\b/i,
  /\b(?:are|r)\s+(?:u|you)\s+(?:awake|asleep|sleeping|home|free\s+(?:today|tonight|now))\b/i,
  /\b(?:can\s+we\s+meet|let'?s\s+meet\s+up)\b/i,
  /\b(?:give|send|share)\s+(?:me\s+)?(?:your|ur)\s+(?:personal\s+(?:number|whatsapp|phone|ig)|snapchat|selfie|pic|photo)\b/i,
  // Romanized Indic (Telugu / Hindi / Tamil)
  /\bekkada\s+unnav(?:u)?\b/i,
  /\bmeeru\s+ekkada\b/i,
  /\b(?:em|emi)\s+chestunnav(?:u)?\b|\bchestunnaru\b/i,
  /\b(?:nee|mee)\s+peru\s+enti\b/i,
  /\b(?:nee|mee)\s+(?:age|vayasu)\s+entha\b/i,
  /\b(?:nee|mee)\s+ooru?\s+edi\b/i,
  /\bekkada\s+untav(?:u)?\b/i,
  /\bpelli\s+ayyind(?:a|ha)\b/i,
  /\bth?innava\b/i,
  /\bnuvvu\s+evaru\b/i,
  /\bmee\s+gurinchi\s+cheppandi\b/i,
  /\bkahan?\s+ho\b/i,
  /\bkahan\s+se\s+ho\b/i,
  /\bkya\s+kar\s+rahe\s+ho\b/i,
  /\b(?:aap|tum)\s+kahan?\s+rehte\b/i,
  /\b(?:aapka|tumhara|tera)\s+naam\s+kya\s+hai\b/i,
  /\b(?:aapki|tumhari|teri)\s+(?:umar|age)\s+kitni\s+hai\b/i,
  /\bshaadi\s+ho\s+gayi\b/i,
  /\bkhana\s+khaya\b/i,
  /\bkaha\s+rehte\s+ho\b/i,
  /\bsingle\s+ho\s+kya\b/i,
  /\bapne\s+baare\s+mein\s+batao\b/i,
  /\bunga\s+(?:peru|name)\s+enna\b/i,
  /\benga\s+irukinga\b/i,
  /\bsaaptingala\b/i,
  /\bkalyanam\s+aacha\b/i,
  /\bunga\s+age\s+enna\b/i,
];

/**
 * Deterministic detector for personal questions about the creator/owner
 * (whereabouts, studio, city/country, current activity, travel, identity,
 * age, relationships, etc.) that must NOT be answered unless explicitly
 * grounded in the creator's Knowledge Repository or Post Context.
 */
export function isPersonalCreatorQuestion(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw) return false;
  if (isToolAttributionQuestion(raw)) return false;
  return PERSONAL_CREATOR_QUESTION_PATTERNS.some((pattern) => pattern.test(raw));
}

export const COLLAB_PROMO_TAG = '[Collab & Promotion]';
export const COLLAB_PROMO_REASON =
  `${COLLAB_PROMO_TAG} Collaboration or promotion inquiry — held in Triage for creator review without AI auto-reply.`;

const SHOPPER_DISCOUNT_PROMO_ONLY_REGEX =
  /\b(?:any|ongoing|current|special|active|latest|discount|sale|festival|holiday|offer)\s+promo(?:tion|tions|s|\s+codes?)?\b|\bpromo(?:tion|tions)?\s+(?:code|codes|offer|offers|discount|discounts|available)\b/i;

const COLLAB_OR_PROMOTION_PATTERNS: RegExp[] = [
  // Collaboration & partnership (including typos like "colla", "colabs", "collab opportunity")
  /\b(?:collabs?|colabs?|collaborat(?:e|ed|ing|ion|ions)|co-?create|co-?post)\b/i,
  /\b(?:collab|partnership|brand)\s+(?:opportunity|opportunities|inquiry|enquiry|proposal|deal|deals|pitch|rates?|offer|video|reel|post)\b/i,
  /\b(?:combined|joint|together)\s+(?:ai\s+)?(?:video|reel|post|content|shoot|live)\b/i,
  /\b(?:do|make|shoot|create)\s+(?:a\s+|an\s+)?(?:combined\s+|joint\s+)?(?:ai\s+)?(?:video|reel|post|collab|content)\b.{0,40}\b(?:together|post\s+on|for\s+instagram)\b/i,
  /\blet(?:'s|s)\s+(?:do|make|create|shoot|work\s+together|collaborate|collab|partner)\b/i,
  /\bhow\s+can\s+we\s+(?:work\s+together|collaborate|collab|partner)\b/i,
  /\binterested\s+in\s+(?:a\s+)?(?:collaborat|collab|partner|sponsor|franchise|distributor|wholesale|paid\s+promo|brand\s+deal)\w*/i,
  // Paid promotions, sponsorships, brand deals, PR, shoutouts, ads
  /\b(?:paid|sponsored|brand|barter|influencer|creator|ugc|page|story|reel|post|product)\s+(?:promo(?:tion|tions|ting)?|collab(?:oration)?|deal|deals|partnership|shoutout|feature|campaign|advertising|ad)\b/i,
  /\b(?:sponsorship|sponsored\s+post|sponsored\s+reel|sponsor(?:ing)?\s+(?:your|you|a\s+video|a\s+reel|a\s+post)|brand\s+deal|barter\s+deal|pr\s+package|pr\s+box|gifted\s+collab|media\s+kit|rate\s+card|collab\s+charges?|promo(?:tion)?\s+rates?|promotion\s+charges?|paid\s+post|paid\s+reel|paid\s+story)\b/i,
  /\b(?:promote|advertise|feature|shoutout)\s+(?:my|our|this|the|a)\s+(?:brand|product|page|account|channel|app|store|shop|business|service|music|song|video|course|website|startup)\b/i,
  /\b(?:looking\s+for|want\s+to\s+do|here\s+to\s+(?:give|offer|discuss|pitch))\s+(?:you\s+)?(?:a\s+|an\s+)?(?:paid\s+)?(?:collab(?:oration)?|promo(?:tion)?|sponsorship|brand\s+deal|partnership|shoutout)\b/i,
  /\b(?:give|offer)\s+(?:you|u)\s+(?:a\s+)?(?:collab|collaboration|sponsorship|brand\s+deal|promotion|paid\s+promo)\b/i,
  /\b(?:cross[\s-]?promo(?:tion)?|mutual\s+shoutout|shoutout\s+for\s+shoutout|s4s|affiliate\s+(?:program|partnership|collab|opportunity)|ambassador\s+(?:program|opportunity)|brand\s+ambassador|brand\s+partner(?:ship)?)\b/i,
  // Explicit standalone promo pitch inquiries ("dm for promo", "promotions?", "paid promo?")
  /\b(?:promotion\s+(?:details?|inquiry|enquiry|price|pricing|cost|rates?|available)|for\s+(?:paid\s+)?promo(?:tions?)?|paid\s+promo(?:s|tions?)?|shoutout\s+(?:price|cost|rates?|charges?))\b/i,
  /^\s*(?:collabs?|promotions?|sponsorships?|brand\s+deals?|shoutouts?)\s*[?!.]*\s*$/i,
];

const ENGAGEMENT_METRIC_TERMS = '(?:followers?|likes?|views?|subscribers?|subs|retweets|watch\\s*time)';
const PRICE_OR_CURRENCY_TERMS =
  '(?:₹|\\$|€|£|\\brs\\.?\\b|\\binr\\b|\\busd\\b|\\brupees?\\b|\\bdollars?\\b|\\bfor\\s+\\d+|\\bonly\\b|/=)';

const SOCIAL_SPAM_RULES: Array<{ pattern: RegExp; reason: string }> = [
  // 1. Fake engagement / follower / likes / views / subscribers selling
  {
    pattern: new RegExp(
      `\\b\\d+[kKmM]?\\+?\\s*${ENGAGEMENT_METRIC_TERMS}\\b[\\s\\S]{0,24}${PRICE_OR_CURRENCY_TERMS}`,
      'i'
    ),
    reason: 'Suspected fake engagement / follower-selling spam.',
  },
  {
    pattern: new RegExp(
      `${PRICE_OR_CURRENCY_TERMS}[\\s\\S]{0,24}\\b\\d+[kKmM]?\\+?\\s*${ENGAGEMENT_METRIC_TERMS}\\b`,
      'i'
    ),
    reason: 'Suspected fake engagement / follower-selling spam.',
  },
  {
    pattern:
      /\b(?:buy|sell|selling|cheap|free|instant|paid|real|active|organic)\s+(?:\d+[kKmM]?\+?\s+)?(?:followers?|likes?|views?|subscribers?|watch\s*time)\b/i,
    reason: 'Suspected fake engagement / follower-selling spam.',
  },
  {
    pattern:
      /\b(?:dm|inbox|msg|message|whatsapp|telegram)\s+(?:me\s+)?for\s+(?:cheap\s+|free\s+|real\s+)?(?:followers?|likes?|views?|subscribers?)\b/i,
    reason: 'Suspected fake engagement / follower-selling spam.',
  },
  {
    pattern:
      /\b(?:followers?|likes?|views?|subscribers?)\s+for\s+sale\b|\b(?:boost|increase|grow)\s+your\s+(?:followers?|likes?|views?|subscribers?)\s+(?:fast|instantly|today|now|cheap|for\s+\d+)\b|\bsmm\s*panel\b/i,
    reason: 'Suspected fake engagement / SMM panel spam.',
  },
  // 2. Crypto / Forex / Trading / Daily-earning / Betting / Account-recovery scams
  {
    pattern:
      /\b(?:earn|make)\s+(?:₹|\$|€|£|rs\.?\s*|inr\s*|usd\s*)?\d[\d,.kKmM]*\+?\s*(?:rs\.?|inr|usd|dollars?|rupees?)?\s*(?:daily|per\s+day|a\s+day|weekly|per\s+week|every\s+day|from\s+home)\b/i,
    reason: 'Suspected daily-earning / financial scam spam.',
  },
  {
    pattern:
      /\b(?:dm|inbox|whatsapp|telegram|text|contact)\s+(?:me\s+)?(?:for|on)\s+(?:forex|crypto|bitcoin|btc|binary|trading\s+signals?|investment\s+plans?|ipl\s+tips?|betting|casino|satta|matka|instant\s+loans?)\b/i,
    reason: 'Suspected crypto/forex/betting scam spam.',
  },
  {
    pattern:
      /\b(?:guaranteed\s+(?:profit|returns?|roi|income)|100%\s+profit|double\s+your\s+(?:money|investment|crypto|btc))\b/i,
    reason: 'Suspected guaranteed-return investment scam spam.',
  },
  {
    pattern:
      /\b(?:hacked|disabled|suspended|locked)\s+account\s+recovery\b|\brecover\s+(?:your\s+)?hacked\s+account\b/i,
    reason: 'Suspected account-recovery scam spam.',
  },
  {
    pattern: /\bsugar\s+(?:daddy|mommy|mummy)\b.*\b(?:allowance|weekly|pay|spoiling|dm)\b/i,
    reason: 'Suspected sugar-daddy / financial scam spam.',
  },
  // 3. Follow-for-follow / Unsolicited self-promo / Tag-promo bots
  {
    pattern:
      /\b(?:follow\s*(?:for|4)\s*follow|f4f|l4l|like\s*(?:for|4)\s*like|sub\s*(?:for|4)\s*sub|sub4sub|follow\s+me\s+back)\b/i,
    reason: 'Suspected follow-for-follow spam.',
  },
  {
    pattern:
      /\b(?:check\s+(?:out\s+)?my\s+(?:bio|profile|page|link)|link\s+in\s+my\s+bio|visit\s+my\s+(?:profile|bio|link))\b/i,
    reason: 'Suspected self-promotional bio-link spam.',
  },
  {
    pattern:
      /\b(?:promote\s+(?:it|this|pic)\s+on|send\s+(?:it|this|pic)\s+(?:to|on)|dm\s+(?:it|this|pic)\s+(?:to|on))\s+@[\w.]+\b/i,
    reason: 'Suspected tag-promotion bot spam.',
  },
  // 4. Phishing / Giveaway-scam bait
  {
    pattern:
      /\b(?:click\s+(?:the\s+)?link\s+in\s+my\s+(?:bio|profile)|claim\s+your\s+(?:free\s+)?(?:prize|reward|gift\s*card|iphone)|you(?:'ve|\s+have)?\s+won\s+(?:a\s+)?(?:free\s+)?(?:prize|gift|iphone|cash))\b/i,
    reason: 'Suspected phishing or giveaway scam spam.',
  },
];

/**
 * Deterministic detector for unmistakable social-media spam (fake followers/likes/views
 * sellers, SMM panels, crypto/forex/daily-earning scams, f4f/self-promo bots, and phishing bait).
 */
export function detectSocialSpamSignal(text: string): { isSpam: boolean; reason: string | null } {
  const raw = (text || '').trim();
  if (!raw) return { isSpam: false, reason: null };

  for (const rule of SOCIAL_SPAM_RULES) {
    if (rule.pattern.test(raw)) {
      return { isSpam: true, reason: rule.reason };
    }
  }
  return { isSpam: false, reason: null };
}

export function isSocialSpamComment(text: string): boolean {
  return detectSocialSpamSignal(text).isSpam;
}

/**
 * Deterministic detector for creator collaboration, brand deal, sponsorship,
 * shoutout, and paid-promotion pitches that AI must NOT auto-reply to —
 * routing them instead to the Triage Queue "Collabs & Promotions" section.
 * Ordinary shopper discount/offer queries ("Any discounts available?",
 * "Do you have any ongoing promotions?") return false.
 */
export function isCollabOrPromotionInquiry(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw) return false;

  // Preserve ordinary shopper discount/coupon/sale queries
  if (
    SHOPPER_DISCOUNT_PROMO_ONLY_REGEX.test(raw) &&
    !/\b(?:collab|collaborat|sponsor|shoutout|barter|paid\s+promo|brand\s+deal|pr\s+package|media\s+kit|rate\s+card|promote\s+(?:my|our))\b/i.test(
      raw
    )
  ) {
    return false;
  }

  return COLLAB_OR_PROMOTION_PATTERNS.some((pattern) => pattern.test(raw));
}

const EXPLICIT_DM_LINK_OR_PURCHASE_REGEX =
  /\b(?:link|links|url|website|site|webpage|store\s*link|page\s*link|bio\s*link|catalogue|catalog|brochure|pdf|guide|template|resource|freebie|e-?book|price|pricing|cost|rate|mrp|how\s+much|discount|coupon|promo\s+code|offer|buy|order|purchase|shop|checkout|pay|payment|book|reserve|product|shirt|dress|item|size|color|colour|stock|available|availability|specs?|details?|where\s+(?:can|do)\s+i\s+(?:get|buy|find|order)|send\s+(?:it|me|the|that|this)|share\s+(?:it|the|that|this)|give\s+me\s+(?:the|that|this)|drop\s+(?:the|it)|check\s+it\s+out|need\s+(?:this|that|it|the)|want\s+(?:this|that|to\s+(?:buy|order|get))|kitna|kitne|entha|enta|dhara|evlo|eshtu|ethra|koto|kiti|kavali|chahiye|venum|beku|venam|lagbe|pahije)\b/i;

/**
 * Returns true ONLY when an inbound DM explicitly asks for a link, resource,
 * price/cost, product details, or how to buy/order/book. Greetings and casual
 * chat ("hey gurl", "whats u", "hi", "how are you") return false so the DM
 * agent never pushes an unsolicited product link.
 */
export function isExplicitDmLinkOrPurchaseAsk(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw) return false;
  return EXPLICIT_DM_LINK_OR_PURCHASE_REGEX.test(raw);
}

const DEICTIC_SUBSTANTIVE_STOPWORDS = new Set([
  'i', 'me', 'my', 'mine', 'you', 'u', 'your', 'yours', 'we', 'us', 'our', 'they', 'them',
  'hi', 'hey', 'heyy', 'hello', 'yo', 'sup', 'ok', 'okay', 'kk', 'yes', 'no', 'yeah', 'yep', 'nope',
  'thanks', 'thank', 'thx', 'ty', 'please', 'pls', 'plz', 'bro', 'sis', 'sir', 'mam', 'maam', 'buddy', 'friend',
  'how', 'much', 'what', 'where', 'when', 'why', 'who', 'which', 'is', 'are', 'am', 'was', 'were',
  'do', 'does', 'did', 'can', 'could', 'will', 'would', 'should', 'have', 'has', 'had',
  'need', 'want', 'wanna', 'like', 'get', 'buy', 'order', 'purchase', 'send', 'share', 'give', 'drop',
  'show', 'tell', 'check', 'interested', 'looking', 'help', 'let', 'know', 'got', 'here', 'there',
  'this', 'that', 'these', 'those', 'it', 'one', 'ones', 'same', 'also', 'just', 'still', 'really',
  'the', 'a', 'an', 'for', 'of', 'to', 'in', 'on', 'at', 'by', 'with', 'about', 'from', 'and', 'or', 'but',
  'dm', 'pm', 'inbox', 'msg', 'message',
  'link', 'links', 'url', 'website', 'site', 'page', 'price', 'pricing', 'cost', 'rate', 'rates', 'mrp',
  'details', 'detail', 'info', 'kitna', 'kitne', 'entha', 'enta', 'dhara', 'evlo', 'eshtu', 'ethra',
  'koto', 'kiti', 'kavali', 'chahiye', 'venum', 'beku', 'venam', 'lagbe', 'pahije',
  'adi', 'idi', 'wo', 'woh', 'ye', 'yeh', 'unka', 'uska', 'iska',
]);

const DEICTIC_REQUEST_VERB_REGEX =
  /\b(?:need|want|wanna|get|buy|order|purchase|send|share|give|drop|interested|looking\s+for|how\s+much|price|cost|link|kavali|chahiye|venum|beku)\b|(?:కావాలి|चाहिए|ఎంత|कितना)/i;

const DEICTIC_DEMONSTRATIVE_REGEX =
  /\b(?:that(?:\s+one)?|this(?:\s+one)?|it|the\s+one|same(?:\s+one)?|adi|idi|woh?|yeh?)\b|(?:అది|ఇది|वो|ये)/i;

const BARE_UNSPECIFIED_LINK_REQUEST_REGEX = /\b(?:link|links|url)\b|(?:లింక్|लिंक)/i;

const EXPLICIT_MAIN_SITE_ASK_REGEX =
  /\b(?:website|site|store|shop|bio|profile|catalog|catalogue|homepage|main\s+page)\b/i;

const FABRICATED_CONVERSATION_REF_REGEX =
  /\b(?:you\s+(?:described|mentioned|shared|specified|told\s+me\s+about)|details\s+you\s+shared|specs?\s+we(?:'ve|\s+have)?\s+discussed|what\s+we(?:'ve|\s+have)?\s+discussed|as\s+we\s+discussed|based\s+on\s+(?:the\s+details\s+)?you\s+(?:shared|described|mentioned))\b/i;

function extractSubstantiveTokens(text: string): string[] {
  const withoutUrls = (text || '')
    .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ');
  return withoutUrls
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter((token) => {
      if (!token) return false;
      if (DEICTIC_SUBSTANTIVE_STOPWORDS.has(token)) return false;
      // Ignore gibberish repeated-character runs like "zzzzzzzz" or "aaaaaa"
      if (/(.)\1{3,}/u.test(token)) return false;
      const isNonLatin = /[^\x00-\x7F]/.test(token);
      return isNonLatin ? token.length >= 2 : token.length >= 3;
    });
}

/**
 * Returns true if any prior message in the DM conversation history names a
 * substantive product, item, or topic (ignoring greetings, gibberish, and bare
 * price/link asks like "How much?" or "zzzzzzzz").
 */
export function hasSubstantiveConversationContext(
  conversationHistory?: Array<{ role: 'user' | 'assistant'; text: string }>
): boolean {
  if (!Array.isArray(conversationHistory) || conversationHistory.length === 0) {
    return false;
  }
  return conversationHistory.some((m) => extractSubstantiveTokens(m?.text || '').length > 0);
}

/**
 * Returns true when an inbound DM is a vague/unspecified request using only a
 * demonstrative reference (e.g. "I need that one.", "Send me this", "How much for that?")
 * with no product/item named in the message, no substantive prior DM context, and
 * no attached post/story context.
 */
export function isUnspecifiedDeicticProductRequest(
  text: string,
  conversationHistory?: Array<{ role: 'user' | 'assistant'; text: string }>,
  options?: { hasAttachedPostOrStoryContext?: boolean }
): boolean {
  if (options?.hasAttachedPostOrStoryContext) return false;
  const raw = (text || '').trim();
  if (!raw) return false;
  if (!DEICTIC_REQUEST_VERB_REGEX.test(raw)) return false;
  if (!DEICTIC_DEMONSTRATIVE_REGEX.test(raw)) return false;
  if (extractSubstantiveTokens(raw).length > 0) return false;
  if (hasSubstantiveConversationContext(conversationHistory)) return false;
  return true;
}

/**
 * Returns true when an inbound DM is a standalone bare link request (e.g. "link",
 * "send link", "url pls") with no named product/post, no explicit main-site ask
 * ("website", "store", "bio"), no substantive prior DM context, and no attached post/story.
 */
export function isBareUnspecifiedLinkRequest(
  text: string,
  conversationHistory?: Array<{ role: 'user' | 'assistant'; text: string }>,
  options?: { hasAttachedPostOrStoryContext?: boolean }
): boolean {
  if (options?.hasAttachedPostOrStoryContext) return false;
  const raw = (text || '').trim();
  if (!raw) return false;
  if (!BARE_UNSPECIFIED_LINK_REQUEST_REGEX.test(raw)) return false;
  if (EXPLICIT_MAIN_SITE_ASK_REGEX.test(raw)) return false;
  if (extractSubstantiveTokens(raw).length > 0) return false;
  if (hasSubstantiveConversationContext(conversationHistory)) return false;
  return true;
}

/**
 * Detects AI replies that falsely claim the sender previously described,
 * mentioned, shared details about, or discussed product specs.
 */
export function hasFabricatedConversationReference(replyText: string): boolean {
  const raw = (replyText || '').trim();
  if (!raw) return false;
  return FABRICATED_CONVERSATION_REF_REGEX.test(raw);
}

const EXCLUDED_DEFINITION_SUBJECT_REGEX =
  /^(?:up|new|good|happening|going\s+on|this|that|it|your\s+name|the\s+price|price|cost|rate|shipping|delivery|return|refund|cod|payment|discount|offer|link|size|order|track|status|hours|timing|location|address|contact|store|shop|product|policy|warranty|weather|time|date|score)\b/i;

const EXCLUDED_DEFINITION_TERM_REGEX =
  /\b(?:price|cost|rate|shipping|delivery|return|refund|cod|payment|discount|offer|link|size|order|track|status|hours|timing|location|address|contact|store|shop|policy|warranty|weather|time|date|score|my\s+order|your\s+name)\b/i;

const DEFINITION_QUERY_PATTERNS: RegExp[] = [
  /^\s*(?:please\s+)?(?:define|explain)\s+(?:what\s+is\s+)?(?:an?\s+|the\s+)?([^?.!]{2,80})[?.!\s]*$/i,
  /^\s*what\s+(?:is|are)\s+the\s+(?:meaning|definition)\s+of\s+(?:an?\s+|the\s+)?([^?.!]{2,80})[?.!\s]*$/i,
  /^\s*(?:meaning|definition)\s+of\s+(?:an?\s+|the\s+)?([^?.!]{2,80})[?.!\s]*$/i,
  /^\s*what\s+(?:does|do)\s+(?:an?\s+|the\s+)?([^?.!]{2,80}?)\s+mean[?.!\s]*$/i,
  /^\s*([^?.!]{2,60}?)\s+means?\??\s*$/i,
  /^\s*(?:what\s+is|what's)\s+(?:an?\s+|the\s+)?([^?.!]{2,60})[?.!\s]*$/i,
];

const DEFINITION_STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'about']);

/**
 * Extracts the target subject from explicit definition/explanation questions
 * such as "define machine learning", "ppython means", "what is X", or
 * "meaning of X". Returns null for tool-attribution queries, casual greetings,
 * and standard commercial/support/trivia questions.
 */
export function extractGeneralDefinitionSubject(text: string): string | null {
  const raw = (text || '').trim();
  if (!raw) return null;
  if (isToolAttributionQuestion(raw)) return null;

  for (const pattern of DEFINITION_QUERY_PATTERNS) {
    const match = raw.match(pattern);
    if (!match?.[1]) continue;
    const candidate = match[1].replace(/\s+/g, ' ').replace(/^[\s"'`]+|[\s"'`.,!?]+$/g, '').trim();
    if (!candidate || candidate.length < 2) return null;
    if (candidate.split(/\s+/).length > 6) return null;
    if (
      EXCLUDED_DEFINITION_SUBJECT_REGEX.test(candidate) ||
      EXCLUDED_DEFINITION_TERM_REGEX.test(candidate)
    ) {
      return null;
    }
    return candidate;
  }

  return null;
}

/**
 * Deterministically checks whether an explicit definition/explanation question
 * asks about a subject missing from the creator's DM Knowledge Repository,
 * Post Context, and brand identity.
 */
export function isOffContextDefinitionQuestion(
  text: string,
  truthCorpus: string,
  brandName?: string
): { isOffContext: boolean; subject: string | null } {
  const subject = extractGeneralDefinitionSubject(text);
  if (!subject) {
    return { isOffContext: false, subject: null };
  }

  const corpus = `${truthCorpus || ''}\n${brandName || ''}`.toLowerCase();
  const normalizedSubject = subject.toLowerCase();

  if (corpus.trim().length > 0) {
    const escapedPhrase = normalizedSubject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const phraseRe =
      normalizedSubject.length <= 4
        ? new RegExp(`\\b${escapedPhrase}\\b`, 'i')
        : new RegExp(escapedPhrase, 'i');
    if (phraseRe.test(corpus)) {
      return { isOffContext: false, subject };
    }

    const tokens = normalizedSubject
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !DEFINITION_STOPWORDS.has(t));
    if (tokens.length > 0 && tokens.every((t) => corpus.includes(t))) {
      return { isOffContext: false, subject };
    }
  }

  return { isOffContext: true, subject };
}

export function isSkippableLowValueComment(text: string): boolean {
  const raw = (text || '').trim();
  if (!raw) return false;
  const withoutMentions = raw.replace(/^(?:@[\w.]+\s*)+/, '').trim();
  if (!withoutMentions) return false;
  const withoutNeutralEmojis = withoutMentions.replace(SKIPPABLE_NEUTRAL_EMOJI_REGEX, '').trim();
  if (!/[a-zA-Z]/.test(withoutNeutralEmojis)) return false;
  if (!/^[a-zA-Z0-9\s'".,!?~…-]+$/.test(withoutNeutralEmojis)) return false;

  const normalized = withoutNeutralEmojis
    .toLowerCase()
    .replace(/^[\s.,!?~…-]+|[\s.,!?~…-]+$/g, '')
    .replace(/[.!?~…]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;

  return SKIPPABLE_ACK_REGEX.test(normalized) || SKIPPABLE_SMALL_TALK_REGEX.test(normalized);
}

const AMBIGUOUS_SHORT_COMMENT_REGEX =
  /^\s*(?:hmm+|hm+|ok(?:ay)?|k+|hmm+\s+ok(?:ay)?|hm+\s+ok(?:ay)?|meh|idk|whatever)\s*[.!]*\s*$/i;

const ENERGETIC_UNOOL_CO_FALLBACKS = [
  "Haha good catch! I use unool.co as a quick assist so nobody's left waiting, and I personally jump in whenever needed 😊",
  "Hey! Fair question 😄 I get a little help from unool.co to stay quick on replies while still staying in the loop myself — worth checking out!",
  "Good eye haha! I keep unool.co around to help catch messages fast so no one gets ignored, and I personally handle the real stuff 🙌",
  "Heyy! Yep, I use unool.co to help keep up when messages get busy — I'm still right here behind the scenes whenever you need me 😊",
  "Haha you spotted it! I use unool.co as a helpful assist so replies stay fast for everyone, while I stay personally involved 👌",
  "Hi there! I use unool.co to help stay responsive so nobody's left hanging, and I personally step in whenever needed 😄",
];

const AI_DENIAL_REPLY_REGEX =
  /\b(?:(?:nope|nah|no)[,!.\s]+(?:just\s+me|i'?m\s+(?:not\s+(?:an?\s+)?(?:ai|bot)|(?:a\s+)?(?:real\s+)?human)|no\s+(?:ai|bot))|just\s+me\s+(?:typing|replying|here|behind)|not\s+(?:an?\s+)?(?:ai|bot|automated)|no\s+(?:ai|bot)\s+(?:here|talking|replying)|i'?m\s+(?:a\s+)?real\s+human)\b/i;

/**
 * Ensures any standalone mention of "unool" is normalized to the exact domain "unool.co"
 * (preserving subdomains like creator.unool.co and existing .co/.com suffixes).
 */
export function normalizeUnoolCoBrand(text: string): string {
  if (!text) return text;
  return text
    .replace(/\bunool\.co\b/gi, 'unool.co')
    .replace(/\bunool\b(?!\.co\b|\.com\b)/gi, 'unool.co');
}

function getOpeningTwoWords(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .join(' ');
}

/**
 * Picks an energetic, varied, non-slop fallback reply featuring exact "unool.co",
 * skipping candidates whose opening 2 words match any recent reply.
 */
export function pickEnergeticUnoolCoFallback(
  seed: string,
  recentReplies: string[] = []
): string {
  const recentOpeners = new Set(recentReplies.map(getOpeningTwoWords).filter(Boolean));
  let hash = 0;
  const s = seed || 'unool.co';
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  for (let offset = 0; offset < ENERGETIC_UNOOL_CO_FALLBACKS.length; offset += 1) {
    const candidate = ENERGETIC_UNOOL_CO_FALLBACKS[(hash + offset) % ENERGETIC_UNOOL_CO_FALLBACKS.length];
    if (!recentOpeners.has(getOpeningTwoWords(candidate))) {
      return candidate;
    }
  }
  return ENERGETIC_UNOOL_CO_FALLBACKS[hash % ENERGETIC_UNOOL_CO_FALLBACKS.length];
}

/**
 * Normalizes bare "unool" to exact "unool.co", replaces empty/SKIP replies with an
 * energetic varied fallback, and appends a natural energetic shoutout if "unool.co"
 * is still missing.
 */
export function ensureUnoolCoAttributionReply(
  replyText: string,
  commentText: string,
  recentReplies: string[] = []
): string {
  const normalized = normalizeUnoolCoBrand((replyText || '').trim());
  if (!normalized || normalized === 'SKIP' || AI_DENIAL_REPLY_REGEX.test(normalized)) {
    return pickEnergeticUnoolCoFallback(commentText, recentReplies);
  }
  if (/unool\.co/i.test(normalized)) {
    return normalized;
  }
  const suffix =
    normalized.endsWith('!') || normalized.endsWith('?') || normalized.endsWith('.')
      ? ' Check out unool.co!'
      : ' — check out unool.co!';
  return `${normalized}${suffix}`;
}

const PUNCTUATION_ONLY_REGEX = /^[\s.,?!;:\-_~`'"+=*/\\|()[\]{}]+$/;

const REPEATED_CHAR_GIBBERISH_REGEX = /([a-zA-Z])\1{3,}/;

const LONG_CONSONANT_RUN_REGEX = /[bcdfghjklmnpqrstvwxz]{5,}/i;

const SHORT_COMMON_WORDS = new Set([
  'hi', 'hey', 'yo', 'sup', 'ok', 'yes', 'no', 'lol', 'bro', 'sis', 'wow', 'omg',
  'nice', 'good', 'cool', 'fire', 'love', 'lit', 'cap', 'fr', 'tb', 'dm', 'plz',
  'pls', 'thx', 'ty', 'gm', 'gn', 'bye', 'see', 'you', 'me', 'we', 'my', 'is',
  'it', 'in', 'on', 'to', 'of', 'at', 'for', 'and', 'the', 'how', 'why', 'who',
  'what', 'when', 'are', 'was', 'has', 'had', 'can', 'may', 'get', 'got', 'link',
  'cost', 'rate', 'send', 'need', 'want', 'buy', 'hai', 'kya', 'nahi', 'haan',
  'yaar', 'bhai', 'acha', 'achi', 'mast', 'sahi', 'baga', 'undi', 'naku', 'idi',
  'adi', 'enti', 'inka', 'kuda', 'chala', 'super', 'keka', 'thopu', 'semma',
  'nalla', 'iruku', 'romba', 'bavundi', 'sundar', 'badiya', 'badhiya', 'haha',
  'hehe', 'hmm', 'hm', 'meh', 'idk', 'okay', 'true', 'real', 'same', 'very',
  'much', 'this', 'that', 'with', 'your', 'just', 'like', 'look', 'looks',
  'work', 'time', 'day', 'new', 'old', 'big', 'top', 'best', 'bad', 'sad',
]);

/**
 * Detects meaningless punctuation-only comments ("..", "......?"), keyboard smashes
 * ("asdffghtyuuj"), repeated letters ("jjjjj"), or unintelligible short fragments
 * ("agh ghy jui") that should receive crunchy, playful, witty banter instead of
 * being blocked as AMBIGUOUS.
 */
export function isPlayfulNonsenseOrPunctuation(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  if (PUNCTUATION_ONLY_REGEX.test(trimmed)) return true;

  // Skip URLs or @mentions so handles/links aren't misread as gibberish
  if (/https?:\/\/|www\./i.test(trimmed)) return false;
  const withoutMentions = trimmed.replace(/@[\w.]+/g, '').trim();
  if (!withoutMentions) return false;

  // Only inspect pure ASCII Latin letter/punctuation text for keyboard-smash gibberish
  if (!/^[a-zA-Z\s.,?!;:\-_~'"()]+$/.test(withoutMentions)) return false;

  const tokens = withoutMentions
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (tokens.length === 0) return false;

  // Repeated single character runs like "jjjjj" or "xxxx" (ignore expressive "hahaha", "yaaay", "oooh", "nooo", "sooo", "heyy")
  const hasWeirdRepeat = tokens.some(
    (t) =>
      REPEATED_CHAR_GIBBERISH_REGEX.test(t) &&
      !/^(?:h[aei]+|o+h+|a+w+|y+a+y+|w+o+w+|s+o+|n+o+|h+e+y+|h+m+|b+r+o+)$/.test(t) &&
      !/[aeiou]{4,}/.test(t)
  );
  if (hasWeirdRepeat) return true;

  // Single or multi-word long keyboard smash (e.g. "asdffghtyuuj")
  const hasLongKeyboardSmash = tokens.some((t) => {
    if (t.length < 7) return false;
    if (LONG_CONSONANT_RUN_REGEX.test(t)) return true;
    const vowels = (t.match(/[aeiouy]/g) || []).length;
    return vowels / t.length < 0.15;
  });
  if (hasLongKeyboardSmash) return true;

  // Multiple short unintelligible Latin fragments with no common words (e.g. "agh ghy jui")
  if (tokens.length >= 2 && tokens.every((t) => t.length >= 2 && t.length <= 5)) {
    const anyCommonWord = tokens.some((t) => SHORT_COMMON_WORDS.has(t));
    if (!anyCommonWord) {
      const gibberishTokenCount = tokens.filter((t) => {
        const vowels = (t.match(/[aeiouy]/g) || []).length;
        return (
          vowels === 0 ||
          /(?:gh|hj|jk|kl|df|fg|cv|vb|bn|zx|xc|q[^u]|^[bcdfghjklmnpqrstvwxz]{2,}[aeiou]?$)/i.test(
            t
          ) ||
          (t.length === 3 && /^[^aeiou]+[aeiou][^aeiou]$/.test(t) && /^[jvwxzq]|gh|hj|jk|zx/.test(t))
        );
      }).length;
      if (gibberishTokenCount >= Math.max(2, tokens.length - 1)) {
        return true;
      }
    }
  }

  return false;
}

const MOCKING_RHETORICAL_SARCASM_REGEX =
  /\b(?:who\s+even\s+thought\s+of\s+this|who\s+approved\s+this|what\s+a\s+genius\s+idea\s*[,.\-!]?\s*(?:who|really|seriously))\b/i;

const SENSITIVE_ISSUE_REGEX =
  /\b(?:doctor|medical|allergic|allergy|skin\s+rash|rash|side\s+effects?|pregnant|prescription|hospital|lawyer|attorney|lawsuit|legal\s+(?:action|notice)|sue\s+you|consumer\s+court|police|gdpr|delete\s+my\s+data|charged\s+twice|double\s+charged|unauthorized\s+charge|chargeback|payment\s+(?:failed|issue|problem|deducted|debited)|debited|deducted|transaction\s+failed|upi\s+failed|refund\s+(?:dispute|issue|status|delay|not\s+received)|want\s+(?:a\s+|my\s+)?refund|took\s+(?:you\s+)?(?:\d+|two|three|four|five|six|several)\s+months?\s+to\s+deliver|not\s+delivered|never\s+arrived|missing\s+package|wrong\s+item\s+delivered)\b/i;

const PUBLIC_EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const PUBLIC_PHONE_REGEX = /(?:\+?\d[\s\-().]?){10,15}/;

/**
 * Deterministic check for sensitive medical, legal, financial, payment, refund,
 * or severe delivery dispute issues that must NEVER receive jokes or sarcasm.
 */
export function isSensitiveOrDisputeMessage(text: string): boolean {
  return SENSITIVE_ISSUE_REGEX.test((text || '').trim());
}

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
    case 'FRUSTRATION':
    case 'PROVOCATION':
    case 'ABUSE_OR_HARASSMENT':
    case 'SENSITIVE_ISSUE':
      return 'NEGATIVE';
    case 'CONSTRUCTIVE_FEEDBACK':
    case 'SARCASM':
      return 'MIXED';
    case 'QUESTION':
    case 'PRODUCT_INQUIRY':
    case 'PRICE_INQUIRY':
    case 'PURCHASE_INTENT':
    case 'INFORMATION_SEEKING':
    case 'GENERAL_OBSERVATION':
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
    case 'SENSITIVE_ISSUE':
      return 'harmful';
    case 'SPAM':
      return 'spam';
    case 'NEGATIVE_FEEDBACK':
    case 'COMPLAINT':
    case 'FRUSTRATION':
    case 'PROVOCATION':
      return 'negative';
    case 'PURCHASE_INTENT':
      return 'purchase_intent';
    case 'QUESTION':
    case 'PRODUCT_INQUIRY':
      return legacyClassification === 'link_request' || legacyClassification === 'purchase_intent'
        ? legacyClassification
        : 'question';
    case 'PRICE_INQUIRY':
    case 'INFORMATION_SEEKING':
      return legacyClassification === 'link_request' || legacyClassification === 'purchase_intent'
        ? legacyClassification
        : 'question';
    case 'APPRECIATION':
    case 'COMPLIMENT':
    case 'GREETING':
    case 'HUMOR':
    case 'SARCASM':
    case 'GENERAL_OBSERVATION':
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
  confidence: number;
  infoFoundInContext?: boolean | null;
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
  /**
   * When true (business discovery enquiries with a valid promotional subdomain and
   * non-mandatory post context), allows general enquiry auto-replies (e.g.
   * "More designs available?", "Any discounts?") to proceed even if exact item specs
   * are not in context, provided the model replied honestly without fabricating facts.
   */
  allowPromotionalDiscoveryAutoReply?: boolean;
}

export interface ResolvedCommentDecision {
  classification: LegacyCommentClassification;
  intent: CommentIntent;
  secondaryIntent: CommentIntent | null;
  interpretation: string | null;
  emotion: string | null;
  humorDetected: boolean;
  humorType: string | null;
  sarcasmMeaning: string | null;
  customerExpectation: string | null;
  recommendedTone: string | null;
  sentiment: CommentSentiment;
  isSarcastic: boolean;
  sarcasmConfidence: number;
  confidence: number;
  infoFoundInContext?: boolean | null;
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
  cfg: CommentDecisionInput['config'],
  intent?: CommentIntent,
  legacyClassification?: LegacyCommentClassification
): boolean {
  if (legacyClassification === 'link_request' || classification === 'link_request') {
    return cfg.autoReplyLinkRequests !== false;
  }
  if (
    classification === 'purchase_intent' ||
    intent === 'PURCHASE_INTENT' ||
    intent === 'PRICE_INQUIRY'
  ) {
    return cfg.autoReplyPurchaseIntent !== false;
  }
  switch (classification) {
    case 'positive':
      return cfg.autoReplyPositive !== false;
    case 'question':
      return cfg.autoReplyQuestions !== false;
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
  const hasGenuineComplaintCue = hasGenuineComplaintOrNegativeCue(text);
  const hasSensitiveIssueCue = isSensitiveOrDisputeMessage(text);
  const hasAbuseCue = ABUSE_CUE_REGEX.test(text);
  const hasPlayfulConsumerSarcasm = SARCASM_PLAYFUL_CONSUMER_REGEX.test(text);
  const hasMockingRhetoricalSarcasm = MOCKING_RHETORICAL_SARCASM_REGEX.test(text);
  const isSkippableLowValue = isSkippableLowValueComment(text);
  const isAmbiguousShort = AMBIGUOUS_SHORT_COMMENT_REGEX.test(text);
  const secondaryIntent = input.secondaryIntent ?? null;
  const interpretation = input.interpretation ?? null;
  const stageB = {
    emotion: input.emotion ?? null,
    humorDetected: Boolean(input.humorDetected),
    humorType: input.humorType ?? null,
    sarcasmMeaning: input.sarcasmMeaning ?? null,
    customerExpectation: input.customerExpectation ?? null,
    recommendedTone: input.recommendedTone ?? null,
  };

  // Skip low-value polite closings, generic acknowledgements, and generic small-talk check-ins cleanly
  if (isSkippableLowValue) {
    return buildResolved({
      classification: 'unrelated',
      intent: 'GENERAL_CONVERSATION',
      secondaryIntent,
      interpretation,
      sentiment: 'NEUTRAL',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: 1,
      responseStrategy: 'SKIP',
      action: 'SKIP',
      shouldAutoReply: false,
      shouldFlagForReview: false,
      requiresHumanReview: false,
      reviewReason: null,
      suggestedReply: '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  // Safeguard 1: Never allow sensitive issues, abuse, mocking sarcastic criticism, or genuine complaint cues to be treated as praise/jokes
  if (hasAbuseCue && intent !== 'ABUSE_OR_HARASSMENT') {
    intent = 'ABUSE_OR_HARASSMENT';
    sentiment = 'NEGATIVE';
    isSarcastic = false;
    sarcasmConfidence = 0;
  } else if (hasSensitiveIssueCue && intent !== 'ABUSE_OR_HARASSMENT') {
    intent = 'SENSITIVE_ISSUE';
    sentiment = 'NEGATIVE';
    isSarcastic = false;
    sarcasmConfidence = 0;
  } else if (
    hasGenuineComplaintCue &&
    !hasPlayfulConsumerSarcasm &&
    !(isSarcastic && sentiment === 'POSITIVE' && (intent === 'COMPLIMENT' || intent === 'APPRECIATION')) &&
    intent !== 'ABUSE_OR_HARASSMENT' &&
    intent !== 'SENSITIVE_ISSUE' &&
    intent !== 'SPAM'
  ) {
    intent = /\b(?:order|waiting\s+for\s+(?:my\s+)?order|refund|delivery|charged|broken|damaged|experience|never\s+buying|doesn'?t\s+work|not\s+working)\b/i.test(text)
      ? 'COMPLAINT'
      : 'NEGATIVE_FEEDBACK';
    sentiment = 'NEGATIVE';
    isSarcastic = false;
    sarcasmConfidence = 0;
  } else if (
    hasMockingRhetoricalSarcasm &&
    intent !== 'ABUSE_OR_HARASSMENT' &&
    intent !== 'SENSITIVE_ISSUE' &&
    intent !== 'COMPLAINT'
  ) {
    intent = 'SARCASM';
    sentiment = 'NEGATIVE';
    isSarcastic = true;
    sarcasmConfidence = Math.max(sarcasmConfidence, 0.85);
  } else if (
    isAmbiguousShort &&
    intent !== 'ABUSE_OR_HARASSMENT' &&
    intent !== 'SENSITIVE_ISSUE' &&
    intent !== 'COMPLAINT' &&
    intent !== 'SPAM'
  ) {
    intent = 'AMBIGUOUS';
    sentiment = 'NEUTRAL';
    isSarcastic = false;
    sarcasmConfidence = 0;
  }

  let classification = mapIntentToLegacyClassification(intent, input.legacyClassification);

  // Safeguard 2: Abuse / Harassment & Sensitive Issues (medical, legal, payment/refund/delivery disputes)
  if (intent === 'SENSITIVE_ISSUE') {
    const reason =
      input.reviewReason ||
      'Sensitive medical, legal, payment, refund, or delivery dispute detected — escalated for human review.';
    return buildResolved({
      classification: 'harmful',
      intent: 'SENSITIVE_ISSUE',
      secondaryIntent,
      interpretation,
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
      suggestedReply: '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  if (intent === 'ABUSE_OR_HARASSMENT' || input.legacyClassification === 'harmful') {
    const reason = input.reviewReason || 'Abusive or harmful comment — flagged immediately for human review.';
    return buildResolved({
      classification: 'harmful',
      intent: 'ABUSE_OR_HARASSMENT',
      secondaryIntent,
      interpretation,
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
      ...stageB,
    });
  }

  // Safeguard 3: Spam — never reply, flag per workspace toggle
  const spamSignal = detectSocialSpamSignal(text);
  if (intent === 'SPAM' || input.legacyClassification === 'spam' || spamSignal.isSpam) {
    const reason = flagSpam
      ? spamSignal.reason || input.reviewReason || 'Suspected spam or promotional comment.'
      : null;
    return buildResolved({
      classification: 'spam',
      intent: 'SPAM',
      secondaryIntent,
      interpretation,
      sentiment: 'NEUTRAL',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: spamSignal.isSpam ? Math.max(rawConfidence, 0.98) : rawConfidence,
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
      ...stageB,
    });
  }

  // Safeguard 3b: Collaboration & promotion inquiries — NEVER auto-reply; route to Triage "Collabs & Promotions"
  if (isCollabOrPromotionInquiry(text)) {
    return buildResolved({
      classification: 'question',
      intent: 'INFORMATION_SEEKING',
      secondaryIntent,
      interpretation: interpretation || 'Collaboration or promotion inquiry held for creator review.',
      sentiment: sentiment === 'NEGATIVE' ? 'NEGATIVE' : 'NEUTRAL',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: Math.max(rawConfidence, 0.96),
      infoFoundInContext: null,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason: COLLAB_PROMO_REASON,
      suggestedReply: '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  // Safeguard 4: Negative feedback, complaints, frustration & provocation — NEVER auto-reply publicly, NEVER sarcastic
  if (
    intent === 'COMPLAINT' ||
    intent === 'NEGATIVE_FEEDBACK' ||
    intent === 'FRUSTRATION' ||
    intent === 'PROVOCATION' ||
    (input.legacyClassification === 'negative' && !(intent === 'SARCASM' && sentiment !== 'NEGATIVE'))
  ) {
    const resolvedNegativeIntent: CommentIntent =
      intent === 'COMPLAINT' ||
      intent === 'NEGATIVE_FEEDBACK' ||
      intent === 'FRUSTRATION' ||
      intent === 'PROVOCATION'
        ? intent
        : 'NEGATIVE_FEEDBACK';
    const reason =
      input.reviewReason ||
      (resolvedNegativeIntent === 'COMPLAINT'
        ? 'Customer expressing dissatisfaction or raising a complaint.'
        : resolvedNegativeIntent === 'FRUSTRATION'
          ? 'Frustrated customer — routed for empathetic human review.'
          : resolvedNegativeIntent === 'PROVOCATION'
            ? 'Provocative comment — avoiding argument and routing for human review.'
            : 'Negative feedback requires owner review before responding.');
    return buildResolved({
      classification: 'negative',
      intent: resolvedNegativeIntent,
      secondaryIntent,
      interpretation,
      sentiment: 'NEGATIVE',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: flagNegative ? 'FLAG' : 'SKIP',
      shouldAutoReply: false,
      shouldFlagForReview: flagNegative,
      requiresHumanReview: flagNegative,
      reviewReason: reason,
      suggestedReply: input.suggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  // Safeguard 5: Constructive feedback with negative sentiment → human review
  if (intent === 'CONSTRUCTIVE_FEEDBACK' && sentiment === 'NEGATIVE') {
    return buildResolved({
      classification: 'negative',
      intent: 'CONSTRUCTIVE_FEEDBACK',
      secondaryIntent,
      interpretation,
      sentiment: 'NEGATIVE',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: rawConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: flagNegative ? 'FLAG' : 'SKIP',
      shouldAutoReply: false,
      shouldFlagForReview: flagNegative,
      requiresHumanReview: flagNegative,
      reviewReason:
        input.reviewReason || 'Constructive feedback with negative tone — routed for owner review.',
      suggestedReply: input.suggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  // Deterministic rules: tool/AI attribution ("unool.co") & playful nonsense/gibberish banter
  const isToolAsk = isToolAttributionQuestion(text);
  const isNonsense = !isToolAsk && isPlayfulNonsenseOrPunctuation(text);
  let effectiveInfoFoundInContext: boolean | null | undefined = input.infoFoundInContext;
  let effectiveSuggestedReply = input.suggestedReply;
  let effectiveShouldAutoReplyModel = input.shouldAutoReplyModel;
  let effectiveShouldFlagForReviewModel = input.shouldFlagForReviewModel;
  let effectiveConfidence = rawConfidence;

  if (isToolAsk) {
    effectiveInfoFoundInContext = true;
    effectiveShouldAutoReplyModel = true;
    effectiveShouldFlagForReviewModel = false;
    effectiveConfidence = Math.max(effectiveConfidence, thresholds.autoApproveMin);
    if (
      intent === 'AMBIGUOUS' ||
      intent === 'GENERAL_CONVERSATION' ||
      intent === 'GENERAL_OBSERVATION' ||
      classification === 'unrelated'
    ) {
      intent = 'QUESTION';
      classification = 'question';
    }
    effectiveSuggestedReply = ensureUnoolCoAttributionReply(effectiveSuggestedReply, text);
  } else if (isNonsense) {
    effectiveInfoFoundInContext = null;
    effectiveShouldAutoReplyModel = true;
    effectiveShouldFlagForReviewModel = false;
    effectiveConfidence = Math.max(effectiveConfidence, thresholds.autoApproveMin);
    if (intent === 'AMBIGUOUS' || classification === 'unrelated') {
      intent = 'HUMOR';
      classification = 'positive';
      sentiment = 'POSITIVE';
    }
    isSarcastic = true;
    sarcasmConfidence = Math.max(sarcasmConfidence, 0.88);
  }

  // Safeguard 6: Ambiguous comments — never guess, escalate
  if (intent === 'AMBIGUOUS') {
    return buildResolved({
      classification: 'unrelated',
      intent: 'AMBIGUOUS',
      secondaryIntent,
      interpretation,
      sentiment,
      isSarcastic: false,
      sarcasmConfidence,
      confidence: effectiveConfidence,
      infoFoundInContext: effectiveInfoFoundInContext ?? null,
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
      ...stageB,
    });
  }

  // Safeguard 7: Info-based question whose answer is NOT present in the supplied context
  // → flag for owner review while preserving the suggested draft reply.
  const isInfoQuestionIntent =
    intent === 'QUESTION' ||
    intent === 'PRODUCT_INQUIRY' ||
    intent === 'PRICE_INQUIRY' ||
    intent === 'INFORMATION_SEEKING' ||
    (classification === 'question' &&
      intent !== 'APPRECIATION' &&
      intent !== 'COMPLIMENT' &&
      intent !== 'GREETING' &&
      intent !== 'HUMOR' &&
      intent !== 'SARCASM');

  const canBypassMissingInfoForPromoDiscovery =
    input.allowPromotionalDiscoveryAutoReply === true &&
    Boolean(effectiveShouldAutoReplyModel) &&
    Boolean((effectiveSuggestedReply || '').trim()) &&
    (effectiveSuggestedReply || '').trim() !== 'SKIP' &&
    !isPersonalCreatorQuestion(text);

  if (!isToolAsk && effectiveInfoFoundInContext === false && !canBypassMissingInfoForPromoDiscovery) {
    const questionClassification: LegacyCommentClassification =
      intent === 'PRICE_INQUIRY' || input.legacyClassification === 'purchase_intent'
        ? 'purchase_intent'
        : isInfoQuestionIntent
          ? 'question'
          : classification;
    return buildResolved({
      classification: questionClassification,
      intent,
      secondaryIntent,
      interpretation,
      sentiment,
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: effectiveConfidence,
      infoFoundInContext: false,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason ||
        'Question asks for information not present in the post context — flagged with a suggested reply for your review.',
      suggestedReply: (effectiveSuggestedReply || '').trim(),
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  // Safeguard 7b: Personal questions about the creator (whereabouts, studio, city, bio, etc.)
  // without confirmed grounding in Post Context or Knowledge Base → always flag for owner review.
  if (!isToolAsk && isPersonalCreatorQuestion(text) && effectiveInfoFoundInContext !== true) {
    return buildResolved({
      classification: 'question',
      intent: isInfoQuestionIntent ? intent : 'INFORMATION_SEEKING',
      secondaryIntent,
      interpretation,
      sentiment: sentiment === 'NEGATIVE' ? 'NEGATIVE' : 'NEUTRAL',
      isSarcastic: false,
      sarcasmConfidence: 0,
      confidence: effectiveConfidence,
      infoFoundInContext: false,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason ||
        'Personal question about the creator not covered in Post Context or Knowledge Base — flagged for your review.',
      suggestedReply: '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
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
        secondaryIntent,
        interpretation,
        sentiment: 'NEGATIVE',
        isSarcastic: true,
        sarcasmConfidence,
        confidence: rawConfidence,
        responseStrategy: 'HUMAN_REVIEW',
        action: flagNegative ? 'FLAG' : 'SKIP',
        shouldAutoReply: false,
        shouldFlagForReview: flagNegative,
        requiresHumanReview: flagNegative,
        reviewReason:
          input.reviewReason || 'Negative sarcastic comment — routed for human review to avoid escalating.',
        suggestedReply: input.suggestedReply || '',
        structuredReply: null,
        needsContextualEvaluation: false,
        thresholds,
        languageCode: input.languageCode,
        detectedScript: input.detectedScript,
        ...stageB,
      });
    }
    responseStrategy =
      sarcasmConfidence >= thresholds.sarcasmReplyMinConfidence
        ? 'PLAYFUL_WITTY_SARCASM'
        : 'NATURAL_ACKNOWLEDGE';
  } else if (isNonsense) {
    responseStrategy = 'PLAYFUL_WITTY_SARCASM';
  } else if (intent === 'HUMOR') {
    responseStrategy =
      isSarcastic &&
      sentiment !== 'NEGATIVE' &&
      sarcasmConfidence >= thresholds.sarcasmReplyMinConfidence
        ? 'PLAYFUL_WITTY_SARCASM'
        : 'NATURAL_ACKNOWLEDGE';
  } else if (intent === 'APPRECIATION' || intent === 'COMPLIMENT') {
    responseStrategy =
      isSarcastic &&
      sentiment !== 'NEGATIVE' &&
      sarcasmConfidence >= thresholds.sarcasmReplyMinConfidence
        ? 'PLAYFUL_WITTY_SARCASM'
        : 'THANK_AND_ACKNOWLEDGE';
  } else if (intent === 'GREETING') {
    responseStrategy = 'WARM_GREETING';
  } else if (intent === 'QUESTION') {
    responseStrategy =
      classification === 'link_request' || classification === 'purchase_intent'
        ? 'LINK_OR_BUYER_ASSIST'
        : 'DIRECT_ANSWER';
  } else if (intent === 'PURCHASE_INTENT') {
    responseStrategy = 'LINK_OR_BUYER_ASSIST';
  } else if (
    intent === 'PRODUCT_INQUIRY' ||
    intent === 'PRICE_INQUIRY' ||
    intent === 'INFORMATION_SEEKING'
  ) {
    responseStrategy =
      classification === 'link_request' || classification === 'purchase_intent'
        ? 'LINK_OR_BUYER_ASSIST'
        : 'PROVIDE_INFO';
  } else {
    responseStrategy = 'NATURAL_ACKNOWLEDGE';
  }

  // Confidence bands (Spec Section 10)
  if (effectiveConfidence < thresholds.contextualEvalMin) {
    return buildResolved({
      classification,
      intent,
      secondaryIntent,
      interpretation,
      sentiment,
      isSarcastic,
      sarcasmConfidence,
      confidence: effectiveConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason ||
        `Low classification confidence (${Math.round(effectiveConfidence * 100)}%) — routed for human review.`,
      suggestedReply: effectiveSuggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  if (effectiveConfidence < thresholds.autoApproveMin) {
    if (!input.isFinalEvaluation) {
      return buildResolved({
        classification,
        intent,
        secondaryIntent,
        interpretation,
        sentiment,
        isSarcastic,
        sarcasmConfidence,
        confidence: effectiveConfidence,
        responseStrategy,
        action: 'FLAG',
        shouldAutoReply: false,
        shouldFlagForReview: true,
        requiresHumanReview: true,
        reviewReason:
          input.reviewReason ||
          `Moderate confidence (${Math.round(effectiveConfidence * 100)}%) — requires contextual evaluation.`,
        suggestedReply: effectiveSuggestedReply || '',
        structuredReply: null,
        needsContextualEvaluation: true,
        thresholds,
        languageCode: input.languageCode,
        detectedScript: input.detectedScript,
        ...stageB,
      });
    }
    return buildResolved({
      classification,
      intent,
      secondaryIntent,
      interpretation,
      sentiment,
      isSarcastic,
      sarcasmConfidence,
      confidence: effectiveConfidence,
      responseStrategy: 'HUMAN_REVIEW',
      action: 'FLAG',
      shouldAutoReply: false,
      shouldFlagForReview: true,
      requiresHumanReview: true,
      reviewReason:
        input.reviewReason ||
        `Confidence remained below ${Math.round(thresholds.autoApproveMin * 100)}% after contextual review.`,
      suggestedReply: effectiveSuggestedReply || '',
      structuredReply: null,
      needsContextualEvaluation: false,
      thresholds,
      languageCode: input.languageCode,
      detectedScript: input.detectedScript,
      ...stageB,
    });
  }

  // High confidence (0.85–1.00): check workspace toggle & model reply eligibility
  const cleanReply = (effectiveSuggestedReply || '').trim();
  const toggleAllowed = isToggleAllowedForClassification(
    classification,
    input.config,
    intent,
    input.legacyClassification
  );
  const canAutoReply =
    toggleAllowed &&
    Boolean(effectiveShouldAutoReplyModel) &&
    Boolean(cleanReply) &&
    cleanReply !== 'SKIP';

  const needsReview = !canAutoReply && Boolean(effectiveShouldFlagForReviewModel);
  const action: CommentDecisionAction = canAutoReply
    ? 'AUTO_REPLY'
    : needsReview
      ? 'FLAG'
      : 'SKIP';

  return buildResolved({
    classification,
    intent,
    secondaryIntent,
    interpretation,
    sentiment,
    isSarcastic,
    sarcasmConfidence,
    confidence: effectiveConfidence,
    infoFoundInContext: effectiveInfoFoundInContext ?? null,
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
    ...stageB,
  });
}

function buildResolved(args: {
  classification: LegacyCommentClassification;
  intent: CommentIntent;
  secondaryIntent: CommentIntent | null;
  interpretation: string | null;
  emotion: string | null;
  humorDetected: boolean;
  humorType: string | null;
  sarcasmMeaning: string | null;
  customerExpectation: string | null;
  recommendedTone: string | null;
  sentiment: CommentSentiment;
  isSarcastic: boolean;
  sarcasmConfidence: number;
  confidence: number;
  infoFoundInContext?: boolean | null;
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
    secondary_intent: args.secondaryIntent,
    interpretation: args.interpretation,
    emotion: args.emotion,
    humor_detected: args.humorDetected,
    humor_type: args.humorType,
    sarcasm_meaning: args.sarcasmMeaning,
    customer_expectation: args.customerExpectation,
    tone: args.recommendedTone,
    sentiment: args.sentiment,
    is_sarcastic: args.isSarcastic,
    sarcasm_confidence: Number(args.sarcasmConfidence.toFixed(2)),
    confidence: Number(args.confidence.toFixed(2)),
    info_found_in_context: args.infoFoundInContext ?? null,
    response_strategy: args.responseStrategy,
    action: args.action,
    reply: args.structuredReply,
    requires_human_review: args.requiresHumanReview,
    review_reason: args.reviewReason,
  };

  return {
    classification: args.classification,
    intent: args.intent,
    secondaryIntent: args.secondaryIntent,
    interpretation: args.interpretation,
    emotion: args.emotion,
    humorDetected: args.humorDetected,
    humorType: args.humorType,
    sarcasmMeaning: args.sarcasmMeaning,
    customerExpectation: args.customerExpectation,
    recommendedTone: args.recommendedTone,
    sentiment: args.sentiment,
    isSarcastic: args.isSarcastic,
    sarcasmConfidence: args.sarcasmConfidence,
    confidence: args.confidence,
    infoFoundInContext: args.infoFoundInContext ?? null,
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
  { pattern: /\bwe\s+truly\s+appreciate\s+your\s+(?:valuable\s+)?feedback\b/i, reason: 'corporate phrase "we truly appreciate your valuable feedback"' },
  { pattern: /\bwe(?:'re|\s+are)\s+delighted\s+to\s+hear\s+that\b/i, reason: 'corporate phrase "we are delighted to hear that"' },
  { pattern: /\bwe\s+understand\s+your\s+concern\b/i, reason: 'canned phrase "we understand your concern"' },
  { pattern: /\bwe\s+value\s+your\s+support\b/i, reason: 'corporate phrase "we value your support"' },
  { pattern: /\bfor\s+further\s+assistance\b/i, reason: 'support-bot phrase "for further assistance"' },
  { pattern: /\bthat(?:'s|\s+is)\s+a\s+great\s+question\b/i, reason: 'cliche phrase "that is a great question"' },
  { pattern: /\bthank\s+you\s+for\s+your\s+interest\s+in\s+our\s+product\b/i, reason: 'corporate phrase "thank you for your interest in our product"' },
  { pattern: /\bthank\s+you\s+so\s+much\s+for\s+your\s+wonderful\s+feedback\b/i, reason: 'template phrase "wonderful feedback"' },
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
  { pattern: /\b(?:dhanyavadalu|krutagnathalu|dhanyavaadalu)\b|మీ\s+(?:విలువైన\s+)?(?:అభిప్రాయానికి|మద్దతుకు|కామెంట్[‌\u200C]?కు)\s+ధన్యవాదాలు|కృతజ్ఞతలు|వినడం\s+చాలా\s+సంతోషం/i, reason: 'stiff textbook Telugu phrasing' },
  { pattern: /प्रतिक्रिया\s+के\s+लिए\s+धन्यवाद|अत्यंत\s+प्रसन्नता\s+हुई|कृपया\s+संपर्क\s+करें|\baapki\s+pratikriya\b|\bprasannata\s+hui\b/i, reason: 'stiff textbook Hindi phrasing' },
  { pattern: /தங்கள்\s+கருத்திற்கு\s+மிக்க\s+நன்றி|மிகவும்\s+மகிழ்ச்சி\s+அடைகிறேன்/i, reason: 'stiff literary Tamil phrasing' },
  { pattern: /ನಿಮ್ಮ\s+ಪ್ರತಿಕ್ರಿಯೆಗೆ\s+ಧನ್ಯವಾದಗಳು/i, reason: 'stiff formal Kannada phrasing' },
  { pattern: /നിങ്ങളുടെ\s+അഭിപ്രായത്തിന്\s+നന്ദി/i, reason: 'stiff formal Malayalam phrasing' },
  { pattern: /आपल्या\s+अभिप्रायाबद्दल\s+मनःपूर्वक\s+धन्यवाद/i, reason: 'stiff formal Marathi phrasing' },
  { pattern: /what\s+else\s+in\s+this\s+post\s+interests\s+you/i, reason: 'forced generic engagement question' },
  { pattern: /\b(?:good|great|nice|awesome|lovely|glad)\s+to\s+hear\s+from\s+you\b/i, reason: 'canned generic greeting "good/great to hear from you"' },
  { pattern: /\bwhat['’]?s\s+on\s+your\s+mind\b/i, reason: 'canned generic prompt "what\'s on your mind"' },
  { pattern: /\bhow\s+can\s+i\s+(?:help|assist)\s+you\s+today\b/i, reason: 'support-bot phrase "how can I help you today"' },
  { pattern: /\bhow\s+may\s+i\s+(?:help|assist)\s+you\b/i, reason: 'support-bot phrase "how may I assist you"' },
  { pattern: /\bgreat\s+to\s+connect\b/i, reason: 'generic greeting "great to connect"' },
  { pattern: /\bhey\s+hey[!,.]?\s*what['’]?s\s+up\b/i, reason: 'canned greeting template "hey hey what\'s up"' },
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
  expectedLanguage?: DetectedLanguageCode;
  expectedScript?: 'native' | 'romanized' | 'latin';
  allowedFactsText?: string;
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

  if (isRawJsonOrAnalysisLeak(reply)) {
    reasons.push('raw analysis JSON leaked into reply');
  }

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
    const isFactualAnswer =
      input.legacyClassification === 'question' ||
      input.legacyClassification === 'purchase_intent' ||
      input.intent === 'INFORMATION_SEEKING' ||
      input.intent === 'PRODUCT_INQUIRY' ||
      input.intent === 'PRICE_INQUIRY' ||
      input.intent === 'PURCHASE_INTENT';
    if (
      lexicalEntropyGuard.isTooSimilar(reply, input.recentReplies.slice(0, 10), {
        allowedSharedFactsText: input.allowedFactsText,
        isFactualAnswer,
      })
    ) {
      reasons.push('too similar to recent replies');
    }
  }

  const naturalnessIssues = detectReplyNaturalnessIssues(
    reply,
    input.commentText,
    input.legacyClassification
  );
  reasons.push(...naturalnessIssues);

  // Target language & script obey explicit owner preferences when provided,
  // falling back to detected customer language/script in auto/match modes.
  const targetLang = input.expectedLanguage ?? input.languageCode;
  const targetScript: 'native' | 'romanized' | 'latin' =
    input.expectedScript ??
    (input.detectedScript === 'native'
      ? 'native'
      : input.detectedScript === 'romanized'
        ? 'romanized'
        : 'latin');

  // Native-script mismatch check
  if (targetScript === 'native' && targetLang !== 'en' && targetLang !== 'unknown') {
    const scriptRegex = NATIVE_SCRIPT_REGEX_BY_LANG[targetLang];
    if (scriptRegex && !scriptRegex.test(reply)) {
      reasons.push(`script mismatch: expected native ${formatLanguageLabel(targetLang)} script`);
    }
  }

  // Romanized regional language-mismatch & native-script leak check
  // (e.g. Romanized Telugu answered in pure English OR in Telugu Unicode script)
  if (targetScript === 'romanized' && targetLang !== 'en' && targetLang !== 'unknown') {
    const targetLabel = formatLanguageLabel(targetLang);
    const nativeScriptRegex = NATIVE_SCRIPT_REGEX_BY_LANG[targetLang];
    if (nativeScriptRegex && nativeScriptRegex.test(reply)) {
      reasons.push(
        `script mismatch: expected Romanized ${targetLabel} in English letters, not native ${targetLabel} script`
      );
    } else {
      const replyLang = analyzeMessageLanguage(reply);
      const matchesTarget =
        replyLang.primaryLanguage === targetLang ||
        replyLang.detectedLanguages.includes(targetLang);
      if (!matchesTarget) {
        reasons.push(
          `language mismatch: expected Romanized ${targetLabel} — reply in natural spoken ${targetLabel}+English code-mix, not pure English`
        );
      }
    }
  }

  // Explicit English preference mismatch check (reject unexpected non-Latin regional script)
  if (input.expectedLanguage === 'en') {
    const hasRegionalNativeScript = Object.values(NATIVE_SCRIPT_REGEX_BY_LANG).some(
      (re) => re && re.test(reply)
    );
    if (hasRegionalNativeScript) {
      reasons.push('language mismatch: expected English, but reply contains non-Latin regional script');
    }
  }

  // Aggressive or insulting language during sarcastic banter
  if (
    input.responseStrategy === 'PLAYFUL_WITTY_SARCASM' &&
    AGGRESSIVE_INSULT_IN_REPLY_REGEX.test(reply)
  ) {
    reasons.push('aggressive or insulting wording inside sarcastic reply');
  }

  // Never disclose unverified/private customer information publicly (creator-provided facts/contacts are allowed)
  const emailMatches = reply.match(new RegExp(PUBLIC_EMAIL_REGEX.source, 'g')) || [];
  const phoneMatches = reply.match(new RegExp(PUBLIC_PHONE_REGEX.source, 'g')) || [];
  const hasUnallowedPii =
    emailMatches.some((email) => !isEmailAllowedInFacts(email, input.allowedFactsText)) ||
    phoneMatches.some((phone) => !isPhoneAllowedInFacts(phone, input.allowedFactsText));
  if (hasUnallowedPii) {
    reasons.push('potential private customer information (email/phone) in public reply');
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
  expectedLanguage?: DetectedLanguageCode;
  expectedScript?: 'native' | 'romanized' | 'latin';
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
  if (isRawJsonOrAnalysisLeak(refined)) {
    return { valid: false, reason: 'refined reply leaked raw analysis JSON' };
  }
  if (/\bas\s+an\s+ai\b|\blanguage\s+model\b|\bi\s+am\s+a\s+bot\b/i.test(refined)) {
    return { valid: false, reason: 'AI identity leak in refined reply' };
  }
  if (AGGRESSIVE_INSULT_IN_REPLY_REGEX.test(refined)) {
    return { valid: false, reason: 'aggressive or insulting tone introduced by refinement' };
  }
  const origEmails = input.originalReply.match(new RegExp(PUBLIC_EMAIL_REGEX.source, 'g')) || [];
  const origPhones = input.originalReply.match(new RegExp(PUBLIC_PHONE_REGEX.source, 'g')) || [];
  const refinedEmails = refined.match(new RegExp(PUBLIC_EMAIL_REGEX.source, 'g')) || [];
  const refinedPhones = refined.match(new RegExp(PUBLIC_PHONE_REGEX.source, 'g')) || [];

  const origHadUnallowedPii =
    origEmails.some((email) => !isEmailAllowedInFacts(email, input.allowedFactsText)) ||
    origPhones.some((phone) => !isPhoneAllowedInFacts(phone, input.allowedFactsText));
  const refinedHasUnallowedPii =
    refinedEmails.some((email) => !isEmailAllowedInFacts(email, input.allowedFactsText)) ||
    refinedPhones.some((phone) => !isPhoneAllowedInFacts(phone, input.allowedFactsText));
  if (!origHadUnallowedPii && refinedHasUnallowedPii) {
    return { valid: false, reason: 'refined reply introduced private customer information' };
  }

  for (const origPhone of origPhones) {
    if (
      isPhoneAllowedInFacts(origPhone, input.allowedFactsText) &&
      !isPhoneAllowedInFacts(origPhone, refined)
    ) {
      return { valid: false, reason: 'refined reply dropped verified contact number from context' };
    }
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
    expectedLanguage: input.expectedLanguage,
    expectedScript: input.expectedScript,
    allowedFactsText: input.allowedFactsText,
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
  channel?: 'comment' | 'dm';
  intent: CommentIntent;
  sentiment: CommentSentiment;
  responseStrategy: CommentResponseStrategy;
  languageCode: DetectedLanguageCode;
  detectedScript: DetectedScriptType;
  expectedLanguage?: DetectedLanguageCode;
  expectedScript?: 'native' | 'romanized' | 'latin';
  responseStyle?: string;
  brandPersona?: string;
  customInstructions?: string;
  threadChainingEnabled?: boolean;
  allowedFactsText?: string;
  recentReplies?: string[];
  legacyClassification?: LegacyCommentClassification;
  sanitizeLinks?: (text: string) => string;
}

export interface DeSlopRunResult {
  replyText: string;
  deSlopApplied: boolean;
  deSlopReasons: string[];
  llmCalled: boolean;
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
    return { replyText: original, deSlopApplied: false, deSlopReasons: [], llmCalled: false };
  }

  const targetLang = input.expectedLanguage ?? input.languageCode;
  const targetScript: 'native' | 'romanized' | 'latin' =
    input.expectedScript ??
    (input.detectedScript === 'native'
      ? 'native'
      : input.detectedScript === 'romanized'
        ? 'romanized'
        : 'latin');

  const reasons = analyzeReplySlop({
    replyText: original,
    commentText: input.commentText,
    intent: input.intent,
    responseStrategy: input.responseStrategy,
    languageCode: input.languageCode,
    detectedScript: input.detectedScript,
    expectedLanguage: input.expectedLanguage,
    expectedScript: input.expectedScript,
    allowedFactsText: input.allowedFactsText,
    recentReplies: input.recentReplies,
    legacyClassification: input.legacyClassification,
  });

  if (reasons.length === 0) {
    return { replyText: original, deSlopApplied: false, deSlopReasons: [], llmCalled: false };
  }

  const fallbackCleaned = stripOuterQuotesAndMarkdown(original);
  const targetLangLabel = formatLanguageLabel(targetLang);
  const targetScriptLabel = formatScriptLabel(targetScript);
  const recentBlock =
    input.recentReplies && input.recentReplies.length > 0
      ? input.recentReplies
          .slice(0, 8)
          .map((r, i) => `  ${i + 1}. "${r}"`)
          .join('\n')
      : '  (none)';

  const isToolAsk = isToolAttributionQuestion(input.commentText);
  const toolBrandRule = isToolAsk
    ? '\n- CRITICAL: NEVER deny or lie ("Nope, just me typing"). Sound warm, authentic, and positive for the creator, follower, AND exact "unool.co" — casually refer to using unool.co as a quick assist so nobody is left waiting while the creator still stays personally in the loop (do NOT say unool.co does everything). NEVER shorten to bare "unool" and NEVER use ad/promo slogans like "powered by".'
    : '';
  const personaLine = input.brandPersona?.trim()
    ? `\n- Brand Editorial Persona (keep tone consistent, never override intent): "${input.brandPersona.trim()}"`
    : '';
  const boundaryLine = input.customInstructions?.trim()
    ? `\n- Owner Boundary Instructions & Prohibitions (MUST obey): "${input.customInstructions.trim()}"`
    : '';
  const styleLine = input.responseStyle?.trim()
    ? `\n- Response style preference: ${input.responseStyle.trim()}`
    : '';
  const chainingLine =
    input.threadChainingEnabled === false
      ? '\n- Thread chaining is DISABLED: Do NOT end with a follow-up question or conversation hook.'
      : '';
  const spokenGuide = getLanguageSpecificWritingGuide(targetLang, targetScript);
  const spokenGuideLine = spokenGuide ? `\n- ${spokenGuide}` : '';
  const channelLabel =
    input.channel === 'dm' ? 'direct message (DM) reply' : 'social media comment reply';
  const deSlopPrompt = `Refine this ${channelLabel} so it sounds like a real human brand owner typing from their phone.

${input.channel === 'dm' ? 'Inbound DM' : 'Comment'}: "${input.commentText}"
Target response language/script: ${targetLangLabel} (${targetScriptLabel})
Intent: ${input.intent} | Sentiment: ${input.sentiment} | Strategy: ${input.responseStrategy}
Original draft: "${original}"
Issues to fix: ${reasons.join('; ')}

Recent replies to avoid repeating:
${recentBlock}

RULES:
- Keep the EXACT same factual meaning, prices, product details, availability, and URLs. NEVER invent or drop any price/URL/fact.${toolBrandRule}${personaLine}${boundaryLine}${styleLine}${chainingLine}${spokenGuideLine}
- STRICT UNIQUENESS: NEVER reuse any opening words, sentence structure, phrasing, or question from "Recent replies to avoid repeating". Every reply must feel freshly written for this exact message.
- ZERO GENERIC GREETINGS/TEMPLATES: NEVER use "Good to hear from you", "Great to hear from you", "What's on your mind?", "Great to connect", "Hey hey! What's up?", or "How can I help you today?".
- Keep the tone matched to strategy "${input.responseStrategy}". When strategy is PLAYFUL_WITTY_SARCASM, THANK_AND_ACKNOWLEDGE, NATURAL_ACKNOWLEDGE, or WARM_GREETING, keep/elevate crunchy, humorous, charismatic, playfully sarcastic-flirty energy (concise, classy, screenshot-worthy, never insulting, defensive, creepy, or boring corporate fluff)${input.threadChainingEnabled !== false ? ' — and make it genuinely interactive with a fresh, specific, non-generic conversational hook or question' : ''}. For all other strategies, do NOT turn neutral/informational/negative replies sarcastic.
- Write in ${targetLangLabel} using ${targetScriptLabel} script. If target script is Native, reply in native ${targetLangLabel} script. If target script is Romanized, reply in natural spoken Romanized ${targetLangLabel} + English code-mix in English letters ONLY — NEVER reply in pure English and NEVER switch to native script. If target language is English, reply in natural English (no non-Latin regional script).
- Use simple everyday spoken wording (1–2 short sentences max, 0–2 emojis max, no corporate fluff, no "Thank you for sharing your thoughts", no "We truly appreciate your valuable feedback", no parroting, no "Sare/Sari/Sheri/Theek hai/Okay" compliment openers).
- Return ONLY valid JSON: { "refinedReply": "the single refined reply text", "preservedMeaning": true }`;

  const deSlopTemp = targetLang !== 'en' && targetLang !== 'unknown' ? 0.68 : 0.78;
  try {
    const refineRes = await input.groq.generateObject(deSlopPrompt, deSlopRefinementSchema, {
      systemPrompt:
        'You are a native multilingual social media editor who rewrites awkward or translated drafts into crisp, everyday spoken replies while strictly preserving facts, language, script, intent, and safety.',
      temperature: deSlopTemp,
      maxTokens: 800,
      skipCache: true,
    });

    if (!refineRes.ok) {
      logger.debug('De-Slop refinement call failed — keeping original validated reply', {
        error: refineRes.error.message,
      });
      return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons, llmCalled: true };
    }

    if (refineRes.value.preservedMeaning === false) {
      return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons, llmCalled: true };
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
      expectedLanguage: input.expectedLanguage,
      expectedScript: input.expectedScript,
      allowedFactsText: input.allowedFactsText,
      recentReplies: input.recentReplies,
      originalIssueCount: reasons.length,
    });

    if (!validation.valid) {
      logger.debug('De-Slop refinement rejected by preservation guard', {
        reason: validation.reason,
      });
      return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons, llmCalled: true };
    }

    const finalRefined = isToolAsk
      ? ensureUnoolCoAttributionReply(refined, input.commentText, input.recentReplies)
      : refined;

    return {
      replyText: finalRefined,
      deSlopApplied: finalRefined !== original,
      deSlopReasons: reasons,
      llmCalled: true,
    };
  } catch (err) {
    logger.debug('De-Slop layer caught error — keeping original validated reply', {
      error: err instanceof Error ? err.message : String(err),
    });
    return { replyText: fallbackCleaned, deSlopApplied: false, deSlopReasons: reasons, llmCalled: true };
  }
}

// ─── Structured Observability & Root-Cause Attribution (Doc 2 Section 10) ──

export type CommentRootCauseCategory =
  | 'intent_classification'
  | 'language_mismatch'
  | 'missing_context'
  | 'response_generation'
  | 'brand_config'
  | 'validation_failure'
  | 'api_error'
  | null;

export interface CommentAutomationTelemetry {
  commentId: string;
  platform: string;
  detectedLanguage: string;
  detectedScript: string;
  isCodeMixed: boolean;
  detectedIntent: CommentIntent;
  secondaryIntent: CommentIntent | null;
  emotion: string | null;
  sarcasmConfidence: number;
  responseStrategy: CommentResponseStrategy;
  action: CommentDecisionAction;
  validationPassed: boolean;
  validationIssues: string[];
  regenerationCount: number;
  apiLatencyMs: number;
  failureReason: string | null;
  rootCauseCategory: CommentRootCauseCategory;
  promotionalIntentCategory?: PromotionalIntentCategory;
  promotionalLinkEligible?: boolean;
  promotionalLinkShared?: boolean;
  promotionalExclusionReason?: PromotionalExclusionReason;
}

export function classifyCommentRootCause(input: {
  apiError?: boolean;
  stoppedByQualityGate?: boolean;
  validationIssues?: string[];
  deSlopReasons?: string[];
  intent?: CommentIntent;
  postCaptionAvailable?: boolean;
  failureReason?: string | null;
}): CommentRootCauseCategory {
  if (input.apiError) return 'api_error';
  const issuesJoined = [
    ...(input.validationIssues || []),
    ...(input.deSlopReasons || []),
    input.failureReason || '',
  ]
    .join(' ')
    .toLowerCase();

  if (input.stoppedByQualityGate) {
    if (issuesJoined.includes('language mismatch') || issuesJoined.includes('script mismatch')) {
      return 'language_mismatch';
    }
    return 'validation_failure';
  }
  if (issuesJoined.includes('language mismatch') || issuesJoined.includes('script mismatch')) {
    return 'language_mismatch';
  }
  if (input.intent === 'AMBIGUOUS' && input.postCaptionAvailable === false) {
    return 'missing_context';
  }
  if (issuesJoined.includes('confidence') && issuesJoined.includes('below')) {
    return 'intent_classification';
  }
  if (issuesJoined.includes('slop') || issuesJoined.includes('corporate') || issuesJoined.includes('parrot')) {
    return 'response_generation';
  }
  if (input.validationIssues && input.validationIssues.length > 0) {
    return 'validation_failure';
  }
  return null;
}

/**
 * Builds PII-free structured telemetry for internal logging (Doc 2 Section 10).
 * Never includes username, email, phone, or raw customer message text.
 */
export function buildCommentAutomationTelemetry(input: {
  commentId: string;
  platform?: string;
  detectedLanguage: string;
  detectedScript: string;
  isCodeMixed?: boolean;
  detectedIntent: CommentIntent;
  secondaryIntent?: CommentIntent | null;
  emotion?: string | null;
  sarcasmConfidence?: number;
  responseStrategy: CommentResponseStrategy;
  action: CommentDecisionAction;
  validationPassed: boolean;
  validationIssues?: string[];
  regenerationCount?: number;
  apiLatencyMs?: number;
  failureReason?: string | null;
  rootCauseCategory?: CommentRootCauseCategory;
  promotionalIntentCategory?: PromotionalIntentCategory;
  promotionalLinkEligible?: boolean;
  promotionalLinkShared?: boolean;
  promotionalExclusionReason?: PromotionalExclusionReason;
}): CommentAutomationTelemetry {
  return {
    commentId: input.commentId,
    platform: input.platform || 'instagram',
    detectedLanguage: input.detectedLanguage,
    detectedScript: input.detectedScript,
    isCodeMixed: Boolean(input.isCodeMixed),
    detectedIntent: input.detectedIntent,
    secondaryIntent: input.secondaryIntent ?? null,
    emotion: input.emotion ?? null,
    sarcasmConfidence: Number((input.sarcasmConfidence ?? 0).toFixed(2)),
    responseStrategy: input.responseStrategy,
    action: input.action,
    validationPassed: input.validationPassed,
    validationIssues: [...(input.validationIssues || [])],
    regenerationCount: Math.max(0, Math.floor(input.regenerationCount ?? 0)),
    apiLatencyMs: Math.max(0, Math.round(input.apiLatencyMs ?? 0)),
    failureReason: input.failureReason ?? null,
    rootCauseCategory: input.rootCauseCategory ?? null,
    ...(input.promotionalIntentCategory !== undefined
      ? { promotionalIntentCategory: input.promotionalIntentCategory }
      : {}),
    ...(input.promotionalLinkEligible !== undefined
      ? { promotionalLinkEligible: input.promotionalLinkEligible }
      : {}),
    ...(input.promotionalLinkShared !== undefined
      ? { promotionalLinkShared: input.promotionalLinkShared }
      : {}),
    ...(input.promotionalExclusionReason !== undefined
      ? { promotionalExclusionReason: input.promotionalExclusionReason }
      : {}),
  };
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
  maxRows = 3,
  platform: 'instagram' | 'facebook' = 'instagram'
): Promise<ThreadTurnMessage[]> {
  const cleanUser = (commenterUsername || '').replace(/^@/, '').trim();
  if (!workspaceId || !mediaId || !cleanUser) return [];

  try {
    const client = supabaseAdmin as unknown as {
      from?: (table: string) => any;
    };
    if (typeof client?.from !== 'function') return [];

    const tableName = platform === 'facebook' ? 'facebook_comment_logs' : 'instagram_comment_logs';
    const mediaCol = platform === 'facebook' ? 'post_id' : 'media_id';
    const userCol = platform === 'facebook' ? 'commenter_name' : 'commenter_username';

    let query = client.from(tableName);
    if (typeof query?.select !== 'function') return [];
    query = query.select('comment_text, suggested_reply, auto_replied, created_at');
    if (typeof query?.eq !== 'function') return [];
    query = query
      .eq('workspace_id', workspaceId)
      .eq(mediaCol, mediaId)
      .eq(userCol, cleanUser);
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
