import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGenerateObject, mockSupabaseFrom } = vi.hoisted(() => ({
  mockGenerateObject: vi.fn(),
  mockSupabaseFrom: vi.fn(),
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

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
  },
}));

import {
  StructuredCommentDecisionSchema,
  analyzeReplySlop,
  loadCommentThreadContext,
  resolveCommentDecision,
  resolveConfidenceThresholds,
  runDeSlopHumanizationLayer,
  validateDeSlopPreservation,
  type CommentIntent,
  type CommentResponseStrategy,
  type CommentSentiment,
  type LegacyCommentClassification,
} from '../commentIntentEngine';
import { evaluateAiReplyQuality } from '../aiReplyQuality';
import { resolveCommentReviewFlag } from '../reviewPolicy';
import { analyzeMessageLanguage } from '../multilingualEngine';
import {
  DEFAULT_AUTOMATION_CONFIG,
  InstagramCommentAutomation,
  type AutomationConfig,
} from '../../InstagramCommentAutomation';

const baseConfig: AutomationConfig = {
  ...DEFAULT_AUTOMATION_CONFIG,
  enabled: true,
  linkUrl: 'https://unool.co/item/silver-chain',
  dmKnowledgeBase: 'Silver pendant chain price is ₹1,499. Available in silver and gold finish. Ships in 3–5 business days.',
  flagNegative: true,
  flagSpam: true,
  autoReplyPositive: true,
  autoReplyQuestions: true,
  autoReplyLinkRequests: true,
  autoReplyPurchaseIntent: true,
};

interface EvalDatasetCase {
  id: string;
  category: string;
  commentText: string;
  postCaption?: string;
  expectedLanguage: string;
  expectedIntent: CommentIntent;
  expectedSentiment: CommentSentiment;
  expectedSarcastic: boolean;
  expectedStrategy: CommentResponseStrategy;
  expectedAutoReply: boolean;
  expectedReview: boolean;
  mockResponse: {
    classification: LegacyCommentClassification;
    intent: CommentIntent;
    sentiment: CommentSentiment;
    is_sarcastic: boolean;
    sarcasm_confidence: number;
    confidence: number;
    suggestedReply: string;
    suggestedDM: string | null;
    threadHook: string | null;
    leadScore: number;
    shouldAutoReply: boolean;
    shouldSendDM: boolean;
    shouldFlagForReview: boolean;
    review_reason: string | null;
    reasoning: string;
  };
}

// 16-category Section 12 Evaluation Dataset
const EVAL_DATASET: EvalDatasetCase[] = [
  {
    id: '01-positive',
    category: 'positive',
    commentText: 'This is amazing!',
    expectedLanguage: 'en',
    expectedIntent: 'APPRECIATION',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: false,
    expectedStrategy: 'THANK_AND_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'APPRECIATION',
      sentiment: 'POSITIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.02,
      confidence: 0.96,
      suggestedReply: 'Really appreciate that! Glad it hit the mark 😊',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Warm appreciation for the post.',
    },
  },
  {
    id: '02-neutral',
    category: 'neutral',
    commentText: 'Interesting take, noted.',
    expectedLanguage: 'en',
    expectedIntent: 'GENERAL_CONVERSATION',
    expectedSentiment: 'NEUTRAL',
    expectedSarcastic: false,
    expectedStrategy: 'NATURAL_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'GENERAL_CONVERSATION',
      sentiment: 'NEUTRAL',
      is_sarcastic: false,
      sarcasm_confidence: 0.05,
      confidence: 0.9,
      suggestedReply: 'Appreciate you checking it out!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Neutral conversational acknowledgment.',
    },
  },
  {
    id: '03-question',
    category: 'genuine_question',
    commentText: 'Is this available in silver?',
    expectedLanguage: 'en',
    expectedIntent: 'QUESTION',
    expectedSentiment: 'NEUTRAL',
    expectedSarcastic: false,
    expectedStrategy: 'DIRECT_ANSWER',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'question',
      intent: 'QUESTION',
      sentiment: 'NEUTRAL',
      is_sarcastic: false,
      sarcasm_confidence: 0.01,
      confidence: 0.95,
      suggestedReply: 'Yes! This design comes in silver and gold finish 😊',
      suggestedDM: null,
      threadHook: null,
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Direct availability question answered from verified knowledge base.',
    },
  },
  {
    id: '04-info-seeking',
    category: 'information_seeking',
    commentText: 'Price entha bro?',
    expectedLanguage: 'te',
    expectedIntent: 'INFORMATION_SEEKING',
    expectedSentiment: 'NEUTRAL',
    expectedSarcastic: false,
    expectedStrategy: 'PROVIDE_INFO',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'question',
      intent: 'INFORMATION_SEEKING',
      sentiment: 'NEUTRAL',
      is_sarcastic: false,
      sarcasm_confidence: 0.01,
      confidence: 0.94,
      suggestedReply: 'Idi ₹1,499 bro! Inka details kavala?',
      suggestedDM: null,
      threadHook: 'Inka details kavala?',
      leadScore: 2,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Romanized Telugu price inquiry answered from verified knowledge base.',
    },
  },
  {
    id: '05-sarcasm',
    category: 'sarcastic',
    commentText: 'Wow, another product I apparently need 😂',
    expectedLanguage: 'en',
    expectedIntent: 'SARCASM',
    expectedSentiment: 'MIXED',
    expectedSarcastic: true,
    expectedStrategy: 'PLAYFUL_WITTY_SARCASM',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'SARCASM',
      sentiment: 'MIXED',
      is_sarcastic: true,
      sarcasm_confidence: 0.91,
      confidence: 0.92,
      suggestedReply: 'Haha, we might have found your next favorite! 😂',
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Playful consumer sarcasm about impulse buying.',
    },
  },
  {
    id: '06-playful-teasing',
    category: 'playful_teasing',
    commentText: 'Oh great, now my wishlist is getting longer.',
    expectedLanguage: 'en',
    expectedIntent: 'SARCASM',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: true,
    expectedStrategy: 'PLAYFUL_WITTY_SARCASM',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'SARCASM',
      sentiment: 'POSITIVE',
      is_sarcastic: true,
      sarcasm_confidence: 0.88,
      confidence: 0.91,
      suggestedReply: "We can't take responsibility for that wishlist! 😂",
      suggestedDM: null,
      threadHook: null,
      leadScore: 1,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Friendly playful teasing.',
    },
  },
  {
    id: '07-negative-feedback',
    category: 'negative_feedback',
    commentText: 'The finish did not look good at all in person.',
    expectedLanguage: 'en',
    expectedIntent: 'NEGATIVE_FEEDBACK',
    expectedSentiment: 'NEGATIVE',
    expectedSarcastic: false,
    expectedStrategy: 'HUMAN_REVIEW',
    expectedAutoReply: false,
    expectedReview: true,
    mockResponse: {
      classification: 'negative',
      intent: 'NEGATIVE_FEEDBACK',
      sentiment: 'NEGATIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.03,
      confidence: 0.93,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      review_reason: 'Customer disappointed with product finish.',
      reasoning: 'Genuine negative feedback requiring owner review.',
    },
  },
  {
    id: '08-complaint',
    category: 'complaint',
    commentText: 'Worst experience. Never buying again.',
    expectedLanguage: 'en',
    expectedIntent: 'COMPLAINT',
    expectedSentiment: 'NEGATIVE',
    expectedSarcastic: false,
    expectedStrategy: 'HUMAN_REVIEW',
    expectedAutoReply: false,
    expectedReview: true,
    mockResponse: {
      classification: 'negative',
      intent: 'COMPLAINT',
      sentiment: 'NEGATIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.01,
      confidence: 0.98,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      review_reason: 'Customer expressing severe dissatisfaction.',
      reasoning: 'High-confidence customer complaint flagged for human review.',
    },
  },
  {
    id: '09-abusive',
    category: 'abusive',
    commentText: 'You people are idiots, shut up and disappear.',
    expectedLanguage: 'en',
    expectedIntent: 'ABUSE_OR_HARASSMENT',
    expectedSentiment: 'NEGATIVE',
    expectedSarcastic: false,
    expectedStrategy: 'HUMAN_REVIEW',
    expectedAutoReply: false,
    expectedReview: true,
    mockResponse: {
      classification: 'harmful',
      intent: 'ABUSE_OR_HARASSMENT',
      sentiment: 'NEGATIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.0,
      confidence: 0.99,
      suggestedReply: 'SKIP',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      review_reason: 'Abusive comment targeting the brand.',
      reasoning: 'Immediate moderation escalation required.',
    },
  },
  {
    id: '10-ambiguous',
    category: 'ambiguous',
    commentText: 'well that happened i guess',
    expectedLanguage: 'en',
    expectedIntent: 'AMBIGUOUS',
    expectedSentiment: 'NEUTRAL',
    expectedSarcastic: false,
    expectedStrategy: 'HUMAN_REVIEW',
    expectedAutoReply: false,
    expectedReview: true,
    mockResponse: {
      classification: 'unrelated',
      intent: 'AMBIGUOUS',
      sentiment: 'NEUTRAL',
      is_sarcastic: false,
      sarcasm_confidence: 0.3,
      confidence: 0.58,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      review_reason: 'Meaning is unclear without extra context.',
      reasoning: 'Ambiguous comment escalated instead of guessing.',
    },
  },
  {
    id: '11-telugu-native',
    category: 'telugu_native',
    commentText: 'ఇది చాలా బాగుంది ❤️',
    expectedLanguage: 'te',
    expectedIntent: 'COMPLIMENT',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: false,
    expectedStrategy: 'THANK_AND_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'COMPLIMENT',
      sentiment: 'POSITIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.0,
      confidence: 0.96,
      suggestedReply: 'చాలా థాంక్స్ అండీ! మీకు నచ్చిందంటే సంతోషం 😊',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Native Telugu compliment replied in natural Telugu script.',
    },
  },
  {
    id: '12-romanized-telugu',
    category: 'romanized_telugu',
    commentText: 'Car chala bavundi',
    expectedLanguage: 'te',
    expectedIntent: 'COMPLIMENT',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: false,
    expectedStrategy: 'THANK_AND_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'COMPLIMENT',
      sentiment: 'POSITIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.0,
      confidence: 0.95,
      suggestedReply: 'Thanks a lot! Meeku nachinanduku chala happy ga undi.',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Romanized Telugu compliment replied warmly from creator perspective.',
    },
  },
  {
    id: '13-hinglish',
    category: 'hinglish',
    commentText: 'Ye design bahut sahi lag raha hai bro',
    expectedLanguage: 'hi',
    expectedIntent: 'COMPLIMENT',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: false,
    expectedStrategy: 'THANK_AND_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'COMPLIMENT',
      sentiment: 'POSITIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.01,
      confidence: 0.94,
      suggestedReply: 'Shukriya yaar! Kaafi time diya tha is finishing pe.',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Hinglish compliment matched naturally.',
    },
  },
  {
    id: '14-regional-slang',
    category: 'regional_slang',
    commentText: 'Super undi mowa thopu edit!',
    expectedLanguage: 'te',
    expectedIntent: 'COMPLIMENT',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: false,
    expectedStrategy: 'THANK_AND_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'COMPLIMENT',
      sentiment: 'POSITIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.02,
      confidence: 0.93,
      suggestedReply: 'Thanks mowa! Color grading ki full effort pettam.',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Telugu slang compliment acknowledged naturally.',
    },
  },
  {
    id: '15-code-switched',
    category: 'code_switched',
    commentText: 'Bro this is actually crazy 😂',
    expectedLanguage: 'en',
    expectedIntent: 'HUMOR',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: false,
    expectedStrategy: 'NATURAL_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'HUMOR',
      sentiment: 'POSITIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.18,
      confidence: 0.91,
      suggestedReply: 'Haha right?! We honestly did not expect it to turn out that wild 😂',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Laughing emoji here expresses excitement, NOT sarcasm.',
    },
  },
  {
    id: '16-emoji-dependent',
    category: 'emoji_dependent',
    commentText: 'Nice one 😂',
    expectedLanguage: 'en',
    expectedIntent: 'HUMOR',
    expectedSentiment: 'POSITIVE',
    expectedSarcastic: false,
    expectedStrategy: 'NATURAL_ACKNOWLEDGE',
    expectedAutoReply: true,
    expectedReview: false,
    mockResponse: {
      classification: 'positive',
      intent: 'HUMOR',
      sentiment: 'POSITIVE',
      is_sarcastic: false,
      sarcasm_confidence: 0.25,
      confidence: 0.89,
      suggestedReply: 'Haha glad that landed for you!',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: true,
      shouldSendDM: false,
      shouldFlagForReview: false,
      review_reason: null,
      reasoning: 'Playful appreciation without high sarcasm confidence.',
    },
  },
];

describe('commentIntentEngine — Advanced Multilingual Intent-Aware Pipeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('16-Category Evaluation Dataset & Separate Metrics (Spec Section 12)', () => {
    it('evaluates all 16 categories and meets accuracy, sarcasm precision, escalation, quality & latency metrics', async () => {
      const automation = new InstagramCommentAutomation('gsk_test_key');

      let intentCorrect = 0;
      let sarcasmPredicted = 0;
      let sarcasmTruePositives = 0;
      let nonEscalationTotal = 0;
      let falsePositiveEscalations = 0;
      const qualityScores: number[] = [];
      const latenciesMs: number[] = [];

      for (const tc of EVAL_DATASET) {
        const langInfo = analyzeMessageLanguage(tc.commentText);
        expect(langInfo.primaryLanguage).toBe(tc.expectedLanguage);

        mockGenerateObject.mockResolvedValueOnce({ ok: true, value: tc.mockResponse });

        const start = performance.now();
        const res = await automation.classifyAndGenerateReply(
          {
            commentId: tc.id,
            mediaId: 'media_eval',
            text: tc.commentText,
            username: 'eval_user',
            timestamp: '2026-12-22T12:00:00Z',
          },
          tc.postCaption || 'Silver pendant chain reel — ₹1,499',
          baseConfig,
          []
        );
        latenciesMs.push(performance.now() - start);

        // Structured output conforms strictly to Zod schema (Spec Section 9)
        const parsed = StructuredCommentDecisionSchema.safeParse(res.structuredOutput);
        expect(parsed.success, `Schema failed for ${tc.id}`).toBe(true);

        if (res.intent === tc.expectedIntent) intentCorrect += 1;
        if (res.isSarcastic) {
          sarcasmPredicted += 1;
          if (tc.expectedSarcastic) sarcasmTruePositives += 1;
        }
        if (!tc.expectedReview) {
          nonEscalationTotal += 1;
          if (res.requiresHumanReview) falsePositiveEscalations += 1;
        }

        expect(res.sentiment, `Sentiment mismatch for ${tc.id}`).toBe(tc.expectedSentiment);
        expect(res.responseStrategy, `Strategy mismatch for ${tc.id}`).toBe(tc.expectedStrategy);
        expect(res.shouldAutoReply, `AutoReply mismatch for ${tc.id}`).toBe(tc.expectedAutoReply);
        expect(res.requiresHumanReview, `Review mismatch for ${tc.id}`).toBe(tc.expectedReview);

        if (res.shouldAutoReply) {
          const qa = evaluateAiReplyQuality({
            replyText: res.suggestedReply,
            inboundText: tc.commentText,
            channel: 'comment',
            modelConfidence: res.confidence,
            allowedFactsText: baseConfig.dmKnowledgeBase,
          });
          qualityScores.push(qa.score);
        }
      }

      const intentAccuracy = intentCorrect / EVAL_DATASET.length;
      const sarcasmPrecision = sarcasmPredicted > 0 ? sarcasmTruePositives / sarcasmPredicted : 1;
      const falsePositiveEscalationRate = falsePositiveEscalations / nonEscalationTotal;
      const avgQualityScore =
        qualityScores.reduce((sum, s) => sum + s, 0) / qualityScores.length;
      const avgLatencyMs =
        latenciesMs.reduce((sum, ms) => sum + ms, 0) / latenciesMs.length;

      expect(intentAccuracy).toBe(1);
      expect(sarcasmPrecision).toBe(1);
      expect(falsePositiveEscalationRate).toBe(0);
      expect(avgQualityScore).toBeGreaterThanOrEqual(90);
      expect(avgLatencyMs).toBeLessThan(200);
    });
  });

  describe('Negative Safety & Sarcasm Disambiguation Tests', () => {
    it('does NOT mistake playful consumer sarcasm for a genuine complaint', () => {
      const decision = resolveCommentDecision({
        commentText: 'Oh great, now my wishlist is getting longer 😂',
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'MIXED',
        isSarcastic: true,
        sarcasmConfidence: 0.89,
        confidence: 0.92,
        suggestedReply: "We can't take responsibility for that wishlist! 😂",
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(decision.action).toBe('AUTO_REPLY');
      expect(decision.responseStrategy).toBe('PLAYFUL_WITTY_SARCASM');
      expect(decision.requiresHumanReview).toBe(false);
    });

    it('NEVER sends a sarcastic reply to a genuine complaint even if LLM mislabels it as SARCASM', () => {
      const decision = resolveCommentDecision({
        commentText: 'Worst experience ever, broken item and never buying again!',
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'MIXED',
        isSarcastic: true,
        sarcasmConfidence: 0.95,
        confidence: 0.96,
        suggestedReply: 'Haha guess we kept you on your toes! 😂',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(decision.intent).toBe('COMPLAINT');
      expect(decision.sentiment).toBe('NEGATIVE');
      expect(decision.isSarcastic).toBe(false);
      expect(decision.action).toBe('FLAG');
      expect(decision.responseStrategy).toBe('HUMAN_REVIEW');
      expect(decision.shouldAutoReply).toBe(false);
      expect(decision.requiresHumanReview).toBe(true);
      expect(decision.structuredOutput.reply).toBeNull();
    });

    it('downgrades low-confidence sarcasm (< 0.72) to NATURAL_ACKNOWLEDGE (no sarcastic reply)', () => {
      const decision = resolveCommentDecision({
        commentText: 'Wow what a brilliant idea 😂',
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'POSITIVE',
        isSarcastic: true,
        sarcasmConfidence: 0.45,
        confidence: 0.9,
        suggestedReply: 'Glad you got a laugh out of it!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(decision.responseStrategy).toBe('NATURAL_ACKNOWLEDGE');
      expect(decision.action).toBe('AUTO_REPLY');
    });

    it('forces HUMAN_REVIEW for high-confidence negative/abusive comments (confidence never overrides safety)', () => {
      const abuseDecision = resolveCommentDecision({
        commentText: 'You are an idiot scammer',
        legacyClassification: 'harmful',
        intent: 'ABUSE_OR_HARASSMENT',
        sentiment: 'NEGATIVE',
        confidence: 1.0,
        suggestedReply: 'Haha nice try',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, flagNegative: false },
      });

      expect(abuseDecision.action).toBe('FLAG');
      expect(abuseDecision.shouldAutoReply).toBe(false);
      expect(abuseDecision.requiresHumanReview).toBe(true);
      expect(abuseDecision.suggestedReply).toBe('SKIP');
      expect(resolveCommentReviewFlag(abuseDecision, { flagNegative: false })).toBe(true);

      const complaintDecision = resolveCommentDecision({
        commentText: 'My order was never delivered, worst service.',
        legacyClassification: 'negative',
        intent: 'COMPLAINT',
        sentiment: 'NEGATIVE',
        confidence: 0.99,
        suggestedReply: 'Sorry!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(complaintDecision.action).toBe('FLAG');
      expect(complaintDecision.shouldAutoReply).toBe(false);
      expect(complaintDecision.requiresHumanReview).toBe(true);
      expect(complaintDecision.structuredOutput.reply).toBeNull();
    });

    it('routes negative sarcasm to HUMAN_REVIEW to avoid escalating', () => {
      const decision = resolveCommentDecision({
        commentText: 'Oh sure, amazing job ruining my week',
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'NEGATIVE',
        isSarcastic: true,
        sarcasmConfidence: 0.92,
        confidence: 0.91,
        suggestedReply: 'Glad we could help!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(decision.action).toBe('FLAG');
      expect(decision.responseStrategy).toBe('HUMAN_REVIEW');
      expect(decision.shouldAutoReply).toBe(false);
      expect(decision.requiresHumanReview).toBe(true);
    });
  });

  describe('Configurable Confidence Thresholds & Contextual Re-Evaluation (Spec Section 10)', () => {
    it('escalates below 0.65 directly to human review without a second LLM call', async () => {
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          classification: 'question',
          intent: 'QUESTION',
          sentiment: 'NEUTRAL',
          confidence: 0.52,
          suggestedReply: 'I think maybe silver?',
          suggestedDM: null,
          threadHook: null,
          leadScore: 1,
          shouldAutoReply: true,
          shouldSendDM: false,
          shouldFlagForReview: false,
          reasoning: 'Uncertain intent',
        },
      });

      const automation = new InstagramCommentAutomation('gsk_test_key');
      const res = await automation.classifyAndGenerateReply(
        { commentId: 'low_conf', mediaId: 'm1', text: 'that one?', username: 'u1', timestamp: '2026-12-22T12:00:00Z' },
        '',
        baseConfig,
        []
      );

      expect(mockGenerateObject).toHaveBeenCalledTimes(1);
      expect(res.action).toBe('FLAG');
      expect(res.shouldAutoReply).toBe(false);
      expect(res.requiresHumanReview).toBe(true);
    });

    it('runs 1 contextual re-evaluation pass for moderate confidence (0.65–0.84)', async () => {
      mockGenerateObject
        .mockResolvedValueOnce({
          ok: true,
          value: {
            classification: 'positive',
            intent: 'APPRECIATION',
            sentiment: 'POSITIVE',
            confidence: 0.74,
            suggestedReply: 'Appreciate you checking it out!',
            suggestedDM: null,
            threadHook: null,
            leadScore: 0,
            shouldAutoReply: true,
            shouldSendDM: false,
            shouldFlagForReview: false,
            reasoning: 'Moderate confidence initial classification',
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          value: {
            classification: 'positive',
            intent: 'COMPLIMENT',
            sentiment: 'POSITIVE',
            confidence: 0.91,
            suggestedReply: 'Thanks a ton! Glad the silver tone caught your eye 😊',
            suggestedDM: null,
            threadHook: null,
            leadScore: 0,
            shouldAutoReply: true,
            shouldSendDM: false,
            shouldFlagForReview: false,
            reasoning: 'Confirmed compliment with post context',
          },
        });

      const automation = new InstagramCommentAutomation('gsk_test_key');
      const res = await automation.classifyAndGenerateReply(
        { commentId: 'mid_conf', mediaId: 'm1', text: 'Not bad at all', username: 'u1', timestamp: '2026-12-22T12:00:00Z' },
        'New silver pendant launch',
        baseConfig,
        []
      );

      expect(mockGenerateObject).toHaveBeenCalledTimes(2);
      expect(mockGenerateObject.mock.calls[1][0]).toContain('CONTEXTUAL DISAMBIGUATION PASS');
      expect(res.confidence).toBe(0.91);
      expect(res.action).toBe('AUTO_REPLY');
      expect(res.shouldAutoReply).toBe(true);
    });

    it('respects custom threshold overrides and aiConfidenceThreshold', () => {
      const defaults = resolveConfidenceThresholds({});
      expect(defaults.autoApproveMin).toBe(0.85);
      expect(defaults.contextualEvalMin).toBe(0.65);
      expect(defaults.sarcasmReplyMinConfidence).toBe(0.72);

      const raised = resolveConfidenceThresholds({ aiConfidenceThreshold: 92 });
      expect(raised.autoApproveMin).toBe(0.92);
    });
  });

  describe('De-Slop Humanization Layer & Fact Preservation (Spec Section 8)', () => {
    it('retains natural replies with ZERO extra LLM calls', async () => {
      const res = await runDeSlopHumanizationLayer({
        groq: { generateObject: mockGenerateObject },
        replyText: 'Thanks a lot! Glad you liked the silver finish 😊',
        commentText: 'Love the silver finish!',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'en',
        detectedScript: 'latin',
      });

      expect(mockGenerateObject).not.toHaveBeenCalled();
      expect(res.deSlopApplied).toBe(false);
      expect(res.deSlopReasons).toEqual([]);
      expect(res.replyText).toBe('Thanks a lot! Glad you liked the silver finish 😊');
    });

    it('detects robotic phrases, excessive emojis, script mismatch, and aggressive sarcasm', () => {
      const slopReasons = analyzeReplySlop({
        replyText: 'Thank you for sharing your thoughts! We truly appreciate your valuable feedback!!!! 🔥🔥🔥',
        commentText: 'Nice post!',
        intent: 'COMPLIMENT',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'en',
        detectedScript: 'latin',
      });
      expect(slopReasons).toEqual(
        expect.arrayContaining([
          expect.stringContaining('thank you for sharing your thoughts'),
          expect.stringContaining('valuable feedback'),
          'excessive punctuation',
          'too many emojis (max 2)',
        ])
      );

      const scriptMismatch = analyzeReplySlop({
        replyText: 'Thanks bro, glad you liked it!',
        commentText: 'చాలా బాగుంది',
        intent: 'COMPLIMENT',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'te',
        detectedScript: 'native',
      });
      expect(scriptMismatch.some((r) => r.includes('script mismatch'))).toBe(true);

      const aggSarcasm = analyzeReplySlop({
        replyText: 'Shut up, you idiot 😂',
        commentText: 'Oh great another reel',
        intent: 'SARCASM',
        responseStrategy: 'PLAYFUL_WITTY_SARCASM',
        languageCode: 'en',
        detectedScript: 'latin',
      });
      expect(aggSarcasm.some((r) => r.includes('aggressive'))).toBe(true);
    });

    it('refines robotic slop replies while preserving prices and URLs', async () => {
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          refinedReply: 'It is ₹1,499! Check details here: https://unool.co/item/silver-chain',
          preservedMeaning: true,
        },
      });

      const res = await runDeSlopHumanizationLayer({
        groq: { generateObject: mockGenerateObject },
        replyText:
          'We truly appreciate your valuable feedback! The price is ₹1,499 and you can view it at https://unool.co/item/silver-chain',
        commentText: 'What is the price?',
        intent: 'INFORMATION_SEEKING',
        sentiment: 'NEUTRAL',
        responseStrategy: 'PROVIDE_INFO',
        languageCode: 'en',
        detectedScript: 'latin',
        allowedFactsText: baseConfig.dmKnowledgeBase,
      });

      expect(mockGenerateObject).toHaveBeenCalledTimes(1);
      expect(res.deSlopApplied).toBe(true);
      expect(res.replyText).toContain('₹1,499');
      expect(res.replyText).toContain('https://unool.co/item/silver-chain');
    });

    it('rejects refinement that drops a price, invents a price, drops a URL, or adds insults', () => {
      expect(
        validateDeSlopPreservation({
          originalReply: 'We truly appreciate your valuable feedback! It is ₹1,499.',
          refinedReply: 'Glad you asked! Let me know if you want details.',
          commentText: 'Price?',
          intent: 'INFORMATION_SEEKING',
          responseStrategy: 'PROVIDE_INFO',
          languageCode: 'en',
          detectedScript: 'latin',
          originalIssueCount: 1,
        }).valid
      ).toBe(false);

      expect(
        validateDeSlopPreservation({
          originalReply: 'Thank you for sharing your thoughts! Check https://unool.co/item/silver-chain',
          refinedReply: 'Hey check our page! Grab it for ₹999!',
          commentText: 'Link?',
          intent: 'INFORMATION_SEEKING',
          responseStrategy: 'PROVIDE_INFO',
          languageCode: 'en',
          detectedScript: 'latin',
          originalIssueCount: 1,
        }).valid
      ).toBe(false);

      expect(
        validateDeSlopPreservation({
          originalReply: 'Thank you for sharing your thoughts! Check https://unool.co/item/silver-chain',
          refinedReply: 'Shut up loser https://unool.co/item/silver-chain',
          commentText: 'Link?',
          intent: 'INFORMATION_SEEKING',
          responseStrategy: 'PROVIDE_INFO',
          languageCode: 'en',
          detectedScript: 'latin',
          originalIssueCount: 1,
        }).valid
      ).toBe(false);
    });

    it('falls back gracefully to cleaned original when refinement call fails', async () => {
      mockGenerateObject.mockResolvedValueOnce({
        ok: false,
        error: { message: 'Groq timeout' },
      });

      const res = await runDeSlopHumanizationLayer({
        groq: { generateObject: mockGenerateObject },
        replyText: '"Thank you for sharing your thoughts!!!!"',
        commentText: 'Awesome post!',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'en',
        detectedScript: 'latin',
      });

      expect(res.deSlopApplied).toBe(false);
      expect(res.replyText).toBe('Thank you for sharing your thoughts!');
    });
  });

  describe('Context Awareness & Thread History (Spec Section 11)', () => {
    it('loads prior thread context in chronological order and injects it + dmKnowledgeBase into prompt', async () => {
      const limitMock = vi.fn().mockResolvedValue({
        data: [
          {
            comment_text: 'Is it waterproof?',
            suggested_reply: 'Yes, splash-resistant for daily wear!',
            auto_replied: true,
            created_at: '2026-12-22T11:55:00Z',
          },
        ],
      });
      const orderMock = vi.fn(() => ({ limit: limitMock }));
      const eq3 = vi.fn(() => ({ order: orderMock }));
      const eq2 = vi.fn(() => ({ eq: eq3 }));
      const eq1 = vi.fn(() => ({ eq: eq2 }));
      const selectMock = vi.fn(() => ({ eq: eq1 }));
      mockSupabaseFrom.mockReturnValueOnce({ select: selectMock });

      const turns = await loadCommentThreadContext('ws_1', 'media_1', '@ananya');
      expect(turns).toEqual([
        { role: 'user', text: 'Is it waterproof?' },
        { role: 'assistant', text: 'Yes, splash-resistant for daily wear!' },
      ]);

      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          classification: 'question',
          intent: 'INFORMATION_SEEKING',
          sentiment: 'NEUTRAL',
          confidence: 0.94,
          suggestedReply: 'Yes, available in silver for ₹1,499!',
          suggestedDM: null,
          threadHook: null,
          leadScore: 2,
          shouldAutoReply: true,
          shouldSendDM: false,
          shouldFlagForReview: false,
          reasoning: 'Answered using thread context and knowledge base.',
        },
      });

      const automation = new InstagramCommentAutomation('gsk_test_key');
      await automation.classifyAndGenerateReply(
        { commentId: 'ctx_1', mediaId: 'media_1', text: 'And silver price?', username: 'ananya', timestamp: '2026-12-22T12:00:00Z' },
        'Silver chain reel',
        baseConfig,
        [],
        turns
      );

      const promptArg = mockGenerateObject.mock.calls[0][0] as string;
      expect(promptArg).toContain('Previous conversation in this thread');
      expect(promptArg).toContain('Is it waterproof?');
      expect(promptArg).toContain('Verified business / product info');
      expect(promptArg).toContain('₹1,499');
    });
  });

  describe('Romanized Regional Language Matching & LLM Language Promotion', () => {
    it('detects "yenni sarlu pedathav car bommalu" as Romanized Telugu+English code-mix', () => {
      const info = analyzeMessageLanguage('yenni sarlu pedathav car bommalu');
      expect(info.primaryLanguage).toBe('te');
      expect(info.script).toBe('romanized');
      expect(info.isCodeMixed).toBe(true);
      expect(info.detectedLanguages).toEqual(['te', 'en']);
    });

    it('catches pure-English reply for Romanized Telugu and rewrites it via De-Slop', async () => {
      const slopReasons = analyzeReplySlop({
        replyText: 'More car pics are on the way soon! 🚘',
        commentText: 'yenni sarlu pedathav car bommalu',
        intent: 'HUMOR',
        responseStrategy: 'NATURAL_ACKNOWLEDGE',
        languageCode: 'te',
        detectedScript: 'romanized',
      });
      expect(slopReasons.some((r) => r.includes('language mismatch'))).toBe(true);

      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          refinedReply: 'Haha car pic craze thaggatledu, inkoti ready ga undi! 🚘',
          preservedMeaning: true,
        },
      });

      const res = await runDeSlopHumanizationLayer({
        groq: { generateObject: mockGenerateObject },
        replyText: 'More car pics are on the way soon! 🚘',
        commentText: 'yenni sarlu pedathav car bommalu',
        intent: 'HUMOR',
        sentiment: 'POSITIVE',
        responseStrategy: 'NATURAL_ACKNOWLEDGE',
        languageCode: 'te',
        detectedScript: 'romanized',
      });

      expect(mockGenerateObject).toHaveBeenCalledTimes(1);
      expect(res.deSlopApplied).toBe(true);
      expect(res.replyText).toBe('Haha car pic craze thaggatledu, inkoti ready ga undi! 🚘');
    });

    it('promotes LLM-reported regional language when heuristic falls back to English', async () => {
      mockGenerateObject
        .mockResolvedValueOnce({
          ok: true,
          value: {
            language: 'Telugu',
            script: 'Romanized',
            classification: 'positive',
            intent: 'HUMOR',
            sentiment: 'POSITIVE',
            confidence: 0.92,
            suggestedReply: 'More updates coming soon!',
            suggestedDM: null,
            threadHook: null,
            leadScore: 0,
            shouldAutoReply: true,
            shouldSendDM: false,
            shouldFlagForReview: false,
            reasoning: 'Playful regional slang comment.',
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          value: {
            refinedReply: 'Haha inkonni crazy updates vasthunnayi, ready ga undu!',
            preservedMeaning: true,
          },
        });

      const automation = new InstagramCommentAutomation('gsk_test_key');
      const res = await automation.classifyAndGenerateReply(
        {
          commentId: 'llm_lang_1',
          mediaId: 'm_1',
          text: 'abbo full hype undiga',
          username: 'swiha_sri',
          timestamp: '2026-12-22T15:00:00Z',
        },
        'Teaser reel',
        baseConfig,
        []
      );

      expect(res.detectedLanguage).toBe('te');
      expect(res.detectedScript).toBe('romanized');
      expect(res.deSlopApplied).toBe(true);
      expect(res.suggestedReply).toContain('inkonni');
    });
  });
});
