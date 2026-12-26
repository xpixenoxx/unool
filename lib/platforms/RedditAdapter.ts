import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import {
  PlatformAdapter,
  PlatformAuthConfig,
  TokenResponse,
  UserProfile,
  PublishInput,
  PublishResult,
} from './adapter';
import {
  platformFetch,
  TokenExpiredError,
  AuthenticationError,
  RateLimitedError,
  ValidationError,
  APIError,
  parseRetryAfter,
} from '@/lib/utils/retry';
import {
  getRedditRequestedScopes,
  isRedditRemoteDeleteEnabled,
  isRedditSubredditPublishingEnabled,
  resolveRedditUserAgent,
} from './reddit/capabilities';
import { deriveRedditTitleAndBody, sanitizeRedditOptions } from './reddit/options';

const REDDIT_AUTH_URL = 'https://www.reddit.com/api/v1/authorize';
const REDDIT_TOKEN_URL = 'https://www.reddit.com/api/v1/access_token';
const REDDIT_REVOKE_URL = 'https://www.reddit.com/api/v1/revoke_token';
const REDDIT_OAUTH_API = 'https://oauth.reddit.com';

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MAX_WAIT_MS = 5000;

export interface RedditRateLimitState {
  used: number | null;
  remaining: number | null;
  resetAtMs: number | null;
}

export interface RedditSubredditSummary {
  name: string;
  displayNamePrefixed: string;
  title: string;
  allowCrossposts: boolean;
  submissionType: string;
  over18: boolean;
}

let rateLimitState: RedditRateLimitState = {
  used: null,
  remaining: null,
  resetAtMs: null,
};

let warnedNonCompliantUserAgent = false;

export function getRedditRateLimitState(): Readonly<RedditRateLimitState> {
  return { ...rateLimitState };
}

export function resetRedditRateLimitStateForTests(): void {
  rateLimitState = { used: null, remaining: null, resetAtMs: null };
  warnedNonCompliantUserAgent = false;
}

function getEffectiveUserAgent(): string {
  const resolved = resolveRedditUserAgent();
  if (!resolved.compliant && !warnedNonCompliantUserAgent) {
    warnedNonCompliantUserAgent = true;
    logger.warn(
      'REDDIT_USER_AGENT is missing or does not match Reddit format "<platform>:<appId>:<version> (by /u/<username>)". Configure an owned Reddit username before production use.',
      { configured: resolved.configured }
    );
  }
  return resolved.userAgent;
}

function updateRateLimitFromHeaders(headers: Headers): {
  remaining: number | undefined;
  resetMs: number | undefined;
  retryAfterMs: number | undefined;
} {
  const usedHeader = headers.get('X-Ratelimit-Used') ?? headers.get('x-ratelimit-used');
  const remainingHeader = headers.get('X-Ratelimit-Remaining') ?? headers.get('x-ratelimit-remaining');
  const resetHeader = headers.get('X-Ratelimit-Reset') ?? headers.get('x-ratelimit-reset');
  const retryAfterHeader = headers.get('Retry-After') ?? headers.get('retry-after');

  const used = usedHeader !== null ? Number.parseFloat(usedHeader) : NaN;
  const remaining = remainingHeader !== null ? Number.parseFloat(remainingHeader) : NaN;
  const resetSeconds = resetHeader !== null ? Number.parseFloat(resetHeader) : NaN;
  const retryAfterMs = parseRetryAfter(retryAfterHeader) ?? undefined;
  const resetMs = Number.isFinite(resetSeconds) && resetSeconds >= 0 ? Math.ceil(resetSeconds * 1000) : undefined;

  if (Number.isFinite(used)) {
    rateLimitState.used = used;
  }
  if (Number.isFinite(remaining)) {
    rateLimitState.remaining = remaining;
  }
  if (resetMs !== undefined) {
    rateLimitState.resetAtMs = Date.now() + resetMs;
  }

  return {
    remaining: Number.isFinite(remaining) ? remaining : undefined,
    resetMs,
    retryAfterMs,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePostFullname(platformPostId: string): string {
  const trimmed = (platformPostId || '').trim();
  return trimmed.startsWith('t3_') ? trimmed : `t3_${trimmed}`;
}

export class RedditAdapter implements PlatformAdapter {
  readonly platform = 'reddit' as const;

  get authConfig(): PlatformAuthConfig {
    return {
      clientId: process.env.REDDIT_CLIENT_ID || config.REDDIT_CLIENT_ID || '',
      clientSecret: process.env.REDDIT_CLIENT_SECRET || config.REDDIT_CLIENT_SECRET || '',
      redirectUri:
        process.env.REDDIT_REDIRECT_URI ||
        config.REDDIT_REDIRECT_URI ||
        `${(process.env.NEXT_PUBLIC_APP_URL || config.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/auth/platform/callback`,
      scopes: getRedditRequestedScopes(),
    };
  }

  private getBasicAuthHeader(): string {
    return `Basic ${Buffer.from(`${this.authConfig.clientId}:${this.authConfig.clientSecret}`).toString('base64')}`;
  }

  /**
   * Sends a Reddit HTTP request with:
   * - Consistent compliant configurable User-Agent
   * - X-Ratelimit-Remaining / X-Ratelimit-Reset / Retry-After tracking and bounded retries
   * - Proper HTTP 401 (TokenExpiredError) vs HTTP 403 (AuthenticationError) separation
   */
  private async redditFetch(
    url: string,
    init: RequestInit,
    options: { maxRetries?: number; maxWaitMs?: number } = {}
  ): Promise<Response> {
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    const userAgent = getEffectiveUserAgent();

    const headers = new Headers(init.headers);
    headers.set('User-Agent', userAgent);

    // Honor exhausted rolling window reported by previous Reddit response
    if (
      rateLimitState.remaining !== null &&
      rateLimitState.remaining < 1 &&
      rateLimitState.resetAtMs !== null &&
      rateLimitState.resetAtMs > Date.now()
    ) {
      const waitMs = rateLimitState.resetAtMs - Date.now();
      if (waitMs > maxWaitMs) {
        throw new RateLimitedError(
          `Reddit API rate limit window exhausted. Retry after ${Math.ceil(waitMs / 1000)}s.`,
          waitMs,
          undefined,
          0,
          new Date(rateLimitState.resetAtMs)
        );
      }
      await sleep(waitMs);
    }

    let attempt = 0;
    while (true) {
      const response = await fetch(url, { ...init, headers });
      const rl = updateRateLimitFromHeaders(response.headers);

      if (response.status === 429) {
        const delayMs = rl.retryAfterMs ?? rl.resetMs ?? 1000;
        const resetAt = rl.resetMs !== undefined ? new Date(Date.now() + rl.resetMs) : undefined;
        if (attempt < maxRetries && delayMs <= maxWaitMs) {
          attempt++;
          await sleep(Math.max(delayMs, 50));
          continue;
        }
        throw new RateLimitedError(
          `Reddit API rate limited (429). Retry after ${Math.ceil(delayMs / 1000)}s.`,
          delayMs,
          undefined,
          rl.remaining,
          resetAt
        );
      }

      if (response.status === 401) {
        throw new TokenExpiredError('Reddit access token expired or invalid', 'reddit');
      }

      if (response.status === 403) {
        const text = await response.text().catch(() => '');
        throw new AuthenticationError(
          `Reddit permission denied (403): ${text || response.statusText}`,
          'reddit',
          403
        );
      }

      if (response.status >= 500) {
        const text = await response.text().catch(() => '');
        if (attempt < maxRetries) {
          attempt++;
          const backoffMs = Math.min(250 * Math.pow(2, attempt - 1), maxWaitMs);
          await sleep(backoffMs);
          continue;
        }
        throw new APIError(
          `Reddit server error: ${response.status} ${response.statusText}${text ? ` - ${text}` : ''}`,
          'reddit',
          response.status,
          true
        );
      }

      return response;
    }
  }

  getAuthUrl(state: string, redirectUri?: string): string {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      client_id: this.authConfig.clientId,
      response_type: 'code',
      state,
      redirect_uri: effectiveRedirectUri,
      duration: 'permanent',
      scope: this.authConfig.scopes.join(' '),
    });
    return `${REDDIT_AUTH_URL}?${params.toString()}`;
  }

  async exchangeCodeForToken(
    code: string,
    _codeVerifier?: string,
    redirectUri?: string
  ): Promise<TokenResponse> {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    return platformFetch('reddit', async () => {
      const params = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: effectiveRedirectUri,
      });

      const response = await this.redditFetch(REDDIT_TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: this.getBasicAuthHeader(),
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text().catch(() => '');
        throw new Error(`Reddit token exchange failed: ${error}`);
      }

      const data = await response.json();
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
        scope: data.scope,
      };
    });
  }

  async refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
    return platformFetch('reddit', async () => {
      const params = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });

      const response = await this.redditFetch(REDDIT_TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: this.getBasicAuthHeader(),
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text().catch(() => '');
        throw new Error(`Reddit token refresh failed: ${error}`);
      }

      const data = await response.json();
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || refreshToken,
        expiresIn: data.expires_in,
        scope: data.scope,
      };
    });
  }

  /**
   * Revokes an access or refresh token upstream via Reddit's OAuth revoke endpoint.
   * POST https://www.reddit.com/api/v1/revoke_token
   */
  async revokeToken(
    token: string,
    tokenTypeHint: 'access_token' | 'refresh_token' = 'refresh_token'
  ): Promise<void> {
    if (!token || !token.trim()) return;
    return platformFetch('reddit', async () => {
      const params = new URLSearchParams({
        token: token.trim(),
        token_type_hint: tokenTypeHint,
      });

      const response = await this.redditFetch(REDDIT_REVOKE_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: this.getBasicAuthHeader(),
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text().catch(() => '');
        throw new Error(`Reddit token revocation failed (${response.status}): ${error}`);
      }
    });
  }

  async getUserProfile(accessToken: string): Promise<UserProfile> {
    return platformFetch('reddit', async () => {
      const response = await this.redditFetch(`${REDDIT_OAUTH_API}/api/v1/me`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        const error = await response.text().catch(() => '');
        throw new Error(`Failed to fetch Reddit profile: ${error}`);
      }

      const data = await response.json();
      return {
        platformUserId: data.id,
        username: data.name,
        displayName: data.subreddit?.title || data.name,
        avatarUrl: data.icon_img?.split('?')[0] || '',
        profileUrl: `https://reddit.com/user/${data.name}`,
      };
    });
  }

  /**
   * Lists subscribed subreddits for subreddit selection.
   * Disabled unless REDDIT_SUBREDDIT_PUBLISHING_ENABLED is explicitly enabled
   * (requires the `mysubreddits` scope and commercial approval).
   */
  async listSubscribedSubreddits(accessToken: string): Promise<RedditSubredditSummary[]> {
    if (!isRedditSubredditPublishingEnabled()) {
      throw new ValidationError(
        'Subreddit listing is currently disabled pending Reddit commercial API approval.',
        'reddit',
        403
      );
    }

    return platformFetch('reddit', async () => {
      const response = await this.redditFetch(
        `${REDDIT_OAUTH_API}/subreddits/mine/subscriber?limit=50`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );

      if (!response.ok) {
        const error = await response.text().catch(() => '');
        throw new Error(`Failed to fetch subscribed subreddits: ${error}`);
      }

      const data = await response.json();
      const children = Array.isArray(data?.data?.children) ? data.data.children : [];
      return children
        .map((c: any) => c?.data)
        .filter((d: any) => Boolean(d?.display_name))
        .map((d: any) => ({
          name: String(d.display_name),
          displayNamePrefixed: String(d.display_name_prefixed || `r/${d.display_name}`),
          title: String(d.title || d.display_name),
          allowCrossposts: d.allow_crossposts !== false,
          submissionType: String(d.submission_type || 'any'),
          over18: Boolean(d.over18),
        }));
    });
  }

  async publish(accessToken: string, input: PublishInput): Promise<PublishResult> {
    return platformFetch('reddit', async () => {
      const hasMedia =
        (Array.isArray(input.mediaUrls) && input.mediaUrls.length > 0) ||
        (Array.isArray(input.mediaItems) && input.mediaItems.length > 0);

      if (hasMedia) {
        throw new ValidationError(
          'Reddit image and video uploads are currently disabled because Reddit does not publish a documented external commercial Data API upload endpoint for organic posts. Remove media to publish a text post.',
          'reddit',
          400
        );
      }

      const opts = sanitizeRedditOptions(input.redditOptions);
      let sr: string;
      let isSubredditTarget = false;

      if (opts?.targetType === 'subreddit') {
        if (!isRedditSubredditPublishingEnabled()) {
          throw new ValidationError(
            'Subreddit publishing is currently disabled pending Reddit commercial API approval. Publish to your Reddit profile (u/<username>) instead.',
            'reddit',
            403
          );
        }
        if (!opts.subreddit) {
          throw new ValidationError(
            'A valid destination subreddit name is required for subreddit publishing.',
            'reddit',
            400
          );
        }
        sr = opts.subreddit;
        isSubredditTarget = true;
      } else {
        if (!input.username) {
          throw new Error('Username required for Reddit publish');
        }
        sr = `u_${input.username}`;
      }

      const { title, body } = deriveRedditTitleAndBody(input.content, opts?.title);
      const params = new URLSearchParams({
        api_type: 'json',
        sr,
        title,
      });

      if (opts?.postKind === 'link' && opts.linkUrl) {
        params.set('kind', 'link');
        params.set('url', opts.linkUrl);
      } else {
        params.set('kind', 'self');
        params.set('text', body);
      }

      if (opts?.nsfw) {
        params.set('nsfw', 'true');
      }
      if (opts?.spoiler) {
        params.set('spoiler', 'true');
      }

      const response = await this.redditFetch(`${REDDIT_OAUTH_API}/api/submit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text().catch(() => '');
        throw new Error(`Reddit publish failed: ${error}`);
      }

      const data = await response.json();
      if (data?.json) {
        if (Array.isArray(data.json.errors) && data.json.errors.length > 0) {
          const rateLimitErr = data.json.errors.find(
            (e: unknown) => Array.isArray(e) && String(e[0] || '').toUpperCase() === 'RATELIMIT'
          );
          if (rateLimitErr) {
            throw new RateLimitedError(
              `Reddit publish rate limited: ${JSON.stringify(data.json.errors)}`,
              60_000
            );
          }
          throw new Error(`Reddit publish failed: ${JSON.stringify(data.json.errors)}`);
        }
        const postInfo = data.json.data || {};
        const platformPostId = String(postInfo.id || '');
        const fallbackUrl = isSubredditTarget
          ? `https://reddit.com/r/${sr}/comments/${platformPostId}/`
          : `https://reddit.com/user/${input.username}/comments/${platformPostId}/`;
        return {
          platformPostId,
          platformUrl: postInfo.url || fallbackUrl,
          publishedAt: new Date(),
        };
      }

      if (!data.success) {
        throw new Error(`Reddit publish failed: ${JSON.stringify(data.errors)}`);
      }

      const platformPostId = data.jquery?.[data.jquery.length - 1]?.[3]?.[0]?.data?.id || '';
      const permalink = data.jquery?.[data.jquery.length - 1]?.[3]?.[0]?.data?.url;
      const fallbackUrl = isSubredditTarget
        ? `https://reddit.com/r/${sr}/comments/${platformPostId}/`
        : `https://reddit.com/user/${input.username}/comments/${platformPostId}/`;

      return {
        platformPostId,
        platformUrl: permalink || fallbackUrl,
        publishedAt: new Date(),
      };
    });
  }

  async deletePost(accessToken: string, platformPostId: string): Promise<void> {
    if (!isRedditRemoteDeleteEnabled()) {
      throw new AuthenticationError(
        'Reddit remote post deletion is disabled unless REDDIT_REMOTE_DELETE_ENABLED is enabled and the edit OAuth scope is granted.',
        'reddit',
        403
      );
    }

    return platformFetch('reddit', async () => {
      const params = new URLSearchParams({
        id: normalizePostFullname(platformPostId),
      });

      const response = await this.redditFetch(`${REDDIT_OAUTH_API}/api/del`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text().catch(() => '');
        throw new Error(`Reddit delete failed: ${error}`);
      }
    });
  }

  async getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>> {
    return platformFetch('reddit', async () => {
      const response = await this.redditFetch(
        `${REDDIT_OAUTH_API}/by_id/${normalizePostFullname(platformPostId)}`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );

      if (!response.ok) {
        return {};
      }

      const data = await response.json();
      const children = Array.isArray(data?.data?.children) ? data.data.children : [];
      const postData = children[0]?.data;

      // Detect upstream deletion or moderator removal so local caches are purged cleanly
      if (
        !postData ||
        postData.author === '[deleted]' ||
        postData.selftext === '[deleted]' ||
        postData.selftext === '[removed]' ||
        Boolean(postData.removed_by_category)
      ) {
        const removedReason = postData?.removed_by_category
          ? String(postData.removed_by_category)
          : postData?.author === '[deleted]' || postData?.selftext === '[deleted]'
            ? 'deleted_by_author'
            : postData?.selftext === '[removed]'
              ? 'removed_by_moderator'
              : 'not_found_upstream';
        return {
          _redditRemoved: true,
          _removedReason: removedReason,
        };
      }

      return {
        likes: postData.ups || 0,
        comments: postData.num_comments || 0,
        upvoteRatio: postData.upvote_ratio || 0,
      };
    });
  }
}

export const redditAdapter = new RedditAdapter();
