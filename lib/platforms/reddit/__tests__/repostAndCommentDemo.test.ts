import { afterEach, describe, expect, it } from 'vitest';
import {
  REDDIT_REPOST_API_ASSESSMENT,
  evaluateRedditRepost,
} from '../repostPolicy';
import {
  DEFAULT_SYNTHETIC_REDDIT_QUESTIONS,
  REDDIT_COMMENT_DEMO_POLICY,
  evaluateMockRedditQuestion,
} from '../commentDraftDemo';

describe('Reddit user-initiated repost (crosspost) policy evaluation', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('remains disabled by default pending Reddit commercial API approval', () => {
    delete process.env.REDDIT_REPOST_ENABLED;
    const result = evaluateRedditRepost(
      {
        sourcePostId: 't3_abc123',
        sourceAuthor: 'original_creator',
        sourceSubreddit: 'u_original_creator',
        destinationSubreddit: 'r/typescript',
        title: 'Helpful TypeScript notes',
        initiatedByUser: true,
        targetCount: 1,
      },
      { allowCrossposts: true, subredditType: 'public', submissionType: 'any' }
    );

    expect(result.allowed).toBe(false);
    expect(result.code).toBe('COMMERCIAL_APPROVAL_REQUIRED');
    expect(result.preserveOriginalCredit).toBe(true);
    expect(result.crosspostFullname).toBe('t3_abc123');
    expect(result.crosspostPayload).toBeNull();
    expect(REDDIT_REPOST_API_ASSESSMENT.bulkOrAutomaticAllowed).toBe(false);
  });

  it('blocks automatic/bulk reposts, duplicate targets, spam, and disallowing subreddit rules', () => {
    process.env.REDDIT_REPOST_ENABLED = 'true';

    // Automatic repost blocked
    expect(
      evaluateRedditRepost({
        sourcePostId: 'abc123',
        destinationSubreddit: 'webdev',
        title: 'Title',
        initiatedByUser: false,
      }).code
    ).toBe('AUTOMATIC_OR_BULK_REPOST_FORBIDDEN');

    // Bulk multi-target repost blocked
    expect(
      evaluateRedditRepost({
        sourcePostId: 'abc123',
        destinationSubreddit: 'webdev',
        title: 'Title',
        initiatedByUser: true,
        targetCount: 3,
      }).code
    ).toBe('AUTOMATIC_OR_BULK_REPOST_FORBIDDEN');

    // Anti-spam rate limit enforced
    expect(
      evaluateRedditRepost({
        sourcePostId: 'abc123',
        destinationSubreddit: 'webdev',
        title: 'Title',
        initiatedByUser: true,
        targetCount: 1,
        recentRepostCountInWindow: 3,
      }).code
    ).toBe('ANTI_SPAM_RATE_LIMIT');

    // Duplicate target blocked
    expect(
      evaluateRedditRepost({
        sourcePostId: 'abc123',
        destinationSubreddit: 'webdev',
        title: 'Title',
        initiatedByUser: true,
        alreadyRepostedTo: ['r/webdev'],
      }).code
    ).toBe('DUPLICATE_DESTINATION');

    // Subreddit rule disallows crosspost
    expect(
      evaluateRedditRepost(
        {
          sourcePostId: 'abc123',
          destinationSubreddit: 'webdev',
          title: 'Title',
          initiatedByUser: true,
        },
        { allowCrossposts: false, subredditType: 'public' }
      ).code
    ).toBe('SUBREDDIT_RULE_DISALLOWS_CROSSPOST');

    // Eligible single user-initiated repost preserves native crosspost attribution
    const allowed = evaluateRedditRepost(
      {
        sourcePostId: 'abc123',
        destinationSubreddit: 'r/typescript',
        title: 'Helpful TypeScript notes',
        sourcePostKind: 'self',
        initiatedByUser: true,
        targetCount: 1,
      },
      { allowCrossposts: true, subredditType: 'public', submissionType: 'any' }
    );
    expect(allowed.allowed).toBe(true);
    expect(allowed.preserveOriginalCredit).toBe(true);
    expect(allowed.crosspostPayload).toEqual({
      api_type: 'json',
      kind: 'crosspost',
      sr: 'typescript',
      title: 'Helpful TypeScript notes',
      crosspost_fullname: 't3_abc123',
    });
  });
});

describe('Reddit draft-only mock public-comment workflow', () => {
  const sampleContext =
    'This release supports Windows desktop export and offline CSV downloads. It works in local folders without cloud sync.';

  it('keeps live reads/replies, auto-send, private messaging, and external AI disabled', () => {
    expect(REDDIT_COMMENT_DEMO_POLICY.mode).toBe('draft_only_mock');
    expect(REDDIT_COMMENT_DEMO_POLICY.liveRedditReadsEnabled).toBe(false);
    expect(REDDIT_COMMENT_DEMO_POLICY.liveRedditRepliesEnabled).toBe(false);
    expect(REDDIT_COMMENT_DEMO_POLICY.autoSendEnabled).toBe(false);
    expect(REDDIT_COMMENT_DEMO_POLICY.privateMessagingEnabled).toBe(false);
    expect(REDDIT_COMMENT_DEMO_POLICY.externalAiProvidersUsed).toBe(false);
  });

  it('generates a reviewable draft grounded ONLY in saved context when clearly supported', () => {
    const groundedPreset = DEFAULT_SYNTHETIC_REDDIT_QUESTIONS.find((q) => q.category === 'grounded')!;
    const result = evaluateMockRedditQuestion({
      enabled: true,
      postContext: sampleContext,
      question: groundedPreset.question,
      authorHandle: groundedPreset.authorHandle,
    });

    expect(result.status).toBe('draft_ready');
    expect(result.draftReply).toBeTruthy();
    expect(result.draftReply).toContain('Windows desktop export');
    expect(result.draftReply).toContain('offline CSV downloads');
    expect(result.matchedContextExcerpts.length).toBeGreaterThan(0);
    expect(result.humanReviewNotification).toBeNull();
    expect(result.policy.externalAiProvidersUsed).toBe(false);
    expect(result.policy.autoSendEnabled).toBe(false);
  });

  it('flags missing-info questions for human review without inventing an answer', () => {
    const missingPreset = DEFAULT_SYNTHETIC_REDDIT_QUESTIONS.find(
      (q) => q.category === 'missing_info'
    )!;
    const result = evaluateMockRedditQuestion({
      enabled: true,
      postContext: sampleContext,
      question: missingPreset.question,
      authorHandle: missingPreset.authorHandle,
    });

    expect(result.status).toBe('needs_human_review');
    expect(result.draftReply).toBeNull();
    expect(result.humanReviewNotification?.required).toBe(true);
    expect(result.humanReviewNotification?.reasonCode).toBe('UNSUPPORTED_ANSWER');
  });

  it('flags unclear/ambiguous questions, private-message requests, and disabled opt-in', () => {
    const unclearPreset = DEFAULT_SYNTHETIC_REDDIT_QUESTIONS.find((q) => q.category === 'unclear')!;
    const unclear = evaluateMockRedditQuestion({
      enabled: true,
      postContext: sampleContext,
      question: unclearPreset.question,
    });
    expect(unclear.status).toBe('needs_human_review');
    expect(unclear.draftReply).toBeNull();
    expect(unclear.humanReviewNotification?.reasonCode).toBe('UNCLEAR_QUESTION');

    const dmReq = evaluateMockRedditQuestion({
      enabled: true,
      postContext: sampleContext,
      question: 'Can you DM me the private link directly?',
    });
    expect(dmReq.status).toBe('needs_human_review');
    expect(dmReq.draftReply).toBeNull();
    expect(dmReq.humanReviewNotification?.reasonCode).toBe('SENSITIVE_OR_PRIVATE_REQUEST');

    const optOut = evaluateMockRedditQuestion({
      enabled: false,
      postContext: sampleContext,
      question: 'Does this support Windows desktop export and offline CSV downloads?',
    });
    expect(optOut.status).toBe('needs_human_review');
    expect(optOut.draftReply).toBeNull();
  });
});
