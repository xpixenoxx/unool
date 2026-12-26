import { isRedditRepostEnabled } from './capabilities';

/**
 * Official Reddit Data API Assessment for User-Initiated Reposting (formerly Crossposting)
 *
 * - Endpoint: POST https://oauth.reddit.com/api/submit
 * - Parameters: api_type='json', kind='crosspost', crosspost_fullname='t3_<id>',
 *   sr='<destinationSubreddit>', title='<title>'
 * - Credit preservation: Reddit's native crosspost mechanism links back to the
 *   original post, author, and source subreddit automatically.
 * - Blocker: External commercial SaaS usage requires written Reddit commercial
 *   pre-approval and access to eligible destination subreddit metadata/rules.
 *   Therefore `REDDIT_REPOST_ENABLED` defaults to `false`.
 */
export const REDDIT_REPOST_API_ASSESSMENT = {
  endpoint: 'https://oauth.reddit.com/api/submit',
  kind: 'crosspost',
  preservesOriginalCredit: true,
  maxTargetsPerUserAction: 1,
  bulkOrAutomaticAllowed: false,
  maxRepostsPerHour: 3,
  externalCommercialBlocker:
    'External commercial SaaS access requires written Reddit pre-approval under the Responsible Builder Policy and Data API Terms.',
} as const;

export interface RedditRepostRequest {
  /** Post ID or fullname (e.g. "abc123" or "t3_abc123") of the original Reddit post */
  sourcePostId: string;
  /** Original author username (for credit tracking/display) */
  sourceAuthor?: string;
  /** Original subreddit name without r/ prefix */
  sourceSubreddit?: string;
  /** Destination subreddit name (single target only) */
  destinationSubreddit: string;
  /** Post title (<= 300 chars) */
  title: string;
  /** Whether the source post is a self/text post vs link/media post */
  sourcePostKind?: 'self' | 'link' | 'image' | 'video';
  /** Must be explicitly true; automatic/scheduled/bulk reposts are forbidden */
  initiatedByUser: boolean;
  /** Number of destination targets selected in this action (must be 1) */
  targetCount?: number;
  /** Count of user-initiated reposts made within the last hour (anti-spam check) */
  recentRepostCountInWindow?: number;
  /** Previously crossposted destination subreddits for this same sourcePostId */
  alreadyRepostedTo?: string[];
  /** Whether a required destination flair has been selected (when applicable) */
  flairSelected?: boolean;
}

export interface SubredditRepostRuleMetadata {
  allowCrossposts?: boolean;
  subredditType?: 'public' | 'restricted' | 'private' | 'archived' | string;
  submissionType?: 'any' | 'link' | 'self' | string;
  flairRequired?: boolean;
  over18?: boolean;
}

export type RedditRepostBlockCode =
  | 'ALLOWED'
  | 'AUTOMATIC_OR_BULK_REPOST_FORBIDDEN'
  | 'INVALID_SOURCE_POST'
  | 'INVALID_DESTINATION_SUBREDDIT'
  | 'DUPLICATE_DESTINATION'
  | 'ANTI_SPAM_RATE_LIMIT'
  | 'SUBREDDIT_RULE_DISALLOWS_CROSSPOST'
  | 'SUBREDDIT_NOT_PUBLICLY_POSTABLE'
  | 'SUBREDDIT_SUBMISSION_TYPE_MISMATCH'
  | 'SUBREDDIT_FLAIR_REQUIRED'
  | 'COMMERCIAL_APPROVAL_REQUIRED';

export interface RedditRepostPayload {
  api_type: 'json';
  kind: 'crosspost';
  sr: string;
  title: string;
  crosspost_fullname: string;
}

export interface RedditRepostEvaluation {
  allowed: boolean;
  code: RedditRepostBlockCode;
  reason: string;
  preserveOriginalCredit: boolean;
  crosspostFullname: string | null;
  crosspostPayload: RedditRepostPayload | null;
}

const SUBREDDIT_PATTERN = /^[A-Za-z0-9_]{2,21}$/;
const POST_ID_PATTERN = /^(?:t3_)?([A-Za-z0-9]{4,12})$/;

function normalizeSubreddit(raw: string): string | null {
  const cleaned = (raw || '').trim().replace(/^\/?r\//i, '').replace(/\/+$/, '');
  return SUBREDDIT_PATTERN.test(cleaned) ? cleaned : null;
}

function normalizePostFullname(raw: string): string | null {
  const trimmed = (raw || '').trim();
  const match = trimmed.match(POST_ID_PATTERN);
  if (!match?.[1]) return null;
  return `t3_${match[1].toLowerCase()}`;
}

/**
 * Evaluates whether a single user-initiated Reddit repost (crosspost) is permitted.
 * Enforces anti-spam limits, single-target constraint, destination subreddit rules,
 * original credit preservation, and the commercial approval feature gate.
 */
export function evaluateRedditRepost(
  request: RedditRepostRequest,
  destinationRules?: SubredditRepostRuleMetadata
): RedditRepostEvaluation {
  const baseDeny = (
    code: Exclude<RedditRepostBlockCode, 'ALLOWED'>,
    reason: string,
    crosspostFullname: string | null = null
  ): RedditRepostEvaluation => ({
    allowed: false,
    code,
    reason,
    preserveOriginalCredit: true,
    crosspostFullname,
    crosspostPayload: null,
  });

  if (!request.initiatedByUser || (request.targetCount !== undefined && request.targetCount !== 1)) {
    return baseDeny(
      'AUTOMATIC_OR_BULK_REPOST_FORBIDDEN',
      'Only single-target, explicitly user-initiated Reddit reposts are permitted. Bulk or automatic reposting is forbidden.'
    );
  }

  const crosspostFullname = normalizePostFullname(request.sourcePostId);
  if (!crosspostFullname) {
    return baseDeny(
      'INVALID_SOURCE_POST',
      'A valid source Reddit post ID or t3_ fullname is required to preserve original post attribution.'
    );
  }

  const destination = normalizeSubreddit(request.destinationSubreddit);
  if (!destination) {
    return baseDeny(
      'INVALID_DESTINATION_SUBREDDIT',
      'Destination must be a valid subreddit name (2–21 alphanumeric or underscore characters).',
      crosspostFullname
    );
  }

  const sourceSr = request.sourceSubreddit ? normalizeSubreddit(request.sourceSubreddit) : null;
  const already = (request.alreadyRepostedTo || [])
    .map((s) => normalizeSubreddit(s)?.toLowerCase())
    .filter(Boolean);
  if (
    already.includes(destination.toLowerCase()) ||
    (sourceSr && sourceSr.toLowerCase() === destination.toLowerCase())
  ) {
    return baseDeny(
      'DUPLICATE_DESTINATION',
      `This post already originates from or was already reposted to r/${destination}.`,
      crosspostFullname
    );
  }

  const recentCount = request.recentRepostCountInWindow ?? 0;
  if (recentCount >= REDDIT_REPOST_API_ASSESSMENT.maxRepostsPerHour) {
    return baseDeny(
      'ANTI_SPAM_RATE_LIMIT',
      `Anti-spam limit reached (${recentCount}/${REDDIT_REPOST_API_ASSESSMENT.maxRepostsPerHour} reposts in the last hour). Wait before reposting again.`,
      crosspostFullname
    );
  }

  if (destinationRules) {
    if (destinationRules.allowCrossposts === false) {
      return baseDeny(
        'SUBREDDIT_RULE_DISALLOWS_CROSSPOST',
        `r/${destination} rules disallow crossposts/reposts.`,
        crosspostFullname
      );
    }

    const srType = destinationRules.subredditType?.toLowerCase();
    if (srType && srType !== 'public') {
      return baseDeny(
        'SUBREDDIT_NOT_PUBLICLY_POSTABLE',
        `r/${destination} is ${srType} and cannot accept public crossposts via this flow.`,
        crosspostFullname
      );
    }

    const subType = destinationRules.submissionType?.toLowerCase();
    const sourceKind = request.sourcePostKind || 'self';
    if (subType === 'self' && sourceKind !== 'self') {
      return baseDeny(
        'SUBREDDIT_SUBMISSION_TYPE_MISMATCH',
        `r/${destination} only accepts text (self) posts and cannot accept a ${sourceKind} repost.`,
        crosspostFullname
      );
    }
    if (subType === 'link' && sourceKind === 'self') {
      return baseDeny(
        'SUBREDDIT_SUBMISSION_TYPE_MISMATCH',
        `r/${destination} only accepts link posts and cannot accept a text (self) repost.`,
        crosspostFullname
      );
    }

    if (destinationRules.flairRequired && !request.flairSelected) {
      return baseDeny(
        'SUBREDDIT_FLAIR_REQUIRED',
        `r/${destination} requires selecting a post flair before reposting.`,
        crosspostFullname
      );
    }
  }

  if (!isRedditRepostEnabled()) {
    return baseDeny(
      'COMMERCIAL_APPROVAL_REQUIRED',
      'User-initiated Reddit reposting (crossposting) is currently disabled pending Reddit external commercial API approval.',
      crosspostFullname
    );
  }

  const cleanTitle = (request.title || '').trim().slice(0, 300);
  if (!cleanTitle) {
    return baseDeny(
      'INVALID_SOURCE_POST',
      'A non-empty title is required for a Reddit crosspost.',
      crosspostFullname
    );
  }

  return {
    allowed: true,
    code: 'ALLOWED',
    reason: 'Eligible for single user-initiated crosspost preserving original post credit.',
    preserveOriginalCredit: true,
    crosspostFullname,
    crosspostPayload: {
      api_type: 'json',
      kind: 'crosspost',
      sr: destination,
      title: cleanTitle,
      crosspost_fullname: crosspostFullname,
    },
  };
}
