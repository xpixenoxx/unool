/**
 * Intelligent Adaptive AI Reply Quality & Stop Gate
 *
 * Ensures every AI-generated comment reply and DM sounds unmistakably human,
 * grounded in real creator facts, and knows WHEN TO STOP instead of sending
 * generic slop, hallucinations, or awkward conversation loops.
 */

import {
  analyzeMessageLanguage,
  buildCompactLanguageHint,
} from './multilingualEngine';

export interface StopSignalResult {
  shouldStop: boolean;
  reason:
    | 'opt_out_stop'
    | 'natural_conversation_end'
    | 'human_requested'
    | 'bot_frustration'
    | 'high_risk_escalation'
    | null;
  escalate: boolean;
  optOut?: boolean;
  explanation?: string;
}

export interface ReplyQualityInput {
  replyText: string;
  inboundText: string;
  channel: 'comment' | 'dm';
  modelConfidence: number; // 0..1
  allowedFactsText?: string;
  recentReplies?: string[];
  minQualityScore?: number; // 0..100, default 65
  minConfidencePct?: number; // 0..100, default 0 (disabled unless configured)
  enforceStopOnLowQuality?: boolean;
  /**
   * True when the public reply is only a pointer to a link delivered by DM (resource / link ask).
   * The public wording is generated separately and must never block the link DM, so
   * brevity / repetition / naturalness penalties are skipped. Safety checks still apply.
   */
  isLinkDelivery?: boolean;
}

export interface ReplyQualityEvaluation {
  score: number; // 0..100
  passed: boolean;
  shouldStop: boolean;
  stopReason: string | null;
  cleanedReply: string;
  issues: string[];
  hallucinatedFacts: string[];
}

// ─── Cliché & AI Slop Detection ──────────────────────────────────────────────

const GENERIC_AI_PHRASES: Array<{ pattern: RegExp; label: string; penalty: number }> = [
  { pattern: /\bthank(?:s| you)\s+for\s+reaching\s+out\b/i, label: 'generic corporate greeting', penalty: 28 },
  { pattern: /\bthank\s+you\s+for\s+sharing\s+your\s+thoughts\b/i, label: 'robotic "thank you for sharing your thoughts"', penalty: 26 },
  { pattern: /\bwe\s+truly\s+appreciate\s+your\s+(?:valuable\s+)?feedback\b/i, label: 'corporate "truly appreciate your feedback" template', penalty: 28 },
  { pattern: /\bwe(?:'re|\s+are)\s+delighted\s+to\s+hear\s+that\b/i, label: 'corporate "delighted to hear that" template', penalty: 24 },
  { pattern: /\bwe\s+understand\s+your\s+concern\b/i, label: 'canned "we understand your concern" template', penalty: 22 },
  { pattern: /\bwe\s+value\s+your\s+support\b/i, label: 'corporate "we value your support" template', penalty: 22 },
  { pattern: /\bfor\s+further\s+assistance\b/i, label: 'support-bot "for further assistance" closer', penalty: 24 },
  { pattern: /\bthank\s+you\s+for\s+your\s+interest\s+in\s+our\s+product\b/i, label: 'corporate "interest in our product" template', penalty: 26 },
  { pattern: /\bthank\s+you\s+for\s+your\s+kind\s+words\b/i, label: 'template "kind words" reply', penalty: 20 },
  { pattern: /\bthank\s+you\s+for\s+your\s+wonderful\s+comment\b/i, label: 'template "wonderful comment" reply', penalty: 22 },
  { pattern: /\bwe\s+appreciate\s+your\s+(?:support|engagement)\b/i, label: 'corporate "appreciate your support" template', penalty: 20 },
  { pattern: /\b(?:great|awesome|wonderful|fantastic)\s+question[!.]?/i, label: 'cliche "great question"', penalty: 18 },
  { pattern: /\bi['’]?d\s+be\s+(?:more\s+than\s+)?happy\s+to\s+(?:help|assist)\b/i, label: 'robotic "happy to help"', penalty: 25 },
  { pattern: /\b(?:feel\s+free|don['’]?t\s+hesitate)\s+to\s+(?:reach\s+out|ask|let\s+me\s+know)\b/i, label: 'generic closer', penalty: 18 },
  { pattern: /\blet\s+me\s+know\s+if\s+(?:you\s+need\s+anything\s+else|there['’]?s\s+anything\s+else)\b/i, label: 'support-bot closer', penalty: 20 },
  { pattern: /\bhope\s+this\s+helps[!.]?\b/i, label: 'cliche "hope this helps"', penalty: 16 },
  { pattern: /\bas\s+an\s+ai\b|\blanguage\s+model\b|\bi\s+am\s+a\s+bot\b|\bautomated\s+assistant\b/i, label: 'AI identity leak', penalty: 60 },
  { pattern: /\b(delve|tapestry|seamlessly|game[- ]changer|transformative|synergy|holistic|paradigm|supercharge|unlock\s+your\s+potential)\b/i, label: 'AI slop vocabulary', penalty: 22 },
  { pattern: /\bin\s+today['’]?s\s+(?:fast[- ]paced|digital)\s+(?:world|landscape)\b/i, label: 'stock AI intro', penalty: 28 },
  { pattern: /\bi\s+understand\s+your\s+frustration\b/i, label: 'canned support apology', penalty: 18 },
  { pattern: /ani\s+vinadam\s+cha+la\s+santosham/i, label: 'literal translated Telugu filler', penalty: 28 },
  { pattern: /vishayam\s+meeku\s+interest\s+untundi/i, label: 'forced generic Telugu question', penalty: 25 },
  { pattern: /what\s+else\s+in\s+this\s+post\s+interests\s+you/i, label: 'forced generic engagement question', penalty: 22 },
  { pattern: /what['’]?s\s+catching\s+your\s+eye\s+on\s+our\s+page/i, label: 'generic engagement question', penalty: 22 },
  { pattern: /\b(?:good|great|nice|awesome|lovely|glad)\s+to\s+hear\s+from\s+you\b/i, label: 'canned generic greeting "good/great to hear from you"', penalty: 26 },
  { pattern: /\bwhat['’]?s\s+on\s+your\s+mind\b/i, label: 'canned generic prompt "what\'s on your mind"', penalty: 26 },
  { pattern: /\bhow\s+can\s+i\s+(?:help|assist)\s+you\s+today\b/i, label: 'support-bot phrase "how can I help you today"', penalty: 26 },
  { pattern: /\bhow\s+may\s+i\s+(?:help|assist)\s+you\b/i, label: 'support-bot phrase "how may I assist you"', penalty: 26 },
  { pattern: /\bgreat\s+to\s+connect\b/i, label: 'generic greeting "great to connect"', penalty: 24 },
  { pattern: /\bhey\s+hey[!,.]?\s*what['’]?s\s+up\b/i, label: 'canned greeting template "hey hey what\'s up"', penalty: 24 },
];

const PURE_GENERIC_FILLERS = new Set([
  'thanks',
  'thank you',
  'thanks so much',
  'appreciate it',
  'appreciate you',
  'glad you liked it',
  'awesome',
  'amazing',
  'love this',
  'so glad',
  'check your dm',
  'check your dms',
  'sent',
  'done',
  'link sent',
  'dm sent',
]);

// ─── Conversation Stop Signals ───────────────────────────────────────────────

const OPT_OUT_PATTERNS = [
  /^\s*(?:stop|unsubscribe|opt\s*out|cancel\s+messages|remove\s+me|leave\s+me\s+alone)\s*[!.?]*\s*$/i,
  /\b(?:stop\s+messaging\s+me|do\s+not\s+message\s+me|don'?t\s+dm\s+me)\b/i,
];

const NATURAL_END_PATTERNS = [
  /^\s*(?:ok|okay|kk?|cool|got\s+it|gotcha|thanks?|thank\s+you|thx|ty|tysm|appreciated?|sounds\s+good|bet|noted|perfect|great\s+thanks|alright|aight|cheers|done|bye|take\s+care|peace|dhanyawad|shukriya|gracias|obrigad[oa]|merci)[\s!.,🙏👍👌❤️🔥🙌😊✨💯🫶🤝]*$/i,
  /^[\s🙏👍👌❤️🔥🙌😊✨💯🫶🤝]+$/,
];

const HUMAN_REQUEST_PATTERNS = [
  /\b(?:talk\s+to\s+(?:a\s+)?human|real\s+person|speak\s+to\s+(?:someone|a\s+human|the\s+owner|support)|connect\s+me\s+to\s+(?:a\s+)?human|human\s+please|agent\s+please)\b/i,
  /\b(?:are\s+you\s+(?:a\s+)?bot|this\s+is\s+a\s+bot|stop\s+the\s+bot|stupid\s+bot|useless\s+bot)\b/i,
];

const HOSTILE_BOT_OR_HUMAN_REQUEST_REGEX =
  /\b(?:talk\s+to\s+(?:a\s+)?human|speak\s+to\s+(?:someone|a\s+human|the\s+owner|support)|real\s+person|connect\s+me\s+to\s+(?:a\s+)?human|human\s+please|agent\s+please|stop\s+the\s+bot|stupid\s+bot|useless\s+bot|annoying\s+bot|worst\s+bot|trash\s+bot|fake\s+bot|scam\s+bot|spam\s+bot|stop\s+replying|stop\s+messaging|worst\s+automation|trash\s+automation|bad\s+automation|automation\s+(?:isn'?t|is\s+not|doesn'?t|does\s+not)\s+work|not\s+working)\b/i;

const UNOOL_DOMAIN_SIGNAL_REGEX =
  /\b(?:automation|automating|automated|auto[- ]?repl(?:y|ies|ying)|auto[- ]?dms?|auto[- ]?post(?:s|ing)?|comment\s+automation|dm\s+automation|ai\s+automation|content\s+publish(?:ing|er)?|schedul(?:e|ed|er|ing)|cross[- ]?post(?:s|ing)?|multi[- ]?platform\s+(?:post|publish)(?:ing|er)?|social\s+media\s+(?:management|scheduler|scheduling|publishing|tool|platform)|link[- ]?in[- ]?bio|bio[- ]?link|unool(?:\.co)?)\b/i;

const AI_MEDIA_ONLY_REGEX =
  /\bai\s+(?:video|reel|clip|art|image|photo|pic|generated|movie|film|short|animation|edit|voice|music|song)s?\b/i;

const NON_UNOOL_TOOL_CONTEXT_REGEX =
  /\b(?:video\s+edit(?:ing|or)?|photo\s+edit(?:ing|or)?|color\s+grad(?:e|ing)|camera|lens|mic(?:rophone)?|3d|vfx|render(?:ing)?|capcut|premiere|photoshop|lightroom|davinci|after\s+effects|blender|midjourney|sora|runway|kling|veo|shipping|delivery|courier|payment|checkout|game)\b|\b(?:made|make|making|generate[ds]?|generat(?:e|ing)|creat(?:e|ed|ing)|edit(?:ed|ing)?|film(?:ed|ing)?|shoot(?:ing)?|shot)\b.{0,30}\b(?:video|reel|clip|short|image|photo|pic|art|thumbnail|music|song|voice|animation|movie)s?\b/i;

const TOOL_ATTRIBUTION_EXPLICIT_REGEX =
  /\b(?:which|what|wat|konsa|kaunsa|ye|edi|which\s+one)\b.{0,40}\b(?:ai|bot|automation|auto[- ]?repl(?:y|ies)|scheduler|publishing\s+(?:tool|app|platform|software)|posting\s+(?:tool|app|platform|software))\b|\b(?:tool|ai|bot|app|platform|software)\b.{0,30}\b(?:for\s+(?:this\s+)?automation|for\s+(?:auto[- ]?)?repl(?:y|ies)|for\s+(?:auto[- ]?)?dms?|for\s+(?:content\s+)?publish(?:ing)?|for\s+(?:auto[- ]?)?post(?:ing)?|for\s+schedul(?:ing|er)|for\s+cross[- ]?post(?:ing)?|for\s+comment\s+automation|for\s+dm\s+automation)\b|\b(?:which|what|wat|konsa|kaunsa|ye|edi)\b.{0,20}\b(?:ai|bot|automation)\b.{0,25}\b(?:using|use|used|chestunnav|use\s+kar)\b|\bhow\s+(?:are\s+you|do\s+you|r\s+u)\s+(?:auto[- ]?replying|automating|schedul(?:e|ing)\s+(?:posts?|reels?|videos?|content)|cross[- ]?posting|publish(?:ing)?\s+(?:everywhere|to\s+all\s+platforms?))\b/i;

const DIRECT_AUTOMATION_INTENT_REGEX =
  /\b(?:automation|automating|automated(?:\s+repl(?:y|ies)|(?:\s+dm)?s?)?|auto[- ]?repl(?:y|ies|ying)|auto[- ]?dms?|comment\s+automation|dm\s+automation|ai\s+automation|(?:reply|dm|comment)\s+bot)\b/i;

const CONTENT_PUBLISHING_TOOL_REGEX =
  /\b(?:content\s+publish(?:ing|er)?|auto[- ]?post(?:s|ing)?|cross[- ]?post(?:s|ing)?|multi[- ]?platform\s+(?:post|publish)(?:ing|er)?|social\s+media\s+(?:management|scheduler|scheduling|publishing|tool|platform)|(?:post|reel|video|short|content)s?\s+schedul(?:e|er|ing)|schedul(?:e|ing)\s+(?:my\s+|your\s+)?(?:posts?|reels?|videos?|shorts?|content)|link[- ]?in[- ]?bio\s+(?:tool|platform|app|site|page)|bio[- ]?link\s+(?:tool|platform|app|site|page))\b|\b(?:is\s+this|using|use|what\s+is|try|about)\s+unool(?:\.co)?\b|\bunool\.co\b/i;

const CASUAL_AI_BOT_CALLOUT_REGEX =
  /\b(?:is\s+this|this\s+is|are\s+you|r\s+u|it'?s|thats|that'?s)\s+(?:an?\s+)?(?:ai|bot|automated)\b|\b(?:is|are)\s+(?:there\s+)?(?:any\s+|an?\s+)?(?:ai|bot)\s+(?:talking|chatting|replying|texting|messaging|answering|here)\b|\b(?:talking|chatting|speaking|texting|messaging)\s+(?:to|with)\s+(?:an?\s+)?(?:ai|bot)\b|\b(?:thought|thinking|guessing|assumed?)\s+(?:(?:it(?:'s|'?d|\s+was|\s+is)?|this(?:\s+was|\s+is)?|you(?:'re|\s+were|\s+are)?)\s+)?(?:an?\s+)?(?:ai|bot|automated)\b|\b(?:sound|sounds|feel|feels|seem|seems|look|looks)\s+like\s+(?:an?\s+)?(?:ai|bot|automated)\b|\b(?:(?:human|real)\s+or\s+(?:an?\s+)?(?:ai|bot)|(?:ai|bot)\s+or\s+(?:a\s+)?(?:human|real))\b|\b(?:ai|bot)\s+(?:right|reply|replies|replying|talking|chatting|texting|dm|dms|bot|automation|tool|powered|hai\s+kya|kya|aa|na)\b|^\s*(?:ai|bot|automated)\s*[?!.]+\s*$/i;

/**
 * Single source of truth detecting questions or callouts specifically about
 * AI automation (auto-replies, DM/comment automation, bots), content publishing /
 * scheduling / cross-posting (Unool's domain), or Unool itself.
 * Hostile complaints and explicit human-handoff requests return false so they still stop & escalate.
 * AI-generated media and unrelated tool/editing/shipping questions return false.
 */
export function isToolAttributionQuestion(text: string): boolean {
  const cleaned = (text || '').trim();
  if (!cleaned) return false;
  if (HOSTILE_BOT_OR_HUMAN_REQUEST_REGEX.test(cleaned)) return false;
  if (!UNOOL_DOMAIN_SIGNAL_REGEX.test(cleaned)) {
    if (AI_MEDIA_ONLY_REGEX.test(cleaned) || NON_UNOOL_TOOL_CONTEXT_REGEX.test(cleaned)) {
      return false;
    }
  }
  return (
    DIRECT_AUTOMATION_INTENT_REGEX.test(cleaned) ||
    CONTENT_PUBLISHING_TOOL_REGEX.test(cleaned) ||
    TOOL_ATTRIBUTION_EXPLICIT_REGEX.test(cleaned) ||
    CASUAL_AI_BOT_CALLOUT_REGEX.test(cleaned)
  );
}

const BOT_FRUSTRATION_PATTERNS = [
  /\b(?:you\s+didn'?t\s+answer|that'?s\s+not\s+what\s+i\s+asked|same\s+reply|already\s+told\s+you|not\s+helpful|stop\s+repeating|you\s+keep\s+saying)\b/i,
];

const HIGH_RISK_ESCALATION_PATTERNS = [
  /\b(?:charged\s+twice|double\s+charged|unauthorized\s+charge|chargeback|dispute|fraudulent|lawsuit|lawyer|attorney|legal\s+action|sue\s+you|police|consumer\s+court|gdpr\s+request|delete\s+my\s+data)\b/i,
];

/**
 * Detects whether the AI should STOP replying immediately (opt-out, natural end of thread,
 * user asking for a human, frustration loop, or legal/billing escalation).
 */
export function detectConversationStopSignal(
  inboundText: string,
  options?: {
    channel?: 'comment' | 'dm';
    priorAssistantTurns?: number;
    hasDeliveredLinkOrAnswer?: boolean;
  }
): StopSignalResult {
  const text = (inboundText || '').trim();
  if (!text) {
    return { shouldStop: false, reason: null, escalate: false };
  }

  // 1. Explicit opt-out ("STOP", "unsubscribe") — always honor immediately
  if (OPT_OUT_PATTERNS.some((p) => p.test(text))) {
    return {
      shouldStop: true,
      reason: 'opt_out_stop',
      escalate: false,
      optOut: true,
      explanation: 'User explicitly opted out ("STOP"/unsubscribe).',
    };
  }

  // 2. Explicit human handoff or hostile bot callout (skip curious AI/automation attribution)
  if (!isToolAttributionQuestion(text) && HUMAN_REQUEST_PATTERNS.some((p) => p.test(text))) {
    return {
      shouldStop: true,
      reason: 'human_requested',
      escalate: true,
      explanation: 'User asked to speak with a real human — pausing AI and routing to Triage.',
    };
  }

  // 3. Frustration with prior AI reply
  if (BOT_FRUSTRATION_PATTERNS.some((p) => p.test(text))) {
    return {
      shouldStop: true,
      reason: 'bot_frustration',
      escalate: true,
      explanation: 'User expressed frustration with automated replies — stopping AI and escalating.',
    };
  }

  // 4. High-risk billing/legal/compliance escalation
  if (HIGH_RISK_ESCALATION_PATTERNS.some((p) => p.test(text))) {
    return {
      shouldStop: true,
      reason: 'high_risk_escalation',
      escalate: true,
      explanation: 'Billing dispute or legal/compliance inquiry detected — routing directly to owner.',
    };
  }

  // 5. Natural conversation ending in DMs (ONLY after >= 1 prior AI reply so Turn-1 emoji/thanks still works!)
  if (
    options?.channel === 'dm' &&
    (options.priorAssistantTurns ?? 0) >= 1 &&
    NATURAL_END_PATTERNS.some((p) => p.test(text))
  ) {
    return {
      shouldStop: true,
      reason: 'natural_conversation_end',
      escalate: false,
      explanation: 'Natural closing acknowledgment ("thanks"/"got it"/emoji) after AI already replied — stopping gracefully instead of over-messaging.',
    };
  }

  return { shouldStop: false, reason: null, escalate: false };
}

/**
 * Checks whether the follower explicitly opted back in ("START", "RESUME").
 */
export function isOptInResumeSignal(inboundText: string): boolean {
  return /^\s*(?:start|resume|subscribe|unstop)\s*[!.]*\s*$/i.test((inboundText || '').trim());
}

// ─── Language & Register Auto-Mirroring ──────────────────────────────────────

export function detectMessageLanguageHint(text: string): string | null {
  return buildCompactLanguageHint(text);
}

// ─── Hallucination / Fact-Grounding Check ────────────────────────────────────

const CURRENCY_PRICE_REGEX = /(?:₹|\$|€|£|\bUSD\s*|\bINR\s*|\bRs\.?\s*)\s*\d[\d,]*(?:\.\d{1,2})?/gi;
const PROMO_CODE_REGEX = /\b(?:code|coupon|promo)\s*[:\-]?\s*["']?([A-Z0-9]{4,18})["']?/g;

function normalizeNumericToken(token: string): string {
  return token.replace(/[^0-9.]/g, '');
}

function findUnverifiedFactClaims(
  replyText: string,
  _allowedFactsText: string,
  strictCommercialFactsText: string = _allowedFactsText
): string[] {
  const issues: string[] = [];
  const strictLower = (strictCommercialFactsText || '').toLowerCase();
  // Commercial claims (prices, promo codes, COD, stock, shipping) MUST be grounded
  // strictly in creator-supplied facts — never echoed from untrusted inbound user/spammer text.
  const strictNumbers = new Set(
    (strictCommercialFactsText.match(/\d[\d,]*(?:\.\d{1,2})?/g) || []).map(normalizeNumericToken)
  );

  // Check currency/price figures mentioned in AI reply
  const priceMatches = replyText.match(CURRENCY_PRICE_REGEX) || [];
  for (const rawPrice of priceMatches) {
    const num = normalizeNumericToken(rawPrice);
    if (num && !strictNumbers.has(num)) {
      issues.push(`Unverified price "${rawPrice.trim()}" not present in Brand Materials or Knowledge Base`);
    }
  }

  // Check explicit promo codes invented by AI
  let codeMatch: RegExpExecArray | null;
  PROMO_CODE_REGEX.lastIndex = 0;
  while ((codeMatch = PROMO_CODE_REGEX.exec(replyText)) !== null) {
    const code = codeMatch[1];
    if (code && !strictLower.includes(code.toLowerCase())) {
      issues.push(`Unverified promo code "${code}" not present in campaign or Brand Materials`);
    }
  }

  // Check ungrounded COD / Cash on Delivery promises — MUST come ONLY from creator facts,
  // never from a buyer's question ("COD available?", "COD undha?").
  if (
    /\b(?:cod\s+(?:is\s+)?available|cash\s+on\s+delivery(?:\s+is)?\s+available|yes[,!]?\s*cod)\b/i.test(replyText) &&
    !/\b(?:cod|cash\s+on\s+delivery)\b/i.test(strictLower)
  ) {
    issues.push('Unverified COD (Cash on Delivery) promise not present in Brand Materials or Knowledge Base');
  }

  // Check ungrounded in-stock / shipping guarantees — MUST match the SPECIFIC claim in creator facts.
  if (
    /\bin\s+stock\b/i.test(replyText) &&
    !/\b(?:in\s+stock|available\s+now|ready\s+to\s+ship)\b/i.test(strictLower)
  ) {
    issues.push('Unverified stock availability claim not present in Brand Materials or Knowledge Base');
  }
  if (
    /\b(?:ships?\s+today|same[\s-]?day\s+delivery|free\s+shipping)\b/i.test(replyText) &&
    !/\b(?:ships?\s+today|same[\s-]?day\s+delivery|free\s+shipping)\b/i.test(strictLower)
  ) {
    issues.push('Unverified shipping/delivery promise not present in Brand Materials or Knowledge Base');
  }

  // Check ungrounded percentage discount promises (e.g. "20% off", "15% discount")
  const discountRe = /\b(\d{1,2})\s*%\s*(?:off|discount)\b/gi;
  let discountMatch: RegExpExecArray | null;
  while ((discountMatch = discountRe.exec(replyText)) !== null) {
    const pct = discountMatch[1];
    if (pct && !strictLower.includes(`${pct}%`) && !strictNumbers.has(pct)) {
      issues.push(`Unverified discount "${discountMatch[0].trim()}" not present in Brand Materials or Knowledge Base`);
    }
  }

  // Check ungrounded warranty / guarantee / return / refund timelines
  const warrantyRe =
    /\b(\d+\s*[- ]?(?:day|days|month|months|year|years)\s+(?:warranty|return|returns|exchange|refund|replacement)|lifetime\s+warranty|money[- ]back\s+guarantee)\b/gi;
  let warrantyMatch: RegExpExecArray | null;
  while ((warrantyMatch = warrantyRe.exec(replyText)) !== null) {
    const phrase = warrantyMatch[0].trim();
    const coreKeyword = /warranty/i.test(phrase)
      ? 'warranty'
      : /return/i.test(phrase)
        ? 'return'
        : /exchange/i.test(phrase)
          ? 'exchange'
          : /refund/i.test(phrase)
            ? 'refund'
            : /replacement/i.test(phrase)
              ? 'replacement'
              : /money[- ]?back/i.test(phrase)
                ? 'money'
                : 'guarantee';
    const numMatch = phrase.match(/\d+/);
    const missingKeyword = !strictLower.includes(coreKeyword);
    const missingDuration = Boolean(numMatch && !strictNumbers.has(numMatch[0]));
    if (missingKeyword || missingDuration) {
      issues.push(`Unverified warranty/return promise "${phrase}" not present in Brand Materials or Knowledge Base`);
    }
  }

  // Check ungrounded delivery / shipping day timeframes (e.g. "delivered in 2-3 days")
  const deliveryTimeRe =
    /\b(?:deliver(?:ed|y)\s+(?:in|within)\s+(\d+(?:\s*[-–]\s*\d+|\s+to\s+\d+)?)\s*(?:hours?|hrs?|days?|business\s+days?)|ships?\s+within\s+(\d+)\s*(?:hours?|hrs?|days?))\b/gi;
  let deliveryMatch: RegExpExecArray | null;
  while ((deliveryMatch = deliveryTimeRe.exec(replyText)) !== null) {
    const phrase = deliveryMatch[0].trim();
    const digits = (deliveryMatch[1] || deliveryMatch[2] || '').match(/\d+/g) || [];
    const hasDeliveryKeyword = /\b(?:deliver|ship|dispatch)\w*/i.test(strictLower);
    const missingDigit = digits.some((d) => !strictNumbers.has(d));
    if (!hasDeliveryKeyword || missingDigit) {
      issues.push(`Unverified delivery timeframe "${phrase}" not present in Brand Materials or Knowledge Base`);
    }
  }

  return issues;
}

// ─── Token Overlap & Markdown Cleanup ────────────────────────────────────────

const INTERNAL_ANALYSIS_JSON_KEYS = [
  'intent',
  'secondary_intent',
  'response_strategy',
  'sentiment',
  'sarcasm_confidence',
  'requires_human_review',
  'suggestedReply',
  'classification',
  'confidence',
  'customer_expectation',
  'sarcasm_meaning',
];

const RAW_ANALYSIS_KEY_LEAK_REGEX =
  /"(?:intent|secondary_intent|response_strategy|sarcasm_confidence|requires_human_review|suggestedReply|customer_expectation|sarcasm_meaning)"\s*:/i;

/**
 * Deterministic safe-output guard (Engineering Spec Section 6):
 * Prevents raw structured analysis JSON or internal key leaks from ever
 * being published as a social media comment or DM.
 */
export function isRawJsonOrAnalysisLeak(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;

  if (RAW_ANALYSIS_KEY_LEAK_REGEX.test(trimmed)) {
    return true;
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed);
        if (keys.some((k) => INTERNAL_ANALYSIS_JSON_KEYS.includes(k))) {
          return true;
        }
      }
    } catch {
      if (
        INTERNAL_ANALYSIS_JSON_KEYS.some((key) =>
          new RegExp(`["']?${key}["']?\\s*:`, 'i').test(trimmed)
        )
      ) {
        return true;
      }
    }
  }

  return false;
}

function stripRoboticMarkdown(text: string): string {
  const cleaned = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^#{1,4}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Strip wrapping outer quotation marks if the model enclosed the whole reply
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

function tokenizeForSimilarity(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const tok of a) {
    if (b.has(tok)) inter++;
  }
  return inter / (a.size + b.size - inter);
}

function hasSharedWordPhrase(
  a: string,
  b: string,
  ngramSize = 3,
  allowedFactsNormalized = ''
): boolean {
  const wordsA = a.split(' ').filter(Boolean);
  const wordsB = b.split(' ').filter(Boolean);
  if (wordsA.length < ngramSize || wordsB.length < ngramSize) return false;

  const paddedFacts = allowedFactsNormalized ? ` ${allowedFactsNormalized} ` : '';
  const ngramsA = new Set<string>();
  for (let i = 0; i <= wordsA.length - ngramSize; i += 1) {
    const slice = wordsA.slice(i, i + ngramSize);
    const phrase = slice.join(' ');
    if (paddedFacts && paddedFacts.includes(` ${phrase} `)) {
      continue;
    }
    if (slice.some((w) => w.length >= 3)) {
      ngramsA.add(phrase);
    }
  }
  if (ngramsA.size === 0) return false;

  for (let i = 0; i <= wordsB.length - ngramSize; i += 1) {
    if (ngramsA.has(wordsB.slice(i, i + ngramSize).join(' '))) {
      return true;
    }
  }
  return false;
}

function normalizeForNaturalness(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[\w.]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const AWKWARD_COMPLIMENT_OPENER_REGEX =
  /^(?:sare|sari|sheri|theek\s+hai|thik\s+hai|achha\s+theek\s+hai|ok|okay|alright|fine)\b|^(?:సరే|ठीक\s+है|சரி|ಶರಿ|ശരി)\b/i;

/**
 * Detects unnatural comment replies that either parrot the commenter's exact words
 * back to them (e.g. "Super ga undi" -> "Sare, super ga undi!") or open with a
 * dismissive regional/English filler word ("Sare", "Sari", "Theek hai", "Okay").
 */
export function detectReplyNaturalnessIssues(
  replyText: string,
  inboundText: string,
  classification?: string
): string[] {
  const issues: string[] = [];
  const normReply = normalizeForNaturalness(replyText);
  const normInbound = normalizeForNaturalness(inboundText);
  if (!normReply) return issues;

  const replyWords = normReply.split(' ').filter(Boolean);
  const inboundWords = normInbound.split(' ').filter(Boolean);

  // 1. Parroting / echoing commenter's phrase verbatim without a real creator reaction
  if (inboundWords.length >= 2) {
    const containsExactInbound = ` ${normReply} `.includes(` ${normInbound} `);
    if (containsExactInbound && replyWords.length <= inboundWords.length + 3) {
      issues.push('parrots commenter words verbatim');
    } else if (replyWords.length > 0 && replyWords.length <= 6) {
      const inboundSet = new Set(inboundWords);
      const overlapCount = replyWords.filter((w) => inboundSet.has(w)).length;
      if (overlapCount / replyWords.length >= 0.65) {
        issues.push('echoes commenter words without adding a human reaction');
      }
    }
  }

  // 2. Dismissive / unnatural regional or English opener on positive compliments
  if (
    (!classification || classification === 'positive') &&
    AWKWARD_COMPLIMENT_OPENER_REGEX.test(normReply)
  ) {
    issues.push('awkward dismissive opener on compliment ("Sare/Theek hai/Okay")');
  }

  return issues;
}

/**
 * Normalizes a confidence threshold into an integer percentage (0..100).
 * Accepts either a decimal fraction (0..1, e.g. 0.75) or percentage (1..100, e.g. 75).
 */
export function normalizeConfidenceThresholdPct(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  if (raw <= 1) {
    return Math.round(raw * 100);
  }
  return Math.min(100, Math.round(raw));
}

const PUBLIC_EMAIL_GLOBAL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PUBLIC_PHONE_GLOBAL_REGEX = /(?:\+?\d[\s\-().]?){10,15}/g;

/**
 * Checks whether an email address appearing in a public reply is explicitly
 * present in the creator's allowed facts / Post Context.
 */
export function isEmailAllowedInFacts(emailText: string, allowedFactsText?: string): boolean {
  const normalizedEmail = (emailText || '').trim().toLowerCase();
  if (!normalizedEmail) return true;
  if (!allowedFactsText) return false;
  return allowedFactsText.toLowerCase().includes(normalizedEmail);
}

/**
 * Checks whether a phone number appearing in a public reply matches a phone-like
 * span explicitly provided in the creator's allowed facts / Post Context.
 * Normalizes formatting differences (spaces, dashes, country codes) without
 * concatenating unrelated digits across separate lines.
 */
export function isPhoneAllowedInFacts(phoneText: string, allowedFactsText?: string): boolean {
  const replyDigits = (phoneText || '').replace(/\D/g, '');
  if (replyDigits.length < 10) return true;
  if (!allowedFactsText) return false;
  const allowedSpans = allowedFactsText.match(PUBLIC_PHONE_GLOBAL_REGEX) || [];
  return allowedSpans.some((span) => {
    const candDigits = span.replace(/\D/g, '');
    return (
      candDigits === replyDigits ||
      (candDigits.length >= 10 && replyDigits.endsWith(candDigits)) ||
      (replyDigits.length >= 10 && candDigits.endsWith(replyDigits))
    );
  });
}

const IGNORED_IN_PLACE_WORDS = new Set([
  'touch',
  'love',
  'charge',
  'stock',
  'progress',
  'town',
  'mind',
  'awe',
  'luck',
  'favor',
  'favour',
  'line',
  'debt',
  'time',
  'trouble',
  'mode',
  'transit',
  'detail',
  'general',
  'total',
  'fact',
]);

/**
 * Detects fabricated first-person personal/location/biographical claims (e.g.
 * "I'm in my tiny Mumbai studio", "born in Paris", "thriving in Mumbai") that
 * are NOT explicitly grounded in the creator's Knowledge Repository or Post Context.
 */
export function detectUngroundedPersonalClaim(
  replyText: string,
  allowedFactsText?: string
): string | null {
  const text = (replyText || '').trim();
  if (!text) return null;
  const allowedLower = (allowedFactsText || '').toLowerCase();

  // 1. First-person studio/office/home/apartment/hotel/hometown location claims
  const studioRe =
    /\b(?:i(?:'m| am)\s+(?:currently\s+)?(?:in|at)\s+(?:my\s+|the\s+)?(?:tiny\s+|little\s+|small\s+|home\s+)?(studio|office|apartment|flat|hotel|hometown)|in\s+my\s+(?:tiny\s+|little\s+|small\s+)?([a-z]+)\s+studio)\b/i;
  const studioMatch = text.match(studioRe);
  if (studioMatch) {
    const placeWord = (studioMatch[1] || studioMatch[2] || '').trim();
    const isMissingPlace = placeWord && !allowedLower.includes(placeWord.toLowerCase());
    const isMissingStudio = Boolean(studioMatch[2]) && !allowedLower.includes('studio');
    if (isMissingPlace || isMissingStudio) {
      return `Ungrounded personal or location claim ("${placeWord || 'studio'}") not present in Knowledge Repository / Post Context — stopped and routed to Triage.`;
    }
  }

  // 2. First-person birthplace / residence / relocation / thriving claims
  const bioPlaceRe =
    /\b(?:born\s+in|grew\s+up\s+in|i(?:'m| am)\s+(?:originally\s+)?from|i\s+live\s+in|living\s+in|based\s+in|staying\s+in|moved\s+to|thriving\s+in)\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/;
  const bioMatch = text.match(bioPlaceRe);
  if (bioMatch) {
    const place = bioMatch[1].trim();
    if (place && !allowedLower.includes(place.toLowerCase())) {
      return `Ungrounded personal or location claim ("${place}") not present in Knowledge Repository / Post Context — stopped and routed to Triage.`;
    }
  }

  // 3. First-person "I'm in <CapitalizedPlace>"
  const imInPlaceRe =
    /\bi(?:'m| am)\s+(?:currently\s+|right\s+now\s+)?in\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/;
  const imInMatch = text.match(imInPlaceRe);
  if (imInMatch) {
    const place = imInMatch[1].trim();
    if (
      place &&
      !IGNORED_IN_PLACE_WORDS.has(place.toLowerCase()) &&
      !allowedLower.includes(place.toLowerCase())
    ) {
      return `Ungrounded personal or location claim ("${place}") not present in Knowledge Repository / Post Context — stopped and routed to Triage.`;
    }
  }

  // 4. First-person age / birthday claims
  const ageBirthdayRe =
    /\b(?:i(?:'m| am)\s+(\d{2})\s*(?:years?\s+old|yrs?\s+old)\b|my\s+birthday\s+is\s+(?:on\s+)?([A-Za-z]+\s+\d{1,2}|\d{1,2}[/-]\d{1,2}))/i;
  const ageMatch = text.match(ageBirthdayRe);
  if (ageMatch) {
    const token = (ageMatch[1] || ageMatch[2] || '').trim();
    if (token && !allowedLower.includes(token.toLowerCase())) {
      return `Ungrounded personal claim ("${token}") not present in Knowledge Repository / Post Context — stopped and routed to Triage.`;
    }
  }

  // 5. First-person marital / relationship / family claims
  const relFamilyRe =
    /\b(?:i(?:'m| am)\s+(?:happily\s+|currently\s+)?(single|married|engaged|dating|divorced)\b|my\s+(wife|husband|boyfriend|girlfriend|fianc[eé]|partner|parents|mom|dad|kids|children)\b)/i;
  const relMatch = text.match(relFamilyRe);
  if (relMatch) {
    const term = (relMatch[1] || relMatch[2] || '').trim();
    if (term && !allowedLower.includes(term.toLowerCase())) {
      return `Ungrounded personal claim ("${term}") not present in Knowledge Repository / Post Context — stopped and routed to Triage.`;
    }
  }

  // 6. First-person education / real name / income claims
  const bioClaimRe =
    /\b(?:my\s+(?:real|full)\s+name\s+is\s+([A-Z][a-z]+)|i\s+(?:studied|graduated)\s+(?:at|from)\s+([A-Z][A-Za-z0-9\s]{2,25})|i\s+(?:earn|make)\s+(?:₹|\$|€|£|Rs\.?\s*)\d[\d,]*)/i;
  const bioInfoMatch = text.match(bioClaimRe);
  if (bioInfoMatch) {
    const token = (bioInfoMatch[1] || bioInfoMatch[2] || bioInfoMatch[0] || '').trim();
    if (token && !allowedLower.includes(token.toLowerCase())) {
      return `Ungrounded personal claim ("${token}") not present in Knowledge Repository / Post Context — stopped and routed to Triage.`;
    }
  }

  // 7. First-person real-time personal meal / activity claims
  const activityRe =
    /\b(?:just\s+(?:had|ate|finished)\s+(?:my\s+)?(lunch|dinner|breakfast|biryani|coffee)|i(?:'m| am)\s+(?:currently\s+)?(sleeping|at\s+home|at\s+the\s+gym|driving\s+home))\b/i;
  const actMatch = text.match(activityRe);
  if (actMatch) {
    const term = (actMatch[1] || actMatch[2] || '').trim();
    if (term && !allowedLower.includes(term.toLowerCase())) {
      return `Ungrounded personal claim ("${term}") not present in Knowledge Repository / Post Context — stopped and routed to Triage.`;
    }
  }

  return null;
}

/**
 * Evaluates a candidate AI reply for human naturalness, factual grounding, novelty,
 * and confidence. Returns `shouldStop=true` when sending the reply would hurt the
 * creator's brand (hallucinated price/code, severe AI slop, low confidence, or repetition).
 */
export function evaluateAiReplyQuality(input: ReplyQualityInput): ReplyQualityEvaluation {
  const {
    replyText,
    inboundText,
    channel,
    modelConfidence,
    allowedFactsText = '',
    recentReplies = [],
    minQualityScore = 62,
    minConfidencePct = 0,
    enforceStopOnLowQuality = false,
    isLinkDelivery = false,
  } = input;
  const normalizedMinConfidencePct = normalizeConfidenceThresholdPct(minConfidencePct);

  const raw = (replyText || '').trim();
  if (!raw || raw === 'SKIP') {
    return {
      score: 0,
      passed: false,
      shouldStop: true,
      stopReason: 'Empty or SKIP reply',
      cleanedReply: raw,
      issues: ['Empty reply'],
      hallucinatedFacts: [],
    };
  }

  const cleanedReply = stripRoboticMarkdown(raw);
  let score = 100;
  const issues: string[] = [];

  // 0. Raw JSON / internal analysis leak check (never publish analysis JSON)
  const hasRawJsonLeak = isRawJsonOrAnalysisLeak(cleanedReply);
  if (hasRawJsonLeak) {
    score -= 70;
    issues.push('raw analysis JSON leaked into reply');
  }

  // 1. Cliché / AI slop check
  for (const rule of GENERIC_AI_PHRASES) {
    if (rule.pattern.test(cleanedReply)) {
      score -= rule.penalty;
      issues.push(rule.label);
    }
  }

  // 2. Pure generic filler reply check (e.g., "Thanks!", "Appreciate it!")
  // Allow concise warm replies (2–3 words) when replying in regional scripts or to ultra-short praise.
  const normalizedNoEmoji = cleanedReply
    .toLowerCase()
    .replace(/@[\w.]+/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const replyWordCount = normalizedNoEmoji.split(' ').filter(Boolean).length;
  const replyLang = analyzeMessageLanguage(cleanedReply);
  const inboundLang = analyzeMessageLanguage(inboundText);
  const isShortRegionalOk =
    (replyLang.hasNonAsciiScript ||
      inboundLang.hasNonAsciiScript ||
      (replyLang.primaryLanguage !== 'en' && replyLang.primaryLanguage !== 'unknown') ||
      (inboundLang.primaryLanguage !== 'en' && inboundLang.primaryLanguage !== 'unknown')) &&
    replyWordCount >= 2;
  if (
    !isLinkDelivery &&
    (PURE_GENERIC_FILLERS.has(normalizedNoEmoji) || (replyWordCount <= 2 && !isShortRegionalOk))
  ) {
    score -= 35;
    issues.push('reply is too generic/short without specific context');
  }

  // 2b. Comment parroting & awkward dismissive regional opener check
  if (channel === 'comment' && !isLinkDelivery) {
    const naturalnessIssues = detectReplyNaturalnessIssues(cleanedReply, inboundText);
    for (const ni of naturalnessIssues) {
      score -= 30;
      issues.push(ni);
    }
  }

  // 3. Hallucinated price, promo code, COD, stock & shipping check
  // (COD/stock/shipping promises are grounded STRICTLY in creator `allowedFactsText`, never buyer `inboundText`!)
  const groundedCorpus = `${inboundText}\n${allowedFactsText}`;
  const hallucinatedFacts = findUnverifiedFactClaims(cleanedReply, groundedCorpus, allowedFactsText);
  if (hallucinatedFacts.length > 0) {
    score -= 45;
    issues.push(...hallucinatedFacts);
  }

  // 4. Mobile length check (avoid AI essays)
  const maxChars = channel === 'comment' ? 320 : 620;
  if (cleanedReply.length > maxChars) {
    score -= 15;
    issues.push(`reply exceeds mobile-native length (${cleanedReply.length} chars)`);
  }

  // 5. Repetition check against recent replies
  const candTokens = tokenizeForSimilarity(cleanedReply);
  const candOpener = normalizedNoEmoji.split(' ').slice(0, 3).join(' ');
  const allowedFactsNormalized = normalizeForNaturalness(allowedFactsText);
  for (const prev of isLinkDelivery ? [] : recentReplies.slice(0, 15)) {
    const prevClean = prev
      .toLowerCase()
      .replace(/@[\w.]+/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (jaccard(candTokens, tokenizeForSimilarity(prev)) >= 0.68) {
      score -= 42;
      issues.push('too similar to a recently sent reply');
      break;
    }
    if (hasSharedWordPhrase(normalizedNoEmoji, prevClean, 3, allowedFactsNormalized)) {
      score -= 30;
      issues.push('reuses a multi-word phrase from a recent reply');
      break;
    }
    const prevOpener = prevClean.split(' ').slice(0, 3).join(' ');
    if (candOpener.length >= 8 && candOpener === prevOpener) {
      score -= 22;
      issues.push('reuses exact opening phrase from a recent reply');
      break;
    }
  }

  // 6. Model confidence calibration
  const confidencePct = Math.round(Math.max(0, Math.min(1, modelConfidence)) * 100);
  if (confidencePct < 55) {
    score -= 25;
    issues.push(`low model confidence (${confidencePct}%)`);
  }

  const clampedScore = Math.max(0, Math.min(100, score));

  // Determine hard stop conditions
  const hasIdentityLeak = /\bas\s+an\s+ai\b|\blanguage\s+model\b|\bi\s+am\s+a\s+bot\b/i.test(cleanedReply);
  const publicEmailMatches = channel === 'comment'
    ? cleanedReply.match(PUBLIC_EMAIL_GLOBAL_REGEX) || []
    : [];
  const publicPhoneMatches = channel === 'comment'
    ? cleanedReply.match(PUBLIC_PHONE_GLOBAL_REGEX) || []
    : [];
  const hasPublicPiiLeak =
    publicEmailMatches.some((email) => !isEmailAllowedInFacts(email, allowedFactsText)) ||
    publicPhoneMatches.some((phone) => !isPhoneAllowedInFacts(phone, allowedFactsText));
  const ungroundedPersonalClaim = detectUngroundedPersonalClaim(cleanedReply, allowedFactsText);
  const failedConfidenceThreshold =
    normalizedMinConfidencePct > 0 && confidencePct < normalizedMinConfidencePct;
  const failedQualityThreshold = enforceStopOnLowQuality && clampedScore < minQualityScore;
  // Style preferences (enforceStopOnLowQuality=false) must NEVER authorise an invented commercial claim
  // (unverified price, promo code, COD, stock, or shipping guarantee).
  const failedHallucinationGuard = hallucinatedFacts.length > 0;

  let stopReason: string | null = null;
  if (hasRawJsonLeak) {
    stopReason = 'Raw JSON or internal analysis leaked into reply — stopped before sending.';
  } else if (hasIdentityLeak) {
    stopReason = 'AI identity leak detected — stopped before sending.';
  } else if (hasPublicPiiLeak) {
    stopReason = 'Potential private customer information detected in public reply — stopped before sending.';
  } else if (ungroundedPersonalClaim) {
    stopReason = ungroundedPersonalClaim;
  } else if (failedHallucinationGuard) {
    stopReason = hallucinatedFacts[0];
  } else if (failedConfidenceThreshold) {
    stopReason = `AI confidence ${confidencePct}% below threshold (${normalizedMinConfidencePct}%) — routed to Triage for human review.`;
  } else if (failedQualityThreshold) {
    stopReason = `AI reply quality score ${clampedScore}/100 below safe bar (${issues.slice(0, 2).join('; ')}) — stopped and routed to Triage.`;
  }

  const shouldStop = Boolean(stopReason);
  return {
    score: clampedScore,
    passed: !shouldStop && clampedScore >= minQualityScore,
    shouldStop,
    stopReason,
    cleanedReply,
    issues,
    hallucinatedFacts,
  };
}

/**
 * Splits a natural DM reply into 1-3 short mobile bubbles when appropriate,
 * without ever breaking URLs or ultra-short messages.
 */
export function splitIntoNaturalBubbles(text: string, maxBubbles = 3): string[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return [];
  if (trimmed.length <= 160) return [trimmed];

  // Respect explicit paragraph breaks first
  const paragraphs = trimmed
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length > 1 && paragraphs.length <= maxBubbles) {
    return paragraphs;
  }

  // Otherwise split on sentence boundaries outside URLs
  const sentences = trimmed.match(/[^.!?]+(?:[.!?]+|$)/g)?.map((s) => s.trim()).filter(Boolean) || [trimmed];
  if (sentences.length <= 1) return [trimmed];

  const bubbles: string[] = [];
  let current = '';
  for (const s of sentences) {
    const candidate = current ? `${current} ${s}` : s;
    if (candidate.length > 170 && current && bubbles.length < maxBubbles - 1) {
      bubbles.push(current.trim());
      current = s;
    } else {
      current = candidate;
    }
  }
  if (current.trim()) bubbles.push(current.trim());
  return bubbles.slice(0, maxBubbles);
}
