/**
 * Intent-Based Promotional Link Sharing Engine for Comment Automation
 *
 * Naturally introduces the business's personalized Unool subdomain
 * (`https://{username}.unool.co`) ONLY when a commenter expresses genuine
 * business-information intent (Categories A–L).
 *
 * Core principle: Answer first. Promote naturally. Share the link only when
 * the comment genuinely calls for it.
 */

import { logger } from '@/lib/logger';
import { trackServerFunnelEvent } from '@/lib/analytics/posthog';
import { isValidUnoolSubdomainUrl } from './linkResolver';
import {
  detectSocialSpamSignal,
  hasGenuineComplaintOrNegativeCue,
  isCollabOrPromotionInquiry,
  isPersonalCreatorQuestion,
  isSensitiveOrDisputeMessage,
  isToolAttributionQuestion,
  type CommentDecisionAction,
  type CommentIntent,
  type CommentSentiment,
  type LegacyCommentClassification,
} from './commentIntentEngine';

// ─── Types & Constants (Spec Sections 3–5) ──────────────────────────────────

export const PROMOTIONAL_INTENT_CATEGORIES = [
  'contact_info',
  'product_info',
  'location_store',
  'purchase_ordering',
  'service_enquiry',
  'business_collaboration',
  'general_business_info',
  'availability',
  'pricing_offers',
  'delivery_shipping',
  'appointment_reservation',
  'other_business_enquiry',
  'none',
] as const;

export type PromotionalIntentCategory = (typeof PROMOTIONAL_INTENT_CATEGORIES)[number];

export type PromotionalExclusionReason =
  | 'appreciation_or_compliment'
  | 'gratitude'
  | 'simple_reaction'
  | 'generic_conversation'
  | 'unrelated_or_spam'
  | 'complaint_or_negative'
  | 'personal_non_business_question'
  | 'ambiguous_intent'
  | 'missing_subdomain'
  | 'duplicate_recent_promotional_reply'
  | 'tool_attribution_comment'
  | 'dm_link_delivery_flow'
  | 'policy_skip_or_flag'
  | null;

export type PromotionalReplyStrategy =
  | 'answer_and_share_link'
  | 'answer_without_link'
  | 'support_review'
  | 'skip';

export interface PromotionalLinkClassification {
  intent_category: PromotionalIntentCategory;
  secondary_categories: PromotionalIntentCategory[];
  link_sharing_eligible: boolean;
  detected_entities: string[];
  required_business_information: string[];
  reply_strategy: PromotionalReplyStrategy;
  confidence: number;
  exclusion_reason: PromotionalExclusionReason;
}

export interface PromotionalLinkResult extends PromotionalLinkClassification {
  shared: boolean;
  url: string | null;
  templateUsed?: string | null;
}

// ─── Templates (Spec Section 6) ─────────────────────────────────────────────

const INTENT_INTRO_TEMPLATES: Record<
  Exclude<PromotionalIntentCategory, 'none'>,
  string[]
> = {
  contact_info: [
    'Need anything else? Find more about us here →',
    'More details and updates are right here →',
    'You can also explore everything about us here →',
  ],
  product_info: [
    "Want to explore more of our collection? It's all here →",
    'Your next favourite might be waiting here →',
    'Get a closer look at our lineup here →',
  ],
  location_store: [
    "Planning a visit? Here's a little more about us →",
    'See more about us before you drop by →',
    'Find our latest updates and story here →',
  ],
  purchase_ordering: [
    'Ready to explore? Find more about us here →',
    'Browse more of what we offer here →',
    'Check out our latest picks here →',
  ],
  service_enquiry: [
    "There's more to our services than meets the eye →",
    'Explore what else we can help you with →',
    'See our full range of updates here →',
  ],
  business_collaboration: [
    "Let's get to know each other better →",
    'Take a look at our latest work here →',
    'See more of what we are building →',
  ],
  general_business_info: [
    "Here's a better place to get to know us →",
    'See what else we have going on here →',
    'Catch up on our latest updates here →',
  ],
  availability: [
    'Discover more options and updates here →',
    'Browse our other picks right here →',
    'Keep up with fresh drops here →',
  ],
  pricing_offers: [
    'Take a look at more of what we offer →',
    'Explore our collection and latest updates →',
    'See more favorites waiting for you →',
  ],
  delivery_shipping: [
    "There's more to explore while you're here →",
    'Browse our latest posts and offerings →',
    'See everything else we share here →',
  ],
  appointment_reservation: [
    'Your next step starts here →',
    'Get to know us better before booking →',
    'Find more details about our work here →',
  ],
  other_business_enquiry: [
    'Explore more of what makes us special →',
    'Find extra details and updates here →',
    'Check out more from us here →',
  ],
};

const CREATIVE_TEMPLATES = [
  'One post is just the beginning. Explore more →',
  "There's a whole lot more beyond this feed →",
  'A little more of us, just one click away →',
  'Your next stop for everything {brand} →',
  "We've got more to show you! Discover it here →",
  "There's plenty more waiting for you here →",
  'The bigger picture starts here →',
  'Get a closer look at what we have to offer →',
  'Your next favourite might be waiting here →',
  'Explore more of what makes us special →',
];

const SHORT_INTENT_INTROS: Record<Exclude<PromotionalIntentCategory, 'none'>, string> = {
  contact_info: 'More here →',
  product_info: 'Explore more →',
  location_store: 'More about us →',
  purchase_ordering: 'See more →',
  service_enquiry: 'Explore services →',
  business_collaboration: 'Our work →',
  general_business_info: 'Learn more →',
  availability: 'More options →',
  pricing_offers: 'See more →',
  delivery_shipping: 'Explore more →',
  appointment_reservation: 'Start here →',
  other_business_enquiry: 'More here →',
};

function tokenizeWords(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[\w.]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function getOpeningBigram(text: string): string {
  return tokenizeWords(text).slice(0, 2).join(' ');
}

function collectThreeGrams(texts: string[]): Set<string> {
  const grams = new Set<string>();
  for (const t of texts) {
    const words = tokenizeWords(t);
    for (let i = 0; i <= words.length - 3; i += 1) {
      const slice = words.slice(i, i + 3);
      if (slice.some((w) => w.length >= 3)) {
        grams.add(slice.join(' '));
      }
    }
  }
  return grams;
}

function hasThreeGramCollision(candidate: string, existingGrams: Set<string>): boolean {
  const words = tokenizeWords(candidate);
  for (let i = 0; i <= words.length - 3; i += 1) {
    const slice = words.slice(i, i + 3);
    if (slice.some((w) => w.length >= 3) && existingGrams.has(slice.join(' '))) {
      return true;
    }
  }
  return false;
}

function stableHash(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function interpolateBrand(template: string, brandName?: string | null): string {
  const cleanBrand = (brandName || '').replace(/^@/, '').trim();
  if (!cleanBrand) {
    return template.replace('Your next stop for everything {brand} →', 'Your next stop for everything we do →');
  }
  return template.replace('{brand}', cleanBrand);
}

export function selectPromotionalIntroTemplate(input: {
  category: Exclude<PromotionalIntentCategory, 'none'>;
  brandName?: string | null;
  seed?: string;
  recentReplies?: string[];
}): string {
  const recent = (input.recentReplies || []).slice(0, 15);
  const recentOpeners = new Set(recent.map(getOpeningBigram).filter(Boolean));
  const recentGrams = collectThreeGrams(recent);

  const intentTemplates = INTENT_INTRO_TEMPLATES[input.category] || [];
  const creativeTemplates = CREATIVE_TEMPLATES.map((t) => interpolateBrand(t, input.brandName));
  const candidates = Array.from(new Set([...intentTemplates, ...creativeTemplates]));

  // Prefer candidates with neither opening bigram nor 3-word phrase overlap
  const cleanCandidates = candidates.filter(
    (c) =>
      !recentOpeners.has(getOpeningBigram(c)) &&
      !hasThreeGramCollision(c, recentGrams)
  );

  // Secondary fallback: avoid 3-word collisions if all openers collided
  const nonThreeGramCandidates =
    cleanCandidates.length > 0
      ? cleanCandidates
      : candidates.filter((c) => !hasThreeGramCollision(c, recentGrams));

  const pool =
    nonThreeGramCandidates.length > 0
      ? nonThreeGramCandidates
      : [SHORT_INTENT_INTROS[input.category] || 'Explore more →'];

  const hash = stableHash(`${input.seed || input.category}:${recent.length}`);
  return pool[hash % pool.length];
}

// ─── Intent & Exclusion Signal Detection (Spec Sections 3, 4, 5, 9) ────────

interface CategoryRule {
  category: Exclude<PromotionalIntentCategory, 'none'>;
  requiredInfo: string;
  patterns: RegExp[];
}

const CATEGORY_RULES: CategoryRule[] = [
  {
    category: 'contact_info',
    requiredInfo: 'contact details (phone/WhatsApp/email)',
    patterns: [
      /\b(?:whatsapp|wa)\s*(?:number|no\.?|num|id|details|contact)?\b/i,
      /\b(?:contact|phone|mobile|cell|call|customer\s*care|helpline|support)\s*(?:number|no\.?|num|details|info|information)?\b/i,
      /\b(?:email|e-mail|mail)\s*(?:id|address|details)?\b/i,
      /\bhow\s+(?:can|do)\s+i\s+(?:contact|reach)\s+(?:you|u|your\s+team|support)\b/i,
      /\bany\s+other\s+way\s+to\s+(?:contact|reach)\b/i,
      /\bdm\s+contact\s+details\b/i,
      /\b(?:share|send|give)\s+(?:me\s+)?(?:your|the|ur)?\s*(?:whatsapp|number|contact|phone|mobile|email)\b/i,
      /\bcontact\s+details?\b/i,
      /\b(?:contact|phone|mobile|whatsapp)\s*(?:number|no\.?)?\s*[?]/i,
    ],
  },
  {
    category: 'location_store',
    requiredInfo: 'store location or address',
    patterns: [
      /\b(?:store|shop|showroom|outlet|studio|clinic|salon|office|boutique|cafe|restaurant)\s+(?:location|address|branch|branches|area|city|directions?)\b/i,
      /\bwhere\s+(?:is|'s)\s+(?:your|ur|the)\s+(?:store|shop|showroom|outlet|office|studio|clinic|salon|branch|boutique|cafe|restaurant)\b/i,
      /\b(?:visit|coming\s+to|drop\s+by|stop\s+by)\s+(?:your|the|ur)?\s*(?:store|shop|showroom|outlet|office|studio|clinic|salon|boutique|place)\b/i,
      /\b(?:want|like|love|planning)\s+to\s+visit\b/i,
      /\b(?:store|shop|showroom|outlet|branch|boutique|clinic|salon|cafe|restaurant)\b.{0,30}\bwhere\s+is\s+(?:it|that|this)\b/i,
      /\bwhere\s+is\s+(?:it|that|this)\b.{0,30}\b(?:store|shop|showroom|outlet|branch|boutique|clinic|salon|cafe|restaurant)\b/i,
      /\bwhere\s+(?:are|r)\s+(?:you|u)\s+located\b/i,
      /\b(?:address|location|directions?|map\s*link|google\s*maps?)\s*(?:please|pls|plz|bro|sis|sir|ma'?am|\?|$)/i,
      /\b(?:share|send|give|tell)\b.{0,35}\b(?:location|address|directions?|map)\b/i,
      /\b(?:physical|offline|retail)\s+(?:store|shop|outlet|branch)\b/i,
      /\b(?:any|have)\s+branch(?:es)?\b/i,
      /\bnearest\s+(?:outlet|store|shop|branch|showroom)\b/i,
    ],
  },
  {
    category: 'purchase_ordering',
    requiredInfo: 'ordering instructions',
    patterns: [
      /\bhow\s+(?:to|can\s+i|do\s+i)\s+(?:order|purchase|buy|get\s+this|proceed|book\s+this)\b/i,
      /\b(?:can|could)\s+i\s+(?:place\s+an?\s+order|order|buy|purchase)\b/i,
      /\bwhere\s+(?:can|do)\s+i\s+(?:buy|order|purchase|shop)\b/i,
      /\b(?:online\s+ordering|order\s+online|order\s+through\s+whatsapp|order\s+via\s+whatsapp)\b/i,
      /\b(?:ordering\s+process|order\s+process|how\s+do\s+i\s+order)\b/i,
      /\bwant\s+to\s+(?:order|buy|purchase)\b/i,
      /\b(?:how\s+to\s+book)\b/i,
    ],
  },
  {
    category: 'pricing_offers',
    requiredInfo: 'pricing or promotional offers',
    patterns: [
      /\b(?:price|pricing|cost|rate|mrp|charges?|fee|fees)\s*(?:please|pls|plz|details?|info|\?|$)/i,
      /\bwhat(?:'s|\s+is|\s+are)\s+(?:the\s+|your\s+)?(?:price|cost|starting\s+price|rate|charges?|fees?)\b/i,
      /\bstarting\s+price\b/i,
      /\b(?:how\s+much|price\s+entha|rate\s+entha|kitna|kitne|evlo|eshtu|ethra|koto|kiti)\b/i,
      /\b(?:any|have|got)\s+(?:discounts?|offers?|deals?|coupons?|promo|promotions?|sale)\b/i,
      /\b(?:ongoing|current|special)\s+(?:offers?|discounts?|promotions?|deals?)\b/i,
      /\bshare\s+(?:the\s+)?pricing\b/i,
    ],
  },
  {
    category: 'delivery_shipping',
    requiredInfo: 'delivery and shipping coverage',
    patterns: [
      /\b(?:do\s+you|can\s+you)\s+(?:deliver|ship|provide\s+(?:home\s+)?delivery)\b/i,
      /\b(?:home\s+delivery|pan\s+india\s+delivery|cash\s+on\s+delivery|international\s+shipping|worldwide\s+shipping|express\s+delivery)\b/i,
      /\b(?:delivery|shipping)\s+(?:available|charges?|time|timeline|details|info|to\s+\w+|in\s+\w+)\b/i,
      /\bhow\s+long\s+does\s+(?:delivery|shipping)\s+take\b/i,
      /\bship(?:ping)?\s+to\s+[a-z]{3,}\b/i,
      /\bdeliver(?:y)?\s+(?:available\s+)?(?:in|to)\s+[a-z]{3,}\b/i,
    ],
  },
  {
    category: 'business_collaboration',
    requiredInfo: 'business/collaboration contact details',
    patterns: [
      /\b(?:collaborat(?:e|ion|ing)|collab)\b/i,
      /\b(?:business|wholesale|bulk|distributor|distributorship|reseller|dealer|franchise)\s+(?:enquir(?:y|ies)|inquir(?:y|ies)|details?|opportunities|opportunity|contact)\b/i,
      /\b(?:interested\s+in|looking\s+for)\s+(?:collaborat|partner|franchise|distributor|wholesale|bulk)\w*\b/i,
      /\bpartnership\s*(?:details?|enquir|inquir|opportunity|\?)/i,
      /\bhow\s+can\s+we\s+work\s+together\b/i,
      /\bwho\s+should\s+i\s+contact\s+for\s+business\b/i,
      /\bbecoming\s+a\s+distributor\b/i,
    ],
  },
  {
    category: 'product_info',
    requiredInfo: 'product or collection details',
    patterns: [
      /\b(?:product|item)\s+details?\b/i,
      /\bmore\s+(?:details?|designs?|options?|models?|pictures?|pics?|photos?|items?|products?|styles?|varie?ties)\b/i,
      /\bmore\s+[a-z]{3,20}\s+(?:like\s+this|like\s+these|available)\b/i,
      /\bsimilar\s+[a-z]{3,20}\b/i,
      /\b(?:other|more)\s+(?:colours?|colors?|designs?|models?|options?|variants?|collections?|patterns?|styles?)\b/i,
      /\bother\s+[a-z]{3,20}\s+available\b/i,
      /\b(?:catalog(?:ue)?|brochure|lookbook)\b/i,
      /\b(?:share|show|send)\s+(?:me\s+)?(?:the\s+|more\s+|your\s+)?(?:collection|designs?|catalog(?:ue)?|options?|models?|pictures?|photos?)\b/i,
      /\b(?:can\s+you\s+explain\s+this|tell\s+me\s+(?:more\s+)?about\s+this|what\s+are\s+the\s+specifications?|specs\s+please)\b/i,
      /\bdo\s+you\s+have\s+(?:more|other)\s+(?:designs?|models?|colours?|colors?|options?|collections?|[a-z]{3,20})\b/i,
      /\bwhere\s+can\s+i\s+see\s+more\b/i,
      /\bmore\s+designs?\s+available\b/i,
    ],
  },
  {
    category: 'service_enquiry',
    requiredInfo: 'service details',
    patterns: [
      /\bwhat\s+(?:kind\s+of\s+)?services?\s+(?:do\s+you\s+offer|are\s+available)\b/i,
      /\bservice\s+(?:details?|info|list|packages?|coverage)\b/i,
      /\b(?:do\s+you\s+(?:provide|offer))\s+(?:home\s+service|installation|custom(?:ized)?\s+services?|service\s+in|consultation)\b/i,
      /\b(?:do\s+you\s+work\s+in\s+my\s+area|can\s+i\s+get\s+a\s+consultation|explain\s+your\s+services?)\b/i,
    ],
  },
  {
    category: 'appointment_reservation',
    requiredInfo: 'appointment or reservation instructions',
    patterns: [
      /\b(?:book|schedule|reserve)\s+(?:an?\s+|my\s+)?(?:appointment|slot|consultation|visit|table|demo|call|session)\b/i,
      /\bappointment\s+(?:available|booking|details?|slots?|time)\b/i,
      /\bhow\s+(?:can|do)\s+i\s+(?:book|reserve|schedule)\b/i,
      /\bcan\s+i\s+reserve\s+(?:a\s+slot|this)\b/i,
    ],
  },
  {
    category: 'availability',
    requiredInfo: 'current stock or availability',
    patterns: [
      /\b(?:is\s+this|are\s+these)\s+(?:still\s+)?(?:available|in\s+stock)\b/i,
      /\bavailable\s+(?:now|currently|in\s+other\s+sizes?|in\s+[a-z]{3,})\b/i,
      /\bin\s+stock\s*\??\b/i,
      /\bdo\s+you\s+have\s+(?:this|it)\s+currently\b/i,
      /\bcan\s+i\s+get\s+this\s+in\s+(?:another|other)\s+(?:colou?r|size)\b/i,
      /\bis\s+this\s+service\s+currently\s+available\b/i,
    ],
  },
  {
    category: 'general_business_info',
    requiredInfo: 'general business information',
    patterns: [
      /\btell\s+me\s+more\s+about\s+your\s+(?:business|company|brand|work|store|shop)\b/i,
      /\b(?:more\s+info(?:rmation)?\s*(?:please|pls|plz)?|what\s+is\s+your\s+website|website\s*(?:link|url|\?))\b/i,
      /\bwhere\s+can\s+i\s+(?:see|find|view)\s+(?:your\s+)?(?:other\s+products?|latest\s+updates?|more\s+of\s+your\s+work|your\s+page)\b/i,
      /\b(?:any\s+other\s+collections?|share\s+your\s+page|what\s+else\s+do\s+you\s+offer|show\s+me\s+more\s+of\s+your\s+work)\b/i,
    ],
  },
  {
    category: 'other_business_enquiry',
    requiredInfo: 'additional business enquiry details',
    patterns: [
      /\b(?:customi[sz]ation|custom\s+orders?|custom\s+design|made\s+to\s+order)\b/i,
      /\b(?:warranty|guarantee|replacement|return\s+policy|exchange\s+policy)\b/i,
      /\b(?:bulk\s+orders?|corporate\s+orders?|group\s+orders?)\b/i,
      /\b(?:store|shop|opening|business|office)\s+(?:timings?|hours)\b/i,
      /\b(?:open\s+on\s+sundays?|closing\s+time|opening\s+time)\b/i,
      /\b(?:service\s+coverage|other\s+branch(?:es)?|consultation\s+enquir(?:y|ies))\b/i,
    ],
  },
];

// Comments whose intent depends heavily on post/business context (Spec Section 5 & Section 9 Case 5)
const AMBIGUOUS_LOCATION_OR_FIND_REGEX =
  /^\s*(?:(?:hey|hi|hello|yo)[,!\s]+)?(?:where\s+can\s+i\s+find\s+(?:you|u)|is\s+this\s+available\s+in\s+[a-z\s]{2,}|available\s+in\s+[a-z\s]{2,})\s*[?!.]*\s*$/i;

const BUSINESS_CONTEXT_DISAMBIGUATION_REGEX =
  /\b(?:store|shop|showroom|outlet|branch|branches|address|location|office|studio|clinic|salon|restaurant|cafe|boutique|visit|order|ordering|ship|shipping|deliver|delivery|pan\s+india|stock|available|catalogue|catalog|collection|product|service|services|whatsapp|contact|phone|email|price|pricing|booking|appointment)\b/i;

const SELF_PROMO_OR_UNRELATED_REGEX =
  /^\s*(?:follow\s+me|follow\s+back|f4f|check\s+(?:out\s+)?my\s+profile|visit\s+my\s+page|dm\s+for\s+promo|good\s+(?:morning|night|evening|afternoon)|nice\s+post)\s*[!.,❤️🔥😍👏✨🙌🙏]*\s*$/i;

const GRATITUDE_ONLY_REGEX =
  /^\s*(?:thank\s*(?:you|u)(?:\s+(?:so\s+much|a\s+lot|very\s+much|for\s+sharing|bro|sis|dear))?|thanks(?:\s+(?:so\s+much|a\s+lot|for\s+sharing|bro|sis|dear))?|many\s+thanks|appreciate\s+it|tysm|thx|ty)\s*[!.,❤️🔥😍👏✨🙌🙏😊]*\s*$/i;

const SIMPLE_REACTION_REGEX =
  /^(?:\s*(?:wow+|oh+|ooh+|superb+|cool+|nice+|fire+|lit+|slay+|iconic+|epic+)\s*[!.,❤️🔥😍👏✨🙌🙏😊💯🥰🤩]*\s*|[\s\p{Extended_Pictographic}\uFE0F\u200D\u{1F3FB}-\u{1F3FF}!.,]+)$/iu;

const COMPLIMENT_ONLY_REGEX =
  /^\s*(?:this\s+is\s+|it(?:'s|\s+is)\s+|looks?\s+|looking\s+|so\s+|very\s+|really\s+|such\s+a\s+)?(?:nice|beautiful|awesome|amazing|great\s+work|gorgeous|lovely|excellent|wonderful|fantastic|stunning|cute|pretty|super|best|brilliant|perfect)(?:\s+(?:collection|post|pic|photo|video|reel|work|shirt|dress|outfit|product|design|look|one))?\s*[!.,❤️🔥😍👏✨🙌🙏😊💯🥰🤩]*\s*$/i;

const GENERIC_CONVERSATION_REGEX =
  /^\s*(?:really|is\s+it|why|okay|ok|sure|yes|yeah|yup|exactly|got\s+it|hmm+|interesting|haha+|that(?:'s|\s+is)\s+funny|i\s+agree|who\s+is\s+this)\s*[?!.,😂😅😊]*\s*$/i;

export interface PromotionalIntentSignals {
  primaryCategory: PromotionalIntentCategory;
  secondaryCategories: PromotionalIntentCategory[];
  detectedEntities: string[];
  requiredBusinessInfo: string[];
  isAmbiguousLocationOrAvailability: boolean;
  hasContextDisambiguation: boolean;
  isPureExcludedType: PromotionalExclusionReason;
}

function extractEntitiesFromComment(text: string): string[] {
  const entities: string[] = [];
  const patterns: Array<{ label: string; regex: RegExp }> = [
    { label: 'whatsapp', regex: /\bwhatsapp\b/i },
    { label: 'phone', regex: /\b(?:phone|mobile|number|call)\b/i },
    { label: 'email', regex: /\b(?:email|e-mail|mail)\b/i },
    { label: 'store', regex: /\b(?:store|shop|showroom|outlet|branch)\b/i },
    { label: 'location', regex: /\b(?:location|address|where)\b/i },
    { label: 'price', regex: /\b(?:price|cost|rate|discount|offer)\b/i },
    { label: 'catalogue', regex: /\b(?:catalog(?:ue)?|collection|designs?|models?)\b/i },
    { label: 'delivery', regex: /\b(?:deliver(?:y)?|ship(?:ping)?)\b/i },
    { label: 'order', regex: /\b(?:order|buy|purchase)\b/i },
    { label: 'collaboration', regex: /\b(?:collab|collaborat\w*|partner\w*|franchise|wholesale|bulk)\b/i },
    { label: 'appointment', regex: /\b(?:appointment|slot|reserve|consultation)\b/i },
    { label: 'warranty', regex: /\b(?:warranty|guarantee|replacement)\b/i },
    { label: 'customization', regex: /\b(?:custom\w*)\b/i },
    { label: 'timings', regex: /\b(?:timings?|hours)\b/i },
  ];
  for (const p of patterns) {
    if (p.regex.test(text)) {
      entities.push(p.label);
    }
  }
  const cityMatch = text.match(/\b(?:in|to|at)\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)\b/);
  if (cityMatch?.[1]) {
    entities.push(cityMatch[1].toLowerCase());
  }
  return Array.from(new Set(entities));
}

export function detectPromotionalIntentSignals(
  commentText: string,
  contextText = ''
): PromotionalIntentSignals {
  const raw = (commentText || '').trim();
  if (!raw) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation: false,
      isPureExcludedType: 'generic_conversation',
    };
  }

  // Deterministic spam exclusion MUST run before business-intent rule matching
  // so spam like "50 followers for 50 rs" never matches pricing_offers/contact_info.
  if (detectSocialSpamSignal(raw).isSpam) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation: false,
      isPureExcludedType: 'unrelated_or_spam',
    };
  }

  // Context-dependent ambiguous phrases (e.g. "Where can I find you?", "Is this available in Hyderabad?")
  const isAmbiguousPhrase = AMBIGUOUS_LOCATION_OR_FIND_REGEX.test(raw);
  const hasContextDisambiguation = Boolean(
    contextText.trim() && BUSINESS_CONTEXT_DISAMBIGUATION_REGEX.test(contextText)
  );

  // Match all explicit business enquiry categories (handles multi-intent + positive-prefix comments)
  const matchedRules: CategoryRule[] = [];
  for (const rule of CATEGORY_RULES) {
    if (rule.patterns.some((p) => p.test(raw))) {
      matchedRules.push(rule);
    }
  }

  if (matchedRules.length > 0) {
    return {
      primaryCategory: matchedRules[0].category,
      secondaryCategories: matchedRules.slice(1).map((r) => r.category),
      detectedEntities: extractEntitiesFromComment(raw),
      requiredBusinessInfo: Array.from(new Set(matchedRules.map((r) => r.requiredInfo))),
      isAmbiguousLocationOrAvailability: isAmbiguousPhrase && !hasContextDisambiguation,
      hasContextDisambiguation,
      isPureExcludedType: null,
    };
  }

  // Handle context-dependent phrases with no explicit rule match
  if (isAmbiguousPhrase) {
    const inferredCategory: PromotionalIntentCategory =
      /\bavailable\b/i.test(raw) ? 'availability' : 'location_store';
    return {
      primaryCategory: hasContextDisambiguation ? inferredCategory : 'none',
      secondaryCategories: [],
      detectedEntities: extractEntitiesFromComment(raw),
      requiredBusinessInfo: hasContextDisambiguation
        ? [inferredCategory === 'availability' ? 'current stock or availability' : 'store location or address']
        : [],
      isAmbiguousLocationOrAvailability: true,
      hasContextDisambiguation,
      isPureExcludedType: hasContextDisambiguation ? null : 'ambiguous_intent',
    };
  }

  // Pure exclusions (Spec Section 4)
  if (SELF_PROMO_OR_UNRELATED_REGEX.test(raw)) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation,
      isPureExcludedType: 'unrelated_or_spam',
    };
  }
  if (GRATITUDE_ONLY_REGEX.test(raw)) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation,
      isPureExcludedType: 'gratitude',
    };
  }
  if (COMPLIMENT_ONLY_REGEX.test(raw)) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation,
      isPureExcludedType: 'appreciation_or_compliment',
    };
  }
  if (SIMPLE_REACTION_REGEX.test(raw)) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation,
      isPureExcludedType: 'simple_reaction',
    };
  }
  if (GENERIC_CONVERSATION_REGEX.test(raw)) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation,
      isPureExcludedType: 'generic_conversation',
    };
  }
  if (isPersonalCreatorQuestion(raw)) {
    return {
      primaryCategory: 'none',
      secondaryCategories: [],
      detectedEntities: [],
      requiredBusinessInfo: [],
      isAmbiguousLocationOrAvailability: false,
      hasContextDisambiguation,
      isPureExcludedType: 'personal_non_business_question',
    };
  }

  return {
    primaryCategory: 'none',
    secondaryCategories: [],
    detectedEntities: [],
    requiredBusinessInfo: [],
    isAmbiguousLocationOrAvailability: false,
    hasContextDisambiguation,
    isPureExcludedType: null,
  };
}

// ─── Repeated-User Promotional Link Deduplication (Spec Section 9 Case 7) ───

export function hasRecentPromotionalLinkForUser(
  threadContext: Array<{ role: 'user' | 'assistant'; text: string }> | undefined,
  promotionalSubdomainUrl?: string | null
): boolean {
  if (!threadContext || threadContext.length === 0) return false;
  const cleanUrl = (promotionalSubdomainUrl || '').trim().replace(/\/+$/, '').toLowerCase();
  for (const turn of threadContext) {
    if (turn.role !== 'assistant' || !turn.text) continue;
    const lower = turn.text.toLowerCase();
    if (cleanUrl && lower.includes(cleanUrl)) {
      return true;
    }
    if (/https?:\/\/[a-z0-9-]+\.unool\.co(?=$|[/?#\s.,;!)])/i.test(turn.text)) {
      return true;
    }
  }
  return false;
}

// ─── Eligibility Decision Engine ────────────────────────────────────────────

export interface EvaluatePromotionalLinkInput {
  commentText: string;
  contextText?: string;
  promotionalSubdomainUrl?: string | null;
  decision: {
    classification: LegacyCommentClassification;
    intent: CommentIntent;
    sentiment: CommentSentiment;
    action: CommentDecisionAction;
    shouldAutoReply: boolean;
    confidence: number;
  };
  llmPromoCategory?: PromotionalIntentCategory | null;
  llmLinkEligible?: boolean | null;
  llmDetectedEntities?: string[];
  llmRequiredBusinessInfo?: string[];
  llmExclusionReason?: string | null;
  isDmLinkDeliveryFlow?: boolean;
  threadContext?: Array<{ role: 'user' | 'assistant'; text: string }>;
}

const NEGATIVE_INTENTS = new Set<CommentIntent>([
  'COMPLAINT',
  'NEGATIVE_FEEDBACK',
  'FRUSTRATION',
  'PROVOCATION',
  'ABUSE_OR_HARASSMENT',
  'SENSITIVE_ISSUE',
]);

function mapDecisionIntentToExclusion(intent: CommentIntent): PromotionalExclusionReason {
  switch (intent) {
    case 'COMPLIMENT':
    case 'APPRECIATION':
      return 'appreciation_or_compliment';
    case 'GREETING':
    case 'HUMOR':
    case 'SARCASM':
    case 'GENERAL_OBSERVATION':
    case 'GENERAL_CONVERSATION':
      return 'generic_conversation';
    case 'SPAM':
      return 'unrelated_or_spam';
    case 'AMBIGUOUS':
      return 'ambiguous_intent';
    case 'COMPLAINT':
    case 'NEGATIVE_FEEDBACK':
    case 'FRUSTRATION':
    case 'PROVOCATION':
    case 'ABUSE_OR_HARASSMENT':
    case 'SENSITIVE_ISSUE':
      return 'complaint_or_negative';
    default:
      return null;
  }
}

export function evaluatePromotionalLinkEligibility(
  input: EvaluatePromotionalLinkInput
): PromotionalLinkClassification {
  const { commentText, contextText = '', decision } = input;
  const signals = detectPromotionalIntentSignals(commentText, contextText);
  const validSubdomainUrl =
    input.promotionalSubdomainUrl && isValidUnoolSubdomainUrl(input.promotionalSubdomainUrl)
      ? input.promotionalSubdomainUrl.trim().replace(/\/+$/, '')
      : null;

  const mergedEntities = Array.from(
    new Set([...(signals.detectedEntities || []), ...(input.llmDetectedEntities || [])])
  );
  const mergedRequiredInfo = Array.from(
    new Set([...(signals.requiredBusinessInfo || []), ...(input.llmRequiredBusinessInfo || [])])
  );

  const normalizedLlmCategory: PromotionalIntentCategory =
    input.llmPromoCategory && PROMOTIONAL_INTENT_CATEGORIES.includes(input.llmPromoCategory)
      ? input.llmPromoCategory
      : 'none';

  const resolvedCategory: PromotionalIntentCategory =
    signals.primaryCategory !== 'none'
      ? signals.primaryCategory
      : normalizedLlmCategory !== 'none'
        ? normalizedLlmCategory
        : 'none';

  const base = (
    overrides: Partial<PromotionalLinkClassification>
  ): PromotionalLinkClassification => ({
    intent_category: 'none',
    secondary_categories: signals.secondaryCategories,
    link_sharing_eligible: false,
    detected_entities: mergedEntities,
    required_business_information: mergedRequiredInfo,
    reply_strategy: 'answer_without_link',
    confidence: Number(Math.max(0, Math.min(1, decision.confidence)).toFixed(2)),
    exclusion_reason: null,
    ...overrides,
  });

  // 1. Complaints / negative feedback / abuse / sensitive issues -> NEVER promo link
  if (
    hasGenuineComplaintOrNegativeCue(commentText) ||
    isSensitiveOrDisputeMessage(commentText) ||
    decision.sentiment === 'NEGATIVE' ||
    decision.classification === 'negative' ||
    decision.classification === 'harmful' ||
    NEGATIVE_INTENTS.has(decision.intent)
  ) {
    return base({
      intent_category: 'none',
      secondary_categories: [],
      reply_strategy: 'support_review',
      exclusion_reason: 'complaint_or_negative',
    });
  }

  // 2. Spam / self-promo ("Follow me", "Check my profile")
  if (
    decision.classification === 'spam' ||
    decision.intent === 'SPAM' ||
    signals.isPureExcludedType === 'unrelated_or_spam'
  ) {
    return base({
      intent_category: 'none',
      secondary_categories: [],
      reply_strategy: 'skip',
      exclusion_reason: 'unrelated_or_spam',
    });
  }

  // 3. Tool attribution ("Which AI automation tool?") keeps exact unool.co attribution flow
  if (isToolAttributionQuestion(commentText)) {
    return base({
      intent_category: 'none',
      secondary_categories: [],
      reply_strategy: 'answer_without_link',
      exclusion_reason: 'tool_attribution_comment',
    });
  }

  // 3b. Collaboration & promotion pitches — never auto-reply or send promo link; hold in Triage
  if (isCollabOrPromotionInquiry(commentText)) {
    return base({
      intent_category: 'business_collaboration',
      reply_strategy: 'support_review',
      exclusion_reason: 'policy_skip_or_flag',
    });
  }

  // 4. Policy skip or flag (preserve detected business category for analytics)
  if (decision.action !== 'AUTO_REPLY' || !decision.shouldAutoReply) {
    return base({
      intent_category: resolvedCategory,
      reply_strategy: decision.action === 'FLAG' ? 'support_review' : 'skip',
      exclusion_reason:
        decision.intent === 'AMBIGUOUS' ? 'ambiguous_intent' : 'policy_skip_or_flag',
    });
  }

  // 5. Instagram DM link-delivery flow already delivers link via DM
  if (input.isDmLinkDeliveryFlow) {
    return base({
      intent_category: resolvedCategory,
      reply_strategy: 'answer_without_link',
      exclusion_reason: 'dm_link_delivery_flow',
    });
  }

  // 6. Repeated commenter dedup (avoid spamming same promotional link on same post)
  if (hasRecentPromotionalLinkForUser(input.threadContext, validSubdomainUrl)) {
    return base({
      intent_category: resolvedCategory,
      reply_strategy: 'answer_without_link',
      exclusion_reason: 'duplicate_recent_promotional_reply',
    });
  }

  // 7. Personal non-business question (without explicit business/store enquiry)
  if (isPersonalCreatorQuestion(commentText) && signals.primaryCategory === 'none') {
    return base({
      intent_category: 'none',
      secondary_categories: [],
      reply_strategy: 'answer_without_link',
      exclusion_reason: 'personal_non_business_question',
    });
  }

  // 8. Ambiguous intent (e.g. "Where can I find you?" without clarifying context)
  if (
    decision.intent === 'AMBIGUOUS' ||
    (signals.isAmbiguousLocationOrAvailability && !signals.hasContextDisambiguation)
  ) {
    return base({
      intent_category: 'none',
      secondary_categories: [],
      reply_strategy: 'answer_without_link',
      exclusion_reason: 'ambiguous_intent',
    });
  }

  // Respect explicit LLM rejection for ambiguous intent when no deterministic business rule matched
  if (
    input.llmLinkEligible === false &&
    signals.primaryCategory === 'none'
  ) {
    const llmReason = (input.llmExclusionReason || '').toLowerCase();
    const mappedReason: PromotionalExclusionReason = llmReason.includes('ambigu')
      ? 'ambiguous_intent'
      : llmReason.includes('personal')
        ? 'personal_non_business_question'
        : llmReason.includes('gratitude') || llmReason.includes('thank')
          ? 'gratitude'
          : llmReason.includes('complaint') || llmReason.includes('negative')
            ? 'complaint_or_negative'
            : llmReason.includes('compliment') || llmReason.includes('appreciation')
              ? 'appreciation_or_compliment'
              : signals.isPureExcludedType || mapDecisionIntentToExclusion(decision.intent) || 'generic_conversation';
    return base({
      intent_category: 'none',
      secondary_categories: [],
      reply_strategy: 'answer_without_link',
      exclusion_reason: mappedReason,
    });
  }

  // 9. AI-intent fallback for naturally phrased business enquiries not matching a static regex
  // (never overrides pure exclusions, ambiguity, personal questions, or explicit LLM rejection)
  let finalCategory: PromotionalIntentCategory = resolvedCategory;
  if (
    finalCategory === 'none' &&
    !signals.isPureExcludedType &&
    input.llmLinkEligible !== false
  ) {
    if (decision.intent === 'PRICE_INQUIRY') {
      finalCategory = 'pricing_offers';
    } else if (decision.intent === 'PURCHASE_INTENT' || decision.classification === 'purchase_intent') {
      finalCategory = 'purchase_ordering';
    } else if (decision.intent === 'PRODUCT_INQUIRY') {
      finalCategory = 'product_info';
    } else if (decision.intent === 'INFORMATION_SEEKING') {
      const lowerText = commentText.toLowerCase();
      if (/\b(?:location|store|shop|visit|branch|address|directions?|map|outlet|showroom)\b/.test(lowerText)) {
        finalCategory = 'location_store';
      } else if (/\b(?:contact|whatsapp|phone|email|call|reach|number)\b/.test(lowerText)) {
        finalCategory = 'contact_info';
      } else if (/\b(?:deliver|delivery|ship|shipping|courier)\b/.test(lowerText)) {
        finalCategory = 'delivery_shipping';
      } else if (/\b(?:service|install|consult)\b/.test(lowerText)) {
        finalCategory = 'service_enquiry';
      } else if (/\b(?:book|reserve|appointment|slot|schedule)\b/.test(lowerText)) {
        finalCategory = 'appointment_reservation';
      } else if (/\b(?:stock|available|availability|size|colou?r)\b/.test(lowerText)) {
        finalCategory = 'availability';
      } else if (/\b(?:price|cost|discount|offer|rate)\b/.test(lowerText)) {
        finalCategory = 'pricing_offers';
      } else {
        finalCategory = 'general_business_info';
      }
    }
  }

  // No qualifying business category detected
  if (finalCategory === 'none') {
    const exclusion =
      signals.isPureExcludedType ||
      mapDecisionIntentToExclusion(decision.intent) ||
      'generic_conversation';
    return base({
      intent_category: 'none',
      secondary_categories: [],
      reply_strategy: 'answer_without_link',
      exclusion_reason: exclusion,
    });
  }

  // 10. Qualifying business enquiry — verify valid dynamic subdomain URL exists
  if (!validSubdomainUrl) {
    return base({
      intent_category: finalCategory,
      reply_strategy: 'answer_without_link',
      exclusion_reason: 'missing_subdomain',
    });
  }

  return base({
    intent_category: finalCategory,
    link_sharing_eligible: true,
    reply_strategy: 'answer_and_share_link',
    exclusion_reason: null,
  });
}

// ─── Reply Composition & Enforcement (Spec Sections 7, 8, 9) ────────────────

const ANY_UNOOL_SUBDOMAIN_URL_REGEX =
  /https?:\/\/([a-z0-9-]+)\.unool\.co(?:\/[^\s)"'<>]*)?/gi;

const DANGLING_ARROW_URL_REGEX =
  /(?:\s*[-—–]?\s*(?:Explore more|More here|Find more|Discover it here|Take a look|See more|Learn more|Check it out|Click here)[^.!?\n→]{0,40})?→\s*$/i;

function stripPromotionalSubdomainLinks(
  text: string,
  preserveUrl?: string | null
): string {
  const cleanPreserve = (preserveUrl || '').trim().replace(/\/+$/, '').toLowerCase();
  const stripped = text.replace(ANY_UNOOL_SUBDOMAIN_URL_REGEX, (match, label: string) => {
    const lowerLabel = label.toLowerCase();
    if (lowerLabel === 'www' || lowerLabel === 'app' || lowerLabel === 'api') {
      return match;
    }
    const cleanMatch = match.replace(/[.,;!?]+$/, '').replace(/\/+$/, '').toLowerCase();
    if (cleanPreserve && cleanMatch === cleanPreserve) {
      return match;
    }
    return '';
  });
  return stripped
    .replace(DANGLING_ARROW_URL_REGEX, '')
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface ApplyPromotionalLinkInput {
  replyText: string;
  classification: PromotionalLinkClassification;
  promotionalSubdomainUrl?: string | null;
  configuredLinkUrl?: string | null;
  brandName?: string | null;
  platform?: 'instagram' | 'threads' | 'facebook' | 'linkedin';
  seed?: string;
  recentReplies?: string[];
}

export function applyPromotionalLinkToReply(
  input: ApplyPromotionalLinkInput
): PromotionalLinkResult {
  return composeEligiblePromotionalReply(input).result;
}

export function composeEligiblePromotionalReply(
  input: ApplyPromotionalLinkInput
): { replyText: string; result: PromotionalLinkResult } {
  const raw = (input.replyText || '').trim();
  const validSubdomainUrl =
    input.promotionalSubdomainUrl && isValidUnoolSubdomainUrl(input.promotionalSubdomainUrl)
      ? input.promotionalSubdomainUrl.trim().replace(/\/+$/, '')
      : null;

  // Ineligible or empty/SKIP: remove stray promotional subdomain URLs (and ANY URL on IG/FB DM link-delivery flow).
  // Threads has no DM API, so preserve its explicitly configured linkUrl when replying publicly.
  if (!input.classification.link_sharing_eligible || !validSubdomainUrl || !raw || raw === 'SKIP') {
    const preserveUrl = input.platform === 'threads' ? input.configuredLinkUrl : null;
    let cleaned = raw && raw !== 'SKIP' ? stripPromotionalSubdomainLinks(raw, preserveUrl) : raw;
    if (cleaned && cleaned !== 'SKIP' && input.classification.exclusion_reason === 'dm_link_delivery_flow') {
      cleaned = cleaned
        .replace(/https?:\/\/[^\s)"'<>]+|www\.[^\s)"'<>]+/gi, '')
        .replace(DANGLING_ARROW_URL_REGEX, '')
        .replace(/[:\-—–]+\s*$/g, '')
        .replace(/\s+([.,!?])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
    return {
      replyText: cleaned,
      result: {
        ...input.classification,
        shared: false,
        url: null,
        templateUsed: null,
      },
    };
  }

  // 1. Strip any mismatched/injected *.unool.co URLs (never trust wrong/comment-injected subdomains)
  let occurrences = 0;
  const targetLower = validSubdomainUrl.toLowerCase();
  let normalized = raw.replace(ANY_UNOOL_SUBDOMAIN_URL_REGEX, (match, label: string) => {
    const lowerLabel = label.toLowerCase();
    if (lowerLabel === 'www' || lowerLabel === 'app' || lowerLabel === 'api') {
      return match;
    }
    const cleanMatch = match.replace(/[.,;!?]+$/, '').replace(/\/+$/, '').toLowerCase();
    if (cleanMatch === targetLower) {
      occurrences += 1;
      // Keep only the first occurrence (Spec Section 9 Case 1: max one link per reply)
      return occurrences === 1 ? validSubdomainUrl : '';
    }
    return '';
  });

  normalized = normalized.replace(/\s+([.,!?])/g, '$1').replace(/\s{2,}/g, ' ').trim();

  // If LLM already placed the valid subdomain URL once (now deduplicated), keep it as-is
  if (occurrences >= 1) {
    return {
      replyText: normalized,
      result: {
        ...input.classification,
        shared: true,
        url: validSubdomainUrl,
        templateUsed: null,
      },
    };
  }

  if (!normalized || normalized === 'SKIP') {
    return {
      replyText: normalized,
      result: {
        ...input.classification,
        link_sharing_eligible: false,
        reply_strategy: 'answer_without_link',
        exclusion_reason: 'policy_skip_or_flag',
        shared: false,
        url: null,
        templateUsed: null,
      },
    };
  }

  // 2. Append Part 2 (varied natural intro) + Part 3 (canonical subdomain URL)
  const category =
    input.classification.intent_category === 'none'
      ? 'other_business_enquiry'
      : input.classification.intent_category;
  const intro = selectPromotionalIntroTemplate({
    category,
    brandName: input.brandName,
    seed: input.seed,
    recentReplies: input.recentReplies,
  });

  const separator = /[.!?]$/.test(normalized) ? ' ' : '. ';
  const maxChars = input.platform === 'threads' ? 490 : 310;
  let candidate = `${normalized}${separator}${intro} ${validSubdomainUrl}`;
  let templateUsed: string | null = intro;

  if (candidate.length > maxChars) {
    const shortIntro = SHORT_INTENT_INTROS[category] || 'More here →';
    candidate = `${normalized}${separator}${shortIntro} ${validSubdomainUrl}`;
    templateUsed = shortIntro;
  }

  // Final safety cap for Threads 500-char hard limit / mobile readability
  if (candidate.length > maxChars) {
    candidate = `${normalized} ${validSubdomainUrl}`;
    templateUsed = null;
  }

  if (candidate.length > maxChars) {
    // Reply itself leaves no room for the link without truncating the answer — keep answer intact
    return {
      replyText: normalized,
      result: {
        ...input.classification,
        shared: false,
        url: null,
        templateUsed: null,
      },
    };
  }

  return {
    replyText: candidate,
    result: {
      ...input.classification,
      shared: true,
      url: validSubdomainUrl,
      templateUsed,
    },
  };
}

// ─── Analytics & Telemetry Helper (Spec Section 10) ─────────────────────────

export function trackPromotionalCommentEvent(input: {
  event: 'comment_promotional_classified' | 'comment_promotional_reply_sent';
  workspaceId: string;
  platform: 'instagram' | 'threads' | 'facebook' | 'linkedin';
  mediaId?: string | null;
  commentId?: string | null;
  promotionalLink?: PromotionalLinkResult | null;
}): void {
  if (!input.promotionalLink) return;
  const payload = {
    workspaceId: input.workspaceId,
    platform: input.platform,
    mediaId: input.mediaId || undefined,
    commentId: input.commentId || undefined,
    intent_category: input.promotionalLink.intent_category,
    link_sharing_eligible: input.promotionalLink.link_sharing_eligible,
    link_shared: input.promotionalLink.shared,
    exclusion_reason: input.promotionalLink.exclusion_reason || undefined,
  };

  logger.info(`Promotional comment telemetry: ${input.event}`, payload);
  void trackServerFunnelEvent(input.workspaceId, input.event, payload);
}
