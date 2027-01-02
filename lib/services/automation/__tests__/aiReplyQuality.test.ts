import { describe, it, expect } from 'vitest';
import {
  evaluateAiReplyQuality,
  detectConversationStopSignal,
  isOptInResumeSignal,
  detectMessageLanguageHint,
  normalizeConfidenceThresholdPct,
  splitIntoNaturalBubbles,
} from '@/lib/services/automation/aiReplyQuality';

describe('aiReplyQuality — Intelligent Adaptive AI & Quality-Stop Gate', () => {
  it('passes natural, creator-specific replies grounded in Brand Materials', () => {
    const res = evaluateAiReplyQuality({
      replyText: 'Starter plan is $29/mo and includes unlimited IG keyword flows — want me to send the breakdown link?',
      inboundText: 'How much does the starter plan cost?',
      channel: 'dm',
      modelConfidence: 0.92,
      allowedFactsText: 'Pricing: Starter plan $29/mo, Pro plan $79/mo.',
      enforceStopOnLowQuality: true,
      minConfidencePct: 70,
    });

    expect(res.shouldStop).toBe(false);
    expect(res.passed).toBe(true);
    expect(res.score).toBeGreaterThanOrEqual(85);
    expect(res.hallucinatedFacts).toHaveLength(0);
  });

  it('does not stop a short, repeated link-delivery reply (resource ask) but still blocks unsafe content', () => {
    const base = {
      replyText: 'Check DM',
      inboundText: 'Link please',
      channel: 'comment' as const,
      modelConfidence: 0.9,
      recentReplies: ['Check DM', 'Check your DM!'],
      enforceStopOnLowQuality: true,
    };
    expect(evaluateAiReplyQuality(base).shouldStop).toBe(true);

    const delivery = evaluateAiReplyQuality({ ...base, isLinkDelivery: true });
    expect(delivery.shouldStop).toBe(false);
    expect(delivery.passed).toBe(true);

    const unsafe = evaluateAiReplyQuality({
      ...base,
      replyText: 'As an AI language model, check your DM',
      isLinkDelivery: true,
    });
    expect(unsafe.shouldStop).toBe(true);
  });

  it('hard-stops hallucinated prices and promo codes not present in Brand Materials', () => {
    const priceRes = evaluateAiReplyQuality({
      replyText: 'You can grab the coaching program today for $499 using code SECRET50!',
      inboundText: 'Do you offer coaching?',
      channel: 'dm',
      modelConfidence: 0.91,
      allowedFactsText: 'We offer a free newsletter and a $49 template pack.',
      enforceStopOnLowQuality: true,
    });

    expect(priceRes.shouldStop).toBe(true);
    expect(priceRes.hallucinatedFacts.length).toBeGreaterThanOrEqual(2);
    expect(priceRes.stopReason).toContain('$499');
  });

  it('penalizes and stops generic corporate AI slop when auto-stop is active', () => {
    const res = evaluateAiReplyQuality({
      replyText: "Thank you for reaching out! That's a great question! I'd be more than happy to help you seamlessly supercharge your workflow. Hope this helps!",
      inboundText: 'Does this integrate with Stripe?',
      channel: 'dm',
      modelConfidence: 0.88,
      enforceStopOnLowQuality: true,
    });

    expect(res.score).toBeLessThan(40);
    expect(res.shouldStop).toBe(true);
    expect(res.issues.length).toBeGreaterThanOrEqual(3);
  });

  it('always blocks AI identity leaks even when enforceStopOnLowQuality is false', () => {
    const res = evaluateAiReplyQuality({
      replyText: 'As an AI language model, I cannot verify your order right now.',
      inboundText: 'Where is my order?',
      channel: 'dm',
      modelConfidence: 0.95,
      enforceStopOnLowQuality: false,
    });

    expect(res.shouldStop).toBe(true);
    expect(res.stopReason).toContain('AI identity leak');
  });

  it('stops replies below minConfidencePct threshold', () => {
    const res = evaluateAiReplyQuality({
      replyText: 'We usually ship within two business days depending on your region.',
      inboundText: 'When does delivery arrive in Berlin?',
      channel: 'dm',
      modelConfidence: 0.58,
      minConfidencePct: 75,
      enforceStopOnLowQuality: false,
    });

    expect(res.shouldStop).toBe(true);
    expect(res.stopReason).toContain('58%');
    expect(res.stopReason).toContain('75%');
  });

  it('normalizes both decimal (0..1) and integer (1..100) confidence thresholds accurately', () => {
    expect(normalizeConfidenceThresholdPct(0)).toBe(0);
    expect(normalizeConfidenceThresholdPct(0.8)).toBe(80);
    expect(normalizeConfidenceThresholdPct(80)).toBe(80);
    expect(normalizeConfidenceThresholdPct(150)).toBe(100);

    const decimalRes = evaluateAiReplyQuality({
      replyText: 'Starter plan is available now — happy to share the breakdown!',
      inboundText: 'Tell me about plans',
      channel: 'dm',
      modelConfidence: 0.72,
      minConfidencePct: 0.8,
      enforceStopOnLowQuality: false,
    });
    expect(decimalRes.shouldStop).toBe(true);
    expect(decimalRes.stopReason).toContain('72%');
    expect(decimalRes.stopReason).toContain('80%');
  });

  it('detects exact repetition against recent creator replies', () => {
    const res = evaluateAiReplyQuality({
      replyText: 'Love seeing you build with this — check your DMs for the Notion pack!',
      inboundText: 'Send link please!',
      channel: 'comment',
      modelConfidence: 0.9,
      recentReplies: ['Love seeing you build with this — check your DMs for the Notion pack!'],
      enforceStopOnLowQuality: true,
    });

    expect(res.score).toBeLessThan(62);
    expect(res.shouldStop).toBe(true);
  });

  it('strips robotic markdown bold/headings cleanly', () => {
    const res = evaluateAiReplyQuality({
      replyText: '**Quick answer:** Yes, you can connect up to 3 accounts on the Pro plan.',
      inboundText: 'How many accounts?',
      channel: 'dm',
      modelConfidence: 0.9,
    });
    expect(res.cleanedReply).toBe('Quick answer: Yes, you can connect up to 3 accounts on the Pro plan.');
  });

  describe('detectConversationStopSignal & isOptInResumeSignal', () => {
    it('honors STOP / unsubscribe opt-out immediately', () => {
      const stop = detectConversationStopSignal('STOP', { channel: 'dm' });
      expect(stop.shouldStop).toBe(true);
      expect(stop.reason).toBe('opt_out_stop');
      expect(stop.optOut).toBe(true);
      expect(isOptInResumeSignal('START')).toBe(true);
      expect(isOptInResumeSignal('hello')).toBe(false);
    });

    it('detects natural conversation end ONLY after prior assistant turns', () => {
      const turn1 = detectConversationStopSignal('thanks! 🙏', { channel: 'dm', priorAssistantTurns: 0 });
      expect(turn1.shouldStop).toBe(false);

      const turn2 = detectConversationStopSignal('thanks! 🙏', { channel: 'dm', priorAssistantTurns: 1 });
      expect(turn2.shouldStop).toBe(true);
      expect(turn2.reason).toBe('natural_conversation_end');
      expect(turn2.escalate).toBe(false);
    });

    it('escalates human requests, bot frustration, and billing/legal disputes', () => {
      expect(detectConversationStopSignal('Can I talk to a real person please?').reason).toBe('human_requested');
      expect(detectConversationStopSignal("You didn't answer my question at all").reason).toBe('bot_frustration');
      const billing = detectConversationStopSignal('I was charged twice on my card and want a chargeback');
      expect(billing.shouldStop).toBe(true);
      expect(billing.reason).toBe('high_risk_escalation');
      expect(billing.escalate).toBe(true);
    });
  });

  describe('detectMessageLanguageHint & splitIntoNaturalBubbles', () => {
    it('detects Hinglish, Hindi Devanagari, and Spanish naturally', () => {
      expect(detectMessageLanguageHint('Bhai price kitna hai iska?')).toContain('Hinglish');
      expect(detectMessageLanguageHint('नमस्ते इसका लिंक भेजो')).toContain('Hindi');
      expect(detectMessageLanguageHint('Hola, cuál es el precio?')).toContain('Spanish');
      expect(detectMessageLanguageHint('How does this work?')).toBeNull();
    });

    it('splits long multi-paragraph DM replies into max 3 natural bubbles without splitting short text', () => {
      expect(splitIntoNaturalBubbles('Short reply here!')).toEqual(['Short reply here!']);
      const multi = splitIntoNaturalBubbles(
        'First bubble explaining the core offer in clear friendly detail so it reads great on mobile.\n\nSecond bubble with the direct step-by-step instructions and link https://unool.co/go/abc123.\n\nThird quick follow-up question for them!'
      );
      expect(multi).toHaveLength(3);
      expect(multi[1]).toContain('https://unool.co/go/abc123');
    });
  });

  describe('public contact details allowlist from Post Context', () => {
    const postContext = 'contact number : 98744 54567\naddress -bspur colony mumb,76567';

    it('allows formatted phone numbers provided in Post Context across spacing/country-code variants', () => {
      for (const variant of ['98744 54567', '9874454567', '+91 98744 54567']) {
        const res = evaluateAiReplyQuality({
          replyText: `You can reach us on ${variant}!`,
          inboundText: 'Can you share me the contact number',
          channel: 'comment',
          modelConfidence: 0.95,
          allowedFactsText: postContext,
          enforceStopOnLowQuality: true,
        });
        expect(res.shouldStop, `Expected ${variant} to be allowed`).toBe(false);
        expect(res.stopReason).toBeNull();
      }
    });

    it('still blocks unverified phone numbers and emails not present in Post Context', () => {
      const badPhone = evaluateAiReplyQuality({
        replyText: 'You can reach us on 99999 88888!',
        inboundText: 'Can you share me the contact number',
        channel: 'comment',
        modelConfidence: 0.95,
        allowedFactsText: postContext,
      });
      expect(badPhone.shouldStop).toBe(true);
      expect(badPhone.stopReason).toContain('private customer information');

      const badEmail = evaluateAiReplyQuality({
        replyText: 'Email us at customer@example.com for details.',
        inboundText: 'Can you share email?',
        channel: 'comment',
        modelConfidence: 0.95,
        allowedFactsText: postContext,
      });
      expect(badEmail.shouldStop).toBe(true);
      expect(badEmail.stopReason).toContain('private customer information');
    });
  });

  describe('ungrounded personal/location claim hard stop', () => {
    it('stops fabricated Mumbai studio and Paris bio claims when missing from allowedFactsText', () => {
      for (const channel of ['dm', 'comment'] as const) {
        const studioClaim = evaluateAiReplyQuality({
          replyText: "Hey! I'm in my tiny Mumbai studio juggling a few projects.",
          inboundText: 'Which studio',
          channel,
          modelConfidence: 0.96,
          allowedFactsText: 'Brown shirt available in S, M, L.',
          enforceStopOnLowQuality: false,
        });
        expect(studioClaim.shouldStop).toBe(true);
        expect(studioClaim.stopReason).toContain('Ungrounded personal or location claim');

        const bioClaim = evaluateAiReplyQuality({
          replyText: "Haha, yep - born in Paris, now thriving in Mumbai's chaos.",
          inboundText: 'But u r from Paris',
          channel,
          modelConfidence: 0.96,
          allowedFactsText: '',
          enforceStopOnLowQuality: false,
        });
        expect(bioClaim.shouldStop).toBe(true);
        expect(bioClaim.stopReason).toContain('Ungrounded personal or location claim');
      }
    });

    it('allows grounded location details when explicitly present in allowedFactsText', () => {
      const grounded = evaluateAiReplyQuality({
        replyText: 'Our Mumbai studio is open 10am-6pm.',
        inboundText: 'Which studio',
        channel: 'dm',
        modelConfidence: 0.96,
        allowedFactsText: 'Mumbai studio open 10am-6pm.',
        enforceStopOnLowQuality: true,
      });
      expect(grounded.shouldStop).toBe(false);
      expect(grounded.stopReason).toBeNull();
    });
  });

  describe('canned greeting cliché detection', () => {
    it('flags canned generic DM greetings and prompts across channels', () => {
      for (const cliché of [
        "Hey! Good to hear from you 😊 What's on your mind?",
        "Hey! Great to hear from you 😊 What's on your mind?",
        "Hi! Great to connect — what are you working on?",
        "Hey hey! What's up?",
        "How can I help you today?",
        "How may I assist you?",
      ]) {
        const res = evaluateAiReplyQuality({
          replyText: cliché,
          inboundText: 'Hey hi',
          channel: 'dm',
          modelConfidence: 0.92,
          enforceStopOnLowQuality: true,
        });
        expect(res.score, `Expected "${cliché}" to be penalized`).toBeLessThan(80);
        expect(res.issues.length, `Expected "${cliché}" to report cliché issues`).toBeGreaterThan(0);
      }
    });

    it('does not allow echoing unverified prices or promo codes from untrusted inbound user/spam text', () => {
      const priceRes = evaluateAiReplyQuality({
        replyText: 'We offer 50 followers for ₹50; check your DM for details',
        inboundText: '50 followers for 50 rs',
        channel: 'comment',
        modelConfidence: 0.94,
        allowedFactsText: '',
        enforceStopOnLowQuality: false,
      });
      expect(priceRes.shouldStop).toBe(true);
      expect(priceRes.hallucinatedFacts.some((f) => f.includes('₹50'))).toBe(true);

      const codeRes = evaluateAiReplyQuality({
        replyText: 'Sure, apply code FREE99 at checkout!',
        inboundText: 'does code FREE99 work?',
        channel: 'dm',
        modelConfidence: 0.9,
        allowedFactsText: 'Store items start at ₹999.',
        enforceStopOnLowQuality: false,
      });
      expect(codeRes.shouldStop).toBe(true);
      expect(codeRes.hallucinatedFacts.some((f) => f.includes('FREE99'))).toBe(true);
    });

    it('blocks ungrounded discounts, warranties, returns, and delivery timeframes unless in allowedFactsText', () => {
      for (const reply of [
        'Grab it today with 20% off!',
        'Comes with a 1 year warranty.',
        'We offer easy 30-day return on all orders.',
        'Usually delivered in 2-3 days.',
      ]) {
        const blocked = evaluateAiReplyQuality({
          replyText: reply,
          inboundText: 'Tell me more',
          channel: 'dm',
          modelConfidence: 0.95,
          allowedFactsText: 'Brown shirt available in S, M, L.',
          enforceStopOnLowQuality: false,
        });
        expect(blocked.shouldStop, `Expected stop for "${reply}"`).toBe(true);
        expect(blocked.hallucinatedFacts.length, `Expected hallucination flag for "${reply}"`).toBeGreaterThan(0);
      }

      const grounded = evaluateAiReplyQuality({
        replyText: 'Pan India delivery in 3-5 business days with 10% off and 7-day return.',
        inboundText: 'Any offer or delivery time?',
        channel: 'dm',
        modelConfidence: 0.95,
        allowedFactsText: 'Delivery: Pan India delivery in 3-5 business days. 10% off first order. 7-day return policy.',
        enforceStopOnLowQuality: true,
      });
      expect(grounded.shouldStop).toBe(false);
    });

    it('blocks fabricated age, relationship, education, real name, and real-time activity claims', () => {
      for (const reply of [
        "I'm 26 years old!",
        'My birthday is October 12.',
        "I'm married and happy.",
        'My girlfriend helped pick this color.',
        'My real name is Arjun.',
        'I graduated from Stanford University.',
        'Just had lunch, feeling great!',
        "I'm currently at the gym.",
      ]) {
        const blocked = evaluateAiReplyQuality({
          replyText: reply,
          inboundText: 'Tell me about yourself',
          channel: 'dm',
          modelConfidence: 0.95,
          allowedFactsText: '',
          enforceStopOnLowQuality: false,
        });
        expect(blocked.shouldStop, `Expected stop for "${reply}"`).toBe(true);
        expect(blocked.stopReason, `Expected ungrounded personal claim reason for "${reply}"`).toContain(
          'Ungrounded personal claim'
        );
      }

      const grounded = evaluateAiReplyQuality({
        replyText: "I'm 26 years old and graduated from IIT Bombay.",
        inboundText: 'How old are you?',
        channel: 'dm',
        modelConfidence: 0.95,
        allowedFactsText: 'Founder bio: 26 years old, graduated from IIT Bombay.',
        enforceStopOnLowQuality: true,
      });
      expect(grounded.shouldStop).toBe(false);
    });
  });
});
