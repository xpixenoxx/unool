import { describe, it, expect } from 'vitest';
import {
  isInternalTechnicalRationale,
  sanitizeTriageRationale,
} from '../triageRationale';

describe('triageRationale', () => {
  it.each([
    'Classification failed: Groq API error (429)',
    'AI classification exception: Request too large on tokens per minute (TPM): Limit 8000',
    'DM classification failed: The model qwen/qwen3.8-27b does not exist or you do not have access to it.',
    "The model 'foo-bar' isn't exist",
    'model_not_found: openai/gpt-oss-120b',
    'Model limit reached for today (TPD exceeded)',
    'All Groq fallback models failed',
    'fallback llama-3.1-8b-instant also failed: rate limit exceeded',
    'GROQ_API_KEY not configured in environment variables',
    'Outbound dispatch failed permanently (OAuthException (#200)) after 3 attempts',
    'Reply delivery failed: Permission denied (403): pages_read_user_content',
    'Private DM failed: Meta API error HTTP 503',
    'Failed to decrypt or refresh access token',
    'PARSE_ERROR: No valid JSON object found in model output',
    'Groq request time budget exceeded',
    'TypeError: Cannot read properties of undefined',
    'Plan quota data unavailable — enquiry preserved for human review.',
    'Usage quota temporarily unavailable — enquiry preserved for human review.',
    'Send failed — check account permissions and messaging window',
    'Application request limit reached (#4)',
    'YouTube quotaExceeded for project',
    'Apps with Trial access may not create Pins — use api-sandbox.pinterest.com',
    'PGRST204: Supabase schema cache refresh pending',
  ])('flags and replaces internal error rationale: %s', (raw) => {
    expect(isInternalTechnicalRationale(raw)).toBe(true);
    const cleaned = sanitizeTriageRationale(raw, { channel: 'comment' });
    expect(cleaned).toBe('Held for your personal review so you can craft the exact reply you want.');
    expect(cleaned).not.toMatch(/groq|openai|model|classification failed|oauth|429|503|api key/i);
  });

  it('selects tailored brand-safe fallbacks by classification and channel', () => {
    expect(
      sanitizeTriageRationale('Classification failed: 429', {
        channel: 'comment',
        classification: 'negative',
      })
    ).toBe('Held for your personal attention so you can handle this message directly.');

    expect(
      sanitizeTriageRationale('DM classification failed: timeout', {
        channel: 'dm',
        classification: 'purchase_intent',
      })
    ).toBe('Routed to your queue so you can share the most accurate, personalized reply.');

    expect(
      sanitizeTriageRationale('DM classification failed: timeout', {
        channel: 'dm',
      })
    ).toBe('Routed to your inbox for a personal reply so this conversation gets the best touch.');

    expect(
      sanitizeTriageRationale('AI classification exception: 500', {
        channel: 'story',
      })
    ).toBe('Held for your personal review so you can reply to this story interaction directly.');

    expect(
      sanitizeTriageRationale('Classification failed: model_not_found', {
        channel: 'threads',
      })
    ).toBe('Held for your personal review so you can reply in your exact voice.');
  });

  it.each([
    '[Collab & Promotion] Collaboration or promotion inquiry — held in Triage for creator review without AI auto-reply.',
    'Unsolicited Link Guard: withheld link because commenter did not ask for one.',
    'Negative Criticism Guard: dissatisfied feedback routed for creator review.',
    'Clarification Guard: reply asked for missing context.',
    'Grounding Guard: Definition not present in verified brand materials.',
    'Conversation turn limit reached (15 replies); escalated for human handling.',
    'Generated reply too similar to recent replies — flagged for review',
  ])('preserves legitimate business rationale unchanged: %s', (raw) => {
    expect(isInternalTechnicalRationale(raw)).toBe(false);
    expect(sanitizeTriageRationale(raw, { channel: 'comment' })).toBe(raw);
  });

  it('returns channel fallback for empty or null rationale', () => {
    expect(sanitizeTriageRationale('', { channel: 'dm' })).toBe(
      'Routed to your inbox for a personal reply so this conversation gets the best touch.'
    );
    expect(sanitizeTriageRationale(null, { channel: 'threads' })).toBe(
      'Held for your personal review so you can reply in your exact voice.'
    );
  });
});
