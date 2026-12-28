import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGenerateObject } = vi.hoisted(() => ({
  mockGenerateObject: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

vi.mock('@/lib/ai/providers/GroqProvider', () => ({
  GroqProvider: class {
    async generateObject(...args: unknown[]) {
      return mockGenerateObject(...args);
    }
  },
}));

vi.mock('@/lib/ai/engines/ContentHumanizer', () => ({
  ContentHumanizer: {
    humanize: (text: string) => ({ humanized: text }),
  },
}));

vi.mock('@/lib/services/automation/echoTracker', () => ({
  recordAutomatedOutboundMid: vi.fn(),
}));

import {
  classifyStoryEmojiReaction,
  extractStoryTextSummary,
  classifyAndReplyStoryMessage,
  type ResolvedStoryContext,
} from '../storyEngagement';
import { InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';

describe('Story Engagement Engine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('classifyStoryEmojiReaction', () => {
    it('classifies positive emoji reactions accurately', () => {
      for (const input of ['❤️', '🔥', '🙌', '😂😂', '😍✨', '💯']) {
        const res = classifyStoryEmojiReaction(input);
        expect(res.isEmojiOnly).toBe(true);
        expect(res.sentiment).toBe('positive');
      }
    });

    it('classifies negative emoji reactions accurately', () => {
      for (const input of ['😡', '👎', '🤮', '😠', '🤬', '🙄']) {
        const res = classifyStoryEmojiReaction(input);
        expect(res.isEmojiOnly).toBe(true);
        expect(res.sentiment).toBe('negative');
      }
    });

    it('treats mixed positive + negative emojis as negative (safety-first)', () => {
      const res = classifyStoryEmojiReaction('🔥👎');
      expect(res.isEmojiOnly).toBe(true);
      expect(res.sentiment).toBe('negative');
    });

    it('handles Meta localized Story quick-reaction wrapper strings', () => {
      const pos = classifyStoryEmojiReaction('Reacted 😍 to your story');
      expect(pos.isEmojiOnly).toBe(true);
      expect(pos.sentiment).toBe('positive');

      const neg = classifyStoryEmojiReaction('Reacted 😡 to your story');
      expect(neg.isEmojiOnly).toBe(true);
      expect(neg.sentiment).toBe('negative');

      const liked = classifyStoryEmojiReaction('Liked your story');
      expect(liked.isEmojiOnly).toBe(true);
      expect(liked.sentiment).toBe('positive');
    });

    it('returns isEmojiOnly=false for Story text messages', () => {
      expect(classifyStoryEmojiReaction('Excellent').isEmojiOnly).toBe(false);
      expect(classifyStoryEmojiReaction('Love this ❤️').isEmojiOnly).toBe(false);
      expect(classifyStoryEmojiReaction('???').isEmojiOnly).toBe(false);
      expect(classifyStoryEmojiReaction('').isEmojiOnly).toBe(false);
    });

    it('marks unrecognized emojis as ambiguous', () => {
      const res = classifyStoryEmojiReaction('🪑');
      expect(res.isEmojiOnly).toBe(true);
      expect(res.sentiment).toBe('ambiguous');
    });
  });

  describe('extractStoryTextSummary', () => {
    it('reads Story title, custom context note, and ordered visible text layers', () => {
      const summary = extractStoryTextSummary(
        'Autumn Roast Launch',
        [
          {
            orderIndex: 0,
            sourceMediaType: 'image',
            layers: [
              { id: 'l2', type: 'text', role: 'cta', text: 'Tap to order', zIndex: 3, visible: true },
              { id: 'l1', type: 'text', role: 'headline', text: 'Our darkest roast is back', zIndex: 1, visible: true },
              { id: 'l3', type: 'text', role: 'body', text: 'Hidden note', zIndex: 2, visible: false },
            ] as any,
          },
        ],
        {
          enabled: true,
          positiveReactionEmoji: '❤️',
          customReactions: [],
          flagNegativeReactions: true,
          autoReplyStoryMessages: true,
          flagNegativeMessages: true,
          storyContextSummary: 'Limited batch drops Friday at 9am',
        }
      );

      expect(summary).toContain('Title: Autumn Roast Launch');
      expect(summary).toContain('Limited batch drops Friday at 9am');
      expect(summary).toContain('[headline] Our darkest roast is back');
      expect(summary).toContain('[cta] Tap to order');
      expect(summary).not.toContain('Hidden note');
      expect(summary.indexOf('Our darkest roast is back')).toBeLessThan(summary.indexOf('Tap to order'));
    });
  });

  describe('classifyAndReplyStoryMessage', () => {
    const storyContext: ResolvedStoryContext = {
      foundInUnool: true,
      storyDraftId: 'draft-1',
      storyMediaId: 'story-media-123',
      storyTitle: 'Autumn Roast Launch',
      storyContentSummary: 'Title: Autumn Roast Launch\nSlide 1: [headline] Single-origin beans roasted fresh',
      engagementConfig: {
        enabled: true,
        positiveReactionEmoji: '🔥',
        customReactions: [],
        flagNegativeReactions: true,
        autoReplyStoryMessages: true,
        flagNegativeMessages: true,
      },
    };

    it('uses Story-specific context & prompt and returns warm contextual reply for "Excellent"', async () => {
      mockGenerateObject.mockResolvedValue({
        ok: true,
        value: {
          sentiment: 'positive',
          intent: 'story_compliment',
          confidence: 0.96,
          suggestedReply: 'So glad you loved the Autumn Roast reveal! Really pumped to share these fresh beans with you ☕',
          shouldAutoReply: true,
          shouldFlagForTriage: false,
          leadScore: 1,
          reasoning: 'Viewer praised the Autumn Roast launch story directly.',
        },
      });

      const res = await classifyAndReplyStoryMessage({
        groqApiKey: 'gsk_test',
        dmEvent: {
          messageId: 'm_1',
          senderId: 'user_1',
          senderUsername: 'alex',
          text: 'Excellent',
          timestamp: new Date().toISOString(),
          storyId: 'story-media-123',
        },
        storyContext,
        brandUsername: 'roastclub',
      });

      const promptSent = mockGenerateObject.mock.calls[0][0] as string;
      expect(promptSent).toContain('Single-origin beans roasted fresh');
      expect(promptSent).toContain("What's catching your eye?");
      expect(promptSent).toContain('THIS IS A STORY REPLY — NOT A COLD DM OR SALES FUNNEL');
      expect(res.shouldAutoReply).toBe(true);
      expect(res.shouldFlagForTriage).toBe(false);
      expect(res.suggestedReply).toContain('Autumn Roast');
    });

    it('replaces forbidden generic DM cliché if the LLM emits "what\'s catching your eye"', async () => {
      mockGenerateObject.mockResolvedValue({
        ok: true,
        value: {
          sentiment: 'positive',
          intent: 'compliment',
          confidence: 0.9,
          suggestedReply: "Hey! Thanks — what's catching your eye?",
          shouldAutoReply: true,
          shouldFlagForTriage: false,
          leadScore: 0,
          reasoning: 'Complimented story',
        },
      });

      const res = await classifyAndReplyStoryMessage({
        groqApiKey: 'gsk_test',
        dmEvent: {
          messageId: 'm_2',
          senderId: 'user_1',
          text: 'Excellent',
          timestamp: new Date().toISOString(),
        },
        storyContext,
      });

      expect(res.usedClichéFallback).toBe(true);
      expect(res.suggestedReply.toLowerCase()).not.toContain('catching your eye');
      expect(res.suggestedReply).toContain('Autumn Roast Launch');
    });

    it('flags negative Story messages for Triage Queue with auto-reply disabled', async () => {
      const res = await classifyAndReplyStoryMessage({
        groqApiKey: 'gsk_test',
        dmEvent: {
          messageId: 'm_3',
          senderId: 'user_2',
          text: 'This is awful, total waste of money',
          timestamp: new Date().toISOString(),
        },
        storyContext,
      });

      expect(res.sentiment).toBe('negative');
      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldFlagForTriage).toBe(true);
      expect(res.suggestedReply).toBe('');
      expect(mockGenerateObject).not.toHaveBeenCalled();
    });

    it('flags personal creator questions with 0 Groq calls when no Story context or Knowledge Repository is set', async () => {
      const unknownStoryContext: ResolvedStoryContext = {
        foundInUnool: false,
        storyMediaId: 'story-external-1',
        storyTitle: 'Instagram Story',
        storyContentSummary: '',
        engagementConfig: {
          enabled: true,
          positiveReactionEmoji: '❤️',
          customReactions: [],
          flagNegativeReactions: true,
          autoReplyStoryMessages: true,
          flagNegativeMessages: true,
        },
      };

      const res = await classifyAndReplyStoryMessage({
        groqApiKey: 'gsk_test',
        dmEvent: {
          messageId: 'm_personal_story',
          senderId: 'user_3',
          text: 'Where are u',
          timestamp: new Date().toISOString(),
        },
        storyContext: unknownStoryContext,
      });

      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldFlagForTriage).toBe(true);
      expect(res.suggestedReply).toBe('');
      expect(mockGenerateObject).not.toHaveBeenCalled();
    });

    it('stops and flags Story replies when info_found_in_context is false or reply fabricates personal location', async () => {
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          sentiment: 'question',
          intent: 'story_question',
          confidence: 0.9,
          info_found_in_context: false,
          requires_human_review: true,
          suggestedReply: 'Maybe next week!',
          shouldAutoReply: true,
          shouldFlagForTriage: false,
          leadScore: 1,
          reasoning: 'Not covered in Story context.',
        },
      });

      const missingRes = await classifyAndReplyStoryMessage({
        groqApiKey: 'gsk_test',
        dmEvent: {
          messageId: 'm_missing_story',
          senderId: 'user_4',
          text: 'When does it ship to Tokyo?',
          timestamp: new Date().toISOString(),
        },
        storyContext,
      });
      expect(missingRes.shouldAutoReply).toBe(false);
      expect(missingRes.shouldFlagForTriage).toBe(true);
      expect(missingRes.suggestedReply).toBe('');

      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          sentiment: 'question',
          intent: 'location_reply',
          confidence: 0.94,
          info_found_in_context: true,
          requires_human_review: false,
          suggestedReply: "Hey! I'm in my tiny Mumbai studio roasting beans.",
          shouldAutoReply: true,
          shouldFlagForTriage: false,
          leadScore: 0,
          reasoning: 'Model hallucinated studio location.',
        },
      });

      const hallucinatedRes = await classifyAndReplyStoryMessage({
        groqApiKey: 'gsk_test',
        dmEvent: {
          messageId: 'm_halluc_story',
          senderId: 'user_5',
          text: 'Which studio',
          timestamp: new Date().toISOString(),
        },
        storyContext,
      });
      expect(hallucinatedRes.shouldAutoReply).toBe(false);
      expect(hallucinatedRes.shouldFlagForTriage).toBe(true);
      expect(hallucinatedRes.suggestedReply).toBe('');
      expect(hallucinatedRes.reasoning).toContain('Ungrounded personal or location claim');
    });
  });

  describe('InstagramCommentAutomation.sendMessageReaction', () => {
    it('sends native Meta sender_action=react with reaction=love for heart emoji', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ recipient_id: 'igsid_1' }), { status: 200 })
      );

      const automation = new InstagramCommentAutomation('gsk_test');
      const res = await automation.sendMessageReaction(
        'IGAA_test_token',
        'ig_biz_1',
        'igsid_1',
        'mid_in_1',
        '❤️'
      );

      expect(res.ok).toBe(true);
      expect(res.mode).toBe('native_reaction');
      const [, init] = fetchSpy.mock.calls[0];
      const payload = JSON.parse(String(init?.body));
      expect(payload.sender_action).toBe('react');
      expect(payload.payload).toEqual({ message_id: 'mid_in_1', reaction: 'love' });
      fetchSpy.mockRestore();
    });

    it('falls back to emoji_dm_reply with ❤️ when Meta rejects native love reaction (HTTP 400)', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('Unsupported sender_action', { status: 400 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message_id: 'mid_heart_fallback_1' }), { status: 200 })
        );

      const automation = new InstagramCommentAutomation('gsk_test');
      const res = await automation.sendMessageReaction(
        'IGAA_test_token',
        'ig_biz_1',
        'igsid_1',
        'mid_in_heart',
        '❤️'
      );

      expect(res.ok).toBe(true);
      expect(res.mode).toBe('emoji_dm_reply');
      expect(res.reactionSent).toBe('❤️');
      expect(res.fallbackFromNative).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      fetchSpy.mockRestore();
    });

    it('delivers custom non-heart emoji as emoji_dm_reply when custom native flag is off (default)', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ message_id: 'mid_emoji_dm_1' }), { status: 200 })
      );

      const automation = new InstagramCommentAutomation('gsk_test');
      const res = await automation.sendMessageReaction(
        'IGAA_test_token',
        'ig_biz_1',
        'igsid_1',
        'mid_in_2',
        '🔥',
        { allowCustomNativeReaction: false }
      );

      expect(res.ok).toBe(true);
      expect(res.mode).toBe('emoji_dm_reply');
      expect(res.reactionSent).toBe('🔥');
      const [, init] = fetchSpy.mock.calls[0];
      const payload = JSON.parse(String(init?.body));
      expect(payload.message).toEqual({ text: '🔥' });
      fetchSpy.mockRestore();
    });

    it('skips DM text reply fallback when allowDmFallback=false and native react fails', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('Unsupported sender_action', { status: 400 }));

      const automation = new InstagramCommentAutomation('gsk_test');
      const res = await automation.sendMessageReaction(
        'IGAA_test_token',
        'ig_biz_1',
        'igsid_1',
        'mid_in_heart_no_dm',
        '❤️',
        { allowDmFallback: false }
      );

      expect(res.ok).toBe(false);
      expect(res.mode).toBe('native_reaction');
      expect(res.fallbackFromNative).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      fetchSpy.mockRestore();
    });
  });

  describe('InstagramCommentAutomation.classifyAndReplyDM emoji-only guard', () => {
    it('never generates a text DM reply for positive emoji-only reactions', async () => {
      const automation = new InstagramCommentAutomation('gsk_test');
      for (const emoji of ['❤️', '😍', '🔥']) {
        const res = await automation.classifyAndReplyDM(
          {
            messageId: `mid_${emoji}`,
            senderId: 'igsid_1',
            text: emoji,
            timestamp: new Date().toISOString(),
          },
          {
            enabled: true,
            dmAutoReplyEnabled: true,
            autoReplyPositive: true,
            autoReplyQuestions: true,
            autoReplyLinkRequests: true,
            autoReplyPurchaseIntent: true,
            flagNegative: true,
            flagSpam: true,
            maxRepliesPerHour: 30,
            jitterMinSeconds: 2,
            jitterMaxSeconds: 5,
            threadChainingEnabled: false,
            linkUrl: null,
          }
        );
        expect(res.shouldAutoReply).toBe(false);
        expect(res.suggestedReply).toBe('');
      }
      expect(mockGenerateObject).not.toHaveBeenCalled();
    });

    it('flags negative emoji-only reactions without generating a text DM reply', async () => {
      const automation = new InstagramCommentAutomation('gsk_test');
      const res = await automation.classifyAndReplyDM(
        {
          messageId: 'mid_neg',
          senderId: 'igsid_1',
          text: '😡',
          timestamp: new Date().toISOString(),
        },
        {
          enabled: true,
          dmAutoReplyEnabled: true,
          autoReplyPositive: true,
          autoReplyQuestions: true,
          autoReplyLinkRequests: true,
          autoReplyPurchaseIntent: true,
          flagNegative: true,
          flagSpam: true,
          maxRepliesPerHour: 30,
          jitterMinSeconds: 2,
          jitterMaxSeconds: 5,
          threadChainingEnabled: false,
          linkUrl: null,
        }
      );
      expect(res.classification).toBe('negative');
      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldEscalate).toBe(true);
      expect(res.suggestedReply).toBe('');
      expect(mockGenerateObject).not.toHaveBeenCalled();
    });
  });
});
