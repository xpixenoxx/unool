import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGenerateObject } = vi.hoisted(() => ({
  mockGenerateObject: vi.fn(),
}));

vi.mock('@/lib/ai/providers/GroqProvider', async () => {
  const actual = await vi.importActual<typeof import('@/lib/ai/providers/GroqProvider')>(
    '@/lib/ai/providers/GroqProvider'
  );
  return {
    ...actual,
    GroqProvider: class {
      generateObject = mockGenerateObject;
    },
  };
});

import { resolveGroqModel } from '@/lib/ai/providers/GroqProvider';
import {
  analyzeMessageLanguage,
  buildMultilingualPromptBlock,
  deriveConversationLanguageContext,
  getLanguageSpecificWritingGuide,
  normalizeMultilingualPreferences,
} from '../multilingualEngine';
import { analyzeReplySlop } from '../commentIntentEngine';
import { detectReplyNaturalnessIssues, evaluateAiReplyQuality } from '../aiReplyQuality';
import { lexicalEntropyGuard } from '../lexical';
import { InstagramCommentAutomation } from '../../InstagramCommentAutomation';

describe('Multilingual AI Engine (Comment & DM Automation)', () => {
  const origGroqModel = process.env.GROQ_MODEL;
  const origAiGroqModel = process.env.AI_GROQ_MODEL;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.GROQ_MODEL;
    delete process.env.AI_GROQ_MODEL;
  });

  afterEach(() => {
    if (origGroqModel !== undefined) process.env.GROQ_MODEL = origGroqModel;
    else delete process.env.GROQ_MODEL;
    if (origAiGroqModel !== undefined) process.env.AI_GROQ_MODEL = origAiGroqModel;
    else delete process.env.AI_GROQ_MODEL;
  });

  describe('resolveGroqModel', () => {
    it('prefers explicit arg, then GROQ_MODEL, then AI_GROQ_MODEL, then default', () => {
      expect(resolveGroqModel('custom-model')).toBe('custom-model');
      process.env.AI_GROQ_MODEL = 'llama-3.3-70b-versatile';
      expect(resolveGroqModel()).toBe('llama-3.3-70b-versatile');
      process.env.GROQ_MODEL = 'qwen/qwen3-32b';
      expect(resolveGroqModel()).toBe('qwen/qwen3-32b');
      delete process.env.GROQ_MODEL;
      delete process.env.AI_GROQ_MODEL;
      expect(resolveGroqModel()).toBe('openai/gpt-oss-120b');
    });
  });

  describe('language, script & code-switching detection (Tests A–G)', () => {
    it('Test A: detects native Telugu script', () => {
      const res = analyzeMessageLanguage('నాకు ఈ ప్రొడక్ట్ ధర ఎంత?');
      expect(res.primaryLanguage).toBe('te');
      expect(res.script).toBe('native');
      expect(res.hasNonAsciiScript).toBe(true);
      expect(res.hasRegionalCommercialIntent).toBe(true);
    });

    it('Test B: detects Romanized Telugu', () => {
      const res = analyzeMessageLanguage('Naku ee product price entha?');
      expect(res.primaryLanguage).toBe('te');
      expect(res.script).toBe('romanized');
      expect(res.isCodeMixed).toBe(true);
      expect(res.detectedLanguages).toEqual(['te', 'en']);
      expect(res.hasRegionalCommercialIntent).toBe(true);
    });

    it('Test C: detects native Hindi script', () => {
      const res = analyzeMessageLanguage('मुझे इस प्रोडक्ट की कीमत बताइए।');
      expect(res.primaryLanguage).toBe('hi');
      expect(res.script).toBe('native');
      expect(res.hasRegionalCommercialIntent).toBe(true);
    });

    it('Test D: detects Romanized Hindi / Hinglish', () => {
      const res = analyzeMessageLanguage('Mujhe is product ki price batao.');
      expect(res.primaryLanguage).toBe('hi');
      expect(res.script).toBe('romanized');
      expect(res.isCodeMixed).toBe(true);
      expect(res.detectedLanguages).toEqual(['hi', 'en']);
    });

    it('Test E: detects Telugu-English mixed delivery inquiry', () => {
      const res = analyzeMessageLanguage('Ee product delivery ki enni days paduthayi?');
      expect(res.primaryLanguage).toBe('te');
      expect(res.script).toBe('romanized');
      expect(res.isCodeMixed).toBe(true);
      expect(res.hasRegionalCommercialIntent).toBe(true);
    });

    it('Test F: adapts across mid-conversation language switching without locking to Turn 1', () => {
      const turn1 = deriveConversationLanguageContext('Hello, I need some help.', []);
      expect(turn1.primary_language).toBe('en');
      expect(turn1.switched_from_previous).toBe(false);

      const turn2 = deriveConversationLanguageContext('Naku order status kavali.', [
        { role: 'user', text: 'Hello, I need some help.' },
        { role: 'assistant', text: 'Sure! How can I help you?' },
      ]);
      expect(turn2.primary_language).toBe('te');
      expect(turn2.preferred_script).toBe('romanized');
      expect(turn2.switched_from_previous).toBe(true);
      expect(turn2.previous_language).toBe('en');

      const turn3 = deriveConversationLanguageContext('Can you share the tracking link?', [
        { role: 'user', text: 'Hello, I need some help.' },
        { role: 'assistant', text: 'Sure! How can I help you?' },
        { role: 'user', text: 'Naku order status kavali.' },
        { role: 'assistant', text: 'Sure! Mee order number share cheyandi.' },
      ]);
      expect(turn3.primary_language).toBe('en');
      expect(turn3.switched_from_previous).toBe(true);
      expect(turn3.previous_language).toBe('te');
    });

    it('Test G: handles short native Telugu compliment cleanly', () => {
      const res = analyzeMessageLanguage('చాలా బాగుంది ❤️');
      expect(res.primaryLanguage).toBe('te');
      expect(res.script).toBe('native');
      expect(res.insufficientSignal).toBe(false);

      // Quality gate does not penalize a concise 2-word warm Telugu reply
      const qa = evaluateAiReplyQuality({
        replyText: 'చాలా థాంక్స్ ❤️',
        inboundText: 'చాలా బాగుంది ❤️',
        channel: 'comment',
        modelConfidence: 0.9,
      });
      expect(qa.issues).not.toContain('reply is too generic/short without specific context');
    });

    it('detects casual Romanized Telugu-English and Hindi-English compliments as code-mixed', () => {
      const te = analyzeMessageLanguage('car chala bavundi');
      expect(te.primaryLanguage).toBe('te');
      expect(te.script).toBe('romanized');
      expect(te.isCodeMixed).toBe(true);
      expect(te.detectedLanguages).toEqual(['te', 'en']);

      const hi = analyzeMessageLanguage('Ye car bahut achi hai');
      expect(hi.primaryLanguage).toBe('hi');
      expect(hi.script).toBe('romanized');
      expect(hi.isCodeMixed).toBe(true);
      expect(hi.detectedLanguages).toEqual(['hi', 'en']);
    });

    it('strips [Voice Note]: prefix before language/script detection and recognizes Telugu shipping verbs', () => {
      const nativeTe = analyzeMessageLanguage('[Voice Note]: ఇండియాలో ఆంధ్రప్రదేశ్‌కి షిప్ చేస్తారా?');
      expect(nativeTe.primaryLanguage).toBe('te');
      expect(nativeTe.script).toBe('native');
      expect(nativeTe.isCodeMixed).toBe(false);
      expect(nativeTe.detectedLanguages).toEqual(['te']);

      const romanTe = analyzeMessageLanguage('[Voice Note]: India lo Andhra Pradesh ki ship chestara?');
      expect(romanTe.primaryLanguage).toBe('te');
      expect(romanTe.script).toBe('romanized');
    });

    it('detects Tamil, Kannada, Malayalam, Bengali, and Marathi', () => {
      expect(analyzeMessageLanguage('இந்த product விலை என்ன?').primaryLanguage).toBe('ta');
      expect(analyzeMessageLanguage('Indha product price evlo?').primaryLanguage).toBe('ta');
      expect(analyzeMessageLanguage('ಈ ಪ್ರಾಡಕ್ಟ್ ಬೆಲೆ ಎಷ್ಟು?').primaryLanguage).toBe('kn');
      expect(analyzeMessageLanguage('ഈ ഉൽപ്പന്നത്തിന്റെ വില എത്ര?').primaryLanguage).toBe('ml');
      expect(analyzeMessageLanguage('এই প্রোডাক্টের দাম কত?').primaryLanguage).toBe('bn');
      expect(analyzeMessageLanguage('याची किंमत किती आहे?').primaryLanguage).toBe('mr');
    });

    it('enforces pure NATIVE script when customer writes pure Telugu script', () => {
      const ctx = deriveConversationLanguageContext('కారు చాలా బాగుంది. ❤️', []);
      expect(ctx.primary_language).toBe('te');
      expect(ctx.detected_script).toBe('native');
      const block = buildMultilingualPromptBlock(ctx, 'comment');
      expect(block).toContain('MUST reply in NATIVE Telugu script');
      expect(block).toContain('do NOT switch to Romanized English letters');
    });

    it('detects shared 3-word phrases and native Telugu repetition in lexicalEntropyGuard', () => {
      expect(
        lexicalEntropyGuard.isTooSimilar(
          'Thank you! ❤️ Car chala stylish ga undi!',
          ['Avunu, chala stylish ga undi! 🤩']
        )
      ).toBe(true);

      expect(
        lexicalEntropyGuard.isTooSimilar(
          'థ్యాంక్స్ అండీ! మీకు నచ్చడం హ్యాపీగా ఉంది',
          ['థ్యాంక్స్ అండీ! చాలా హ్యాపీగా ఉంది']
        )
      ).toBe(true);

      expect(
        lexicalEntropyGuard.isTooSimilar(
          'Haha matte finish kick vere level!',
          ['Avunu, chala stylish ga undi! 🤩']
        )
      ).toBe(false);
    });

    it('respects owner-configured language, style, and writing script preferences', () => {
      const prefs = normalizeMultilingualPreferences({
        responseLanguage: 'te',
        responseStyle: 'simple_native',
        writingScript: 'native',
      });
      const ctx = deriveConversationLanguageContext('What is the price?', [], prefs);
      expect(ctx.primary_language).toBe('te');
      expect(ctx.preferred_script).toBe('native');
      expect(ctx.preferred_response_style).toBe('simple_native');

      const block = buildMultilingualPromptBlock(ctx, 'dm', prefs);
      expect(block).toContain('ALWAYS respond primarily in Telugu');
      expect(block).toContain('NATIVE script');
      expect(block).toContain('simple, everyday regional vocabulary');
    });
  });

  describe('InstagramCommentAutomation integration (Comment + DM)', () => {
    it('uses flagship multilingual model (no downgrade) for short regional comments in a single LLM call', async () => {
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          classification: 'positive',
          confidence: 0.94,
          suggestedReply: 'థాంక్స్ అండి! ❤️ ఈ dress price ₹1,499.',
          suggestedDM: null,
          threadHook: 'Interested in ordering?',
          leadScore: 2,
          shouldAutoReply: true,
          shouldSendDM: false,
          shouldFlagForReview: false,
          reasoning: 'Positive Telugu comment asking price',
        },
      });

      const engine = new InstagramCommentAutomation('gsk_test_key');
      const res = await engine.classifyAndGenerateReply(
        {
          commentId: 'cmt_te_1',
          mediaId: 'media_1',
          text: 'ఈ డ్రెస్ చాలా బాగుంది. Price ఎంత?',
          username: 'ananya',
          timestamp: '2026-12-22T05:00:00Z',
        },
        'Festive silk dress — Price ₹1,499',
        {
          enabled: true,
          autoReplyPositive: true,
          autoReplyQuestions: true,
          autoReplyLinkRequests: true,
          flagNegative: true,
          flagSpam: true,
        }
      );

      expect(mockGenerateObject).toHaveBeenCalledTimes(1);
      const [promptArg, , optsArg] = mockGenerateObject.mock.calls[0];
      expect(optsArg?.model).toBeUndefined(); // flagship model, NOT gpt-oss-20b fast path
      expect(optsArg?.skipCache).toBe(true);
      expect(optsArg?.temperature).toBe(0.68);
      expect(optsArg?.systemPrompt).toContain('human-like social media community manager');
      expect(optsArg?.systemPrompt).toContain('Creator Perspective & Regional Word Traps');
      expect(optsArg?.systemPrompt).toContain('Anti-Repetition & Freshness');
      expect(optsArg?.systemPrompt).toContain('NEVER reuse wording from the examples');
      expect(optsArg?.systemPrompt).toContain('Do not force a question into every reply');
      expect(promptArg).not.toContain('CIALDINI');
      expect(promptArg).not.toContain('MUST end with a SHORT conversational question');
      expect(promptArg).toContain('MULTILINGUAL CONVERSATIONAL ENGINE');
      expect(promptArg).toContain('Telugu spoken guide');
      expect(promptArg).toContain('Telugu');
      expect(res.detectedLanguage).toBe('te');
      expect(res.detectedScript).toBe('mixed_script');
      expect(res.isCodeMixed).toBe(true);
      expect(res.suggestedReply).toContain('₹1,499');
    });

    it('uses Natural Multilingual system prompt and retries once when draft repeats recent reply phrases', async () => {
      mockGenerateObject
        .mockResolvedValueOnce({
          ok: true,
          value: {
            classification: 'positive',
            confidence: 0.95,
            suggestedReply: '"Thank you! ❤️ Car chala stylish ga undi!"',
            suggestedDM: null,
            threadHook: null,
            leadScore: 0,
            shouldAutoReply: true,
            shouldSendDM: false,
            shouldFlagForReview: false,
            reasoning: 'Overlapping first draft',
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          value: {
            refinedReply: '"Haha appreciate that! Aa matte finish vibe vere level."',
            preservedMeaning: true,
          },
        });

      const recentReplies = [
        'Avunu, chala stylish ga undi! 🤩',
        'Oldest reply 1',
        'Oldest reply 2',
        'Oldest reply 3',
        'Oldest reply 4',
        'Oldest reply 5',
        'Oldest reply 6',
        'Oldest reply 7',
        'Oldest reply 8',
        'Oldest reply 9',
        'Oldest reply 10',
        'Dropped oldest reply 11',
      ];

      const engine = new InstagramCommentAutomation('gsk_test_key');
      const res = await engine.classifyAndGenerateReply(
        {
          commentId: 'cmt_te_car',
          mediaId: 'media_car',
          text: 'car chala bavundi',
          username: 'avadika_senakkay',
          timestamp: '2026-12-22T08:50:00Z',
        },
        'New black sedan showcase',
        {
          enabled: true,
          autoReplyPositive: true,
          autoReplyQuestions: true,
          autoReplyLinkRequests: true,
          flagNegative: true,
          flagSpam: true,
        },
        recentReplies
      );

      expect(mockGenerateObject).toHaveBeenCalledTimes(2);
      const [firstPrompt, , firstOpts] = mockGenerateObject.mock.calls[0];
      expect(firstOpts?.model).toBeUndefined();
      expect(firstOpts?.skipCache).toBe(true);
      expect(firstOpts?.temperature).toBe(0.68);
      expect(firstOpts?.systemPrompt).toContain('Anti-Repetition & Freshness');
      // Uses newest-first slice(0, 10)
      expect(firstPrompt).toContain('Avunu, chala stylish ga undi!');
      expect(firstPrompt).not.toContain('Dropped oldest reply 11');

      const [retryPrompt, , retryOpts] = mockGenerateObject.mock.calls[1];
      expect(retryPrompt).toContain('Refine this social media comment reply');
      expect(retryPrompt).toContain('too similar to recent replies');
      expect(retryOpts?.temperature).toBe(0.68);
      expect(retryOpts?.skipCache).toBe(true);

      expect(res.detectedLanguage).toBe('te');
      expect(res.detectedScript).toBe('romanized');
      expect(res.isCodeMixed).toBe(true);
      // Outer quotation marks stripped by De-Slop / aiReplyQuality
      expect(res.suggestedReply).toBe('Haha appreciate that! Aa matte finish vibe vere level.');
      expect(res.deSlopApplied).toBe(true);
      expect(res.threadHook).toBeNull();

      // Verify robotic literal-translated reply is penalized
      const roboticEval = evaluateAiReplyQuality({
        replyText:
          'Awesome, car chala bavundi ani vinadam chaala santosham! Ee post lo inka ye vishayam meeku interest untundi?',
        inboundText: 'car chala bavundi',
        channel: 'comment',
        modelConfidence: 0.9,
        enforceStopOnLowQuality: true,
      });
      expect(roboticEval.shouldStop).toBe(true);
      expect(roboticEval.issues).toContain('literal translated Telugu filler');
      expect(roboticEval.issues).toContain('forced generic Telugu question');
    });

    it('detects and retries awkward "Sare, super ga undi! 😎" parroting even with empty recentReplies', async () => {
      const issues = detectReplyNaturalnessIssues(
        'Sare, super ga undi! 😎',
        'Super ga undi',
        'positive'
      );
      expect(issues).toContain('parrots commenter words verbatim');
      expect(issues).toContain('awkward dismissive opener on compliment ("Sare/Theek hai/Okay")');

      const quality = evaluateAiReplyQuality({
        replyText: 'Sare, super ga undi! 😎',
        inboundText: 'Super ga undi',
        channel: 'comment',
        modelConfidence: 0.92,
        enforceStopOnLowQuality: true,
      });
      expect(quality.shouldStop).toBe(true);

      // Clean natural creator reply passes with 0 naturalness issues
      expect(
        detectReplyNaturalnessIssues(
          'Thanks a lot! Meeku nachinanduku chala happy ga undi 😊',
          'Super ga undi',
          'positive'
        )
      ).toEqual([]);

      mockGenerateObject
        .mockResolvedValueOnce({
          ok: true,
          value: {
            classification: 'positive',
            confidence: 0.94,
            suggestedReply: 'Sare, super ga undi! 😎',
            suggestedDM: null,
            threadHook: null,
            leadScore: 0,
            shouldAutoReply: true,
            shouldSendDM: false,
            shouldFlagForReview: false,
            reasoning: 'Awkward echoing draft',
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          value: {
            refinedReply: 'Thanks a lot! Meeku nachinanduku chala happy ga undi 😊',
            preservedMeaning: true,
          },
        });

      const engine = new InstagramCommentAutomation('gsk_test_key');
      const res = await engine.classifyAndGenerateReply(
        {
          commentId: 'cmt_super_1',
          mediaId: 'media_1',
          text: 'Super ga undi',
          username: 'swiha_sri',
          timestamp: '2026-12-22T09:29:00Z',
        },
        '',
        {
          enabled: true,
          autoReplyPositive: true,
          autoReplyQuestions: true,
          autoReplyLinkRequests: true,
          flagNegative: true,
          flagSpam: true,
        },
        []
      );

      expect(mockGenerateObject).toHaveBeenCalledTimes(2);
      const [retryPrompt] = mockGenerateObject.mock.calls[1];
      expect(retryPrompt).toContain('parrots commenter words verbatim');
      expect(retryPrompt).toContain('Sare');
      expect(res.suggestedReply).toBe('Thanks a lot! Meeku nachinanduku chala happy ga undi 😊');
    });

    it('Test H: passes business context into DM prompt and catches hallucinated prices in quality gate', async () => {
      mockGenerateObject.mockResolvedValueOnce({
        ok: true,
        value: {
          classification: 'purchase_intent',
          confidence: 0.92,
          suggestedReply: 'Sure! Is product ki price ₹499 hai.',
          leadScore: 2,
          shouldAutoReply: true,
          shouldEscalate: false,
          reasoning: 'Asked for product price in Hinglish',
        },
      });

      const engine = new InstagramCommentAutomation('gsk_test_key');
      const res = await engine.classifyAndReplyDM(
        {
          messageId: 'dm_hi_1',
          senderId: 'user_1',
          senderUsername: 'rahul',
          text: 'Is product ki price kya hai?',
          timestamp: '2026-12-22T05:00:00Z',
        },
        {
          enabled: true,
          autoReplyPositive: true,
          autoReplyQuestions: true,
          autoReplyLinkRequests: true,
          flagNegative: true,
          flagSpam: true,
          dmAutoReplyEnabled: true,
          dmKnowledgeBase: 'Silver Pendant price is ₹999. Delivery takes 3–5 days.',
          autoStopOnLowQuality: true,
        },
        [],
        1,
        'SilverCo'
      );

      expect(mockGenerateObject).toHaveBeenCalledTimes(1);
      const [promptArg, , optsArg] = mockGenerateObject.mock.calls[0];
      expect(promptArg).toContain('₹999');
      expect(promptArg).toContain('Never fabricate');
      expect(optsArg?.systemPrompt).toContain('native multilingual social DM assistant');
      expect(optsArg?.temperature).toBe(0.68);
      expect(res.detectedLanguage).toBe('hi');
      expect(res.detectedScript).toBe('romanized');
      // Hallucinated ₹499 caught by quality gate because KB states ₹999
      expect(res.stoppedByQualityGate).toBe(true);
      expect(res.shouldAutoReply).toBe(false);
      expect(res.shouldEscalate).toBe(true);
    });

    it('fails safely without crashing when Groq API errors or times out', async () => {
      mockGenerateObject.mockResolvedValueOnce({
        ok: false,
        error: {
          code: 'NETWORK_ERROR',
          message: 'The operation timed out',
          provider: 'groq',
          retryable: true,
          name: 'GroqError',
        },
      });

      const engine = new InstagramCommentAutomation('gsk_test_key');
      const dmRes = await engine.classifyAndReplyDM(
        {
          messageId: 'dm_err_1',
          senderId: 'user_2',
          text: 'Naku ee product kavali',
          timestamp: '2026-12-22T05:00:00Z',
        },
        {
          enabled: true,
          autoReplyPositive: true,
          autoReplyQuestions: true,
          autoReplyLinkRequests: true,
          flagNegative: true,
          flagSpam: true,
          dmAutoReplyEnabled: true,
          dmEscalationEnabled: true,
        }
      );

      expect(dmRes.shouldAutoReply).toBe(false);
      expect(dmRes.shouldEscalate).toBe(true);
      expect(dmRes.detectedLanguage).toBe('te');
    });

    it('detects colloquial Romanized Indic & global phrases, catches script leaks, and protects crisp regional replies', () => {
      expect(analyzeMessageLanguage('baagunnava bro, link pampinchu').primaryLanguage).toBe('te');
      expect(analyzeMessageLanguage('bhaiyya kitne ka hai bhejdo').primaryLanguage).toBe('hi');
      expect(analyzeMessageLanguage('vera level bro, DM anupu').primaryLanguage).toBe('ta');
      expect(analyzeMessageLanguage('sakkath guru, link kalsi').primaryLanguage).toBe('kn');
      expect(analyzeMessageLanguage('kidilan aliya, price ethra').primaryLanguage).toBe('ml');
      expect(analyzeMessageLanguage('osadharon dada, link pathao').primaryLanguage).toBe('bn');
      expect(analyzeMessageLanguage('ekdum bhari tai, price kiti').primaryLanguage).toBe('mr');
      expect(analyzeMessageLanguage('hola cuanto cuesta').primaryLanguage).toBe('es');

      expect(getLanguageSpecificWritingGuide('te', 'romanized')).toContain('Tenglish');
      expect(getLanguageSpecificWritingGuide('hi', 'native')).toContain('Hindi spoken guide');
      expect(getLanguageSpecificWritingGuide('en', 'latin')).toBeNull();

      // Native-script leak when customer wrote Romanized Latin letters is flagged by analyzeReplySlop
      const scriptLeakReasons = analyzeReplySlop({
        replyText: 'దీని ధర ₹999',
        commentText: 'price entha bro?',
        intent: 'PRICE_INQUIRY',
        responseStrategy: 'DIRECT_ANSWER',
        languageCode: 'te',
        detectedScript: 'romanized',
        expectedLanguage: 'te',
        expectedScript: 'romanized',
      });
      expect(scriptLeakReasons.some((r) => r.includes('expected Romanized Telugu in English letters'))).toBe(true);

      // Stiff textbook Indic translations are caught
      expect(
        analyzeReplySlop({
          replyText: 'మీ అభిప్రాయానికి ధన్యవాదాలు!',
          commentText: 'చాలా బాగుంది',
          intent: 'COMPLIMENT',
          responseStrategy: 'THANK_AND_ACKNOWLEDGE',
          languageCode: 'te',
          detectedScript: 'native',
          expectedLanguage: 'te',
          expectedScript: 'native',
        })
      ).toContain('stiff textbook Telugu phrasing');

      // Crisp 2-word Romanized regional reply is NOT wrongly flagged as generic filler
      const crispEval = evaluateAiReplyQuality({
        replyText: 'Thanks mama! 🔥',
        inboundText: 'Keka bro!',
        channel: 'comment',
        modelConfidence: 0.94,
        enforceStopOnLowQuality: true,
      });
      expect(crispEval.shouldStop).toBe(false);
    });
  });
});
