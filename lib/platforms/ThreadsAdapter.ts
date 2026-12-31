import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import {
  PlatformAdapter,
  PlatformAuthConfig,
  TokenResponse,
  UserProfile,
  PublishInput,
  PublishResult,
  AccountInsightsResult,
  AccountDemographics,
  NativeMediaPost,
  MediaProcessingPendingError,
} from './adapter';
import { platformFetch, fetchWithRetry, TokenExpiredError, AuthenticationError, ValidationError } from '@/lib/utils/retry';

export interface ThreadsMediaContext {
  id: string;
  text?: string;
  username?: string;
  mediaType?: string;
  permalink?: string;
  repliedToId?: string;
  rootPostId?: string;
}

const META_AUTH_URL = 'https://threads.net/oauth/authorize';
const META_TOKEN_URL = 'https://graph.threads.net/oauth/access_token';
const THREADS_API_BASE = 'https://graph.threads.net/v1.0';
const DEFAULT_VIDEO_POLL_DELAYS_MS = [1500, 2500, 3500, 5000, 6000, 8000];
const DEFAULT_POLL_DELAYS_MS = [1000, 2000, 3000, 4000, 5000];

export interface ThreadsAdapterOptions {
  videoPollDelaysMs?: number[];
  defaultPollDelaysMs?: number[];
}

export function clampThreadsText(text?: string): string {
  if (!text) return '';
  const trimmed = text.trim();
  if (trimmed.length <= 500) return trimmed;
  // Threads hard limits text to 500 characters
  const sliced = trimmed.slice(0, 497);
  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace > 420 ? sliced.slice(0, lastSpace) : sliced) + '...';
}

export class ThreadsAdapter implements PlatformAdapter {
  readonly platform = 'threads' as const;
  private readonly videoPollDelaysMs: number[];
  private readonly defaultPollDelaysMs: number[];

  constructor(options: ThreadsAdapterOptions = {}) {
    this.videoPollDelaysMs = options.videoPollDelaysMs ?? DEFAULT_VIDEO_POLL_DELAYS_MS;
    this.defaultPollDelaysMs = options.defaultPollDelaysMs ?? DEFAULT_POLL_DELAYS_MS;
  }

  get authConfig(): PlatformAuthConfig {
    return {
      clientId: config.THREADS_CLIENT_ID || process.env.THREADS_CLIENT_ID || '',
      clientSecret: config.THREADS_CLIENT_SECRET || process.env.THREADS_CLIENT_SECRET || '',
      redirectUri:
        config.THREADS_REDIRECT_URI ||
        process.env.THREADS_REDIRECT_URI ||
        `${(config.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/auth/platform/callback`,
      scopes: [
        'threads_basic',
        'threads_content_publish',
        'threads_manage_replies',
        'threads_read_replies',
        'threads_manage_mentions',
        'threads_manage_insights',
        'threads_delete',
      ],
    };
  }

  getAuthUrl(state: string, redirectUri?: string): string {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      client_id: this.authConfig.clientId,
      redirect_uri: effectiveRedirectUri,
      scope: this.authConfig.scopes.join(','),
      response_type: 'code',
      force_reauth: 'true',
      state,
    });
    return `${META_AUTH_URL}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, _codeVerifier?: string, redirectUri?: string): Promise<TokenResponse> {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      client_id: this.authConfig.clientId,
      client_secret: this.authConfig.clientSecret,
      redirect_uri: effectiveRedirectUri,
      grant_type: 'authorization_code',
      code,
    });

    return platformFetch('threads', async () => {
      // Step 1: Exchange code for short-lived token (POST body, not query params)
      const response = await fetchWithRetry(META_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Threads token exchange failed', { errorMessage: error, status: response.status });
        throw new Error(`Token exchange failed: ${error}`);
      }

      const shortLivedData = await response.json();
      logger.info('Threads short-lived token obtained', { expiresIn: shortLivedData.expires_in });

      // Step 2: Exchange short-lived token for a long-lived token (60 days)
      try {
        const longLivedParams = new URLSearchParams({
          grant_type: 'th_exchange_token',
          client_secret: this.authConfig.clientSecret,
          access_token: shortLivedData.access_token,
        });
        const longLivedResponse = await fetchWithRetry(
          `${THREADS_API_BASE}/access_token?${longLivedParams.toString()}`,
          { method: 'GET' }
        );

        if (longLivedResponse.ok) {
          const longLivedData = await longLivedResponse.json();
          logger.info('Threads long-lived token obtained', { expiresIn: longLivedData.expires_in });
          return {
            accessToken: longLivedData.access_token,
            refreshToken: longLivedData.access_token,
            expiresIn: longLivedData.expires_in || 5184000,
            scope: shortLivedData.scope,
          };
        } else {
          const errText = await longLivedResponse.text();
          logger.warn('Threads long-lived token exchange failed, using short-lived', { error: errText });
        }
      } catch (longLivedErr) {
        logger.warn('Threads long-lived token exchange error, using short-lived', {
          errorMessage: longLivedErr instanceof Error ? longLivedErr.message : String(longLivedErr),
        });
      }

      // Fallback: return the short-lived token
      return {
        accessToken: shortLivedData.access_token,
        refreshToken: shortLivedData.refresh_token || shortLivedData.access_token,
        expiresIn: shortLivedData.expires_in || 3600,
        scope: shortLivedData.scope,
      };
    });
  }

  async refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
    // Threads uses long-lived tokens; refresh them via the refresh_access_token endpoint
    const params = new URLSearchParams({
      grant_type: 'th_refresh_token',
      access_token: refreshToken,
    });

    return platformFetch('threads', async () => {
      const response = await fetchWithRetry(`https://graph.threads.net/refresh_access_token?${params.toString()}`, {
        method: 'GET'
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Threads token refresh failed', { errorMessage: error, status: response.status });
        throw new Error(`Token refresh failed: ${error}`);
      }

      const data = await response.json();
      return {
        accessToken: data.access_token,
        refreshToken: data.access_token,
        expiresIn: data.expires_in || 5184000,
      };
    });
  }

  async getUserProfile(accessToken: string): Promise<UserProfile> {
    return platformFetch('threads', async () => {
      const response = await fetchWithRetry(
        `${THREADS_API_BASE}/me?fields=id,username,name,threads_profile_picture_url,threads_biography&access_token=${accessToken}`,
        {}
      );

      if (!response.ok) {
        const error = await response.text();
        logger.error('Threads profile fetch failed', { errorMessage: error, status: response.status });

        if (response.status === 401 || response.status === 403) {
          throw new TokenExpiredError('Token expired or invalid', 'threads');
        }
        if (response.status >= 500) {
          throw new Error(`Profile fetch 500 error: ${error}`);
        }
        throw new Error(`Profile fetch failed: ${error}`);
      }

      const data = await response.json();
      return {
        platformUserId: data.id,
        username: data.username,
        displayName: data.name,
        profileUrl: `https://www.threads.net/@${data.username}`,
        avatarUrl: data.threads_profile_picture_url,
      };
    });
  }

  async publish(accessToken: string, input: PublishInput): Promise<PublishResult> {
    return platformFetch('threads', async () => {
      let creationId: string;

      if (input.mediaUrls && input.mediaUrls.length > 1) {
        // Carousel logic
        const childEntries: Array<{ id: string; isVideo: boolean }> = [];

        for (let i = 0; i < input.mediaUrls.length; i++) {
          const url = input.mediaUrls[i];
          const isVideo =
            input.mediaItems?.[i]?.type === 'video' ||
            /\.(mp4|mov|webm|avi|mkv)(?:\?.*)?$/i.test(url);
          const childParams = new URLSearchParams({
            media_type: isVideo ? 'VIDEO' : 'IMAGE',
            is_carousel_item: 'true',
            access_token: accessToken,
          });
          
          if (isVideo) {
            childParams.set('video_url', url);
          } else {
            childParams.set('image_url', url);
          }

          const childResponse = await fetchWithRetry(`${THREADS_API_BASE}/me/threads`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: childParams.toString(),
          });

          if (!childResponse.ok) {
            const error = await childResponse.text();
            logger.error('Threads carousel child creation failed', { errorMessage: error, status: childResponse.status });
            throw new Error(`Carousel child creation failed: ${error}`);
          }

          const childData = await childResponse.json();
          childEntries.push({ id: childData.id, isVideo });
        }

        // Wait for all children to be ready
        for (const child of childEntries) {
          const delays = child.isVideo ? this.videoPollDelaysMs : this.defaultPollDelaysMs;
          await this.waitForContainerReady(accessToken, child.id, delays.length, false, delays);
        }

        const carouselParams = new URLSearchParams({
          media_type: 'CAROUSEL',
          children: childEntries.map((c) => c.id).join(','),
          access_token: accessToken,
        });

        if (input.content && input.content.trim()) {
          carouselParams.set('text', clampThreadsText(input.content));
        }

        if (input.firstComment) {
          carouselParams.set('reply_control', 'EVERYONE');
        }

        const carouselResponse = await fetchWithRetry(`${THREADS_API_BASE}/me/threads`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: carouselParams.toString(),
        });

        if (!carouselResponse.ok) {
          const error = await carouselResponse.text();
          logger.error('Threads carousel container creation failed', { errorMessage: error, status: carouselResponse.status });
          throw new Error(`Carousel container creation failed: ${error}`);
        }

        const carouselData = await carouselResponse.json();
        creationId = carouselData.id;

        // Wait for carousel container
        await this.waitForContainerReady(accessToken, creationId);

      } else {
        // Single media or text only logic
        let mediaType = 'TEXT';
        let isVideo = false;
        const mediaUrl = input.mediaUrls?.[0];

        if (mediaUrl) {
          isVideo =
            input.mediaItems?.[0]?.type === 'video' ||
            /\.(mp4|mov|webm|avi|mkv)(?:\?.*)?$/i.test(mediaUrl);
          mediaType = isVideo ? 'VIDEO' : 'IMAGE';
        }

        const resuming =
          isVideo &&
          input.pendingMedia?.platform === 'threads' &&
          Boolean(input.pendingMedia.mediaId);

        if (resuming) {
          creationId = input.pendingMedia!.mediaId;
        } else {
          const containerParams = new URLSearchParams({
            media_type: mediaType,
            access_token: accessToken,
          });

          if (input.content && input.content.trim()) {
            containerParams.set('text', clampThreadsText(input.content));
          }

          if (mediaUrl) {
            if (isVideo) {
              containerParams.set('video_url', mediaUrl);
            } else {
              containerParams.set('image_url', mediaUrl);
            }
          }

          if (input.firstComment) {
            containerParams.set('reply_control', 'EVERYONE');
          }

          const containerResponse = await fetchWithRetry(`${THREADS_API_BASE}/me/threads`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: containerParams.toString(),
          });

          if (!containerResponse.ok) {
            const error = await containerResponse.text();
            logger.error('Threads container creation failed', { errorMessage: error, status: containerResponse.status });
            throw new Error(`Container creation failed: ${error}`);
          }

          const containerData = await containerResponse.json();
          creationId = containerData.id;
        }

        // Wait for container to be ready; hand off video transcoding via MediaProcessingPendingError.
        const ready = await this.waitForContainerReady(
          accessToken,
          creationId,
          isVideo ? this.videoPollDelaysMs.length : this.defaultPollDelaysMs.length,
          resuming,
          isVideo ? this.videoPollDelaysMs : this.defaultPollDelaysMs,
          isVideo
        );
        if (!ready && isVideo) {
          throw new MediaProcessingPendingError(
            `Threads video container ${creationId} still processing`,
            {
              mediaId: creationId,
              platform: 'threads',
              attempt: (input.pendingMedia?.attempt ?? 0) + 1,
              createdAt: input.pendingMedia?.createdAt ?? new Date().toISOString(),
            },
            15
          );
        }
      }

      const publishParams = new URLSearchParams({
        creation_id: creationId,
        access_token: accessToken,
      });

      // Publish the container
      const publishResponse = await fetchWithRetry(`${THREADS_API_BASE}/me/threads_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: publishParams.toString(),
      });

      if (!publishResponse.ok) {
        const error = await publishResponse.text();
        logger.error('Threads publish failed', { errorMessage: error, status: publishResponse.status });
        throw new Error(`Publish failed: ${error}`);
      }

      const publishData = await publishResponse.json();
      const platformPostId = publishData.id;

      // Must be awaited so Cloudflare Workers does not cancel the reply when returning the response
      if (input.firstComment) {
        try {
          await this.postReply(accessToken, platformPostId, input.firstComment);
        } catch (replyError) {
          const err = replyError instanceof Error ? replyError : new Error(String(replyError));
          logger.warn('Threads first comment reply failed', { error: err });
        }
      }

      // The numeric ID doesn't work directly in URLs. We must fetch the actual permalink (which uses a shortcode)
      let platformUrl = `https://www.threads.net/@${input.username || 'unknown'}/post/${platformPostId}`;
      
      try {
        const permalinkRes = await fetchWithRetry(
          `${THREADS_API_BASE}/${platformPostId}?fields=permalink&access_token=${accessToken}`,
          { method: 'GET' }
        );
        if (permalinkRes.ok) {
          const data = await permalinkRes.json();
          if (data.permalink) {
            platformUrl = data.permalink;
          }
        }
      } catch (err) {
        logger.warn('Failed to fetch permalink for Threads post', { 
          error: err instanceof Error ? err.message : String(err) 
        });
      }

      return {
        platformPostId,
        platformUrl,
        publishedAt: new Date(),
      };
    });
  }

  private async waitForContainerReady(
    accessToken: string,
    creationId: string,
    maxAttempts = this.defaultPollDelaysMs.length,
    skipInitialDelay = false,
    backoffMs: number[] = this.defaultPollDelaysMs,
    returnFalseOnTimeout = false
  ): Promise<boolean> {
    const limit = Math.min(maxAttempts, backoffMs.length);
    for (let i = 0; i < limit; i++) {
      if (!(skipInitialDelay && i === 0) && backoffMs[i] > 0) {
        await new Promise((resolve) => setTimeout(resolve, backoffMs[i]));
      }

      const response = await fetchWithRetry(
        `${THREADS_API_BASE}/${creationId}?fields=status&access_token=${accessToken}`,
        {}
      );

      if (!response.ok) continue;

      const data = await response.json();
      if (data.status === 'FINISHED') return true;
      if (data.status === 'ERROR' || data.status === 'EXPIRED') {
        throw new Error('Threads container processing failed');
      }
    }
    if (returnFalseOnTimeout) return false;
    throw new Error('Container processing timeout');
  }

  /**
   * Post a reply to a Threads post or inbound reply.
   * In Meta Threads Graph API, replying requires the 2-step container flow:
   * 1. Create a TEXT container with reply_to_id pointing to the parent post or reply ID
   * 2. Publish the container via /me/threads_publish
   */
  async postReply(accessToken: string, parentId: string, content: string): Promise<{ id?: string }> {
    return platformFetch('threads', async () => {
      // Step 1: Create a TEXT container with reply_to_id
      const containerParams = new URLSearchParams({
        media_type: 'TEXT',
        text: clampThreadsText(content),
        reply_to_id: parentId,
        access_token: accessToken,
      });

      const containerRes = await fetchWithRetry(`${THREADS_API_BASE}/me/threads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: containerParams.toString(),
      });

      if (!containerRes.ok) {
        const error = await containerRes.text();
        logger.error('Threads reply container creation failed', { errorMessage: error, parentId, status: containerRes.status });
        throw new Error(`Reply container creation failed: ${error}`);
      }

      const containerData = await containerRes.json();
      const creationId = containerData.id;

      // Text containers process fast (usually instant); brief wait/poll if needed
      try {
        await this.waitForContainerReady(accessToken, creationId, 5);
      } catch {
        logger.debug('Threads reply container ready check skipped/timed out, attempting publish', { creationId });
      }

      // Step 2: Publish the container
      const publishParams = new URLSearchParams({
        creation_id: creationId,
        access_token: accessToken,
      });

      const publishRes = await fetchWithRetry(`${THREADS_API_BASE}/me/threads_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: publishParams.toString(),
      });

      if (!publishRes.ok) {
        const error = await publishRes.text();
        logger.error('Threads reply publish failed', { errorMessage: error, parentId, status: publishRes.status });
        throw new Error(`Reply publish failed: ${error}`);
      }

      const publishData = await publishRes.json();
      logger.info('Threads reply published successfully', { parentId, replyId: publishData.id });
      return { id: publishData.id };
    });
  }

  /**
   * Hide or unhide a Threads reply (spam management).
   * Requires threads_manage_replies scope.
   */
  async hideReply(accessToken: string, replyId: string, hide: boolean = true): Promise<void> {
    return platformFetch('threads', async () => {
      const params = new URLSearchParams({
        hide: String(hide),
        access_token: accessToken,
      });
      const response = await fetchWithRetry(`${THREADS_API_BASE}/${replyId}/manage_reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });
      if (!response.ok) {
        const error = await response.text();
        logger.error('Threads hide reply failed', { errorMessage: error, replyId });
        throw new Error(`Hide reply failed: ${error}`);
      }
    });
  }

  /**
   * Fetch text/author metadata for a Threads post or reply so automated replies
   * (especially @mentions) are grounded in the actual parent/root thread context.
   * Falls back to minimal fields if `replied_to`/`root_post` are rejected on top-level posts.
   * Never throws — returns null when unavailable (e.g. private or deleted posts).
   */
  async getMediaContext(accessToken: string, mediaId: string): Promise<ThreadsMediaContext | null> {
    const trimmedId = (mediaId || '').trim();
    if (!trimmedId) return null;

    const cleanId = encodeURIComponent(trimmedId);
    const baseHeaders = { Authorization: `Bearer ${accessToken}` };
    const fieldCandidates = [
      'id,text,username,media_type,permalink,replied_to,root_post',
      'id,text,username,media_type,permalink',
    ];

    for (let i = 0; i < fieldCandidates.length; i++) {
      const fields = fieldCandidates[i];
      try {
        const url = `${THREADS_API_BASE}/${cleanId}?fields=${fields}&access_token=${encodeURIComponent(accessToken)}`;
        const response = await fetchWithRetry(
          url,
          { method: 'GET', headers: baseHeaders },
          { maxRetries: 1, baseDelayMs: 200 }
        );
        if (!response.ok) {
          if (i === 0 && response.status === 400) continue;
          return null;
        }
        const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        if (!data || typeof data.id !== 'string') return null;

        const repliedTo = data.replied_to as Record<string, unknown> | undefined;
        const rootPost = data.root_post as Record<string, unknown> | undefined;

        return {
          id: data.id,
          text: typeof data.text === 'string' ? data.text : undefined,
          username: typeof data.username === 'string' ? data.username : undefined,
          mediaType: typeof data.media_type === 'string' ? data.media_type : undefined,
          permalink: typeof data.permalink === 'string' ? data.permalink : undefined,
          repliedToId: typeof repliedTo?.id === 'string' ? repliedTo.id : undefined,
          rootPostId: typeof rootPost?.id === 'string' ? rootPost.id : undefined,
        };
      } catch (err) {
        if (i === 0 && err instanceof ValidationError) {
          continue;
        }
        logger.debug('Threads getMediaContext unavailable', {
          mediaId: trimmedId,
          fields,
          error: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    }

    return null;
  }

  /**
   * Get replies to a Threads post.
   * Returns reply objects: { id, text, username, timestamp }
   */
  async getPostReplies(accessToken: string, postId: string): Promise<Array<{ id: string; text: string; username: string; timestamp: string }>> {
    return platformFetch('threads', async () => {
      const response = await fetchWithRetry(
        `${THREADS_API_BASE}/${postId}/replies?fields=id,text,username,timestamp&access_token=${accessToken}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!response.ok) {
        const error = await response.text();
        logger.error('Threads get post replies failed', { errorMessage: error, postId });
        return [];
      }
      const data = await response.json().catch(() => ({ data: [] }));
      return (data.data || []) as Array<{ id: string; text: string; username: string; timestamp: string }>;
    });
  }

  async deletePost(accessToken: string, platformPostId: string): Promise<void> {
    return platformFetch('threads', async () => {
      const response = await fetchWithRetry(`${THREADS_API_BASE}/${platformPostId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Threads delete failed', { errorMessage: error, status: response.status });
        throw new Error(`Delete failed: ${error}`);
      }
    });
  }

  async getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>> {
    return platformFetch('threads', async () => {
      const cleanPostId = encodeURIComponent(platformPostId.trim());
      const baseHeaders = { Authorization: `Bearer ${accessToken}` };

      const engagement: Record<string, unknown> = {
        likes: 0,
        replies: 0,
        comments: 0,
        reposts: 0,
        quotes: 0,
        shares: 0,
        views: 0,
      };

      // Threads Graph API provides media metrics via /{threads-media-id}/insights?metric=...
      // Core metrics: views, likes, replies, reposts, quotes (and shares in development).
      // If compound query with 'views' or 'shares' fails (HTTP 400) due to account/post type rollout,
      // gracefully fall back to the lifetime core metrics (likes, replies, reposts, quotes).
      const metricQueryCandidates = [
        'views,likes,replies,reposts,quotes,shares',
        'views,likes,replies,reposts,quotes',
        'likes,replies,reposts,quotes',
        'likes,replies',
      ];

      let insightsData: { data?: Array<{ name: string; values?: Array<{ value: number }>; total_value?: { value: number } }> } | null = null;
      let hasViewsAttempted = false;
      let lastError: Error | null = null;

      for (const metrics of metricQueryCandidates) {
        try {
          const url = `${THREADS_API_BASE}/${cleanPostId}/insights?metric=${metrics}&access_token=${encodeURIComponent(accessToken)}`;
          const response = await fetchWithRetry(
            url,
            { method: 'GET', headers: baseHeaders },
            { maxRetries: 1, baseDelayMs: 200 }
          );

          if (response.status === 401 || response.status === 403) {
            throw new TokenExpiredError('Threads token expired or invalid', 'threads');
          }

          if (response.ok) {
            insightsData = await response.json().catch(() => null);
            if (metrics.includes('views')) {
              hasViewsAttempted = true;
            }
            break;
          } else {
            const errText = await response.text().catch(() => '');
            lastError = new Error(`Threads insights failed (${response.status}): ${errText.slice(0, 200)}`);
            logger.warn('Threads insights query candidate failed, trying fallback candidate', {
              platformPostId,
              metrics,
              status: response.status,
              body: errText,
            });
          }
        } catch (fetchErr) {
          if (fetchErr instanceof TokenExpiredError || fetchErr instanceof AuthenticationError) {
            throw fetchErr;
          }
          lastError = fetchErr instanceof Error ? fetchErr : new Error(String(fetchErr));
          logger.warn('Threads insights query candidate error', {
            platformPostId,
            metrics,
            error: lastError.message,
          });
        }
      }

      // If views was not in the successful candidate (e.g. compound query failed but core metrics succeeded),
      // make an opportunistic standalone request for 'views'
      if (insightsData && !hasViewsAttempted) {
        try {
          const viewsUrl = `${THREADS_API_BASE}/${cleanPostId}/insights?metric=views&access_token=${encodeURIComponent(accessToken)}`;
          const viewsRes = await fetchWithRetry(
            viewsUrl,
            { method: 'GET', headers: baseHeaders },
            { maxRetries: 1, baseDelayMs: 200 }
          );
          if (viewsRes.ok) {
            const vJson = await viewsRes.json().catch(() => null);
            if (vJson?.data && Array.isArray(vJson.data)) {
              insightsData.data = [...(insightsData.data || []), ...vJson.data];
            }
          }
        } catch {
          // views metric is optional / in-development, ignore standalone failure
        }
      }

      if (!insightsData || !Array.isArray(insightsData.data)) {
        logger.error('Threads engagement fetch returned no usable insights data', { platformPostId });
        if (lastError) {
          throw lastError;
        }
        return engagement;
      }

      let directShares = 0;
      let reposts = 0;
      let quotes = 0;

      for (const metric of insightsData.data) {
        const val = Number(metric.values?.[0]?.value ?? metric.total_value?.value ?? 0);
        const safeVal = isNaN(val) ? 0 : Math.max(0, val);

        switch (metric.name) {
          case 'likes':
            engagement.likes = safeVal;
            break;
          case 'replies':
            engagement.replies = safeVal;
            engagement.comments = safeVal;
            break;
          case 'reposts':
            reposts = safeVal;
            engagement.reposts = safeVal;
            break;
          case 'quotes':
            quotes = safeVal;
            engagement.quotes = safeVal;
            break;
          case 'shares':
            directShares = safeVal;
            break;
          case 'views':
            engagement.views = safeVal;
            break;
        }
      }

      // On Threads, post distribution / sharing consists of reposts and quote posts.
      // If the API exposes a distinct direct 'shares' metric, include that alongside reposts and quotes.
      const totalShares = directShares > 0 ? (directShares + reposts + quotes) : (reposts + quotes);
      engagement.shares = totalShares;

      const totalLikes = Number(engagement.likes || 0);
      const totalComments = Number(engagement.comments || 0);
      const totalInteractions = totalLikes + totalComments + totalShares;
      engagement.totalInteractions = totalInteractions;
      engagement.hasRealData = totalInteractions > 0 || Number(engagement.views || 0) > 0;

      return engagement;
    });
  }

  async getAccountInsights(
    accessToken: string,
    platformUserId: string,
    options: { since?: Date; until?: Date } = {}
  ): Promise<AccountInsightsResult | null> {
    return platformFetch('threads', async () => {
      const cleanId = encodeURIComponent(platformUserId.trim());
      if (!cleanId) return null;
      const baseHeaders = { Authorization: `Bearer ${accessToken}` };
      const untilDate = options.until ?? new Date();
      const sinceDate = options.since ?? new Date(untilDate.getTime() - 28 * 24 * 60 * 60 * 1000);
      const sinceUnix = Math.floor(sinceDate.getTime() / 1000);
      const untilUnix = Math.floor(untilDate.getTime() / 1000);

      let followersCount = 0;
      let views = 0;
      let totalInteractions = 0;
      let demographics: AccountDemographics | undefined;

      // IMPORTANT: Threads `followers_count` does NOT accept since/until
      const followersRes = await fetchWithRetry(
        `${THREADS_API_BASE}/${cleanId}/threads_insights?metric=followers_count&access_token=${encodeURIComponent(accessToken)}`,
        { method: 'GET', headers: baseHeaders },
        { maxRetries: 1 }
      );
      if (followersRes.status === 401 || followersRes.status === 403) {
        throw new TokenExpiredError('Threads token expired or invalid', 'threads');
      }
      if (followersRes.ok) {
        const fJson = (await followersRes.json().catch(() => ({}))) as {
          data?: Array<{ total_value?: { value?: number }; values?: Array<{ value?: number }> }>;
        };
        const entry = fJson.data?.[0];
        followersCount = Math.max(0, Number(entry?.total_value?.value ?? entry?.values?.[0]?.value ?? 0) || 0);
      }

      // Period metrics (accept since/until)
      const metricsRes = await fetchWithRetry(
        `${THREADS_API_BASE}/${cleanId}/threads_insights?metric=views,likes,replies,reposts,quotes&since=${sinceUnix}&until=${untilUnix}&access_token=${encodeURIComponent(accessToken)}`,
        { method: 'GET', headers: baseHeaders },
        { maxRetries: 0 }
      ).catch(() => null);

      const rawMetrics: Record<string, number> = { followersCount };
      if (metricsRes && metricsRes.ok) {
        const mJson = (await metricsRes.json().catch(() => ({}))) as {
          data?: Array<{ name?: string; total_value?: { value?: number }; values?: Array<{ value?: number }> }>;
        };
        for (const m of mJson.data || []) {
          const val =
            m.total_value?.value !== undefined
              ? Math.max(0, Number(m.total_value.value) || 0)
              : (m.values || []).reduce((s, v) => s + Math.max(0, Number(v.value ?? 0) || 0), 0);
          if (m.name === 'views') views = val;
          if (m.name === 'likes' || m.name === 'replies' || m.name === 'reposts' || m.name === 'quotes') {
            totalInteractions += val;
          }
          if (m.name) rawMetrics[m.name] = val;
        }
      }

      // Demographics (Threads returns 422 when < 100 followers)
      if (followersCount < 100) {
        demographics = {
          thresholdLimited: true,
          thresholdReason: 'Threads requires 100+ followers to unlock audience demographics.',
        };
      } else {
        const parseThreadsBreakdown = async (
          breakdown: 'age' | 'gender' | 'country' | 'city'
        ): Promise<{ map: Record<string, number>; limited: boolean }> => {
          const res = await fetchWithRetry(
            `${THREADS_API_BASE}/${cleanId}/threads_insights?metric=follower_demographics&breakdown=${breakdown}&access_token=${encodeURIComponent(accessToken)}`,
            { method: 'GET', headers: baseHeaders },
            { maxRetries: 0 }
          );
          if (res.status === 422) return { map: {}, limited: true };
          if (!res.ok) return { map: {}, limited: false };
          const json = (await res.json().catch(() => ({}))) as {
            data?: Array<{
              total_value?: {
                breakdowns?: Array<{ results?: Array<{ dimension_values?: string[]; value?: number }> }>;
              };
            }>;
          };
          const out: Record<string, number> = {};
          const results = json.data?.[0]?.total_value?.breakdowns?.[0]?.results || [];
          for (const r of results) {
            const k = String(r.dimension_values?.[0] || '').trim();
            const v = Math.max(0, Number(r.value ?? 0) || 0);
            if (k && v > 0) out[k] = (out[k] || 0) + v;
          }
          return { map: out, limited: false };
        };

        const [ageR, genderR, countryR, cityR] = await Promise.allSettled([
          parseThreadsBreakdown('age'),
          parseThreadsBreakdown('gender'),
          parseThreadsBreakdown('country'),
          parseThreadsBreakdown('city'),
        ]);
        const ageMap = ageR.status === 'fulfilled' ? ageR.value.map : {};
        const genderMap = genderR.status === 'fulfilled' ? genderR.value.map : {};
        const countryMap = countryR.status === 'fulfilled' ? countryR.value.map : {};
        const cityMap = cityR.status === 'fulfilled' ? cityR.value.map : {};
        const limited =
          (ageR.status === 'fulfilled' && ageR.value.limited) ||
          (countryR.status === 'fulfilled' && countryR.value.limited);
        const toList = (m: Record<string, number>) =>
          Object.entries(m)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value)
            .slice(0, 8);
        const hasAny =
          Object.keys(ageMap).length > 0 ||
          Object.keys(genderMap).length > 0 ||
          Object.keys(countryMap).length > 0 ||
          Object.keys(cityMap).length > 0;
        demographics = hasAny
          ? {
              age: ageMap,
              gender: genderMap,
              topCountries: toList(countryMap),
              topCities: toList(cityMap),
              thresholdLimited: false,
            }
          : {
              thresholdLimited: true,
              thresholdReason: limited
                ? 'Threads requires 100+ followers to unlock audience demographics.'
                : 'Threads demographic data is not available for this account yet.',
            };
      }

      return {
        platform: 'threads',
        followersCount,
        followersGained: 0,
        followersLost: 0,
        netFollowers: 0,
        reach: views,
        views,
        profileViews: 0,
        accountsEngaged: 0,
        websiteClicks: 0,
        totalInteractions,
        gainLossSource: 'snapshot_delta',
        thresholdLimited: followersCount < 100,
        limitationNote:
          'Threads exposes lifetime follower counts; daily gained/lost growth is calculated from Unool snapshots.',
        demographics,
        rawMetrics,
      };
    });
  }

  async getRecentMedia(
    accessToken: string,
    platformUserId: string,
    limit = 20
  ): Promise<NativeMediaPost[]> {
    return platformFetch('threads', async () => {
      const cleanId = encodeURIComponent(platformUserId.trim());
      if (!cleanId) return [];
      const safeLimit = Math.max(1, Math.min(25, limit));
      const res = await fetchWithRetry(
        `${THREADS_API_BASE}/${cleanId}/threads?fields=id,text,media_type,permalink,thumbnail_url,timestamp&limit=${safeLimit}&access_token=${encodeURIComponent(accessToken)}`,
        { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } },
        { maxRetries: 1 }
      );
      if (res.status === 401 || res.status === 403) {
        throw new TokenExpiredError('Threads token expired or invalid', 'threads');
      }
      if (!res.ok) return [];
      const json = (await res.json().catch(() => ({}))) as {
        data?: Array<{
          id: string;
          text?: string;
          media_type?: string;
          permalink?: string;
          thumbnail_url?: string;
          timestamp?: string;
        }>;
      };
      const items = Array.isArray(json.data) ? json.data : [];
      const mapped: NativeMediaPost[] = items.map((item) => ({
        platformPostId: String(item.id),
        mediaType: String(item.media_type || 'TEXT_POST').toUpperCase(),
        caption: String(item.text || ''),
        permalink: item.permalink || null,
        thumbnailUrl: item.thumbnail_url || null,
        publishedAt: item.timestamp || new Date().toISOString(),
        engagement: { likes: 0, comments: 0, shares: 0, views: 0, hasRealData: false },
      }));

      await Promise.allSettled(
        mapped.slice(0, 5).map(async (post) => {
          try {
            const enriched = await this.getEngagement(accessToken, post.platformPostId);
            if (enriched && Object.keys(enriched).length > 0) {
              post.engagement = enriched;
            }
          } catch {
            // Leave empty engagement on rate limit or deleted media
          }
        })
      );

      return mapped;
    });
  }
}

export const threadsAdapter = new ThreadsAdapter();