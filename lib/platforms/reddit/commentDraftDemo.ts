/**
 * Opt-in, per-post, draft-only mock Reddit public-comment workflow.
 *
 * Strict guarantees:
 * - Zero external AI providers (Groq, Anthropic, OpenAI, Gemini, etc.)
 * - Zero live Reddit reads or replies
 * - Zero auto-send
 * - Zero private messaging (DM)
 * - Strictly grounded in user-provided saved post context only
 */

export const REDDIT_COMMENT_DEMO_POLICY = {
  mode: 'draft_only_mock',
  liveRedditReadsEnabled: false,
  liveRedditRepliesEnabled: false,
  autoSendEnabled: false,
  privateMessagingEnabled: false,
  externalAiProvidersUsed: false,
  futureLiveBlocker:
    'Live or automatic Reddit comment replies remain disabled unless Reddit grants written commercial approval for that exact use case.',
} as const;

export interface SyntheticRedditQuestion {
  id: string;
  label: string;
  authorHandle: string;
  question: string;
  category: 'grounded' | 'missing_info' | 'unclear';
}

export const DEFAULT_SYNTHETIC_REDDIT_QUESTIONS: SyntheticRedditQuestion[] = [
  {
    id: 'mock-grounded-supported',
    label: 'Factual question answerable from saved post context',
    authorHandle: 'u/curious_builder',
    question: 'Does this support Windows desktop export and offline CSV downloads?',
    category: 'grounded',
  },
  {
    id: 'mock-missing-pricing',
    label: 'Question asking for info missing from saved context',
    authorHandle: 'u/budget_checker',
    question: 'What is the refund policy and exact annual enterprise discount price?',
    category: 'missing_info',
  },
  {
    id: 'mock-unclear-ambiguous',
    label: 'Ambiguous / unclear incoming question',
    authorHandle: 'u/quick_reader',
    question: 'Wait does it work for that other one too?',
    category: 'unclear',
  },
];

export type HumanReviewReasonCode =
  | 'MISSING_CONTEXT'
  | 'UNCLEAR_QUESTION'
  | 'UNSUPPORTED_ANSWER'
  | 'SENSITIVE_OR_PRIVATE_REQUEST';

export interface HumanReviewNotification {
  required: true;
  title: string;
  message: string;
  reasonCode: HumanReviewReasonCode;
}

export interface CommentDraftEvaluation {
  status: 'draft_ready' | 'needs_human_review';
  draftReply: string | null;
  matchedContextExcerpts: string[];
  confidenceScore: number;
  humanReviewNotification: HumanReviewNotification | null;
  policy: typeof REDDIT_COMMENT_DEMO_POLICY;
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'do', 'does', 'did', 'can', 'could', 'will', 'would', 'should', 'may', 'might',
  'have', 'has', 'had', 'this', 'that', 'these', 'those', 'it', 'its', 'they',
  'them', 'their', 'you', 'your', 'we', 'our', 'i', 'me', 'my', 'for', 'and',
  'or', 'but', 'if', 'in', 'on', 'at', 'to', 'of', 'with', 'from', 'by', 'as',
  'about', 'into', 'how', 'what', 'when', 'where', 'why', 'which', 'who',
  'any', 'all', 'some', 'more', 'also', 'too', 'just', 'very', 'wait', 'please',
  'hey', 'hi', 'hello', 'thanks', 'thank', 'work', 'works', 'working', 'really',
  'still', 'there', 'here', 'one', 'other', 'thing', 'stuff', 'way', 'kind',
]);

const PRIVATE_MESSAGE_PATTERNS = [
  /\bdm\s+me\b/i,
  /\bprivate\s+message\b/i,
  /\bsend\s+(?:me\s+)?a\s+dm\b/i,
  /\bpm\s+me\b/i,
  /\bemail\s+me\s+directly\b/i,
  /\bwhatsapp\b/i,
];

const VAGUE_REFERENCE_PATTERNS = [
  /\bthat\s+other\s+(?:one|thing|feature|option)\b/i,
  /\bthe\s+other\s+(?:one|thing)\b/i,
  /^(?:huh|what|why|same|this|\?+|\.+|does it\??|is it\??|how\??)$/i,
];

const INTENT_GROUPS: Array<{ name: string; terms: string[] }> = [
  { name: 'pricing', terms: ['price', 'pricing', 'cost', 'fee', 'discount', 'refund', 'billing', 'subscription', 'enterprise'] },
  { name: 'schedule', terms: ['date', 'deadline', 'launch', 'release', 'roadmap', 'when', 'eta'] },
  { name: 'platform', terms: ['windows', 'mac', 'macos', 'linux', 'ios', 'android', 'mobile', 'desktop', 'browser', 'offline'] },
  { name: 'security', terms: ['security', 'encrypt', 'encrypted', 'privacy', 'gdpr', 'soc2', 'compliance', 'hipaa'] },
];

function stemBasic(token: string): string {
  if (token.length > 4 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

function tokenizeMeaningful(text: string): string[] {
  const words = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s/-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);

  const unique = new Set<string>();
  for (const w of words) {
    if (STOPWORDS.has(w)) continue;
    const stemmed = stemBasic(w);
    if (stemmed.length >= 2 && !STOPWORDS.has(stemmed)) {
      unique.add(stemmed);
    }
  }
  return Array.from(unique);
}

function splitContextSentences(context: string): string[] {
  return (context || '')
    .replace(/\r\n/g, '\n')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*•]\s*/, '').trim())
    .filter((s) => s.length >= 8);
}

function detectIntentGroups(tokens: string[]): string[] {
  const tokenSet = new Set(tokens);
  const matched: string[] = [];
  for (const group of INTENT_GROUPS) {
    if (group.terms.some((t) => tokenSet.has(stemBasic(t)))) {
      matched.push(group.name);
    }
  }
  return matched;
}

function needsHumanReview(
  reasonCode: HumanReviewReasonCode,
  title: string,
  message: string,
  confidenceScore = 0
): CommentDraftEvaluation {
  return {
    status: 'needs_human_review',
    draftReply: null,
    matchedContextExcerpts: [],
    confidenceScore,
    humanReviewNotification: {
      required: true,
      title,
      message,
      reasonCode,
    },
    policy: REDDIT_COMMENT_DEMO_POLICY,
  };
}

/**
 * Evaluates a synthetic incoming public question against user-provided saved
 * post context using purely deterministic local matching.
 * Never calls external AI providers, never reads/replies on Reddit, and never
 * invents answers when context is missing or unclear.
 */
export function evaluateMockRedditQuestion(input: {
  enabled: boolean;
  postContext: string;
  question: string;
  authorHandle?: string;
}): CommentDraftEvaluation {
  if (!input.enabled) {
    return needsHumanReview(
      'MISSING_CONTEXT',
      'Mock comment demo disabled',
      'Enable the opt-in draft-only mock comment demo on this post to evaluate synthetic public questions locally.'
    );
  }

  const context = (input.postContext || '').trim();
  const question = (input.question || '').trim();

  if (context.length < 15) {
    return needsHumanReview(
      'MISSING_CONTEXT',
      'Saved post context required',
      'Add factual saved post context before generating a reviewable reply draft. Unool will not invent answers without grounded context.'
    );
  }

  if (PRIVATE_MESSAGE_PATTERNS.some((re) => re.test(question))) {
    return needsHumanReview(
      'SENSITIVE_OR_PRIVATE_REQUEST',
      'Private message request flagged for human review',
      'Private messaging and DMs are disabled on Reddit. Review this question manually in public.'
    );
  }

  if (question.length < 10 || VAGUE_REFERENCE_PATTERNS.some((re) => re.test(question))) {
    return needsHumanReview(
      'UNCLEAR_QUESTION',
      'Unclear question — human review required',
      'This question appears ambiguous or lacks a clear subject. Review manually instead of drafting a guessed reply.'
    );
  }

  const queryTokens = tokenizeMeaningful(question);
  if (queryTokens.length < 2) {
    return needsHumanReview(
      'UNCLEAR_QUESTION',
      'Unclear question — human review required',
      'Not enough specific detail in the question to safely ground a reply. Review and answer manually.'
    );
  }

  const sentences = splitContextSentences(context);
  if (sentences.length === 0) {
    return needsHumanReview(
      'MISSING_CONTEXT',
      'Saved post context required',
      'Add clear factual sentences in saved post context before running the draft-only mock workflow.'
    );
  }

  const queryIntents = detectIntentGroups(queryTokens);

  const scored = sentences
    .map((sentence) => {
      const sentenceTokens = new Set(tokenizeMeaningful(sentence));
      const matchedTokens = queryTokens.filter((t) => sentenceTokens.has(t));
      const coverage = matchedTokens.length / queryTokens.length;
      const sentenceIntents = detectIntentGroups(Array.from(sentenceTokens));
      const intentSatisfied =
        queryIntents.length === 0 ||
        queryIntents.some((intent) => sentenceIntents.includes(intent));
      return {
        sentence,
        overlapCount: matchedTokens.length,
        coverage,
        intentSatisfied,
      };
    })
    .filter((entry) => entry.overlapCount >= 1)
    .sort((a, b) => b.coverage - a.coverage || b.overlapCount - a.overlapCount);

  if (scored.length === 0) {
    return needsHumanReview(
      'UNSUPPORTED_ANSWER',
      'Human review required — answer not in context',
      'Saved post context does not mention the details needed to answer this question. No draft was generated to avoid inventing facts.',
      0
    );
  }

  // Union coverage across top 2 matching sentences so multi-part questions
  // grounded across two context bullets still match accurately.
  const topCandidates = scored.slice(0, 2).filter((s) => s.overlapCount >= 1);
  const combinedMatched = new Set<string>();
  const combinedIntents = new Set<string>();
  for (const candidate of topCandidates) {
    const tokens = tokenizeMeaningful(candidate.sentence);
    const tokenSet = new Set(tokens);
    for (const q of queryTokens) {
      if (tokenSet.has(q)) combinedMatched.add(q);
    }
    for (const intent of detectIntentGroups(tokens)) {
      combinedIntents.add(intent);
    }
  }

  const combinedCoverage = Number((combinedMatched.size / queryTokens.length).toFixed(2));
  const allRequiredIntentsCovered =
    queryIntents.length === 0 ||
    queryIntents.every((intent) => combinedIntents.has(intent));

  const hasSufficientGrounding =
    allRequiredIntentsCovered &&
    ((combinedMatched.size >= 2 && combinedCoverage >= 0.45) ||
      (queryTokens.length === 2 && combinedMatched.size === 2));

  if (!hasSufficientGrounding) {
    return needsHumanReview(
      'UNSUPPORTED_ANSWER',
      'Human review required — insufficient context',
      'The saved post context does not clearly support a complete answer to this question. Review and reply manually—Unool will not invent an answer.',
      combinedCoverage
    );
  }

  const matchedExcerpts = topCandidates
    .filter((candidate) => {
      const tokenSet = new Set(tokenizeMeaningful(candidate.sentence));
      return queryTokens.some((q) => tokenSet.has(q));
    })
    .slice(0, 2)
    .map((candidate) => candidate.sentence);

  const normalizedHandle =
    input.authorHandle && input.authorHandle.trim()
      ? input.authorHandle.trim().replace(/^\/?u\//i, '')
      : null;
  const greeting = normalizedHandle ? `Thanks for asking, u/${normalizedHandle}!` : 'Thanks for asking!';
  const groundedFacts = matchedExcerpts
    .map((line) => (/[.!?]$/.test(line) ? line : `${line}.`))
    .join(' ');
  const draftReply = `${greeting} Based on the details shared in this post: ${groundedFacts}`;

  return {
    status: 'draft_ready',
    draftReply,
    matchedContextExcerpts: matchedExcerpts,
    confidenceScore: combinedCoverage,
    humanReviewNotification: null,
    policy: REDDIT_COMMENT_DEMO_POLICY,
  };
}
