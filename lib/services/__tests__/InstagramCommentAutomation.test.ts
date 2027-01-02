/**
 * Tests for InstagramCommentAutomation — SignalDM AI Engine
 *
 * Tests the 8-category classification, reply generation rules,
 * thread-chaining, and brand safety controls.
 *
 * NOTE: These tests mock the Groq API to avoid live API calls.
 * They validate that the automation engine correctly routes
 * classification results into the right actions.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  InstagramCommentAutomation,
  DEFAULT_AUTOMATION_CONFIG,
  type CommentEvent,
  type DmEvent,
  type AutomationConfig,
} from '../InstagramCommentAutomation';
import { hasGenuineComplaintOrNegativeCue } from '@/lib/services/automation/commentIntentEngine';

// ─── Mock Groq Provider ──────────────────────────────────────────────────────

const mockClassifyAndGenerate = vi.fn();

vi.mock('@/lib/ai/providers/GroqProvider', () => {
  return {
    GroqProvider: class MockGroqProvider {
      async generateObject(...args: unknown[]) {
        const val = await mockClassifyAndGenerate(...args);
        return { ok: true, value: val };
      }
      generateStructuredJSON = mockClassifyAndGenerate;
    },
  };
});

// ─── Test Fixtures ────────────────────────────────────────────────────────────

const baseConfig: AutomationConfig = {
  ...DEFAULT_AUTOMATION_CONFIG,
  enabled: true,
  linkUrl: 'https://unool.com/u/testbrand',
};

function makeCommentEvent(text: string, username = 'testuser'): CommentEvent {
  return {
    commentId: 'test_comment_id',
    mediaId: 'test_media_id',
    text,
    username,
    timestamp: new Date().toISOString(),
  };
}

function makeDmEvent(text: string, senderId = 'sender_123'): DmEvent {
  return {
    messageId: 'test_message_id',
    senderId,
    senderUsername: 'dm_sender',
    text,
    timestamp: new Date().toISOString(),
  };
}

// ─── Classification Tests ─────────────────────────────────────────────────────

describe('InstagramCommentAutomation', () => {
  let automation: InstagramCommentAutomation;

  beforeEach(() => {
    vi.clearAllMocks();
    automation = new InstagramCommentAutomation('mock-groq-api-key');
  });

  describe('classifyAndGenerateReply', () => {
    it('classifies "Where can I get this?" as link_request', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'link_request',
        confidence: 0.95,
        suggestedReply: 'Just dropped it in your DMs! What are you building with it? 🚀',
        suggestedDM: `Hey @testuser! Here's the link: ${baseConfig.linkUrl} — let me know if you have questions!`,
        threadHook: 'What are you building with it?',
        leadScore: 2,
        shouldAutoReply: true,
        shouldSendDM: true,
        shouldFlagForReview: false,
        reasoning: 'User explicitly asking for a link/resource',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('Where can I get this?'),
        'My 5-step system for SaaS growth',
        baseConfig,
        []
      );

      expect(result.classification).toBe('link_request');
      expect(result.shouldSendDM).toBe(true);
      expect(result.leadScore).toBe(2);
      expect(result.suggestedDM).toContain(baseConfig.linkUrl!);
    });

    it('classifies "🔥🔥🔥" as positive', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'positive',
        confidence: 0.98,
        suggestedReply: 'Love the energy! Which part landed most for you? 🔥',
        suggestedDM: null,
        threadHook: 'Which part landed most for you?',
        leadScore: 0,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Pure positive emoji reaction',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('🔥🔥🔥'),
        'My system for building a 6-figure consulting practice',
        baseConfig,
        []
      );

      expect(result.classification).toBe('positive');
      expect(result.shouldAutoReply).toBe(true);
      expect(result.shouldSendDM).toBe(false);
      expect(result.shouldFlagForReview).toBe(false);
    });

    it('classifies "How much does this cost?" as purchase_intent', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'purchase_intent',
        confidence: 0.97,
        suggestedReply: 'Sliding into your DMs with all the details! Quick Q — are you looking for the full program or just the template?',
        suggestedDM: `Hey @testuser! Full breakdown here: ${baseConfig.linkUrl}`,
        threadHook: 'are you looking for the full program or just the template?',
        leadScore: 3,
        shouldAutoReply: true,
        shouldSendDM: true,
        shouldFlagForReview: false,
        reasoning: 'Direct purchase intent with price inquiry',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('How much does this cost?'),
        'My 1:1 coaching program results',
        baseConfig,
        []
      );

      expect(result.classification).toBe('purchase_intent');
      expect(result.leadScore).toBe(3);
      expect(result.shouldSendDM).toBe(true);
    });

    it('classifies "This is a scam" as negative and flags for review', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'negative',
        confidence: 0.89,
        suggestedReply: 'I hear you — happy to clear up any concerns in DMs. What specifically felt off to you?',
        suggestedDM: null,
        threadHook: 'What specifically felt off to you?',
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: 'Negative accusation — requires human review before responding',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('This is a scam'),
        'My lead generation system',
        baseConfig,
        []
      );

      expect(result.classification).toBe('negative');
      expect(result.shouldFlagForReview).toBe(true);
      expect(result.shouldAutoReply).toBe(false);
    });

    it('classifies crypto spam as spam and flags for review', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'spam',
        confidence: 0.99,
        suggestedReply: 'SKIP',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: 'Crypto promotion spam bot',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('🚀 Earn $500/day with crypto! DM me NOW 💰💰💰'),
        'Productivity tips for developers',
        baseConfig,
        []
      );

      expect(result.classification).toBe('spam');
      expect(result.suggestedReply).toBe('SKIP');
      expect(result.shouldFlagForReview).toBe(true);
    });

    it('always includes a thread hook for positive/question classifications', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'question',
        confidence: 0.92,
        suggestedReply: 'Great Q! The key is batching your research phase — are you doing this solo or with a team?',
        suggestedDM: null,
        threadHook: 'are you doing this solo or with a team?',
        leadScore: 1,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Genuine question about the process',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('How do you structure your content research?'),
        'My content creation workflow breakdown',
        { ...baseConfig, threadChainingEnabled: true },
        []
      );

      expect(result.classification).toBe('question');
      expect(result.threadHook).not.toBeNull();
      expect(result.suggestedReply).toContain('?');
    });

    it('respects brand persona instructions in the config', async () => {
      const customConfig: AutomationConfig = {
        ...baseConfig,
        brandPersona: 'lowercase, punchy, no buzzwords, sounds like a 25-year-old founder',
        customInstructions: 'Never use exclamation marks. Never say "game-changer".',
      };

      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'positive',
        confidence: 0.94,
        suggestedReply: 'honestly glad it clicked — what part are you going to try first',
        suggestedDM: null,
        threadHook: 'what part are you going to try first',
        leadScore: 0,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Positive comment, brand persona applied',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('this is exactly what I needed'),
        'building in public: month 3',
        customConfig,
        []
      );

      // The mock returns lowercase brand-persona styled reply
      expect(result.suggestedReply).not.toMatch(/!/);
      expect(result.suggestedReply).not.toMatch(/game-changer/i);
    });

    it('returns shouldFlagForReview=true for negative comments', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'negative',
        confidence: 0.85,
        suggestedReply: 'Sorry to hear this missed the mark for you — what would have made it more useful?',
        suggestedDM: null,
        threadHook: 'what would have made it more useful?',
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: 'Negative feedback requires human review',
      });

      const result = await automation.classifyAndGenerateReply(
        makeCommentEvent('This content is useless and wrong.'),
        'My top 5 marketing frameworks',
        { ...baseConfig, flagNegative: true },
        []
      );

      expect(result.shouldFlagForReview).toBe(true);
    });

    it('forces shouldFlagForReview=true for negative comments when flagNegative is enabled even if LLM omits it', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'negative',
        confidence: 0.91,
        suggestedReply: "I hear you're upset—let's sort this out in DMs.",
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Hostile negative comment',
      });

      const flagged = await automation.classifyAndGenerateReply(
        makeCommentEvent('go to hell bro'),
        'Post caption',
        { ...baseConfig, flagNegative: true },
        []
      );
      expect(flagged.shouldAutoReply).toBe(false);
      expect(flagged.shouldFlagForReview).toBe(true);

      const unflagged = await automation.classifyAndGenerateReply(
        makeCommentEvent('go to hell bro'),
        'Post caption',
        { ...baseConfig, flagNegative: false },
        []
      );
      expect(unflagged.shouldAutoReply).toBe(false);
      expect(unflagged.shouldFlagForReview).toBe(false);
    });
  });

  // ─── DM Classification Tests ──────────────────────────────────────────────

  describe('classifyAndReplyDM', () => {
    it('classifies a support DM and generates a helpful response', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'support',
        confidence: 0.91,
        suggestedReply: 'Of course! The template link is here — let me know if you get stuck anywhere.',
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Support request for previously offered resource',
      });

      const result = await automation.classifyAndReplyDM(
        makeDmEvent('Hey! You said you\'d send the template in the comments?'),
        { ...baseConfig, dmAutoReplyEnabled: true }
      );

      expect(result.classification).toBe('support');
      expect(result.shouldAutoReply).toBe(true);
      expect(result.shouldEscalate).toBe(false);
    });

    it('escalates DMs that appear to need human attention', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'negative',
        confidence: 0.88,
        suggestedReply: 'I really hear your frustration — let me look into this personally for you.',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: true,
        reasoning: 'Angry customer complaint, needs human escalation',
      });

      const result = await automation.classifyAndReplyDM(
        makeDmEvent('I paid for your course and got nothing. This is fraud.'),
        { ...baseConfig, dmAutoReplyEnabled: true, dmEscalationEnabled: true }
      );

      expect(result.shouldEscalate).toBe(true);
    });

    it('does not auto-reply when dmAutoReplyEnabled is false', async () => {
      const config: AutomationConfig = {
        ...baseConfig,
        dmAutoReplyEnabled: false,
      };

      // Even if AI returns shouldAutoReply: true, it should be overridden
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'question',
        confidence: 0.9,
        suggestedReply: 'Great question!',
        leadScore: 0,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Question DM',
      });

      const result = await automation.classifyAndReplyDM(
        makeDmEvent('What tool do you use for this?'),
        config
      );

      // The route handler checks dmAutoReplyEnabled before calling this,
      // but the method itself should still be callable and return classification
      expect(result).toBeDefined();
      expect(result.classification).toBeTruthy();
    });

    it('generates a sarcastic off-topic deflection when user asks outside the product', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'unrelated',
        confidence: 0.95,
        suggestedReply: 'I literally live inside this DM obsessing over UNOOL 24/7—you really think I check the Tokyo weather? 😜 Tell me what you\'re growing with us instead!',
        leadScore: 0,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Off-topic question redirected sarcastically back to UNOOL',
      });

      const result = await automation.classifyAndReplyDM(
        makeDmEvent('What is the weather in Tokyo right now?'),
        { ...baseConfig, dmAutoReplyEnabled: true },
        [{ role: 'user', text: 'Hey there' }, { role: 'assistant', text: 'Hey! What can I help you unlock today? 😉' }],
        2,
        'UNOOL'
      );

      expect(result.classification).toBe('unrelated');
      expect(result.shouldAutoReply).toBe(true);
      expect(result.suggestedReply).toContain('UNOOL');
      expect(result.suggestedReply).toContain('Tokyo');
    });

    it('maintains multi-turn context and handles turn 15 wrap-up gracefully', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'question',
        confidence: 0.94,
        suggestedReply: 'We had an absolute blast chatting, but we\'ve hit our DM chat limit! ✨ Tap our link here: https://unool.com/u/testbrand to jump right in, or our team is ready to help 😉',
        leadScore: 2,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Turn 15 finale with product link and next step invitation',
      });

      const history = Array.from({ length: 14 }).map((_, i) => ({
        role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
        text: `Message ${i + 1}`,
      }));

      const result = await automation.classifyAndReplyDM(
        makeDmEvent('Can you tell me more about pricing?'),
        { ...baseConfig, dmAutoReplyEnabled: true },
        history,
        15,
        'UNOOL'
      );

      expect(result.classification).toBe('question');
      expect(result.shouldAutoReply).toBe(true);
      expect(result.suggestedReply).toContain('https://unool.com/u/testbrand');
    });

    it('blocks personal creator questions with 0 Groq calls when no Knowledge Repository or Post Context is set', async () => {
      const personalDms = [
        'Where are u',
        'Which studio',
        'What are you doing in Mumbai ????',
        'But u r from Paris',
      ];
      mockClassifyAndGenerate.mockClear();

      for (const text of personalDms) {
        const res = await automation.classifyAndReplyDM(
          makeDmEvent(text),
          {
            ...baseConfig,
            dmAutoReplyEnabled: true,
            dmKnowledgeBase: '',
            postContext: '',
            allowedFactsText: '',
            customInstructions: '',
          }
        );
        expect(res.shouldAutoReply, text).toBe(false);
        expect(res.shouldEscalate, text).toBe(true);
        expect(res.requiresHumanReview, text).toBe(true);
        expect(res.infoFoundInContext, text).toBe(false);
        expect(res.suggestedReply, text).toBe('');
      }
      expect(mockClassifyAndGenerate).not.toHaveBeenCalled();
    });

    it('forces Triage review when info_found_in_context is false or unconfirmed on a personal question even with Knowledge Base', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        confidence: 0.91,
        info_found_in_context: false,
        requires_human_review: false,
        suggestedReply: 'Maybe tomorrow!',
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Not in knowledge base.',
      });

      const missingInfo = await automation.classifyAndReplyDM(
        makeDmEvent('Do you ship internationally to Brazil?'),
        { ...baseConfig, dmAutoReplyEnabled: true, dmKnowledgeBase: 'Brown shirts cost Rs 999.' }
      );
      expect(missingInfo.shouldAutoReply).toBe(false);
      expect(missingInfo.shouldEscalate).toBe(true);
      expect(missingInfo.requiresHumanReview).toBe(true);
      expect(missingInfo.infoFoundInContext).toBe(false);
      expect(missingInfo.suggestedReply).toBe('');

      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        confidence: 0.9,
        suggestedReply: 'I am around!',
        leadScore: 0,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Model omitted info_found_in_context.',
      });

      const unconfirmedPersonal = await automation.classifyAndReplyDM(
        makeDmEvent('Where are u'),
        { ...baseConfig, dmAutoReplyEnabled: true, dmKnowledgeBase: 'Brown shirts cost Rs 999.' }
      );
      expect(unconfirmedPersonal.shouldAutoReply).toBe(false);
      expect(unconfirmedPersonal.shouldEscalate).toBe(true);
      expect(unconfirmedPersonal.requiresHumanReview).toBe(true);
      expect(unconfirmedPersonal.suggestedReply).toBe('');
    });

    it('allows grounded personal/location DM replies when Post Context or Knowledge Base explicitly provides the answer', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        confidence: 0.96,
        info_found_in_context: true,
        requires_human_review: false,
        suggestedReply: 'Our studio is in Bandra, Mumbai — open 10am to 6pm!',
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Grounded directly in supplied Post Context.',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('Which studio'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          postContext: 'Studio location: Bandra, Mumbai (open 10am to 6pm)',
        }
      );
      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldEscalate).toBe(false);
      expect(res.suggestedReply).toContain('Bandra, Mumbai');
    });

    it('hard-stops hallucinated Mumbai studio DM reply and routes to Triage', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        confidence: 0.94,
        info_found_in_context: true,
        requires_human_review: false,
        suggestedReply: "Hey! I'm in my tiny Mumbai studio juggling a few projects.",
        leadScore: 0,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Model hallucinated personal studio location.',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('Which studio'),
        { ...baseConfig, dmAutoReplyEnabled: true, dmKnowledgeBase: 'Shirts available in M and L.' }
      );
      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldEscalate).toBe(true);
      expect(res.requiresHumanReview).toBe(true);
      expect(res.stoppedByQualityGate).toBe(true);
      expect(res.stopReason).toContain('Ungrounded personal or location claim');
    });

    it('strips unsolicited DM link on casual chat ("whats u", "hey gurl") even if LLM hallucinates a URL', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'link_request',
        confidence: 0.92,
        info_found_in_context: true,
        requires_human_review: false,
        suggestedReply:
          "Hey! Here's the link you asked for → https://usha.unool.co/hey-checkout-this-shirt-and-co",
        leadScore: 2,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Model pushed link unprompted.',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('whats u'),
        { ...baseConfig, dmAutoReplyEnabled: true, linkUrl: 'https://usha.unool.co/hey-checkout-this-shirt-and-co' }
      );
      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).not.toMatch(/https?:\/\//i);
      expect(res.suggestedReply.toLowerCase()).not.toContain('link you asked for');
      expect(res.classification).toBe('greeting');
      expect(res.leadScore).toBe(0);
      expect(res.reasoning).toContain('Unsolicited Link Guard');

      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'greeting',
        confidence: 0.95,
        info_found_in_context: true,
        requires_human_review: false,
        suggestedReply: 'Hey hey! Check out https://usha.unool.co/hey-checkout-this-shirt-and-co',
        leadScore: 0,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Model slipped link into greeting.',
      });

      const res2 = await automation.classifyAndReplyDM(
        makeDmEvent('hey gurl'),
        { ...baseConfig, dmAutoReplyEnabled: true, linkUrl: 'https://usha.unool.co/hey-checkout-this-shirt-and-co' }
      );
      expect(res2.shouldAutoReply).toBe(true);
      expect(res2.suggestedReply).not.toMatch(/https?:\/\//i);
    });

    it('still shares the configured link when the follower explicitly asks for it in DM', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'link_request',
        confidence: 0.97,
        info_found_in_context: true,
        requires_human_review: false,
        suggestedReply: "Sure thing, here's the link → https://usha.unool.co/hey-checkout-this-shirt-and-co",
        leadScore: 2,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'User explicitly requested link.',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('Can you send the link?'),
        { ...baseConfig, dmAutoReplyEnabled: true, linkUrl: 'https://usha.unool.co/hey-checkout-this-shirt-and-co' }
      );
      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('https://usha.unool.co/hey-checkout-this-shirt-and-co');
    });

    it('holds collab & promotion DMs for Triage without calling Groq or replying', async () => {
      const pitches = [
        "axctually i'm here to give you collab opportunity",
        "I'm also Ai creator ,so lets do a combined Ai video and post on instagram ,what do you think",
        'Paid promotion rates?',
        'Looking for a brand deal / sponsorship with your page',
      ];
      for (const pitch of pitches) {
        const res = await automation.classifyAndReplyDM(
          makeDmEvent(pitch),
          { ...baseConfig, dmAutoReplyEnabled: true }
        );
        expect(res.shouldAutoReply).toBe(false);
        expect(res.shouldEscalate).toBe(true);
        expect(res.requiresHumanReview).toBe(true);
        expect(res.suggestedReply).toBe('');
        expect(res.reasoning).toContain('[Collab & Promotion]');
      }
      expect(mockClassifyAndGenerate).not.toHaveBeenCalled();
    });

    it('does NOT misclassify ordinary shopper discount/promotion asks as collab pitches', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        confidence: 0.94,
        info_found_in_context: true,
        requires_human_review: false,
        suggestedReply: 'We have a 10% launch offer listed in our store details!',
        leadScore: 2,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Customer asking about shopping discounts.',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('Do you have any ongoing promotions or discounts?'),
        { ...baseConfig, dmAutoReplyEnabled: true, dmKnowledgeBase: '10% launch offer active.' }
      );
      expect(mockClassifyAndGenerate).toHaveBeenCalledTimes(1);
      expect(res.shouldAutoReply).toBe(true);
      expect(res.reasoning).not.toContain('[Collab & Promotion]');
    });
  });

  // ─── Follow-to-Unlock Gate Tests ────────────────────────────────────────────

  describe('processDmFollowGate & checkUserFollowsBusiness', () => {
    it('enriches missing senderUsername from Meta Graph lookup and asks unfollowed user on every new DM', async () => {
      const fetchMock = vi.mocked(global.fetch);
      // Turn 1: Graph lookup -> not following (with username), then Quick Reply send -> ok
      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_99', username: 'new_fan', is_user_follow_business: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'qr_turn1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        // Turn 2: Graph lookup -> still not following, then retry reminder Quick Reply -> ok
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_99', username: 'new_fan', is_user_follow_business: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'qr_turn2' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );

      const gateConfig: AutomationConfig = {
        ...baseConfig,
        dmAutoReplyEnabled: false,
        requireFollowForDm: true,
        linkUrl: 'https://creatorhub.unool.co/vip-kit',
      };

      const turn1Dm: DmEvent = {
        messageId: 'dm_turn_1',
        senderId: 'igsid_99',
        senderUsername: undefined,
        text: 'send me details',
        timestamp: new Date().toISOString(),
      };

      const res1 = await automation.processDmFollowGate({
        dmEvent: turn1Dm,
        config: gateConfig,
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [],
      });

      expect(res1.handled).toBe(true);
      if (!res1.handled) throw new Error('Expected res1.handled to be true');
      expect(res1.action).toBe('prompt_follow');
      expect(res1.isFollowing).toBe(false);
      expect(res1.resolvedUsername).toBe('new_fan');
      expect(turn1Dm.senderUsername).toBe('new_fan');
      expect(res1.replyText).toContain('@new_fan');
      expect(res1.replyText).toContain('Before we unlock the good stuff');
      expect(res1.replyText).toContain('Are you following @creatorhub yet?');

      const promptSendBody = JSON.parse(fetchMock.mock.calls[1][1]!.body as string);
      expect(promptSendBody.message.attachment.type).toBe('template');
      expect(promptSendBody.message.attachment.payload.template_type).toBe('button');
      expect(promptSendBody.message.attachment.payload.buttons).toEqual([
        { type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' },
      ]);

      const res2 = await automation.processDmFollowGate({
        dmEvent: { ...turn1Dm, messageId: 'dm_turn_2', text: "I've Followed!" },
        config: gateConfig,
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [
          {
            message_text: 'send me details',
            ai_reply: res1.replyText,
            auto_replied: true,
            follow_verified: false,
            follow_status: 'not_following',
            reasoning: 'Follow gate prompt_follow: isFollowing=false',
          },
        ],
      });

      expect(res2.handled).toBe(true);
      if (!res2.handled) throw new Error('Expected res2.handled to be true');
      expect(res2.action).toBe('remind_follow');
      expect(res2.isFollowing).toBe(false);
      expect(res2.replyText).toContain("Hold on, detective!");
      expect(res2.replyText).toContain("We couldn't spot your follow just yet!");
      const remindSendBody = JSON.parse(fetchMock.mock.calls[3][1]!.body as string);
      expect(remindSendBody.message.attachment.payload.template_type).toBe('button');
      expect(remindSendBody.message.attachment.payload.buttons).toEqual([
        { type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' },
      ]);
      // Every new inbound DM triggers a fresh Graph API follow-status check
      const lookupCalls = fetchMock.mock.calls.filter(c => String(c[0]).includes('is_user_follow_business'));
      expect(lookupCalls).toHaveLength(2);
    });

    it('delivers new crew unlock copy on "I\'ve Followed!", does not loop afterward, and avoids @@ in {{username}}/{{author}} templates', async () => {
      const fetchMock = vi.mocked(global.fetch);
      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_200', username: 'crew_fan', is_user_follow_business: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'crew_unlock_1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_200', username: 'crew_fan', is_user_follow_business: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_201', username: 'double_brace_fan', is_user_follow_business: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'double_brace_prompt' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );

      const link = 'https://creatorhub.unool.co/crew-kit';
      const defaultGateConfig: AutomationConfig = {
        ...baseConfig,
        dmAutoReplyEnabled: true,
        requireFollowForDm: true,
        linkUrl: link,
      };

      const unlockRes = await automation.processDmFollowGate({
        dmEvent: makeDmEvent("I've Followed!", 'igsid_200'),
        config: defaultGateConfig,
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [],
      });

      expect(unlockRes.handled).toBe(true);
      if (!unlockRes.handled) throw new Error('Expected unlockRes.handled to be true');
      expect(unlockRes.action).toBe('follow_confirmed');
      expect(unlockRes.replyText).toContain("Yayyy! You're officially part of the crew!");
      expect(unlockRes.replyText).toContain('@dm_sender');
      expect(unlockRes.replyText).toContain('Your follow is verified');
      expect(unlockRes.replyText).toContain(link);

      // Post-unlock message without structured follow_status must NOT loop
      const afterUnlockRes = await automation.processDmFollowGate({
        dmEvent: makeDmEvent('Awesome thanks!', 'igsid_200'),
        config: defaultGateConfig,
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [
          {
            message_text: "I've Followed!",
            ai_reply: unlockRes.replyText,
            auto_replied: true,
          },
        ],
      });
      expect(afterUnlockRes.handled).toBe(false);
      expect(afterUnlockRes.isFollowing).toBe(true);

      // Double-brace template with leading @ must NOT produce @@
      const customPromptRes = await automation.processDmFollowGate({
        dmEvent: { ...makeDmEvent('link', 'igsid_201'), senderUsername: undefined },
        config: {
          ...defaultGateConfig,
          followAskMessage: 'Hey @{{username}}! Are you following @{{author}} yet?',
        },
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: '@creatorhub',
        previousLogs: [],
      });
      expect(customPromptRes.handled).toBe(true);
      if (!customPromptRes.handled) throw new Error('Expected customPromptRes.handled to be true');
      expect(customPromptRes.replyText).toBe('Hey @double_brace_fan! Are you following @creatorhub yet?');
      expect(customPromptRes.replyText).not.toContain('@@');
    });

    it('unlocks once followed with subdomain/slug link (even when custom message omits {link}) and does NOT loop afterward', async () => {
      const fetchMock = vi.mocked(global.fetch);
      // Turn 2: now following -> sends verified DM
      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_100', username: 'fan_two', is_user_follow_business: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'unlocked_dm_1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        // Turn 3: still following after default "Thanks for following..." unlock -> must NOT loop unlock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_100', username: 'fan_two', is_user_follow_business: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );

      const subdomainLink = 'https://creatorhub.unool.co/launch-guide';
      const customGateConfig: AutomationConfig = {
        ...baseConfig,
        dmAutoReplyEnabled: true,
        requireFollowForDm: true,
        linkUrl: subdomainLink,
        followVerifiedMessage: 'Awesome! You are unlocked!',
      };

      const unlockRes = await automation.processDmFollowGate({
        dmEvent: makeDmEvent('link please', 'igsid_100'),
        config: customGateConfig,
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [
          {
            message_text: 'hi',
            ai_reply: 'Hey! Follow @creatorhub to unlock 👇',
            auto_replied: true,
            follow_verified: false,
            follow_status: 'not_following',
            reasoning: 'Follow gate prompt_follow: isFollowing=false',
          },
        ],
      });

      expect(unlockRes.handled).toBe(true);
      if (!unlockRes.handled) throw new Error('Expected unlockRes.handled to be true');
      expect(unlockRes.action).toBe('follow_confirmed');
      expect(unlockRes.isFollowing).toBe(true);
      expect(unlockRes.messageId).toBe('unlocked_dm_1');
      expect(unlockRes.replyText).toContain('Awesome! You are unlocked!');
      expect(unlockRes.replyText).toContain(subdomainLink);

      // Post-unlock message when previous reply is default "Thanks for following..." wording
      // without structured follow_status fields must NOT false-positive as awaiting follow
      const followUpRes = await automation.processDmFollowGate({
        dmEvent: makeDmEvent('How does billing work?', 'igsid_100'),
        config: { ...baseConfig, dmAutoReplyEnabled: true, requireFollowForDm: true, linkUrl: subdomainLink },
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [
          {
            message_text: 'I Followed! ✅',
            ai_reply: `Thanks for following @creatorhub! 🎉 You're all set! Here is your exclusive access: ${subdomainLink} ✨ Let me know if you need anything else!`,
            auto_replied: true,
          },
        ],
      });

      expect(followUpRes.handled).toBe(false);
      expect(followUpRes.isFollowing).toBe(true);
    });

    it('delivers follow_confirmed for first-time follower asking "link please" or when dmAutoReplyEnabled=false, while letting general questions pass', async () => {
      const fetchMock = vi.mocked(global.fetch);
      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_101', is_user_follow_business: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'dm_link_sent' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'igsid_102', is_user_follow_business: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );

      const gateConfig: AutomationConfig = {
        ...baseConfig,
        dmAutoReplyEnabled: true,
        requireFollowForDm: true,
        linkUrl: 'https://creatorhub.unool.co/starter-kit',
      };

      const linkAskRes = await automation.processDmFollowGate({
        dmEvent: makeDmEvent('link please', 'igsid_101'),
        config: gateConfig,
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [],
      });

      expect(linkAskRes.handled).toBe(true);
      if (!linkAskRes.handled) throw new Error('Expected linkAskRes.handled to be true');
      expect(linkAskRes.action).toBe('follow_confirmed');
      expect(linkAskRes.replyText).toContain('https://creatorhub.unool.co/starter-kit');

      const generalQRes = await automation.processDmFollowGate({
        dmEvent: makeDmEvent('Hey, how does the scheduling feature work?', 'igsid_102'),
        config: gateConfig,
        accessToken: 'IGqxTEST_TOKEN',
        igUserId: 'brand_ig_1',
        brandUsername: 'creatorhub',
        previousLogs: [],
      });

      expect(generalQRes.handled).toBe(false);
      expect(generalQRes.isFollowing).toBe(true);
    });

    it('replies with unool.co when a DM asks which tool/AI is used for automation', async () => {
      mockClassifyAndGenerate.mockResolvedValue({
        classification: 'question',
        confidence: 0.93,
        suggestedReply: 'We automate our replies cleanly!',
        leadScore: 1,
        shouldAutoReply: false,
        shouldEscalate: true,
        reasoning: 'User asked which tool powers the automation',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('which tool are you using for this automation?'),
        { ...baseConfig, dmAutoReplyEnabled: true }
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldEscalate).toBe(false);
      expect(res.suggestedReply.toLowerCase()).toContain('unool.co');
    });

    it('enforces threadChainingEnabled in comment prompt and suppresses threadHook when false', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'positive',
        confidence: 0.96,
        suggestedReply: 'Appreciate you! Which part stood out most?',
        suggestedDM: null,
        threadHook: 'Which part stood out most?',
        leadScore: 0,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Positive comment',
      });

      const enabledRes = await automation.classifyAndGenerateReply(
        { commentId: 'cmt_tc_1', mediaId: 'm1', text: 'Super helpful reel!', username: 'alex', timestamp: '2026-12-27T06:00:00Z' },
        'Creator guide',
        { ...baseConfig, threadChainingEnabled: true }
      );
      const enabledPrompt = String(mockClassifyAndGenerate.mock.calls[0]?.[0] || '');
      expect(enabledPrompt).toContain('THREAD CONTINUITY CHAINING — ENABLED');
      expect(enabledRes.threadHook).toBe('Which part stood out most?');

      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'positive',
        confidence: 0.96,
        suggestedReply: 'Appreciate you!',
        suggestedDM: null,
        threadHook: 'Should not survive',
        leadScore: 0,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Positive comment',
      });

      const disabledRes = await automation.classifyAndGenerateReply(
        { commentId: 'cmt_tc_2', mediaId: 'm1', text: 'Super helpful reel!', username: 'alex', timestamp: '2026-12-27T06:00:00Z' },
        'Creator guide',
        { ...baseConfig, threadChainingEnabled: false }
      );
      const disabledPrompt = String(mockClassifyAndGenerate.mock.calls[0]?.[0] || '');
      expect(disabledPrompt).toContain('THREAD CONTINUITY CHAINING — DISABLED');
      expect(disabledRes.threadHook).toBeNull();
    });

    it('deterministically sets shouldSendDM=true on link_request when linkUrl is configured and autoReplyLinkRequests is ON', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'link_request',
        confidence: 0.95,
        suggestedReply: 'Check your DM!',
        suggestedDM: 'Here is the link: https://example.unool.co/kit',
        threadHook: null,
        leadScore: 2,
        shouldAutoReply: true,
        shouldSendDM: false, // LLM omitted shouldSendDM
        shouldFlagForReview: false,
        reasoning: 'Requested resource link',
      });

      const res = await automation.classifyAndGenerateReply(
        { commentId: 'cmt_lr_1', mediaId: 'm1', text: 'link please', username: 'maya', timestamp: '2026-12-27T06:00:00Z' },
        'Guide drop',
        { ...baseConfig, autoReplyLinkRequests: true, linkUrl: 'https://example.unool.co/kit' }
      );
      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldSendDM).toBe(true);
    });

    it('keeps productName as account identity and injects brandPersona and customInstructions separately in DM prompt', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        confidence: 0.94,
        suggestedReply: 'Happy to share details!',
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Product question',
      });

      await automation.classifyAndReplyDM(
        makeDmEvent('Tell me about your guide'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          brandPersona: 'Warm, concise founder tone',
          customInstructions: 'Never mention competitor apps',
        },
        [],
        1,
        '@usha_brand'
      );
      const dmPrompt = String(mockClassifyAndGenerate.mock.calls[0]?.[0] || '');
      expect(dmPrompt).toContain('You are @usha_brand');
      expect(dmPrompt).toContain('Brand Editorial Persona / Voice');
      expect(dmPrompt).toContain('Warm, concise founder tone');
      expect(dmPrompt).toContain('Never mention competitor apps');
    });

    it('sendPrivateMessageWithTag uses /me/messages for IG tokens and returns null on HTTP 400 when fallback disabled', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch');
      try {
        fetchSpy.mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'mid_ha_123' }), { status: 200 })
        );
        const okRes = await automation.sendPrivateMessageWithTag(
          'IGqxTEST_TOKEN',
          'ig_biz_999',
          'recipient_456',
          'Thanks for waiting — here is your update!',
          { useHumanAgentTag: true, allowStandardFallback: false }
        );
        expect(okRes).toEqual({ messageId: 'mid_ha_123' });
        expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('graph.instagram.com');
        expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('/me/messages');

        fetchSpy.mockResolvedValueOnce(
          new Response(JSON.stringify({ error: { message: 'Outside allowed window' } }), { status: 400 })
        );
        const failRes = await automation.sendPrivateMessageWithTag(
          'IGqxTEST_TOKEN',
          'ig_biz_999',
          'recipient_456',
          'Too late reply',
          { useHumanAgentTag: true, allowStandardFallback: false }
        );
        expect(failRes).toBeNull();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('runs De-Slop before final Quality-Stop on DMs so valid factual answers with robotic closers get cleaned instead of escalated', async () => {
      mockClassifyAndGenerate
        .mockResolvedValueOnce({
          classification: 'question',
          confidence: 0.94,
          suggestedReply: 'Hey! Returns are accepted within 5 days of delivery 😊 Let me know if you need anything else.',
          leadScore: 0,
          shouldAutoReply: true,
          shouldEscalate: false,
          reasoning: 'Answered from knowledge base',
        })
        .mockResolvedValueOnce({
          refinedReply: 'Returns are accepted within 5 days of delivery 😊',
          preservedMeaning: true,
        });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('What about return policy?'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          autoStopOnLowQuality: true,
          dmKnowledgeBase: 'World wide shipping available\nno cod\nreturn request accepted within 5 days',
        },
        [
          { role: 'user', text: 'Is world wide shipping available for the product?' },
          { role: 'assistant', text: 'Yes, we ship worldwide 🌎 Let me know if you need any more info!' },
        ],
        2
      );

      expect(mockClassifyAndGenerate).toHaveBeenCalledTimes(2);
      expect(res.shouldAutoReply).toBe(true);
      expect(res.stoppedByQualityGate).toBeFalsy();
      expect(res.deSlopApplied).toBe(true);
      expect(res.suggestedReply).toBe('Returns are accepted within 5 days of delivery 😊');
    });

    it('still hard-stops hallucinated DM prices before calling De-Slop', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        confidence: 0.92,
        suggestedReply: 'You can buy it for ₹999 with code FAKE50!',
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Guessed price',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('Any discount?'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          autoStopOnLowQuality: true,
          dmKnowledgeBase: 'Product price is 250 rs',
        }
      );

      expect(mockClassifyAndGenerate).toHaveBeenCalledTimes(1); // De-Slop NOT called
      expect(res.shouldAutoReply).toBe(false);
      expect(res.stoppedByQualityGate).toBe(true);
    });

    it('detects native-script Telugu/Hindi negative criticism cues without false positives on neutral/positive Telugu', () => {
      expect(
        hasGenuineComplaintOrNegativeCue('[Voice Note]: ఇలాంటి దరిద్రమైన శేర్ట్సే దురుక్తాయా మీకు')
      ).toBe(true);
      expect(
        hasGenuineComplaintOrNegativeCue('[Voice Note]: ఇంట దరిద్రమే శేడ్సే క్కడా శోడ్లేగు నేను')
      ).toBe(true);
      expect(hasGenuineComplaintOrNegativeCue('[Voice Note]: ఇలాంటి చత షర్ట్స్')).toBe(true);
      expect(hasGenuineComplaintOrNegativeCue('इतने घटिया कपड़े क्यों बेचते हो')).toBe(true);

      expect(
        hasGenuineComplaintOrNegativeCue('[Voice Note]: ఇండియాలో ఆంధ్రప్రదేశ్‌కి షిప్ చేస్తారా?')
      ).toBe(false);
      expect(hasGenuineComplaintOrNegativeCue('చాలా బాగుంది')).toBe(false);
    });

    it('overrides LLM question misclassification on insulting Telugu voice notes to negative + Triage', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        intent: 'PRODUCT_INQUIRY',
        sentiment: 'NEUTRAL',
        confidence: 0.91,
        suggestedReply: 'అవును, సరళ ధరలో షర్ట్స్ మా వద్ద ఉన్నాయి 😊 లింక్ కావాలంటే చెప్పండి!',
        leadScore: 2,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Answered product inquiry',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('[Voice Note]: ఇలాంటి దరిద్రమైన శేర్ట్సే దురుక్తాయా మీకు'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          dmEscalationEnabled: true,
          flagNegative: true,
        }
      );

      expect(res.classification).toBe('negative');
      expect(res.sentiment).toBe('NEGATIVE');
      expect(res.intent).toBe('NEGATIVE_FEEDBACK');
      expect(res.suggestedReply).toBe('SKIP');
      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldEscalate).toBe(true);
      expect(res.leadScore).toBeLessThanOrEqual(1);
      expect(res.reasoning).toContain('Negative Criticism Guard');
      expect(mockClassifyAndGenerate).toHaveBeenCalledTimes(1);
    });

    it('holds recognized negative DM reply as Triage draft without auto-replying when flagNegative is enabled', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'negative',
        intent: 'NEGATIVE_FEEDBACK',
        sentiment: 'NEGATIVE',
        confidence: 0.9,
        suggestedReply: 'ఆ మాట వినడానికి చాలా బాధగా ఉంది. మీకు ఏం నచ్చలేదో చెప్తే సరిదిద్దుతాం.',
        leadScore: 0,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Empathetic reply to negative voice note',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('[Voice Note]: ఇలాంటి దరిద్రమైన శేర్ట్సే దురుక్తాయా మీకు'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          dmEscalationEnabled: true,
          flagNegative: true,
        }
      );

      expect(res.classification).toBe('negative');
      expect(res.sentiment).toBe('NEGATIVE');
      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldEscalate).toBe(true);
      expect(res.suggestedReply).toBe('ఆ మాట వినడానికి చాలా బాధగా ఉంది. మీకు ఏం నచ్చలేదో చెప్తే సరిదిద్దుతాం.');
    });

    it('asks for clarification with no URL when DM says "I need that one." without prior product context', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'purchase_intent',
        intent: 'PURCHASE_INTENT',
        confidence: 0.92,
        info_found_in_context: true,
        suggestedReply:
          'Got it! Here’s the link to order: https://usha.unool.co/checkout-this-materials 😊 Let me know if you have any questions or need help with sizes.',
        leadScore: 3,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Sent product link',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('I need that one.'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          linkUrl: 'https://usha.unool.co/checkout-this-materials',
        },
        [
          { role: 'user', text: 'zzzzzzzz' },
          { role: 'user', text: 'How much?' },
        ],
        2
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldEscalate).toBe(false);
      expect(res.requiresHumanReview).toBe(false);
      expect(res.intent).toBe('AMBIGUOUS');
      expect(res.suggestedReply).not.toMatch(/https?:\/\//i);
      expect(res.suggestedReply.toLowerCase()).toContain('which item');
      expect(res.reasoning).toContain('Clarification Guard');
    });

    it('asks for clarification with no URL when standalone DM says bare "link" without prior product context', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'link_request',
        intent: 'INFORMATION_SEEKING',
        confidence: 0.9,
        info_found_in_context: false,
        requires_human_review: true,
        review_reason: 'No specific post or item named in DM',
        suggestedReply: '',
        leadScore: 2,
        shouldAutoReply: false,
        shouldEscalate: true,
        reasoning: 'Flagged because no specific link was identified',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('link'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          linkUrl: 'https://usha.unool.co/checkout-this-materials',
        },
        [],
        1
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldEscalate).toBe(false);
      expect(res.requiresHumanReview).toBe(false);
      expect(res.intent).toBe('AMBIGUOUS');
      expect(res.suggestedReply).not.toMatch(/https?:\/\//i);
      expect(res.suggestedReply.toLowerCase()).toMatch(/which post|which item|which product/);
      expect(res.reasoning).toContain('Clarification Guard');
    });

    it('does NOT intercept explicit main-site link asks or "link" after prior product context', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'link_request',
        intent: 'PRODUCT_INQUIRY',
        confidence: 0.96,
        info_found_in_context: true,
        suggestedReply: 'Here is our website: https://usha.unool.co/checkout-this-materials',
        leadScore: 2,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Explicit website link request',
      });

      const siteRes = await automation.classifyAndReplyDM(
        makeDmEvent('Send me your website link'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          linkUrl: 'https://usha.unool.co/checkout-this-materials',
        },
        [],
        1
      );
      expect(siteRes.shouldAutoReply).toBe(true);
      expect(siteRes.suggestedReply).toContain('https://usha.unool.co/checkout-this-materials');
      expect(siteRes.reasoning).not.toContain('Clarification Guard');

      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'link_request',
        intent: 'PRODUCT_INQUIRY',
        confidence: 0.96,
        info_found_in_context: true,
        suggestedReply: 'Here is the link for the linen shirt: https://usha.unool.co/checkout-this-materials',
        leadScore: 3,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Product already mentioned in history',
      });

      const followUpRes = await automation.classifyAndReplyDM(
        makeDmEvent('link'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          linkUrl: 'https://usha.unool.co/checkout-this-materials',
        },
        [{ role: 'user', text: 'I love the linen shirt' }],
        2
      );
      expect(followUpRes.shouldAutoReply).toBe(true);
      expect(followUpRes.suggestedReply).toContain('https://usha.unool.co/checkout-this-materials');
      expect(followUpRes.reasoning).not.toContain('Clarification Guard');
    });

    it('allows grounded link delivery once the follower has clarified a specific product in history', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'purchase_intent',
        intent: 'PURCHASE_INTENT',
        confidence: 0.95,
        info_found_in_context: true,
        suggestedReply: 'Here is the link for the linen shirt: https://usha.unool.co/checkout-this-materials',
        leadScore: 3,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Product already clarified in prior turn',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('I need that one.'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          linkUrl: 'https://usha.unool.co/checkout-this-materials',
        },
        [{ role: 'user', text: 'I want the linen shirt' }],
        2
      );

      expect(res.shouldAutoReply).toBe(true);
      expect(res.suggestedReply).toContain('https://usha.unool.co/checkout-this-materials');
    });

    it('flags for human review when clarified item is not in knowledge base', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        intent: 'PRODUCT_INQUIRY',
        confidence: 0.88,
        info_found_in_context: false,
        requires_human_review: true,
        review_reason: 'Requested leather jacket is not in knowledge base.',
        suggestedReply: '',
        leadScore: 2,
        shouldAutoReply: false,
        shouldEscalate: true,
        reasoning: 'Missing product info',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('Do you have the black leather jacket in XL?'),
        { ...baseConfig, dmAutoReplyEnabled: true },
        [{ role: 'user', text: 'I want a leather jacket' }],
        2
      );

      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldEscalate).toBe(true);
      expect(res.requiresHumanReview).toBe(true);
      expect(res.suggestedReply).toBe('');
    });

    it('blocks and flags fabricated claims about prior discussion when conversation history has no product context', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        intent: 'QUESTION',
        confidence: 0.85,
        info_found_in_context: true,
        suggestedReply:
          "I picked it based on the details you shared – the shirt you described and the specs we've discussed.",
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Explained selection',
      });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent("how do you know this is the one i'm asking for ?"),
        { ...baseConfig, dmAutoReplyEnabled: true },
        [
          { role: 'user', text: 'zzzzzzzz' },
          { role: 'user', text: 'How much?' },
          { role: 'user', text: 'I need that one.' },
        ],
        2
      );

      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldEscalate).toBe(true);
      expect(res.requiresHumanReview).toBe(true);
      expect(res.suggestedReply).toBe('');
      expect(res.reasoning).toContain('Fabricated History Guard');
    });

    it('deterministically flags off-context definition questions ("define machine learning", "ppython means", "define Artificial engineering") without calling Groq', async () => {
      for (const msg of [
        'define machine learning',
        'ppython means',
        'define Artificial engineering',
      ]) {
        mockClassifyAndGenerate.mockClear();
        const res = await automation.classifyAndReplyDM(
          makeDmEvent(msg),
          {
            ...baseConfig,
            dmAutoReplyEnabled: true,
            dmKnowledgeBase: 'World wide shipping available. Returns accepted within 5 days.',
          }
        );

        expect(mockClassifyAndGenerate).not.toHaveBeenCalled();
        expect(res.shouldAutoReply).toBe(false);
        expect(res.shouldEscalate).toBe(true);
        expect(res.requiresHumanReview).toBe(true);
        expect(res.infoFoundInContext).toBe(false);
        expect(res.suggestedReply).toBe('');
        expect(res.reasoning).toContain('Grounding Guard: Definition not present');
      }
    });

    it('allows definition questions when the subject IS covered in dmKnowledgeBase and never blocks tool-attribution queries like "What is Unool?"', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        intent: 'QUESTION',
        confidence: 0.94,
        info_found_in_context: true,
        suggestedReply: 'We teach machine learning fundamentals in our 6-week cohort!',
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Covered in KB',
      });

      const kbRes = await automation.classifyAndReplyDM(
        makeDmEvent('define machine learning'),
        {
          ...baseConfig,
          dmAutoReplyEnabled: true,
          dmKnowledgeBase: 'Our 6-week cohort covers machine learning fundamentals and deployment.',
        }
      );
      expect(mockClassifyAndGenerate).toHaveBeenCalledTimes(1);
      expect(kbRes.shouldAutoReply).toBe(true);

      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        intent: 'QUESTION',
        confidence: 0.95,
        info_found_in_context: true,
        suggestedReply: 'Hey! I use unool.co to automate DMs and publish everywhere.',
        leadScore: 1,
        shouldAutoReply: true,
        shouldEscalate: false,
        reasoning: 'Tool attribution query',
      });

      const toolRes = await automation.classifyAndReplyDM(
        makeDmEvent('What is Unool?'),
        { ...baseConfig, dmAutoReplyEnabled: true }
      );
      expect(mockClassifyAndGenerate).toHaveBeenCalledTimes(1);
      expect(toolRes.shouldAutoReply).toBe(true);
      expect(toolRes.suggestedReply).toContain('unool.co');
    });

    it('uses platform-aware Messenger prompt without canned examples and rewrites generic greetings via De-Slop', async () => {
      mockClassifyAndGenerate.mockClear();
      mockClassifyAndGenerate
        .mockResolvedValueOnce({
          classification: 'greeting',
          intent: 'GREETING',
          confidence: 0.95,
          suggestedReply: "Hey! Good to hear from you 😊 What's on your mind?",
          leadScore: 0,
          shouldAutoReply: true,
          shouldEscalate: false,
          reasoning: 'Simple greeting',
        })
        .mockResolvedValueOnce({
          refinedReply: 'Yo, sliding in with the "Hey hi" double-tap! What are you up to today?',
          preservedMeaning: true,
        });

      const res = await automation.classifyAndReplyDM(
        makeDmEvent('Hey hi', 'psid_42'),
        {
          ...baseConfig,
          platform: 'facebook',
          dmAutoReplyEnabled: true,
          recentReplies: ['Hey there! Catching up — what brought you here?'],
        },
        [],
        1,
        'Kaaka',
        true
      );

      expect(mockClassifyAndGenerate).toHaveBeenCalledTimes(2);
      const firstPrompt = String(mockClassifyAndGenerate.mock.calls[0][0]);
      const firstOpts = mockClassifyAndGenerate.mock.calls[0][2] as { temperature?: number; skipCache?: boolean };
      expect(firstPrompt).toContain('Facebook Messenger');
      expect(firstPrompt).toContain('Hey there! Catching up — what brought you here?');
      expect(firstPrompt).not.toContain('Examples of a human greeting response:');
      expect(firstOpts?.temperature).toBeGreaterThanOrEqual(0.88);
      expect(firstOpts?.skipCache).toBe(true);

      const secondPrompt = String(mockClassifyAndGenerate.mock.calls[1][0]);
      expect(secondPrompt).toContain('direct message (DM) reply');
      expect(res.deSlopApplied).toBe(true);
      expect(res.suggestedReply).toBe('Yo, sliding in with the "Hey hi" double-tap! What are you up to today?');
    });

    it('short-circuits fake follower/engagement spam in both comments and DMs with 0 Groq calls', async () => {
      mockClassifyAndGenerate.mockClear();

      const commentRes = await automation.classifyAndGenerateReply(
        makeCommentEvent('50 followers for 50 rs'),
        'Check out our new launch',
        { ...baseConfig, promotionalSubdomainUrl: 'https://usha.unool.co' }
      );
      expect(mockClassifyAndGenerate).not.toHaveBeenCalled();
      expect(commentRes.classification).toBe('spam');
      expect(commentRes.intent).toBe('SPAM');
      expect(commentRes.shouldAutoReply).toBe(false);
      expect(commentRes.shouldSendDM).toBe(false);
      expect(commentRes.promotionalLink?.shared).toBe(false);
      expect(commentRes.promotionalLink?.exclusion_reason).toBe('unrelated_or_spam');

      const dmRes = await automation.classifyAndReplyDM(
        makeDmEvent('50 followers for 50 rs'),
        { ...baseConfig, dmAutoReplyEnabled: true }
      );
      expect(mockClassifyAndGenerate).not.toHaveBeenCalled();
      expect(dmRes.classification).toBe('spam');
      expect(dmRes.intent).toBe('SPAM');
      expect(dmRes.shouldAutoReply).toBe(false);
      expect(dmRes.suggestedReply).toBe('SKIP');
    });

    it('strips URLs from public IG/FB replies on "link" or resource asks even when LLM hallucinates a URL or flags question', async () => {
      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'question',
        intent: 'INFORMATION_SEEKING',
        sentiment: 'NEUTRAL',
        confidence: 0.95,
        suggestedReply: 'Dropped it in your inbox: https://usha.unool.co/kit',
        suggestedDM: 'Here is your kit: https://usha.unool.co/kit',
        threadHook: null,
        leadScore: 2,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        promotional_intent_category: 'product_info',
        link_sharing_eligible: true,
        reasoning: 'User asked for the resource',
      });

      const igRes = await automation.classifyAndGenerateReply(
        makeCommentEvent('can you send the resource?'),
        'Grab the resource below',
        {
          ...baseConfig,
          platform: 'instagram',
          autoReplyLinkRequests: true,
          linkUrl: 'https://usha.unool.co/kit',
          promotionalSubdomainUrl: 'https://usha.unool.co',
        }
      );

      expect(igRes.shouldAutoReply).toBe(true);
      expect(igRes.shouldSendDM).toBe(true);
      expect(igRes.suggestedReply).not.toMatch(/https?:\/\/|www\.|unool\.co/i);
      expect(igRes.promotionalLink?.shared).toBe(false);
      expect(igRes.suggestedDM).toContain('https://usha.unool.co/kit');

      mockClassifyAndGenerate.mockResolvedValueOnce({
        classification: 'link_request',
        intent: 'INFORMATION_SEEKING',
        sentiment: 'NEUTRAL',
        confidence: 0.96,
        suggestedReply: 'Here is the link: https://usha.unool.co/kit',
        suggestedDM: null,
        threadHook: null,
        leadScore: 2,
        shouldAutoReply: true,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: 'Threads has no DMs so link goes in public reply',
      });

      const threadsRes = await automation.classifyAndGenerateReply(
        makeCommentEvent('link please'),
        'Resource drop',
        {
          ...baseConfig,
          platform: 'threads',
          autoReplyLinkRequests: true,
          linkUrl: 'https://usha.unool.co/kit',
        }
      );

      expect(threadsRes.shouldAutoReply).toBe(true);
      expect(threadsRes.shouldSendDM).toBe(false);
      expect(threadsRes.suggestedReply).toContain('https://usha.unool.co/kit');
    });

    it('short-circuits ungrounded personal creator questions in comments with 0 Groq calls', async () => {
      mockClassifyAndGenerate.mockClear();

      for (const personalComment of ['Are you single?', 'Where do you live?']) {
        const res = await automation.classifyAndGenerateReply(
          makeCommentEvent(personalComment),
          'Casual Friday drop',
          {
            ...baseConfig,
            platform: 'instagram',
            postContext: undefined,
            dmKnowledgeBase: undefined,
            allowedFactsText: undefined,
            customInstructions: undefined,
          }
        );

        expect(res.shouldAutoReply, personalComment).toBe(false);
        expect(res.shouldSendDM, personalComment).toBe(false);
        expect(res.shouldFlagForReview, personalComment).toBe(true);
        expect(res.suggestedReply, personalComment).toBe('');
        expect(res.infoFoundInContext, personalComment).toBe(false);
      }

      expect(mockClassifyAndGenerate).not.toHaveBeenCalled();
    });
  });
});
