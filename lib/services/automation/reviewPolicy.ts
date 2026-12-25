/**
 * Deterministic human-review flagging policy for classified comments and replies.
 * Ensures negative sentiment, complaints, abuse, ambiguity, and spam are reliably
 * routed to the Triage Queue according to workspace toggles, even if the LLM omits
 * `shouldFlagForReview`.
 */
export function resolveCommentReviewFlag(
  classified: {
    classification?: string;
    intent?: string;
    action?: string;
    requiresHumanReview?: boolean;
    shouldFlagForReview?: boolean;
  },
  options: { flagNegative?: boolean; flagSpam?: boolean }
): boolean {
  if (
    classified.classification === 'harmful' ||
    classified.intent === 'ABUSE_OR_HARASSMENT' ||
    classified.intent === 'SENSITIVE_ISSUE'
  ) {
    return true;
  }
  if (
    classified.classification === 'negative' ||
    classified.intent === 'COMPLAINT' ||
    classified.intent === 'NEGATIVE_FEEDBACK' ||
    classified.intent === 'FRUSTRATION' ||
    classified.intent === 'PROVOCATION'
  ) {
    return options.flagNegative !== false;
  }
  if (classified.classification === 'spam' || classified.intent === 'SPAM') {
    return options.flagSpam !== false;
  }
  if (
    classified.intent === 'AMBIGUOUS' ||
    classified.requiresHumanReview === true ||
    classified.action === 'FLAG'
  ) {
    return true;
  }
  return Boolean(classified.shouldFlagForReview);
}
