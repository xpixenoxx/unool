import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGenerateObject, mockTrackServerFunnelEvent } = vi.hoisted(() => ({
  mockGenerateObject: vi.fn(),
  mockTrackServerFunnelEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/ai/providers/GroqProvider', async () => {
  const actual = await vi.importActual<typeof import('@/lib/ai/providers/GroqProvider')>(
    '@/lib/ai/providers/GroqProvider'
  );
  return {
    ...actual,
    GroqProvider: class MockGroqProvider {
      generateObject = mockGenerateObject;
    },
  };
});

vi.mock('@/lib/analytics/posthog', () => ({
  trackServerFunnelEvent: mockTrackServerFunnelEvent,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import {
  DEFAULT_AUTOMATION_CONFIG,
  InstagramCommentAutomation,
  type AutomationConfig,
} from '@/lib/services/InstagramCommentAutomation';
import {
  composeEligiblePromotionalReply,
  detectPromotionalIntentSignals,
  evaluatePromotionalLinkEligibility,
  hasRecentPromotionalLinkForUser,
  selectPromotionalIntroTemplate,
  trackPromotionalCommentEvent,
} from '../promotionalLinkEngine';
import { LexicalEntropyGuard } from '../lexical';

const PROMO_URL = 'https://auracraft.unool.co';

const baseConfig: AutomationConfig = {
  ...DEFAULT_AUTOMATION_CONFIG,
  enabled: true,
  autoReplyPositive: true,
  autoReplyQuestions: true,
  autoReplyLinkRequests: true,
  autoReplyPurchaseIntent: true,
  flagNegative: true,
  flagSpam: true,
  promotionalSubdomainUrl: PROMO_URL,
  brandName: 'AuraCraft',
  dmKnowledgeBase:
    'WhatsApp: +91 98765 43210\nEmail: hello@auracraft.example\nStore address: 42 Jubilee Hills Road, Hyderabad\nOrdering: Order via WhatsApp at +91 98765 43210\nDelivery: Pan India home delivery in 3-5 business days.',
};

function mockLlmResponse(overrides: Record<string, unknown>) {
  mockGenerateObject.mockResolvedValueOnce({
    ok: true,
    value: {
      language: 'English',
      script: 'Latin',
      classification: 'question',
      intent: 'INFORMATION_SEEKING',
      sentiment: 'NEUTRAL',
      is_sarcastic: false,
      sarcasm_confidence: 0,
      confidence: 0.96,
      info_found_in_context: true,
      suggestedReply: 'Happy to help!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Test response',
      ...overrides,
    },
  });
}

function makeComment(text: string, id = 'cmt_1', username = 'priya') {
  return {
    commentId: id,
    mediaId: 'media_101',
    text,
    username,
    timestamp: '2026-12-28T10:00:00Z',
  };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.toLowerCase().split(needle.toLowerCase()).length - 1;
}

describe('Intent-Based Promotional Link Sharing (Spec Sections 3–11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ── All 18 Mandatory Scenarios from Spec Section 11 ───────────────────────

  describe('Spec Section 11 — all 18 test scenarios', () => {
    it('1. "WhatsApp number please" -> Reply + link', async () => {
      mockLlmResponse({
        intent: 'INFORMATION_SEEKING',
        promotional_intent_category: 'contact_info',
        link_sharing_eligible: true,
        suggestedReply: 'Sure! You can reach us on WhatsApp at +91 98765 43210.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('WhatsApp number please', 's1'),
        'New handcrafted collection launch!',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('+91 98765 43210');
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(countOccurrences(res.suggestedReply, PROMO_URL)).toBe(1);
      expect(res.promotionalLink?.intent_category).toBe('contact_info');
      expect(res.promotionalLink?.shared).toBe(true);
      // Part 1 (answer) must appear before Part 3 (link)
      expect(res.suggestedReply.indexOf('+91 98765 43210')).toBeLessThan(
        res.suggestedReply.indexOf(PROMO_URL)
      );
    });

    it('2. "Contact details?" -> Reply + link', async () => {
      mockLlmResponse({
        promotional_intent_category: 'contact_info',
        link_sharing_eligible: true,
        suggestedReply: 'You can reach us at +91 98765 43210 or hello@auracraft.example.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Contact details?', 's2'),
        'Handcrafted linen shirts',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.intent_category).toBe('contact_info');
    });

    it('3. "Product details please" -> Reply + link', async () => {
      mockLlmResponse({
        intent: 'PRODUCT_INQUIRY',
        info_found_in_context: false,
        promotional_intent_category: 'product_info',
        link_sharing_eligible: true,
        suggestedReply: "Of course! We've got full product highlights ready for you to browse.",
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Product details please', 's3'),
        'Summer drop is live',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.intent_category).toBe('product_info');
    });

    it('4. "More designs available?" -> Reply + link', async () => {
      mockLlmResponse({
        intent: 'PRODUCT_INQUIRY',
        info_found_in_context: false,
        promotional_intent_category: 'product_info',
        link_sharing_eligible: true,
        suggestedReply: 'Yes, we keep adding fresh styles across our collection!',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('More designs available?', 's4'),
        'Handmade earrings',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.shared).toBe(true);
    });

    it('5. "Where is your store?" -> Address + link', async () => {
      mockLlmResponse({
        promotional_intent_category: 'location_store',
        link_sharing_eligible: true,
        suggestedReply: "We're located at 42 Jubilee Hills Road, Hyderabad.",
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Where is your store?', 's5'),
        'Visit our boutique',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('42 Jubilee Hills Road, Hyderabad');
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.intent_category).toBe('location_store');
    });

    it('6. "How to order?" -> Reply + link', async () => {
      mockLlmResponse({
        classification: 'purchase_intent',
        intent: 'PURCHASE_INTENT',
        leadScore: 3,
        promotional_intent_category: 'purchase_ordering',
        link_sharing_eligible: true,
        suggestedReply: 'Order directly via WhatsApp at +91 98765 43210.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('How to order?', 's6'),
        'Limited edition watch',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('+91 98765 43210');
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.intent_category).toBe('purchase_ordering');
    });

    it('7. "Any discounts available?" -> Reply (no invented discount) + link', async () => {
      mockLlmResponse({
        classification: 'purchase_intent',
        intent: 'PRICE_INQUIRY',
        info_found_in_context: false,
        promotional_intent_category: 'pricing_offers',
        link_sharing_eligible: true,
        suggestedReply: "We don't have a discount code listed right now, let us double-check for you.",
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Any discounts available?', 's7'),
        'Festive collection',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.suggestedReply).not.toMatch(/SAVE\d+|OFF\d+|50%|30%/i);
      expect(res.promotionalLink?.intent_category).toBe('pricing_offers');
    });

    it('8. "Do you provide home delivery?" -> Reply + link', async () => {
      mockLlmResponse({
        promotional_intent_category: 'delivery_shipping',
        link_sharing_eligible: true,
        suggestedReply: 'Yes! We offer Pan India home delivery in 3-5 business days.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Do you provide home delivery?', 's8'),
        'Ceramics collection',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('Pan India home delivery');
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.intent_category).toBe('delivery_shipping');
    });

    it('9. "Interested in collaboration" -> held in Triage (Collabs & Promotions) with no AI auto-reply', async () => {
      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Interested in collaboration', 's9'),
        'Brand lookbook',
        baseConfig,
        []
      );

      expect(mockGenerateObject).not.toHaveBeenCalled();
      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldFlagForReview).toBe(true);
      expect(res.requiresHumanReview).toBe(true);
      expect(res.action).toBe('FLAG');
      expect(res.suggestedReply).toBe('');
      expect(res.reasoning).toContain('[Collab & Promotion]');
      expect(res.promotionalLink?.intent_category).toBe('business_collaboration');
      expect(res.promotionalLink?.shared).toBe(false);
    });

    it('10. "Nice!" -> No promotional link (even if LLM tries to insert one)', async () => {
      mockLlmResponse({
        classification: 'positive',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        promotional_intent_category: 'none',
        link_sharing_eligible: false,
        suggestedReply: `Glad you like the vibe! Explore more → ${PROMO_URL}`,
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Nice!', 's10'),
        'Product showcase',
        baseConfig,
        []
      );

      expect(res.suggestedReply).not.toContain('auracraft.unool.co');
      expect(res.promotionalLink?.link_sharing_eligible).toBe(false);
      expect(res.promotionalLink?.shared).toBe(false);
      expect(res.promotionalLink?.exclusion_reason).toBe('appreciation_or_compliment');
    });

    it('11. "Beautiful ❤️" -> No promotional link', async () => {
      mockLlmResponse({
        classification: 'positive',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        suggestedReply: 'Means a lot — glad this piece caught your eye! ❤️',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Beautiful ❤️', 's11'),
        'Bridal set',
        baseConfig,
        []
      );

      expect(res.suggestedReply).not.toContain('unool.co');
      expect(res.promotionalLink?.shared).toBe(false);
    });

    it('12. "Thank you so much" -> No promotional link', async () => {
      mockLlmResponse({
        classification: 'positive',
        intent: 'APPRECIATION',
        sentiment: 'POSITIVE',
        suggestedReply: 'So glad it helped — really happy to share it!',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Thank you so much', 's12'),
        'Styling guide',
        baseConfig,
        []
      );

      expect(res.suggestedReply).not.toContain('unool.co');
      expect(res.promotionalLink?.shared).toBe(false);
      expect(res.promotionalLink?.exclusion_reason).toBe('gratitude');
    });

    it('13. "Wow 🔥" -> No promotional link', async () => {
      mockLlmResponse({
        classification: 'positive',
        intent: 'APPRECIATION',
        sentiment: 'POSITIVE',
        suggestedReply: 'Appreciate the fire energy right back at you! 🔥',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Wow 🔥', 's13'),
        'New drop teaser',
        baseConfig,
        []
      );

      expect(res.suggestedReply).not.toContain('unool.co');
      expect(res.promotionalLink?.shared).toBe(false);
    });

    it('14. "Follow me" -> No promotional link', async () => {
      mockLlmResponse({
        classification: 'spam',
        intent: 'SPAM',
        sentiment: 'NEUTRAL',
        shouldAutoReply: false,
        shouldFlagForReview: true,
        suggestedReply: 'SKIP',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Follow me', 's14'),
        'Daily post',
        baseConfig,
        []
      );

      expect(res.suggestedReply).not.toContain('unool.co');
      expect(res.promotionalLink?.link_sharing_eligible).toBe(false);
      expect(res.promotionalLink?.exclusion_reason).toBe('unrelated_or_spam');
    });

    it('15. "Very bad experience" -> No promotional link; routed to support/Triage workflow', async () => {
      mockLlmResponse({
        classification: 'negative',
        intent: 'COMPLAINT',
        sentiment: 'NEGATIVE',
        shouldAutoReply: false,
        shouldFlagForReview: true,
        suggestedReply: `Sorry about that. Check ${PROMO_URL}`,
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Very bad experience', 's15'),
        'Store post',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldFlagForReview).toBe(true);
      expect(res.action).toBe('FLAG');
      expect(res.suggestedReply).not.toContain('unool.co');
      expect(res.promotionalLink?.reply_strategy).toBe('support_review');
      expect(res.promotionalLink?.exclusion_reason).toBe('complaint_or_negative');
    });

    it('16. "Thanks! What\'s your price?" -> Reply + link', async () => {
      mockLlmResponse({
        classification: 'purchase_intent',
        intent: 'PRICE_INQUIRY',
        info_found_in_context: false,
        promotional_intent_category: 'pricing_offers',
        link_sharing_eligible: true,
        suggestedReply: 'Glad you like it! Let us confirm the exact pricing for you shortly.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment("Thanks! What's your price?", 's16'),
        'Handcrafted shirt',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.intent_category).toBe('pricing_offers');
    });

    it('17. "Can you share your number and location?" -> Answer both + ONE link', async () => {
      mockLlmResponse({
        promotional_intent_category: 'contact_info',
        link_sharing_eligible: true,
        suggestedReply: `Call or WhatsApp us at +91 98765 43210, or visit 42 Jubilee Hills Road, Hyderabad. ${PROMO_URL} and ${PROMO_URL}`,
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Can you share your number and location?', 's17'),
        'Store launch',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('+91 98765 43210');
      expect(res.suggestedReply).toContain('42 Jubilee Hills Road, Hyderabad');
      expect(countOccurrences(res.suggestedReply, PROMO_URL)).toBe(1);
      expect(res.promotionalLink?.secondary_categories).toContain('location_store');
    });

    it('18. "Where can I find you?" -> contextual link with business context, NO link if unclear', async () => {
      const engine = new InstagramCommentAutomation('gsk_test');

      // Case 18a: unclear context -> NO link
      mockLlmResponse({
        classification: 'question',
        intent: 'INFORMATION_SEEKING',
        promotional_intent_category: 'none',
        link_sharing_eligible: false,
        promotional_exclusion_reason: 'ambiguous_intent',
        suggestedReply: 'Happy to clarify — are you looking for our store location or online page?',
      });

      const unclearRes = await engine.classifyAndGenerateReply(
        makeComment('Where can I find you?', 's18a'),
        'Weekend mood',
        { ...baseConfig, dmKnowledgeBase: undefined },
        []
      );

      expect(unclearRes.suggestedReply).not.toContain('unool.co');
      expect(unclearRes.promotionalLink?.shared).toBe(false);
      expect(unclearRes.promotionalLink?.exclusion_reason).toBe('ambiguous_intent');

      // Case 18b: clear business/store context -> reply + link
      mockLlmResponse({
        classification: 'question',
        intent: 'INFORMATION_SEEKING',
        promotional_intent_category: 'location_store',
        link_sharing_eligible: true,
        suggestedReply: 'Our store is at 42 Jubilee Hills Road, Hyderabad!',
      });

      const clearRes = await engine.classifyAndGenerateReply(
        makeComment('Where can I find you?', 's18b'),
        'Come visit our boutique store in Hyderabad!',
        baseConfig,
        []
      );

      expect(clearRes.suggestedReply).toContain(PROMO_URL);
      expect(clearRes.promotionalLink?.shared).toBe(true);
    });
  });

  // ── Edge Cases (Spec Section 9) ───────────────────────────────────────────

  describe('Spec Section 9 — edge cases', () => {
    it('Case 2 & 3: distinguishes positive+enquiry vs positive-only', () => {
      const posPlus = detectPromotionalIntentSignals('Beautiful collection! Where can I see more?');
      expect(posPlus.primaryCategory).toBe('product_info');

      const posOnly = detectPromotionalIntentSignals('Beautiful collection!');
      expect(posOnly.primaryCategory).toBe('none');
      expect(posOnly.isPureExcludedType).toBe('appreciation_or_compliment');
    });

    it('Case 4: missing contact info does not fabricate phone numbers', async () => {
      mockLlmResponse({
        info_found_in_context: false,
        promotional_intent_category: 'contact_info',
        link_sharing_eligible: true,
        suggestedReply: "We don't have a WhatsApp number listed on this post yet — reach out here and we'll follow up!",
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('WhatsApp number please', 'edge4'),
        'Quick update',
        { ...baseConfig, dmKnowledgeBase: undefined },
        []
      );

      expect(res.suggestedReply).not.toMatch(/\b\d{10}\b/);
      expect(res.suggestedReply).toContain(PROMO_URL);
    });

    it('Case 6: complaint combined with support enquiry skips promotional link and flags for Triage', async () => {
      mockLlmResponse({
        classification: 'question',
        intent: 'INFORMATION_SEEKING',
        sentiment: 'NEUTRAL',
        shouldAutoReply: true,
        shouldFlagForReview: false,
        promotional_intent_category: 'contact_info',
        link_sharing_eligible: true,
        suggestedReply: 'You can reach support at +91 98765 43210.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Your delivery was very late. How can I contact support?', 'edge6'),
        'Order update',
        baseConfig,
        []
      );

      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldFlagForReview).toBe(true);
      expect(res.action).toBe('FLAG');
      expect(res.suggestedReply).not.toContain('unool.co');
      expect(res.promotionalLink?.exclusion_reason).toBe('complaint_or_negative');
    });

    it('Case 7: repeated commenter with prior promotional link in threadContext does not receive duplicate link', async () => {
      const priorThread = [
        { role: 'user' as const, text: 'Product details please' },
        { role: 'assistant' as const, text: `Sure! Discover more options here → ${PROMO_URL}` },
      ];
      expect(hasRecentPromotionalLinkForUser(priorThread, PROMO_URL)).toBe(true);

      mockLlmResponse({
        promotional_intent_category: 'contact_info',
        link_sharing_eligible: true,
        suggestedReply: 'Our WhatsApp is +91 98765 43210.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('WhatsApp number please', 'edge7'),
        'Product post',
        baseConfig,
        [],
        priorThread
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('+91 98765 43210');
      expect(res.suggestedReply).not.toContain(PROMO_URL);
      expect(res.promotionalLink?.exclusion_reason).toBe('duplicate_recent_promotional_reply');
    });
  });

  // ── Categories E, G, H, K, L & Safety/Cross-Platform ──────────────────────

  describe('Additional categories (E, G, H, K, L), security, variety & platforms', () => {
    it.each([
      ['What services do you offer?', 'service_enquiry'],
      ['Tell me more about your business', 'general_business_info'],
      ['Is this in stock?', 'availability'],
      ['How can I book an appointment?', 'appointment_reservation'],
      ['Do you have warranty and bulk orders?', 'other_business_enquiry'],
    ] as const)('detects "%s" as %s', (text, expected) => {
      const signals = detectPromotionalIntentSignals(text);
      expect(signals.primaryCategory).toBe(expected);
    });

    it('gracefully omits promotional link when subdomain is missing or reserved', () => {
      const res = evaluatePromotionalLinkEligibility({
        commentText: 'Contact details?',
        promotionalSubdomainUrl: 'https://app.unool.co',
        decision: {
          classification: 'question',
          intent: 'INFORMATION_SEEKING',
          sentiment: 'NEUTRAL',
          action: 'AUTO_REPLY',
          shouldAutoReply: true,
          confidence: 0.95,
        },
      });
      expect(res.link_sharing_eligible).toBe(false);
      expect(res.exclusion_reason).toBe('missing_subdomain');
    });

    it('strips attacker-injected foreign *.unool.co URLs and never uses wrong subdomain', () => {
      const composed = composeEligiblePromotionalReply({
        replyText: 'Reach us at +91 98765 43210. Check https://attacker.unool.co',
        classification: {
          intent_category: 'contact_info',
          secondary_categories: [],
          link_sharing_eligible: true,
          detected_entities: ['phone'],
          required_business_information: ['contact details'],
          reply_strategy: 'answer_and_share_link',
          confidence: 0.96,
          exclusion_reason: null,
        },
        promotionalSubdomainUrl: PROMO_URL,
        brandName: 'AuraCraft',
        seed: 'sec1',
      });

      expect(composed.replyText).not.toContain('attacker.unool.co');
      expect(composed.replyText).toContain(PROMO_URL);
      expect(countOccurrences(composed.replyText, PROMO_URL)).toBe(1);
    });

    it('varies intro templates across consecutive eligible replies to avoid repetition', () => {
      const recent: string[] = [];
      const chosen: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const intro = selectPromotionalIntroTemplate({
          category: 'product_info',
          brandName: 'AuraCraft',
          seed: `comment_${i}`,
          recentReplies: recent,
        });
        chosen.push(intro);
        recent.unshift(`Sure, details here. ${intro} ${PROMO_URL}`);
      }
      expect(new Set(chosen).size).toBe(4);
    });

    it('works on Threads and respects the 500-char hard limit without DM mentions', async () => {
      mockLlmResponse({
        promotional_intent_category: 'product_info',
        link_sharing_eligible: true,
        suggestedReply: 'We craft each piece from pure linen in small batches with breathable seams.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('Product details please', 'th_1'),
        'New Threads launch post',
        { ...baseConfig, platform: 'threads', eventType: 'reply' },
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldSendDM).toBe(false);
      expect(res.suggestedDM).toBeNull();
      expect(res.suggestedReply.length).toBeLessThanOrEqual(500);
      expect(res.suggestedReply).toContain(PROMO_URL);
    });

    it('tracks promotional analytics events via PostHog helper', () => {
      trackPromotionalCommentEvent({
        event: 'comment_promotional_reply_sent',
        workspaceId: 'ws_1',
        platform: 'instagram',
        mediaId: 'm_1',
        commentId: 'c_1',
        promotionalLink: {
          intent_category: 'contact_info',
          secondary_categories: [],
          link_sharing_eligible: true,
          detected_entities: ['whatsapp'],
          required_business_information: ['contact details'],
          reply_strategy: 'answer_and_share_link',
          confidence: 0.96,
          exclusion_reason: null,
          shared: true,
          url: PROMO_URL,
          templateUsed: 'Need anything else? Find more about us here →',
        },
      });

      expect(mockTrackServerFunnelEvent).toHaveBeenCalledWith(
        'ws_1',
        'comment_promotional_reply_sent',
        expect.objectContaining({
          workspaceId: 'ws_1',
          platform: 'instagram',
          mediaId: 'm_1',
          intent_category: 'contact_info',
          link_sharing_eligible: true,
          link_shared: true,
        })
      );
    });

    it('keeps full Instagram comment classification prompt compact (comfortably under Groq 8K/6K TPM)', async () => {
      mockLlmResponse({
        intent: 'PRODUCT_INQUIRY',
        promotional_intent_category: 'product_info',
        link_sharing_eligible: true,
        suggestedReply: 'We craft these in small batches with pure linen.',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      await engine.classifyAndGenerateReply(
        makeComment('do you have more shirts like this?', 'budget_1'),
        'hey checkout this shirt and comment for link',
        {
          ...baseConfig,
          postContext: 'contact number : 98744 54567\naddress - bspur colony mumb, 76567',
        },
        [
          'Vibe ki thanks!',
          'Feeling the love!',
          'Glad you liked it!',
          'Awesome look right there!',
          'Thanks for dropping by!',
          'Always bringing the heat!',
        ]
      );

      const [promptArg, , optionsArg] = mockGenerateObject.mock.calls[0];
      const totalChars = String(optionsArg?.systemPrompt || '').length + String(promptArg || '').length;
      const estimatedTokens = Math.ceil(totalChars / 3.2) + 120;
      expect(totalChars).toBeLessThan(10_000);
      expect(estimatedTokens).toBeLessThan(3_500);
    });

    it('handles "i want to visit the store , where is it ?" with prior address reply without false similarity flag and appends one promo link', async () => {
      const postContext = 'contact number : 98744 54567\naddress -bspur colony mumb,76567';
      const priorReplies = [
        "Hey! We're at Bspur Colony, Mumb, 76567. Call 98744 54567 for info.",
      ];
      mockLlmResponse({
        classification: 'question',
        intent: 'INFORMATION_SEEKING',
        info_found_in_context: true,
        suggestedReply: "Hey! We're at Bspur Colony, Mumb, 76567. Call 98744 54567 for directions.",
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('i want to visit the store , where is it ?', 'visit_1', 'swiha_sri'),
        'hey checkout this shirt and comment for link',
        { ...baseConfig, postContext, dmKnowledgeBase: undefined },
        priorReplies
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldFlagForReview).toBe(false);
      expect(res.suggestedReply).toContain('Bspur Colony, Mumb, 76567');
      expect(res.suggestedReply).toContain('98744 54567');
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(countOccurrences(res.suggestedReply, PROMO_URL)).toBe(1);
      expect(res.promotionalLink?.intent_category).toBe('location_store');
      expect(res.promotionalLink?.shared).toBe(true);

      const guard = new LexicalEntropyGuard();
      expect(
        guard.isTooSimilar(res.suggestedReply, priorReplies, {
          allowedSharedFactsText: postContext,
          isFactualAnswer: true,
        })
      ).toBe(false);
    });

    it('handles "do you have more shirts like this?" as product_info with promotional link', async () => {
      mockLlmResponse({
        classification: 'question',
        intent: 'PRODUCT_INQUIRY',
        info_found_in_context: false,
        suggestedReply: 'We have a whole range of shirts to browse!',
      });

      const engine = new InstagramCommentAutomation('gsk_test');
      const res = await engine.classifyAndGenerateReply(
        makeComment('do you have more shirts like this?', 'shirts_1', 'swiha_sri'),
        'hey checkout this shirt and comment for link',
        { ...baseConfig, dmKnowledgeBase: undefined },
        []
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain(PROMO_URL);
      expect(res.promotionalLink?.intent_category).toBe('product_info');
      expect(res.promotionalLink?.shared).toBe(true);
    });

    it('uses AI-intent fallback for novel business enquiry phrasing without triggering on compliments or ambiguous comments', () => {
      const novel = evaluatePromotionalLinkEligibility({
        commentText: 'Would love to see your full lineup',
        promotionalSubdomainUrl: PROMO_URL,
        decision: {
          classification: 'question',
          intent: 'PRODUCT_INQUIRY',
          sentiment: 'POSITIVE',
          action: 'AUTO_REPLY',
          shouldAutoReply: true,
          confidence: 0.94,
        },
      });
      expect(novel.link_sharing_eligible).toBe(true);
      expect(novel.intent_category).toBe('product_info');

      const praise = evaluatePromotionalLinkEligibility({
        commentText: 'Nice!',
        promotionalSubdomainUrl: PROMO_URL,
        decision: {
          classification: 'positive',
          intent: 'COMPLIMENT',
          sentiment: 'POSITIVE',
          action: 'AUTO_REPLY',
          shouldAutoReply: true,
          confidence: 0.97,
        },
      });
      expect(praise.link_sharing_eligible).toBe(false);

      const ambiguous = evaluatePromotionalLinkEligibility({
        commentText: 'Where can I find you?',
        contextText: 'Weekend vibes',
        promotionalSubdomainUrl: PROMO_URL,
        decision: {
          classification: 'question',
          intent: 'INFORMATION_SEEKING',
          sentiment: 'NEUTRAL',
          action: 'AUTO_REPLY',
          shouldAutoReply: true,
          confidence: 0.88,
        },
      });
      expect(ambiguous.link_sharing_eligible).toBe(false);
      expect(ambiguous.exclusion_reason).toBe('ambiguous_intent');
    });
  });
});
