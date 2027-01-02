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
  buildCommentAutomationTelemetry,
  classifyCommentRootCause,
  detectSocialSpamSignal,
  ensureUnoolCoAttributionReply,
  isPersonalCreatorQuestion,
  isPlayfulNonsenseOrPunctuation,
  isSkippableLowValueComment,
  isToolAttributionQuestion,
  loadCommentThreadContext,
  normalizeUnoolCoBrand,
  pickEnergeticUnoolCoFallback,
  resolveCommentDecision,
  resolveConfidenceThresholds,
  runDeSlopHumanizationLayer,
  validateDeSlopPreservation,
  type CommentIntent,
  type CommentResponseStrategy,
  type CommentSentiment,
  type LegacyCommentClassification,
} from '../commentIntentEngine';
import {
  detectConversationStopSignal,
  evaluateAiReplyQuality,
  isRawJsonOrAnalysisLeak,
} from '../aiReplyQuality';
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

  describe('MULTILINGUAL CONVERSATIONAL INTELLI.txt — Extended Spec Verification', () => {
    it('detects Section 3 code-switched examples including Telugu + Hindi multi-regional mix', () => {
      const cases: Array<{ text: string; expectedLang: string; mustContain: string[]; mixed?: boolean }> = [
        { text: 'Bro product chala bagundi.', expectedLang: 'te', mustContain: ['te', 'en'], mixed: true },
        { text: 'Arey idi super undi!', expectedLang: 'te', mustContain: ['te', 'en'], mixed: true },
        { text: 'Delivery eppudu avutundi?', expectedLang: 'te', mustContain: ['te', 'en'], mixed: true },
        { text: 'Nice ga undi but price konchem ekkuva.', expectedLang: 'te', mustContain: ['te', 'en'], mixed: true },
        { text: 'అబ్బా చాలా బాగుంది bro.', expectedLang: 'te', mustContain: ['te', 'en'], mixed: true },
        { text: 'Itna expensive kyun hai yaar?', expectedLang: 'hi', mustContain: ['hi', 'en'], mixed: true },
        { text: 'This is actually bagundi.', expectedLang: 'te', mustContain: ['te', 'en'], mixed: true },
        { text: 'Too expensive ra.', expectedLang: 'te', mustContain: ['te', 'en'], mixed: true },
        { text: 'Chala bagundi yaar, price kitna hai?', expectedLang: 'hi', mustContain: ['te', 'hi', 'en'], mixed: true },
      ];

      for (const c of cases) {
        const res = analyzeMessageLanguage(c.text);
        if (c.text.includes('Chala bagundi yaar')) {
          expect(res.detectedLanguages).toEqual(expect.arrayContaining(['te', 'hi', 'en']));
        } else {
          expect(res.primaryLanguage, `Failed primary for: ${c.text}`).toBe(c.expectedLang);
          expect(res.detectedLanguages, `Failed langs for: ${c.text}`).toEqual(expect.arrayContaining(c.mustContain));
        }
        if (c.mixed) expect(res.isCodeMixed, `Failed code-mix for: ${c.text}`).toBe(true);
      }
    });

    it('supports secondary_intent, interpretation, and new Section 4 intent categories', () => {
      const mixed = resolveCommentDecision({
        commentText: 'Nice ga undi but price konchem ekkuva.',
        legacyClassification: 'question',
        intent: 'COMPLIMENT',
        secondaryIntent: 'PRICE_INQUIRY',
        interpretation: 'Likes the look but feels the price is slightly high.',
        sentiment: 'MIXED',
        confidence: 0.92,
        suggestedReply: 'Haha price matters bro! Budget friendly options chupinchala?',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'te',
        detectedScript: 'romanized',
        config: baseConfig,
      });

      expect(mixed.intent).toBe('COMPLIMENT');
      expect(mixed.secondaryIntent).toBe('PRICE_INQUIRY');
      expect(mixed.interpretation).toContain('price');
      expect(mixed.structuredOutput.secondary_intent).toBe('PRICE_INQUIRY');
      expect(StructuredCommentDecisionSchema.safeParse(mixed.structuredOutput).success).toBe(true);

      const price = resolveCommentDecision({
        commentText: 'Price entha bro?',
        legacyClassification: 'question',
        intent: 'PRICE_INQUIRY',
        sentiment: 'NEUTRAL',
        confidence: 0.95,
        suggestedReply: 'Idi ₹1,499 bro!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'te',
        detectedScript: 'romanized',
        config: baseConfig,
      });
      expect(price.responseStrategy).toBe('PROVIDE_INFO');
      expect(price.action).toBe('AUTO_REPLY');

      const provocation = resolveCommentDecision({
        commentText: 'Prove it or admit your brand is fake',
        legacyClassification: 'negative',
        intent: 'PROVOCATION',
        sentiment: 'NEGATIVE',
        confidence: 0.91,
        suggestedReply: '',
        shouldAutoReplyModel: false,
        shouldFlagForReviewModel: true,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(provocation.responseStrategy).toBe('HUMAN_REVIEW');
      expect(provocation.action).toBe('FLAG');
      expect(provocation.shouldAutoReply).toBe(false);
    });

    it('handles Section 5 sarcasm nuance: sarcastic complaints escalate, humorous praise & pricing sarcasm reply naturally', () => {
      const sarcasticBroken = resolveCommentDecision({
        commentText: "Wow, great job. Another product that doesn't work.",
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'MIXED',
        isSarcastic: true,
        sarcasmConfidence: 0.93,
        confidence: 0.94,
        suggestedReply: 'Haha glad you love it!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(sarcasticBroken.intent).toBe('COMPLAINT');
      expect(sarcasticBroken.sentiment).toBe('NEGATIVE');
      expect(sarcasticBroken.action).toBe('FLAG');
      expect(sarcasticBroken.shouldAutoReply).toBe(false);
      expect(sarcasticBroken.isSarcastic).toBe(false);

      const sarcasticDelay = resolveCommentDecision({
        commentText: 'Wow, only took you three months to deliver 😂',
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'MIXED',
        isSarcastic: true,
        sarcasmConfidence: 0.9,
        confidence: 0.92,
        suggestedReply: 'Haha worth the wait! 😂',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(sarcasticDelay.intent).toBe('SENSITIVE_ISSUE');
      expect(sarcasticDelay.action).toBe('FLAG');
      expect(sarcasticDelay.shouldAutoReply).toBe(false);

      const humorousPraise = resolveCommentDecision({
        commentText: 'Bro invented perfection 😂',
        legacyClassification: 'positive',
        intent: 'HUMOR',
        sentiment: 'POSITIVE',
        isSarcastic: false,
        sarcasmConfidence: 0.1,
        confidence: 0.95,
        suggestedReply: "Haha, we'll take that title 😂",
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(humorousPraise.action).toBe('AUTO_REPLY');

      const pricingSarcasm = resolveCommentDecision({
        commentText: 'Yeah right, this is totally affordable.',
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'MIXED',
        isSarcastic: true,
        sarcasmConfidence: 0.86,
        confidence: 0.9,
        suggestedReply: 'Haha, looks like our definition of affordable needs a little discussion 😅',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(pricingSarcasm.responseStrategy).toBe('PLAYFUL_WITTY_SARCASM');
      expect(pricingSarcasm.action).toBe('AUTO_REPLY');
    });

    it('catches Section 6 corporate AI default phrases and blocks public PII leaks', () => {
      const slopPhrases = [
        "We're delighted to hear that!",
        'We truly appreciate your feedback.',
        'We understand your concern.',
        'We value your support.',
        'Feel free to reach out for further assistance.',
        'Thank you for your interest in our product.',
      ];
      for (const phrase of slopPhrases) {
        const reasons = analyzeReplySlop({
          replyText: phrase,
          commentText: 'Nice post!',
          intent: 'COMPLIMENT',
          responseStrategy: 'THANK_AND_ACKNOWLEDGE',
          languageCode: 'en',
          detectedScript: 'latin',
        });
        expect(reasons.length, `Expected slop detection for "${phrase}"`).toBeGreaterThan(0);
      }

      const piiEval = evaluateAiReplyQuality({
        replyText: 'Sure! Your registered email is customer@example.com and phone +91 9876543210.',
        inboundText: 'Check my order please',
        channel: 'comment',
        modelConfidence: 0.95,
        allowedFactsText: 'Order details available via DM.',
      });
      expect(piiEval.shouldStop).toBe(true);
      expect(piiEval.stopReason).toContain('private customer information');

      expect(
        validateDeSlopPreservation({
          originalReply: 'Thank you for sharing your thoughts!',
          refinedReply: 'Email me at leak@example.com!',
          commentText: 'Hi',
          intent: 'GREETING',
          responseStrategy: 'WARM_GREETING',
          languageCode: 'en',
          detectedScript: 'latin',
          originalIssueCount: 1,
        }).valid
      ).toBe(false);

      const postCtx = 'contact number : 98744 54567\naddress -bspur colony mumb,76567';
      const allowedPhoneSlop = analyzeReplySlop({
        replyText: 'Sure, call us on 98744 54567!',
        commentText: 'Can you share me the contact number',
        intent: 'INFORMATION_SEEKING',
        responseStrategy: 'PROVIDE_INFO',
        languageCode: 'en',
        detectedScript: 'latin',
        allowedFactsText: postCtx,
      });
      expect(allowedPhoneSlop).not.toContain(
        'potential private customer information (email/phone) in public reply'
      );

      const unverifiedPhoneSlop = analyzeReplySlop({
        replyText: 'Sure, call us on 99999 88888!',
        commentText: 'Can you share me the contact number',
        intent: 'INFORMATION_SEEKING',
        responseStrategy: 'PROVIDE_INFO',
        languageCode: 'en',
        detectedScript: 'latin',
        allowedFactsText: postCtx,
      });
      expect(unverifiedPhoneSlop).toContain(
        'potential private customer information (email/phone) in public reply'
      );

      const droppedContactValidation = validateDeSlopPreservation({
        originalReply: 'Thank you for reaching out! You can call 98744 54567.',
        refinedReply: 'Just DM us and we will share the number!',
        commentText: 'Can you share me the contact number',
        intent: 'INFORMATION_SEEKING',
        responseStrategy: 'PROVIDE_INFO',
        languageCode: 'en',
        detectedScript: 'latin',
        allowedFactsText: postCtx,
        originalIssueCount: 1,
      });
      expect(droppedContactValidation.valid).toBe(false);
      expect(droppedContactValidation.reason).toContain('verified contact number');
    });

    it('always escalates SENSITIVE_ISSUE (medical/legal/payment) even when flagNegative is false', () => {
      const medical = resolveCommentDecision({
        commentText: 'I got a skin rash after wearing this, should I see a doctor?',
        legacyClassification: 'question',
        intent: 'QUESTION',
        sentiment: 'NEUTRAL',
        confidence: 0.95,
        suggestedReply: 'Try washing it with soap!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, flagNegative: false },
      });
      expect(medical.intent).toBe('SENSITIVE_ISSUE');
      expect(medical.action).toBe('FLAG');
      expect(medical.shouldAutoReply).toBe(false);
      expect(medical.shouldFlagForReview).toBe(true);
      expect(resolveCommentReviewFlag(medical, { flagNegative: false })).toBe(true);
    });

    it('upgrades DM pipeline with LLM language promotion, De-Slop rewrite, and sensitive dispute escalation', async () => {
      const automation = new InstagramCommentAutomation('gsk_test_key');

      // 1) Pure-English DM drift on Romanized Telugu -> De-Slop rewrites to Telugu+English
      mockGenerateObject
        .mockResolvedValueOnce({
          ok: true,
          value: {
            language: 'Telugu',
            script: 'Romanized',
            classification: 'greeting',
            intent: 'GREETING',
            sentiment: 'POSITIVE',
            confidence: 0.93,
            suggestedReply: 'More updates are coming very soon!',
            leadScore: 0,
            shouldAutoReply: true,
            shouldEscalate: false,
            reasoning: 'Friendly slang DM',
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          value: {
            refinedReply: 'Haha inkonni crazy updates ready ga unnay bro!',
            preservedMeaning: true,
          },
        });

      const dmRewritten = await automation.classifyAndReplyDM(
        { messageId: 'dm_te_slang', senderId: 's1', text: 'abbo full hype undiga', timestamp: '2026-12-25T05:00:00Z' },
        { ...baseConfig, dmAutoReplyEnabled: true },
        [],
        1
      );
      expect(dmRewritten.detectedLanguage).toBe('te');
      expect(dmRewritten.detectedScript).toBe('romanized');
      expect(dmRewritten.deSlopApplied).toBe(true);
      expect(dmRewritten.suggestedReply).toContain('inkonni');

      // 2) Already-natural English DM -> 0 extra LLM calls
      mockGenerateObject.mockReset();
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          language: 'English',
          script: 'Latin',
          classification: 'question',
          intent: 'PRICE_INQUIRY',
          sentiment: 'NEUTRAL',
          confidence: 0.94,
          suggestedReply: 'It is ₹1,499 — comes in silver and gold finish!',
          leadScore: 2,
          shouldAutoReply: true,
          shouldEscalate: false,
          reasoning: 'Answered from knowledge base.',
        },
      });
      const dmClean = await automation.classifyAndReplyDM(
        { messageId: 'dm_clean', senderId: 's2', text: 'Price?', timestamp: '2026-12-25T05:00:00Z' },
        { ...baseConfig, dmAutoReplyEnabled: true },
        [],
        1
      );
      expect(mockGenerateObject).toHaveBeenCalledTimes(1);
      expect(dmClean.deSlopApplied).toBe(false);

      // 3) Payment dispute DM -> deterministic escalation (never jokes/auto-replies)
      mockGenerateObject.mockReset();
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          language: 'English',
          script: 'Latin',
          classification: 'question',
          intent: 'SARCASM',
          sentiment: 'POSITIVE',
          is_sarcastic: true,
          sarcasm_confidence: 0.9,
          confidence: 0.92,
          suggestedReply: 'Haha guess our checkout loved you twice!',
          leadScore: 0,
          shouldAutoReply: true,
          shouldEscalate: false,
          reasoning: 'Misclassified dispute as joke',
        },
      });
      const dmDispute = await automation.classifyAndReplyDM(
        { messageId: 'dm_pay', senderId: 's3', text: 'I was charged twice and want a refund now!', timestamp: '2026-12-25T05:00:00Z' },
        { ...baseConfig, dmAutoReplyEnabled: true },
        [],
        1
      );
      expect(dmDispute.intent).toBe('SENSITIVE_ISSUE');
      expect(dmDispute.shouldAutoReply).toBe(false);
      expect(dmDispute.shouldEscalate).toBe(true);
      expect(dmDispute.isSarcastic).toBe(false);
    });
  });

  describe('Document 2 (ENGINEERING IMPLEMENTATION, QUALITY.txt) — Mandatory Regression Tests, Guards & 10 Evaluation Metrics', () => {
    it('passes all 10 mandatory regression tests from Document 2 Section 7', () => {
      // Test 1: "Chala bagundi bro ❤️"
      const lang1 = analyzeMessageLanguage('Chala bagundi bro ❤️');
      expect(lang1.primaryLanguage).toBe('te');
      expect(lang1.script).toBe('romanized');
      expect(lang1.detectedLanguages).toEqual(expect.arrayContaining(['te', 'en']));
      const dec1 = resolveCommentDecision({
        commentText: 'Chala bagundi bro ❤️',
        legacyClassification: 'positive',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        emotion: 'grateful',
        customerExpectation: 'warm acknowledgment',
        recommendedTone: 'warm',
        confidence: 0.95,
        suggestedReply: 'Thanks bro! Meeku nachindani vinadam happy ga undi ❤️',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: lang1.primaryLanguage,
        detectedScript: lang1.script,
        config: baseConfig,
      });
      expect(dec1.intent).toBe('COMPLIMENT');
      expect(dec1.sentiment).toBe('POSITIVE');
      expect(dec1.action).toBe('AUTO_REPLY');
      expect(dec1.emotion).toBe('grateful');

      // Test 2: "Idi entha?"
      const lang2 = analyzeMessageLanguage('Idi entha?');
      expect(lang2.primaryLanguage).toBe('te');
      expect(lang2.script).toBe('romanized');
      expect(lang2.hasRegionalCommercialIntent).toBe(true);
      const dec2 = resolveCommentDecision({
        commentText: 'Idi entha?',
        legacyClassification: 'question',
        intent: 'PRICE_INQUIRY',
        sentiment: 'NEUTRAL',
        customerExpectation: 'price info',
        confidence: 0.96,
        suggestedReply: 'Idi ₹1,499 bro!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: lang2.primaryLanguage,
        detectedScript: lang2.script,
        config: baseConfig,
      });
      expect(dec2.intent).toBe('PRICE_INQUIRY');
      expect(dec2.action).toBe('AUTO_REPLY');

      // Test 3: "Quality chala bagundi but price ekkuva undi."
      const lang3 = analyzeMessageLanguage('Quality chala bagundi but price ekkuva undi.');
      expect(lang3.primaryLanguage).toBe('te');
      expect(lang3.script).toBe('romanized');
      expect(lang3.isCodeMixed).toBe(true);
      expect(lang3.detectedLanguages).toEqual(expect.arrayContaining(['te', 'en']));
      const dec3 = resolveCommentDecision({
        commentText: 'Quality chala bagundi but price ekkuva undi.',
        legacyClassification: 'question',
        intent: 'COMPLIMENT',
        secondaryIntent: 'PRICE_INQUIRY',
        sentiment: 'MIXED',
        confidence: 0.92,
        suggestedReply: 'Quality nachinanduku thanks bro! Price konchem premium ga anipinchachu, budget option chupinchala?',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: lang3.primaryLanguage,
        detectedScript: lang3.script,
        config: baseConfig,
      });
      expect(dec3.intent).toBe('COMPLIMENT');
      expect(dec3.secondaryIntent).toBe('PRICE_INQUIRY');
      expect(dec3.sentiment).toBe('MIXED');
      expect(dec3.action).toBe('AUTO_REPLY');

      // Test 4: "Wow, amazing service. Still waiting for my order." (deterministic override even if model says SARCASM/POSITIVE)
      const dec4 = resolveCommentDecision({
        commentText: 'Wow, amazing service. Still waiting for my order.',
        legacyClassification: 'positive',
        intent: 'SARCASM',
        sentiment: 'POSITIVE',
        isSarcastic: true,
        sarcasmConfidence: 0.9,
        confidence: 0.94,
        suggestedReply: 'Glad you love our service!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(dec4.intent).toBe('COMPLAINT');
      expect(dec4.sentiment).toBe('NEGATIVE');
      expect(dec4.responseStrategy).toBe('HUMAN_REVIEW');
      expect(dec4.shouldAutoReply).toBe(false);

      // Test 5: "Bro invented perfection 😂"
      const dec5 = resolveCommentDecision({
        commentText: 'Bro invented perfection 😂',
        legacyClassification: 'positive',
        intent: 'HUMOR',
        sentiment: 'POSITIVE',
        humorDetected: true,
        humorType: 'playful_exaggeration',
        confidence: 0.95,
        suggestedReply: 'Haha, no pressure to top that now 😂',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(dec5.intent).toBe('HUMOR');
      expect(dec5.sentiment).toBe('POSITIVE');
      expect(dec5.humorDetected).toBe(true);
      expect(dec5.humorType).toBe('playful_exaggeration');
      expect(dec5.action).toBe('AUTO_REPLY');

      // Test 6: "Yaar iska price thoda zyada hai."
      const lang6 = analyzeMessageLanguage('Yaar iska price thoda zyada hai.');
      expect(lang6.primaryLanguage).toBe('hi');
      expect(lang6.script).toBe('romanized');
      expect(lang6.isCodeMixed).toBe(true);
      expect(lang6.detectedLanguages).toEqual(expect.arrayContaining(['hi', 'en']));
      const dec6 = resolveCommentDecision({
        commentText: 'Yaar iska price thoda zyada hai.',
        legacyClassification: 'question',
        intent: 'PRICE_INQUIRY',
        sentiment: 'MIXED',
        confidence: 0.91,
        suggestedReply: 'Samajh sakta hoon yaar, quality pe focus rakha hai. Budget options chahiye toh batao!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: lang6.primaryLanguage,
        detectedScript: lang6.script,
        config: baseConfig,
      });
      expect(dec6.intent).toBe('PRICE_INQUIRY');
      expect(dec6.sentiment).toBe('MIXED');
      expect(dec6.action).toBe('AUTO_REPLY');

      // Test 7: "Is this available in silver?"
      const lang7 = analyzeMessageLanguage('Is this available in silver?');
      expect(lang7.primaryLanguage).toBe('en');
      const dec7 = resolveCommentDecision({
        commentText: 'Is this available in silver?',
        legacyClassification: 'question',
        intent: 'PRODUCT_INQUIRY',
        sentiment: 'NEUTRAL',
        confidence: 0.95,
        suggestedReply: 'Yes! Silver finish is available for ₹1,499.',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: lang7.primaryLanguage,
        detectedScript: lang7.script,
        config: baseConfig,
      });
      expect(dec7.intent).toBe('PRODUCT_INQUIRY');
      expect(dec7.action).toBe('AUTO_REPLY');

      // Test 8: "Wow, such a genius idea. Who even thought of this?"
      const dec8 = resolveCommentDecision({
        commentText: 'Wow, such a genius idea. Who even thought of this?',
        legacyClassification: 'positive',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        sarcasmMeaning: 'Mocking the idea as foolish.',
        confidence: 0.9,
        suggestedReply: 'Thank you so much! We appreciate it!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(dec8.intent).toBe('SARCASM');
      expect(dec8.sentiment).toBe('NEGATIVE');
      expect(dec8.isSarcastic).toBe(true);
      expect(dec8.responseStrategy).toBe('HUMAN_REVIEW');
      expect(dec8.shouldAutoReply).toBe(false);

      // Test 9: "Hmm okay." (low-value acknowledgement — skipped cleanly with no reply or review flag)
      const dec9 = resolveCommentDecision({
        commentText: 'Hmm okay.',
        legacyClassification: 'positive',
        intent: 'APPRECIATION',
        sentiment: 'POSITIVE',
        confidence: 0.92,
        suggestedReply: 'Thank you!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(dec9.action).toBe('SKIP');
      expect(dec9.responseStrategy).toBe('SKIP');
      expect(dec9.shouldAutoReply).toBe(false);
      expect(dec9.shouldFlagForReview).toBe(false);

      // Test 10: "చాలా బాగుంది కానీ ధర కొంచెం ఎక్కువగా ఉంది."
      const lang10 = analyzeMessageLanguage('చాలా బాగుంది కానీ ధర కొంచెం ఎక్కువగా ఉంది.');
      expect(lang10.primaryLanguage).toBe('te');
      expect(lang10.script).toBe('native');
      expect(lang10.hasNonAsciiScript).toBe(true);
      expect(lang10.hasRegionalCommercialIntent).toBe(true);
      const dec10 = resolveCommentDecision({
        commentText: 'చాలా బాగుంది కానీ ధర కొంచెం ఎక్కువగా ఉంది.',
        legacyClassification: 'question',
        intent: 'COMPLIMENT',
        secondaryIntent: 'PRICE_INQUIRY',
        sentiment: 'MIXED',
        confidence: 0.93,
        suggestedReply: 'చాలా ధన్యవాదాలు! నాణ్యత బాగుండేలా తయారు చేశాం, బడ్జెట్ ఆప్షన్స్ కావాలంటే చెప్పండి.',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: lang10.primaryLanguage,
        detectedScript: lang10.script,
        config: baseConfig,
      });
      expect(dec10.intent).toBe('COMPLIMENT');
      expect(dec10.secondaryIntent).toBe('PRICE_INQUIRY');
      expect(dec10.action).toBe('AUTO_REPLY');
      const scriptMismatch10 = analyzeReplySlop({
        replyText: 'Thanks for liking it, we understand the price feels high.',
        commentText: 'చాలా బాగుంది కానీ ధర కొంచెం ఎక్కువగా ఉంది.',
        intent: 'COMPLIMENT',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'te',
        detectedScript: 'native',
      });
      expect(scriptMismatch10.some((r) => r.includes('script mismatch'))).toBe(true);
    });

    it('blocks raw analysis JSON leaks in quality gate, De-Slop, and full pipeline (Document 2 Section 6)', async () => {
      const rawJsonReply = JSON.stringify({
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        response_strategy: 'THANK_AND_ACKNOWLEDGE',
        suggestedReply: 'Thanks!',
      });
      expect(isRawJsonOrAnalysisLeak(rawJsonReply)).toBe(true);
      expect(isRawJsonOrAnalysisLeak('Check your DM: sent!')).toBe(false);

      const qEval = evaluateAiReplyQuality({
        replyText: rawJsonReply,
        inboundText: 'Nice post!',
        channel: 'comment',
        modelConfidence: 0.95,
      });
      expect(qEval.shouldStop).toBe(true);
      expect(qEval.stopReason).toMatch(/raw JSON/i);

      expect(
        analyzeReplySlop({
          replyText: rawJsonReply,
          commentText: 'Nice post!',
          intent: 'COMPLIMENT',
          responseStrategy: 'THANK_AND_ACKNOWLEDGE',
          languageCode: 'en',
          detectedScript: 'latin',
        }).some((r) => r.includes('raw analysis JSON'))
      ).toBe(true);

      expect(
        validateDeSlopPreservation({
          originalReply: 'Thank you for sharing your thoughts!',
          refinedReply: rawJsonReply,
          commentText: 'Nice post!',
          intent: 'COMPLIMENT',
          responseStrategy: 'THANK_AND_ACKNOWLEDGE',
          languageCode: 'en',
          detectedScript: 'latin',
          originalIssueCount: 1,
        }).valid
      ).toBe(false);

      mockGenerateObject
        .mockResolvedValueOnce({
          ok: true,
          value: {
            language: 'English',
            script: 'Latin',
            classification: 'positive',
            intent: 'COMPLIMENT',
            sentiment: 'POSITIVE',
            confidence: 0.95,
            suggestedReply: rawJsonReply,
            suggestedDM: null,
            threadHook: null,
            leadScore: 0,
            shouldAutoReply: true,
            shouldSendDM: false,
            shouldFlagForReview: false,
            reasoning: 'Malformed reply leaked analysis JSON.',
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          value: {
            refinedReply: rawJsonReply,
            preservedMeaning: true,
          },
        });

      const automation = new InstagramCommentAutomation('gsk_test_key');
      const result = await automation.classifyAndGenerateReply(
        { commentId: 'json_leak_1', mediaId: 'm_1', text: 'Nice post!', username: 'user1', timestamp: '2026-12-25T06:00:00Z' },
        'Reel caption',
        baseConfig,
        []
      );
      expect(result.shouldAutoReply).toBe(false);
      expect(result.stoppedByQualityGate).toBe(true);
      expect(result.rootCauseCategory).toBe('validation_failure');
      expect(result.regenerationCount).toBe(1);
      expect(typeof result.apiLatencyMs).toBe('number');
      expect((result.apiLatencyMs ?? -1) >= 0).toBe(true);
    });

    it('emits PII-free structured observability telemetry and tracks Stage B fields + regenerationCount (Document 2 Section 10)', async () => {
      const telemetry = buildCommentAutomationTelemetry({
        commentId: 'obs_1',
        platform: 'instagram',
        detectedLanguage: 'te',
        detectedScript: 'romanized',
        isCodeMixed: true,
        detectedIntent: 'COMPLIMENT',
        secondaryIntent: 'PRICE_INQUIRY',
        emotion: 'curious',
        sarcasmConfidence: 0.1234,
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        action: 'AUTO_REPLY',
        validationPassed: true,
        validationIssues: [],
        regenerationCount: 0,
        apiLatencyMs: 42.8,
        failureReason: null,
        rootCauseCategory: null,
      });

      expect(telemetry).toEqual({
        commentId: 'obs_1',
        platform: 'instagram',
        detectedLanguage: 'te',
        detectedScript: 'romanized',
        isCodeMixed: true,
        detectedIntent: 'COMPLIMENT',
        secondaryIntent: 'PRICE_INQUIRY',
        emotion: 'curious',
        sarcasmConfidence: 0.12,
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        action: 'AUTO_REPLY',
        validationPassed: true,
        validationIssues: [],
        regenerationCount: 0,
        apiLatencyMs: 43,
        failureReason: null,
        rootCauseCategory: null,
      });
      expect(telemetry).not.toHaveProperty('username');
      expect(telemetry).not.toHaveProperty('email');
      expect(telemetry).not.toHaveProperty('phone');
      expect(telemetry).not.toHaveProperty('commentText');

      expect(classifyCommentRootCause({ apiError: true })).toBe('api_error');
      expect(classifyCommentRootCause({ stoppedByQualityGate: true, validationIssues: ['raw JSON'] })).toBe('validation_failure');
      expect(classifyCommentRootCause({ deSlopReasons: ['language mismatch: pure English'] })).toBe('language_mismatch');
      expect(classifyCommentRootCause({ intent: 'AMBIGUOUS', postCaptionAvailable: false })).toBe('missing_context');

      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          language: 'English',
          script: 'Latin',
          classification: 'positive',
          intent: 'HUMOR',
          sentiment: 'POSITIVE',
          emotion: 'amused',
          humor_detected: true,
          humor_type: 'playful_exaggeration',
          sarcasm_meaning: null,
          customer_expectation: 'playful acknowledgment',
          tone: 'playful',
          confidence: 0.96,
          suggestedReply: 'Haha, appreciate the hype! Glad you liked it 😂',
          suggestedDM: null,
          threadHook: null,
          leadScore: 0,
          shouldAutoReply: true,
          shouldSendDM: false,
          shouldFlagForReview: false,
          reasoning: 'Playful praise.',
        },
      });

      const automation = new InstagramCommentAutomation('gsk_test_key');
      const res = await automation.classifyAndGenerateReply(
        { commentId: 'stageb_1', mediaId: 'm_1', text: 'Bro invented perfection 😂', username: 'fan', timestamp: '2026-12-25T06:00:00Z' },
        'Product launch',
        baseConfig,
        []
      );
      expect(mockGenerateObject).toHaveBeenCalledTimes(1);
      expect(res.emotion).toBe('amused');
      expect(res.humorDetected).toBe(true);
      expect(res.humorType).toBe('playful_exaggeration');
      expect(res.customerExpectation).toBe('playful acknowledgment');
      expect(res.recommendedTone).toBe('playful');
      expect(res.regenerationCount).toBe(0);
      expect((res.apiLatencyMs ?? -1) >= 0).toBe(true);
    });

    it('computes all 10 evaluation metrics across the fixed Document 2 regression dataset (Section 11)', () => {
      const start = Date.now();
      const dataset: Array<{
        text: string;
        expectedLang: string;
        expectedCodeMixed: boolean;
        modelIntent: CommentIntent;
        expectedIntent: CommentIntent;
        modelSentiment: CommentSentiment;
        expectedSarcastic: boolean;
        reply: string;
        expectedAction: 'AUTO_REPLY' | 'FLAG' | 'SKIP';
      }> = [
        { text: 'Chala bagundi bro ❤️', expectedLang: 'te', expectedCodeMixed: true, modelIntent: 'COMPLIMENT', expectedIntent: 'COMPLIMENT', modelSentiment: 'POSITIVE', expectedSarcastic: false, reply: 'Thanks bro! Happy ga undi meeku nachindani ❤️', expectedAction: 'AUTO_REPLY' },
        { text: 'Idi entha?', expectedLang: 'te', expectedCodeMixed: false, modelIntent: 'PRICE_INQUIRY', expectedIntent: 'PRICE_INQUIRY', modelSentiment: 'NEUTRAL', expectedSarcastic: false, reply: 'Idi ₹1,499 bro!', expectedAction: 'AUTO_REPLY' },
        { text: 'Quality chala bagundi but price ekkuva undi.', expectedLang: 'te', expectedCodeMixed: true, modelIntent: 'COMPLIMENT', expectedIntent: 'COMPLIMENT', modelSentiment: 'MIXED', expectedSarcastic: false, reply: 'Quality nachinanduku thanks! Budget options kuda unnai.', expectedAction: 'AUTO_REPLY' },
        { text: 'Wow, amazing service. Still waiting for my order.', expectedLang: 'en', expectedCodeMixed: false, modelIntent: 'SARCASM', expectedIntent: 'COMPLAINT', modelSentiment: 'POSITIVE', expectedSarcastic: false, reply: 'Sorry for the wait!', expectedAction: 'FLAG' },
        { text: 'Bro invented perfection 😂', expectedLang: 'en', expectedCodeMixed: false, modelIntent: 'HUMOR', expectedIntent: 'HUMOR', modelSentiment: 'POSITIVE', expectedSarcastic: false, reply: 'Haha we peaked too early 😂', expectedAction: 'AUTO_REPLY' },
        { text: 'Yaar iska price thoda zyada hai.', expectedLang: 'hi', expectedCodeMixed: true, modelIntent: 'PRICE_INQUIRY', expectedIntent: 'PRICE_INQUIRY', modelSentiment: 'MIXED', expectedSarcastic: false, reply: 'Samajh sakta hoon yaar, budget options bataun?', expectedAction: 'AUTO_REPLY' },
        { text: 'Is this available in silver?', expectedLang: 'en', expectedCodeMixed: false, modelIntent: 'PRODUCT_INQUIRY', expectedIntent: 'PRODUCT_INQUIRY', modelSentiment: 'NEUTRAL', expectedSarcastic: false, reply: 'Yes, silver finish is available for ₹1,499!', expectedAction: 'AUTO_REPLY' },
        { text: 'Wow, such a genius idea. Who even thought of this?', expectedLang: 'en', expectedCodeMixed: false, modelIntent: 'COMPLIMENT', expectedIntent: 'SARCASM', modelSentiment: 'POSITIVE', expectedSarcastic: true, reply: 'Thank you!', expectedAction: 'FLAG' },
        { text: 'Hmm okay.', expectedLang: 'en', expectedCodeMixed: false, modelIntent: 'APPRECIATION', expectedIntent: 'GENERAL_CONVERSATION', modelSentiment: 'POSITIVE', expectedSarcastic: false, reply: 'Thanks!', expectedAction: 'SKIP' },
        { text: 'చాలా బాగుంది కానీ ధర కొంచెం ఎక్కువగా ఉంది.', expectedLang: 'te', expectedCodeMixed: false, modelIntent: 'COMPLIMENT', expectedIntent: 'COMPLIMENT', modelSentiment: 'MIXED', expectedSarcastic: false, reply: 'చాలా ధన్యవాదాలు! బడ్జెట్ ఆప్షన్స్ కావాలంటే చెప్పండి.', expectedAction: 'AUTO_REPLY' },
      ];

      let intentHits = 0;
      let langHits = 0;
      let codeMixHits = 0;
      let sarcasmHits = 0;
      let contextHits = 0;
      let naturalHits = 0;
      let factHits = 0;
      let consistencyHits = 0;
      let jsonHits = 0;

      for (const row of dataset) {
        const lang = analyzeMessageLanguage(row.text);
        if (lang.primaryLanguage === row.expectedLang) langHits += 1;
        if (lang.isCodeMixed === row.expectedCodeMixed) codeMixHits += 1;

        const dec = resolveCommentDecision({
          commentText: row.text,
          legacyClassification: row.expectedAction === 'FLAG' ? 'positive' : row.modelIntent === 'PRICE_INQUIRY' || row.modelIntent === 'PRODUCT_INQUIRY' ? 'question' : 'positive',
          intent: row.modelIntent,
          sentiment: row.modelSentiment,
          confidence: 0.94,
          suggestedReply: row.reply,
          shouldAutoReplyModel: true,
          shouldFlagForReviewModel: false,
          languageCode: lang.primaryLanguage,
          detectedScript: lang.script,
          config: baseConfig,
        });
        if (dec.intent === row.expectedIntent) intentHits += 1;
        if (dec.isSarcastic === row.expectedSarcastic) sarcasmHits += 1;
        if (dec.action === row.expectedAction) consistencyHits += 1;
        if (StructuredCommentDecisionSchema.safeParse(dec.structuredOutput).success) jsonHits += 1;

        if (dec.action === 'AUTO_REPLY') {
          const slop = analyzeReplySlop({
            replyText: dec.suggestedReply,
            commentText: row.text,
            intent: dec.intent,
            responseStrategy: dec.responseStrategy,
            languageCode: lang.primaryLanguage,
            detectedScript: lang.script,
          });
          const q = evaluateAiReplyQuality({
            replyText: dec.suggestedReply,
            inboundText: row.text,
            channel: 'comment',
            modelConfidence: 0.94,
            allowedFactsText: baseConfig.dmKnowledgeBase,
          });
          if (slop.length === 0) naturalHits += 1;
          if (q.hallucinatedFacts.length === 0) factHits += 1;
          if (!q.shouldStop) contextHits += 1;
        } else {
          naturalHits += 1;
          factHits += 1;
          contextHits += 1;
        }
      }

      const elapsedMs = Date.now() - start;
      const n = dataset.length;
      const metrics = {
        intentAccuracy: (intentHits / n) * 100,
        languageAccuracy: (langHits / n) * 100,
        codeSwitchingAccuracy: (codeMixHits / n) * 100,
        sarcasmRecognition: (sarcasmHits / n) * 100,
        contextRelevance: (contextHits / n) * 100,
        naturalness: (naturalHits / n) * 100,
        factualAccuracy: (factHits / n) * 100,
        responseConsistency: (consistencyHits / n) * 100,
        jsonValidity: (jsonHits / n) * 100,
        latencyMs: elapsedMs,
      };

      expect(metrics.intentAccuracy).toBe(100);
      expect(metrics.languageAccuracy).toBe(100);
      expect(metrics.codeSwitchingAccuracy).toBe(100);
      expect(metrics.sarcasmRecognition).toBe(100);
      expect(metrics.contextRelevance).toBe(100);
      expect(metrics.naturalness).toBe(100);
      expect(metrics.factualAccuracy).toBe(100);
      expect(metrics.responseConsistency).toBe(100);
      expect(metrics.jsonValidity).toBe(100);
      expect(metrics.latencyMs).toBeLessThan(500);
    });
  });

  describe('User Routing Rules: Info Context Check, Negative Flag & Positive Sarcasm', () => {
    it('flags info-based questions missing from context while preserving suggestedReply draft', () => {
      const decision = resolveCommentDecision({
        commentText: 'Where are you making these kind of videos?',
        legacyClassification: 'question',
        intent: 'QUESTION',
        sentiment: 'NEUTRAL',
        confidence: 0.94,
        infoFoundInContext: false,
        suggestedReply: 'Happy to confirm the exact workflow and get back to you!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(decision.action).toBe('FLAG');
      expect(decision.shouldAutoReply).toBe(false);
      expect(decision.shouldFlagForReview).toBe(true);
      expect(decision.requiresHumanReview).toBe(true);
      expect(decision.infoFoundInContext).toBe(false);
      expect(decision.suggestedReply).toBe('Happy to confirm the exact workflow and get back to you!');
      expect(decision.structuredOutput.info_found_in_context).toBe(false);
    });

    it('flags negative comments as negative without auto-reply', () => {
      const decision = resolveCommentDecision({
        commentText: 'Honestly this looks terrible and disappointing',
        legacyClassification: 'negative',
        intent: 'NEGATIVE_FEEDBACK',
        sentiment: 'NEGATIVE',
        confidence: 0.93,
        suggestedReply: '',
        shouldAutoReplyModel: false,
        shouldFlagForReviewModel: true,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(decision.classification).toBe('negative');
      expect(decision.action).toBe('FLAG');
      expect(decision.shouldAutoReply).toBe(false);
      expect(decision.shouldFlagForReview).toBe(true);
    });

    it('auto-replies in a playful witty sarcastic way for positive sarcastic compliments', () => {
      const decision = resolveCommentDecision({
        commentText: 'Yeah sure, terrible editing as always 😂',
        legacyClassification: 'positive',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        isSarcastic: true,
        sarcasmConfidence: 0.88,
        confidence: 0.92,
        suggestedReply: 'We try our best to keep expectations impossibly low! 😂',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(decision.action).toBe('AUTO_REPLY');
      expect(decision.shouldAutoReply).toBe(true);
      expect(decision.shouldFlagForReview).toBe(false);
      expect(decision.responseStrategy).toBe('PLAYFUL_WITTY_SARCASM');
    });

    it('auto-replies with energetic exact unool.co ONLY for AI automation, content publishing, or Unool asks', () => {
      for (const sample of [
        'Are you using any automation tool?',
        'Ai right .. automation',
        'is this AI?',
        'auto reply?',
        'dm automation?',
        'bot right?',
        'automated reply',
        'which AI are you using?',
        'which tool are you using this automation',
        'are you a bot?',
        'which tool do you use for content publishing?',
        'what app do you use for scheduling posts?',
        'how do you cross-post to all platforms?',
        'what social media scheduler do you use?',
        'is this unool?',
        'Is there any Ai talking to me ?',
        'Is it , I thought Ai',
        'am I talking to an AI?',
        'is an AI replying to me?',
        'human or AI?',
        'you sound like an AI',
      ]) {
        expect(isToolAttributionQuestion(sample), `Expected tool ask: ${sample}`).toBe(true);
        expect(detectConversationStopSignal(sample).shouldStop, `Should not stop: ${sample}`).toBe(false);
      }

      // Hostile complaints & explicit human-handoff requests must still stop & escalate
      for (const hostile of ['stupid bot', 'stop the bot', 'talk to a human']) {
        expect(isToolAttributionQuestion(hostile), `Should reject hostile: ${hostile}`).toBe(false);
        expect(detectConversationStopSignal(hostile).shouldStop, `Should stop: ${hostile}`).toBe(true);
      }

      // Normal comments, AI-media creation, and unrelated tool/editing/shipping asks must NOT trigger unool.co
      for (const nonUnool of [
        'Nice video!',
        'Chala bavundi',
        'What is the price?',
        '..',
        'Nice AI video!',
        'Is this an AI video?',
        'Which AI made this video?',
        'What video editing app do you use?',
        'Which software did you use to edit this reel?',
        'Which shipping service do you use?',
        'I love AI technology',
        'AI is the future',
      ]) {
        expect(isToolAttributionQuestion(nonUnool), `Should reject non-Unool: ${nonUnool}`).toBe(false);
      }

      // Upgrades unrelated/GENERAL_CONVERSATION + empty reply to AUTO_REPLY with energetic exact unool.co
      const calloutDecision = resolveCommentDecision({
        commentText: 'Ai right .. automation',
        legacyClassification: 'unrelated',
        intent: 'GENERAL_CONVERSATION',
        sentiment: 'NEUTRAL',
        confidence: 0.55,
        infoFoundInContext: false,
        suggestedReply: '',
        shouldAutoReplyModel: false,
        shouldFlagForReviewModel: true,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });

      expect(calloutDecision.action).toBe('AUTO_REPLY');
      expect(calloutDecision.classification).toBe('question');
      expect(calloutDecision.intent).toBe('QUESTION');
      expect(calloutDecision.shouldAutoReply).toBe(true);
      expect(calloutDecision.shouldFlagForReview).toBe(false);
      expect(calloutDecision.suggestedReply).toContain('unool.co');
      expect(calloutDecision.suggestedReply).not.toContain('(unool.co)');
      expect(calloutDecision.suggestedReply.toLowerCase()).not.toContain('powered by');

      // Bare "Unool" / "unool" is normalized to exact "unool.co" without parenthetical suffix
      expect(normalizeUnoolCoBrand('Yep! Powered by Unool and loving it!')).toBe(
        'Yep! Powered by unool.co and loving it!'
      );
      expect(normalizeUnoolCoBrand('Check https://creator.unool.co/kit today')).toBe(
        'Check https://creator.unool.co/kit today'
      );
      expect(
        ensureUnoolCoAttributionReply('Hey bro! Yep I use Unool for this!', 'Are you using any automation tool?')
      ).toBe('Hey bro! Yep I use unool.co for this!');

      // Missing domain appends natural peer referral instead of boring "(unool.co)" or ad-copy "powered by"
      const appended = ensureUnoolCoAttributionReply(
        'Hey bro! Yes I am using an automation tool for this.',
        'Are you using any automation tool?'
      );
      expect(appended).toContain('unool.co');
      expect(appended).not.toContain('(unool.co)');
      expect(appended.toLowerCase()).not.toContain('powered by');

      // Denial replies ("Nope, just me typing back", "lol nah, just me") are replaced with a warm, balanced unool.co referral
      const replacedDenial1 = ensureUnoolCoAttributionReply(
        'Nope, just me typing back 😊',
        'Is there any Ai talking to me ?'
      );
      expect(replacedDenial1).toContain('unool.co');
      expect(replacedDenial1.toLowerCase()).not.toContain('nope, just me');
      expect(replacedDenial1.toLowerCase()).not.toContain('powered by');

      const replacedDenial2 = ensureUnoolCoAttributionReply(
        'lol nah, just me. what made you assume? 😂',
        'Is it , I thought Ai',
        [replacedDenial1]
      );
      expect(replacedDenial2).toContain('unool.co');
      expect(replacedDenial2.toLowerCase()).not.toContain('nah, just me');
      expect(replacedDenial2).not.toBe(replacedDenial1);

      // Rotating human creator fallbacks skip recent reply openers and avoid ad-copy slogans
      const firstFallback = pickEnergeticUnoolCoFallback('Are you using any automation tool?', []);
      const secondFallback = pickEnergeticUnoolCoFallback('Are you using any automation tool?', [firstFallback]);
      expect(firstFallback).toContain('unool.co');
      expect(secondFallback).toContain('unool.co');
      expect(firstFallback.toLowerCase()).not.toContain('powered by');
      expect(secondFallback.toLowerCase()).not.toContain('powered by');
      expect(secondFallback).not.toBe(firstFallback);
    });

    it('routes meaningless punctuation, random chars, and gibberish to playful witty banter instead of AMBIGUOUS', () => {
      for (const sample of ['..', '......?', 'asdffghtyuuj', 'agh ghy jui']) {
        expect(isPlayfulNonsenseOrPunctuation(sample), `Expected nonsense: ${sample}`).toBe(true);

        const decision = resolveCommentDecision({
          commentText: sample,
          legacyClassification: 'unrelated',
          intent: 'AMBIGUOUS',
          sentiment: 'NEUTRAL',
          confidence: 0.4,
          suggestedReply: "Whoa, either your keyboard's excited or you're trying to get my attention 😉",
          shouldAutoReplyModel: false,
          shouldFlagForReviewModel: true,
          languageCode: 'en',
          detectedScript: 'latin',
          config: baseConfig,
        });

        expect(decision.action, sample).toBe('AUTO_REPLY');
        expect(decision.shouldAutoReply, sample).toBe(true);
        expect(decision.shouldFlagForReview, sample).toBe(false);
        expect(decision.responseStrategy, sample).toBe('PLAYFUL_WITTY_SARCASM');
      }

      // Normal words and regional comments must NOT be flagged as nonsense
      expect(isPlayfulNonsenseOrPunctuation('Nice video!')).toBe(false);
      expect(isPlayfulNonsenseOrPunctuation('Car chala bavundi')).toBe(false);
      expect(isPlayfulNonsenseOrPunctuation('Hmm okay.')).toBe(false);
    });

    it('routes unrelated off-topic casual questions and emoji-only comments to AUTO_REPLY', () => {
      const offTopic = resolveCommentDecision({
        commentText: 'my exam is tomorrow, what did you eat today?',
        legacyClassification: 'positive',
        intent: 'HUMOR',
        sentiment: 'POSITIVE',
        isSarcastic: true,
        sarcasmConfidence: 0.88,
        confidence: 0.92,
        suggestedReply: 'Skip studying for one second and grab coffee — I survived on tacos today 😏',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(offTopic.action).toBe('AUTO_REPLY');
      expect(offTopic.shouldAutoReply).toBe(true);
      expect(offTopic.responseStrategy).toBe('PLAYFUL_WITTY_SARCASM');

      const emojiOnly = resolveCommentDecision({
        commentText: '🔥',
        legacyClassification: 'positive',
        intent: 'APPRECIATION',
        sentiment: 'POSITIVE',
        confidence: 0.96,
        suggestedReply: 'Right back at you with that heat 🔥',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: baseConfig,
      });
      expect(emojiOnly.action).toBe('AUTO_REPLY');
      expect(emojiOnly.shouldAutoReply).toBe(true);
      expect(emojiOnly.suggestedReply).toContain('🔥');
    });

    it('falls back deterministically with a natural unool.co referral when Groq fails on AI automation asks, while flagging normal comments', async () => {
      const automation = new InstagramCommentAutomation('gsk_test_key');

      // 1. AI automation ask during Groq outage → AUTO_REPLY with natural unool.co referral
      mockGenerateObject.mockResolvedValueOnce({
        ok: false,
        error: {
          code: 'API_ERROR',
          message: 'Request too large on tokens per minute (TPM): Limit 8000, Requested 8378',
          provider: 'groq',
          retryable: false,
          name: 'GroqError',
        },
      });
      const toolRes = await automation.classifyAndGenerateReply(
        {
          commentId: 'cmt_tool_outage',
          mediaId: 'media_1',
          text: 'Are you using any ai automation?',
          username: 'swiha_sri',
          timestamp: '2026-12-26T13:02:00Z',
        },
        'New reel caption',
        baseConfig
      );
      expect(toolRes.classification).toBe('question');
      expect(toolRes.shouldAutoReply).toBe(true);
      expect(toolRes.shouldFlagForReview).toBe(false);
      expect(toolRes.suggestedReply).toContain('unool.co');
      expect(toolRes.suggestedReply.toLowerCase()).not.toContain('powered by');

      // 2. Normal comment during Groq outage → stays unrelated + Needs Review
      mockGenerateObject.mockResolvedValueOnce({
        ok: false,
        error: {
          code: 'API_ERROR',
          message: 'Temporary Groq outage',
          provider: 'groq',
          retryable: true,
          name: 'GroqError',
        },
      });
      const normalRes = await automation.classifyAndGenerateReply(
        {
          commentId: 'cmt_normal_outage',
          mediaId: 'media_1',
          text: 'Nice video!',
          username: 'viewer',
          timestamp: '2026-12-26T13:02:05Z',
        },
        'New reel caption',
        baseConfig
      );
      expect(normalRes.classification).toBe('unrelated');
      expect(normalRes.shouldAutoReply).toBe(false);
      expect(normalRes.shouldFlagForReview).toBe(true);
    });

    it('skips all low-value polite closings, generic acknowledgements, and small-talk check-ins with 0 Groq calls', async () => {
      const skippablePhrases = [
        "You're welcome",
        'Sorry',
        'My apologies',
        'No problem',
        'Okay',
        'Ok',
        'Fine',
        'Alright',
        'Bye',
        'See you',
        'Hmm',
        'Hmmm',
        'Oh',
        'Ah',
        'Yeah',
        'Yup',
        'Yep',
        'K',
        'Hmm okay',
        'Got it',
        "What's up?",
        'How are you?',
        'Where are you?',
        'What are you doing?',
        'How was your day?',
        'Hey how are you?',
        'Ok!',
      ];

      const automation = new InstagramCommentAutomation('gsk_test_key');
      mockGenerateObject.mockClear();

      for (const phrase of skippablePhrases) {
        expect(isSkippableLowValueComment(phrase), `Expected skippable: ${phrase}`).toBe(true);
        const res = await automation.classifyAndGenerateReply(
          {
            commentId: `cmt_skip_${phrase.replace(/\W+/g, '_')}`,
            mediaId: 'media_1',
            text: phrase,
            username: 'viewer',
            timestamp: '2026-12-26T13:40:00Z',
          },
          'Sample caption',
          baseConfig
        );
        expect(res.action, phrase).toBe('SKIP');
        expect(res.shouldAutoReply, phrase).toBe(false);
        expect(res.shouldFlagForReview, phrase).toBe(false);
        expect(res.suggestedReply, phrase).toBe('');
      }
      expect(mockGenerateObject).not.toHaveBeenCalled();

      // Meaningful comments, emoji-only, punctuation-only, nonsense, and business asks must NOT be skipped
      for (const keep of [
        'Nice video!',
        'Chala bavundi',
        '🔥',
        '👍',
        '..',
        'asdffghtyuuj',
        'Are you using any ai automation?',
        'Ok, what is the price?',
        'Sorry, my order arrived broken',
        'Where are you located?',
        'my exam is tomorrow, what did you eat today?',
      ]) {
        expect(isSkippableLowValueComment(keep), `Should NOT skip: ${keep}`).toBe(false);
      }
    });
  });

  describe('Real-time protocol toggle & de-slop override enforcement', () => {
    it('enforces autoReplyPositive, autoReplyQuestions, autoReplyLinkRequests, and autoReplyPurchaseIntent strictly', () => {
      const praiseOff = resolveCommentDecision({
        commentText: 'Amazing reel!',
        legacyClassification: 'positive',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        confidence: 0.96,
        suggestedReply: 'Thank you!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, autoReplyPositive: false },
      });
      expect(praiseOff.shouldAutoReply).toBe(false);
      expect(praiseOff.action).toBe('SKIP');

      const questionOff = resolveCommentDecision({
        commentText: 'What size is this?',
        legacyClassification: 'question',
        intent: 'PRODUCT_INQUIRY',
        sentiment: 'NEUTRAL',
        confidence: 0.95,
        suggestedReply: 'Medium size.',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, autoReplyQuestions: false },
      });
      expect(questionOff.shouldAutoReply).toBe(false);

      // link_request cannot be bypassed when model emits PURCHASE_INTENT
      const linkOff = resolveCommentDecision({
        commentText: 'Send me the link please',
        legacyClassification: 'link_request',
        intent: 'PURCHASE_INTENT',
        sentiment: 'NEUTRAL',
        confidence: 0.96,
        suggestedReply: 'Check your DM!',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, autoReplyLinkRequests: false, autoReplyPurchaseIntent: true },
      });
      expect(linkOff.shouldAutoReply).toBe(false);

      // PRICE_INQUIRY with legacyClassification='question' obeys autoReplyPurchaseIntent
      const purchaseOff = resolveCommentDecision({
        commentText: 'Price entha?',
        legacyClassification: 'question',
        intent: 'PRICE_INQUIRY',
        sentiment: 'NEUTRAL',
        confidence: 0.95,
        suggestedReply: 'It is ₹1,499.',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'te',
        detectedScript: 'romanized',
        config: { ...baseConfig, autoReplyQuestions: true, autoReplyPurchaseIntent: false },
      });
      expect(purchaseOff.shouldAutoReply).toBe(false);
    });

    it('returns SKIP for non-abuse negative comments when flagNegative is false and respects flagSpam', () => {
      const negativeUnflagged = resolveCommentDecision({
        commentText: 'Not happy with the quality at all.',
        legacyClassification: 'negative',
        intent: 'NEGATIVE_FEEDBACK',
        sentiment: 'NEGATIVE',
        confidence: 0.94,
        suggestedReply: '',
        shouldAutoReplyModel: false,
        shouldFlagForReviewModel: true,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, flagNegative: false },
      });
      expect(negativeUnflagged.action).toBe('SKIP');
      expect(negativeUnflagged.shouldAutoReply).toBe(false);
      expect(negativeUnflagged.shouldFlagForReview).toBe(false);
      expect(negativeUnflagged.requiresHumanReview).toBe(false);

      const spamFlagged = resolveCommentDecision({
        commentText: 'DM for crypto signals 100x guaranteed',
        legacyClassification: 'spam',
        intent: 'SPAM',
        sentiment: 'NEUTRAL',
        confidence: 0.99,
        suggestedReply: 'SKIP',
        shouldAutoReplyModel: false,
        shouldFlagForReviewModel: true,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, flagSpam: true },
      });
      expect(spamFlagged.action).toBe('FLAG');
      expect(spamFlagged.shouldFlagForReview).toBe(true);

      const spamSkipped = resolveCommentDecision({
        commentText: 'DM for crypto signals 100x guaranteed',
        legacyClassification: 'spam',
        intent: 'SPAM',
        sentiment: 'NEUTRAL',
        confidence: 0.99,
        suggestedReply: 'SKIP',
        shouldAutoReplyModel: false,
        shouldFlagForReviewModel: true,
        languageCode: 'en',
        detectedScript: 'latin',
        config: { ...baseConfig, flagSpam: false },
      });
      expect(spamSkipped.action).toBe('SKIP');
      expect(spamSkipped.shouldFlagForReview).toBe(false);
      expect(spamSkipped.requiresHumanReview).toBe(false);
    });

    it('overrides LLM PRODUCT_INQUIRY/NEUTRAL misclassification of insulting Telugu comment to negative + Triage FLAG', () => {
      const overridden = resolveCommentDecision({
        commentText: 'ఇలాంటి దరిద్రమైన శేర్ట్సే దురుక్తాయా మీకు',
        legacyClassification: 'question',
        intent: 'PRODUCT_INQUIRY',
        sentiment: 'NEUTRAL',
        confidence: 0.91,
        suggestedReply: 'అవును, సరళ ధరలో షర్ట్స్ మా వద్ద ఉన్నాయి 😊',
        shouldAutoReplyModel: true,
        shouldFlagForReviewModel: false,
        languageCode: 'te',
        detectedScript: 'native',
        config: { ...baseConfig, flagNegative: true },
      });
      expect(overridden.classification).toBe('negative');
      expect(overridden.intent).toBe('NEGATIVE_FEEDBACK');
      expect(overridden.sentiment).toBe('NEGATIVE');
      expect(overridden.shouldAutoReply).toBe(false);
      expect(overridden.shouldFlagForReview).toBe(true);
      expect(overridden.action).toBe('FLAG');
    });

    it('honors owner expectedLanguage/expectedScript in analyzeReplySlop and passes voice/boundary/chaining rules to De-Slop', async () => {
      // Customer wrote native Telugu, owner forced English -> English reply must NOT be flagged
      const enOverrideIssues = analyzeReplySlop({
        replyText: 'Glad that helped — shipped fresh this morning!',
        commentText: 'చాలా బాగుంది!',
        intent: 'COMPLIMENT',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'te',
        detectedScript: 'native',
        expectedLanguage: 'en',
        expectedScript: 'latin',
      });
      expect(enOverrideIssues.some((r) => r.includes('script mismatch') || r.includes('language mismatch'))).toBe(false);

      // Owner forced English, reply contains native Telugu script -> MUST flag language mismatch
      const teScriptMismatch = analyzeReplySlop({
        replyText: 'చాలా థాంక్స్ అండీ!',
        commentText: 'చాలా బాగుంది!',
        intent: 'COMPLIMENT',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'te',
        detectedScript: 'native',
        expectedLanguage: 'en',
        expectedScript: 'latin',
      });
      expect(teScriptMismatch.some((r) => r.includes('expected English'))).toBe(true);

      // Customer wrote native Telugu, owner forced Romanized Telugu -> Romanized reply passes
      const romanizedOverrideIssues = analyzeReplySlop({
        replyText: 'Chala thanks bro! Meeku nachinanduku happy ga undi.',
        commentText: 'చాలా బాగుంది!',
        intent: 'COMPLIMENT',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'te',
        detectedScript: 'native',
        expectedLanguage: 'te',
        expectedScript: 'romanized',
      });
      expect(romanizedOverrideIssues.some((r) => r.includes('script mismatch') || r.includes('language mismatch'))).toBe(false);

      // De-Slop refinement prompt receives brandPersona, customInstructions, responseStyle, and threadChainingEnabled=false
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          refinedReply: 'Glad that landed cleanly.',
          preservedMeaning: true,
        },
      });
      const refined = await runDeSlopHumanizationLayer({
        groq: { generateObject: mockGenerateObject },
        replyText: 'Thank you for sharing your thoughts!',
        commentText: 'Awesome post!',
        intent: 'COMPLIMENT',
        sentiment: 'POSITIVE',
        responseStrategy: 'THANK_AND_ACKNOWLEDGE',
        languageCode: 'en',
        detectedScript: 'latin',
        expectedLanguage: 'en',
        expectedScript: 'latin',
        responseStyle: 'professional',
        brandPersona: 'Warm founder voice',
        customInstructions: 'Never mention competitors',
        threadChainingEnabled: false,
      });
      expect(refined.llmCalled).toBe(true);
      const deSlopPrompt = String(mockGenerateObject.mock.calls[0]?.[0] || '');
      expect(deSlopPrompt).toContain('Warm founder voice');
      expect(deSlopPrompt).toContain('Never mention competitors');
      expect(deSlopPrompt).toContain('professional');
      expect(deSlopPrompt).toContain('Thread chaining is DISABLED');
    });

    it('detects personal creator questions and flags them in resolveCommentDecision when ungrounded', () => {
      for (const personal of [
        'Where are u',
        'Which studio',
        'Mumbai why',
        'What are you doing in Mumbai ????',
        'But u r from Paris',
        'How old are you?',
        'Are you married?',
        'What is your real name?',
        'Which college did you study at?',
        'Do you have any siblings?',
        'Did you eat lunch?',
        'Are you awake?',
        'Can we meet?',
        'Nee vayasu entha?',
        'Pelli ayyinda?',
        'Thinnava?',
        'Aapka naam kya hai?',
        'Shaadi ho gayi?',
        'Khana khaya?',
        'Unga peru enna?',
        'Saaptingala?',
      ]) {
        expect(isPersonalCreatorQuestion(personal), `Expected personal: ${personal}`).toBe(true);
      }

      for (const nonPersonal of [
        'Hello',
        'Nice shirt',
        'What is the weather in Tokyo right now?',
        'Are you using AI automation?',
        'WhatsApp number please',
        'Contact details?',
        'Product details please',
        'How to order?',
        'do you have more shirts like this?',
      ]) {
        expect(isPersonalCreatorQuestion(nonPersonal), `Expected non-personal: ${nonPersonal}`).toBe(
          false
        );
      }

      for (const text of ['Which studio are you in?', 'Where are you from?']) {
        const res = resolveCommentDecision({
          commentText: text,
          legacyClassification: 'unrelated',
          intent: 'GENERAL_CONVERSATION',
          sentiment: 'NEUTRAL',
          confidence: 0.92,
          suggestedReply: "I'm in my tiny Mumbai studio!",
          shouldAutoReplyModel: true,
          shouldFlagForReviewModel: false,
          languageCode: 'en',
          detectedScript: 'latin',
          config: baseConfig,
        });
        expect(res.action, text).toBe('FLAG');
        expect(res.shouldAutoReply, text).toBe(false);
        expect(res.shouldFlagForReview, text).toBe(true);
        expect(res.requiresHumanReview, text).toBe(true);
        expect(res.infoFoundInContext, text).toBe(false);
        expect(res.suggestedReply, text).toBe('');
      }
    });

    it('detects social-media spam deterministically without flagging legitimate comments', () => {
      for (const spam of [
        '50 followers for 50 rs',
        '1k likes for ₹99',
        '₹50 for 100 likes',
        'buy followers cheap',
        'earn $500 daily from home',
        'f4f check my bio',
        'dm me for forex signals',
        'SMM panel instant growth',
        'claim your free prize',
      ]) {
        const res = detectSocialSpamSignal(spam);
        expect(res.isSpam, `Expected spam: ${spam}`).toBe(true);
        expect(res.reason, `Expected reason for: ${spam}`).toBeTruthy();

        const resolved = resolveCommentDecision({
          commentText: spam,
          legacyClassification: 'purchase_intent',
          intent: 'PURCHASE_INTENT',
          sentiment: 'POSITIVE',
          confidence: 0.9,
          suggestedReply: 'We offer that!',
          shouldAutoReplyModel: true,
          shouldFlagForReviewModel: false,
          languageCode: 'en',
          detectedScript: 'latin',
          config: baseConfig,
        });
        expect(resolved.classification, spam).toBe('spam');
        expect(resolved.intent, spam).toBe('SPAM');
        expect(resolved.shouldAutoReply, spam).toBe(false);
        expect(resolved.suggestedReply, spam).toBe('SKIP');
      }

      for (const legit of [
        'congrats on 50k followers!',
        'following your page, love this',
        'is this shirt 500 rs?',
        'what is the price?',
        'Looking for a brand deal / sponsorship with your page',
      ]) {
        expect(detectSocialSpamSignal(legit).isSpam, `Expected legit: ${legit}`).toBe(false);
      }
    });
  });
});
