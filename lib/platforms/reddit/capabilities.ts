import { config } from '@/lib/config/schema';

/**
 * Dynamic boolean env check so local tests can toggle Reddit capability flags
 * without mutating cached module config. Defaults to false (fail-closed).
 */
function readFlag(envKey: string, configValue: boolean | undefined): boolean {
  const raw = process.env[envKey];
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    return normalized === 'true' || normalized === '1';
  }
  return Boolean(configValue);
}

/**
 * Subreddit publishing requires written Reddit commercial pre-approval
 * and opt-in configuration. Disabled by default.
 */
export function isRedditSubredditPublishingEnabled(): boolean {
  return readFlag('REDDIT_SUBREDDIT_PUBLISHING_ENABLED', config.REDDIT_SUBREDDIT_PUBLISHING_ENABLED);
}

/**
 * Remote post deletion via POST /api/del requires the `edit` OAuth scope
 * and explicit opt-in. Disabled by default to enforce least privilege.
 */
export function isRedditRemoteDeleteEnabled(): boolean {
  return readFlag('REDDIT_REMOTE_DELETE_ENABLED', config.REDDIT_REMOTE_DELETE_ENABLED);
}

/**
 * User-initiated reposting (crossposting) via kind=crosspost requires written
 * Reddit commercial pre-approval. Disabled by default.
 */
export function isRedditRepostEnabled(): boolean {
  return readFlag('REDDIT_REPOST_ENABLED', config.REDDIT_REPOST_ENABLED);
}

/**
 * Controls whether Reddit-derived posts/captions/metrics may be transmitted
 * to external AI providers (e.g., Groq, Anthropic, OpenAI, Gemini).
 * Defaults strictly to false until expressly permitted and verified.
 */
export function isRedditExternalAiPermitted(): boolean {
  return readFlag('REDDIT_AI_ANALYSIS_PERMITTED', config.REDDIT_AI_ANALYSIS_PERMITTED);
}

/**
 * Live or automatic Reddit comment reads/replies are hard-disabled until
 * Reddit grants written commercial approval for that exact use case.
 */
export function isRedditLiveCommentWorkflowEnabled(): boolean {
  return false;
}

/**
 * Reddit Data API requires User-Agent in the format:
 * `<platform>:<app ID>:<version> (by /u/<reddit username>)`
 */
export const REDDIT_USER_AGENT_PATTERN =
  /^[a-z0-9._-]+:[a-z0-9._-]+:[a-z0-9._-]+ \(by \/u\/[A-Za-z0-9_-]{3,20}\)$/i;

const PLACEHOLDER_USERNAMES = new Set([
  'unconfigured_reddit_username',
  'your_reddit_username',
  'example_user',
  'placeholder',
]);

export function isCompliantRedditUserAgent(ua: string | undefined | null): boolean {
  if (!ua || typeof ua !== 'string') return false;
  const trimmed = ua.trim();
  if (!REDDIT_USER_AGENT_PATTERN.test(trimmed)) return false;
  const match = trimmed.match(/\(by \/u\/([A-Za-z0-9_-]+)\)$/i);
  if (!match?.[1]) return false;
  return !PLACEHOLDER_USERNAMES.has(match[1].toLowerCase());
}

export interface ResolvedRedditUserAgent {
  userAgent: string;
  configured: boolean;
  compliant: boolean;
}

/**
 * Resolves the configured Reddit User-Agent without assuming ownership of
 * any Reddit username (e.g., never hardcodes `/u/unool_app`).
 */
export function resolveRedditUserAgent(): ResolvedRedditUserAgent {
  const raw = (process.env.REDDIT_USER_AGENT || config.REDDIT_USER_AGENT || '').trim();
  if (raw) {
    return {
      userAgent: raw,
      configured: true,
      compliant: isCompliantRedditUserAgent(raw),
    };
  }
  return {
    userAgent: 'web:unool:1.0.0 (by /u/UNCONFIGURED_REDDIT_USERNAME)',
    configured: false,
    compliant: false,
  };
}

/**
 * Least-privilege OAuth scopes requested for Reddit connections.
 * - Base: `identity` (profile username/id), `submit` (user-approved text post),
 *   `read` (basic post upvote/comment metrics on published posts).
 * - Optional `mysubreddits`: ONLY when subreddit publishing is explicitly enabled.
 * - Optional `edit`: ONLY when remote deletion is explicitly enabled.
 */
export function getRedditRequestedScopes(): string[] {
  const scopes = ['identity', 'submit', 'read'];
  if (isRedditSubredditPublishingEnabled()) {
    scopes.push('mysubreddits');
  }
  if (isRedditRemoteDeleteEnabled()) {
    scopes.push('edit');
  }
  return scopes;
}

export const REDDIT_CAPABILITY_SUMMARY = {
  profileTextPosting: {
    status: 'supported',
    note: 'Text-only self posts to the connected user profile (u/<username>).',
  },
  subredditPublishing: {
    status: 'disabled_pending_approval',
    envFlag: 'REDDIT_SUBREDDIT_PUBLISHING_ENABLED',
    note: 'Subreddit selection and posting remain disabled until Reddit grants commercial API approval.',
  },
  nativeImageAndVideoUpload: {
    status: 'unsupported_external_api',
    note: 'Organic image/video upload (/api/media/asset.json) is not publicly documented for external commercial Data API integrations. Native uploads are disabled.',
  },
  remoteDeletion: {
    status: 'disabled_by_default',
    envFlag: 'REDDIT_REMOTE_DELETE_ENABLED',
    note: 'Requires the edit OAuth scope and explicit enablement; disabled by default under least-privilege scoping.',
  },
  repostingCrosspost: {
    status: 'disabled_pending_approval',
    envFlag: 'REDDIT_REPOST_ENABLED',
    note: 'Single-target user-initiated crossposting preserving attribution is evaluated via policy guard but disabled pending commercial approval.',
  },
  externalAiAnalysis: {
    status: 'disabled_by_default',
    envFlag: 'REDDIT_AI_ANALYSIS_PERMITTED',
    note: 'Reddit-derived captions and metrics are excluded from external AI providers unless expressly permitted and verified.',
  },
  liveCommentAutomation: {
    status: 'hard_disabled',
    note: 'Only an opt-in, local, draft-only mock comment workflow is provided. Live Reddit reads/replies, auto-send, and private messaging are disabled pending written Reddit commercial approval.',
  },
} as const;
