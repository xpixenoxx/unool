import { config } from '@/lib/config/schema';
import { API_VERSIONS } from '@/lib/platforms/apiVersions';
import { logger } from '@/lib/logger';
import {
  PlatformAdapter,
  PlatformAuthConfig,
  TokenResponse,
  UserProfile,
  PublishInput,
  PublishResult,
  AccountInsightsResult,
  NativeMediaPost,
} from './adapter';
import { platformFetch, fetchWithRetry, TokenExpiredError, ValidationError } from '@/lib/utils/retry';
import { formatFacebookPostUrl, normalizeFacebookUrl } from './facebookUrl';

const META_AUTH_URL = `https://www.facebook.com/${API_VERSIONS.facebook}/dialog/oauth`;
const META_TOKEN_URL = `https://graph.facebook.com/${API_VERSIONS.facebook}/oauth/access_token`;
const FACEBOOK_API_BASE = `https://graph.facebook.com/${API_VERSIONS.facebook}`;
const PAGE_TOKEN_CACHE_TTL_MS = 5 * 60 * 1000;

function isSubrequestLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /too many subrequests/i.test(msg);
}

export class FacebookAdapter implements PlatformAdapter {
  readonly platform = 'facebook' as const;
  private pageTokenCache = new Map<string, { token: string; expiresAt: number }>();

  get authConfig(): PlatformAuthConfig {
    const clientId =
      config.FACEBOOK_CLIENT_ID ||
      process.env.FACEBOOK_CLIENT_ID ||
      process.env.FACEBOOK_APP_ID ||
      process.env.META_CLIENT_ID ||
      process.env.META_APP_ID ||
      '';
    const clientSecret =
      config.FACEBOOK_CLIENT_SECRET ||
      process.env.FACEBOOK_CLIENT_SECRET ||
      process.env.FACEBOOK_APP_SECRET ||
      process.env.META_CLIENT_SECRET ||
      process.env.META_APP_SECRET ||
      '';
    const redirectUri =
      config.FACEBOOK_REDIRECT_URI ||
      process.env.FACEBOOK_REDIRECT_URI ||
      process.env.META_REDIRECT_URI ||
      `${config.NEXT_PUBLIC_APP_URL}/api/auth/platform/callback`;

    return {
      clientId,
      clientSecret,
      redirectUri,
      scopes: [
        'public_profile',
        'pages_show_list',
        'pages_read_engagement',
        'pages_read_user_content',
        'pages_manage_posts',
        'pages_manage_engagement',
        'pages_messaging',
        'pages_manage_metadata',
        'read_insights',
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
      auth_type: 'rerequest',
      state,
    });
    return `${META_AUTH_URL}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, codeVerifierOrRedirectUri?: string, redirectUri?: string): Promise<TokenResponse> {
    const effectiveRedirectUri =
      redirectUri ||
      (codeVerifierOrRedirectUri && codeVerifierOrRedirectUri.startsWith('http')
        ? codeVerifierOrRedirectUri
        : undefined) ||
      this.authConfig.redirectUri;
    const params = new URLSearchParams({
      client_id: this.authConfig.clientId,
      client_secret: this.authConfig.clientSecret,
      redirect_uri: effectiveRedirectUri,
      grant_type: 'authorization_code',
      code,
    });

    return platformFetch('facebook', async () => {
      // Step 1: Exchange code for user access token
      const response = await fetchWithRetry(`${META_TOKEN_URL}?${params.toString()}`, {
        method: 'GET',
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook token exchange failed', { errorMessage: error, status: response.status });
        throw new Error(`Token exchange failed: ${error}`);
      }

      const shortLivedData = await response.json();
      const shortLivedToken = shortLivedData.access_token;

      // Step 2: Exchange for long-lived (60 days) token using fb_exchange_token
      try {
        const longLivedParams = new URLSearchParams({
          grant_type: 'fb_exchange_token',
          client_id: this.authConfig.clientId,
          client_secret: this.authConfig.clientSecret,
          fb_exchange_token: shortLivedToken,
        });

        const longLivedResponse = await fetchWithRetry(
          `${META_TOKEN_URL}?${longLivedParams.toString()}`,
          { method: 'GET' }
        );

        if (longLivedResponse.ok) {
          const longLivedData = await longLivedResponse.json();
          logger.info('Facebook long-lived token obtained', { expiresIn: longLivedData.expires_in });
          return {
            accessToken: longLivedData.access_token,
            refreshToken: longLivedData.access_token,
            expiresIn: longLivedData.expires_in || 5184000,
            scope: shortLivedData.scope,
          };
        } else {
          const errText = await longLivedResponse.text();
          logger.warn('Facebook long-lived token exchange non-ok, using short-lived', { error: errText });
        }
      } catch (err) {
        logger.warn('Facebook long-lived token exchange failed, using short-lived', { error: err });
      }

      return {
        accessToken: shortLivedToken,
        refreshToken: shortLivedToken,
        expiresIn: shortLivedData.expires_in || 3600,
        scope: shortLivedData.scope,
      };
    });
  }

  async refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
    // Facebook uses fb_exchange_token to extend/refresh access tokens
    const params = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: this.authConfig.clientId,
      client_secret: this.authConfig.clientSecret,
      fb_exchange_token: refreshToken,
    });

    return platformFetch('facebook', async () => {
      const response = await fetchWithRetry(`${META_TOKEN_URL}?${params.toString()}`, {
        method: 'GET',
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook token refresh failed', { errorMessage: error, status: response.status });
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
    return platformFetch('facebook', async () => {
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/me?fields=id,name,picture&access_token=${accessToken}`,
        {}
      );

      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook profile fetch failed', { errorMessage: error, status: response.status });

        if (response.status === 401 || response.status === 403) {
          throw new TokenExpiredError('Token expired or invalid', 'facebook');
        }
        throw new Error(`Profile fetch failed: ${error}`);
      }

      const data = await response.json();
      return {
        platformUserId: data.id,
        username: data.email || data.name || data.id,
        displayName: data.name,
        profileUrl: `https://www.facebook.com/${data.id}`,
        avatarUrl: data.picture?.data?.url,
      };
    });
  }

  /**
   * Get user's Facebook Pages with their access tokens
   * Used during onboarding to let user select a page
   */
  async getUserPages(accessToken: string): Promise<Array<{
    id: string;
    name: string;
    category: string;
    accessToken: string;
    tasks: string[];
  }>> {
    return platformFetch('facebook', async () => {
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/me/accounts?fields=id,name,category,access_token,tasks&access_token=${accessToken}`,
        {}
      );

      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook pages fetch failed', { errorMessage: error, status: response.status });
        throw new Error(`Pages fetch failed: ${error}`);
      }

      const data = await response.json();
      return (data.data || []).map((p: Record<string, unknown>) => ({
        id: String(p.id || ''),
        name: String(p.name || ''),
        category: String(p.category || ''),
        accessToken: String(p.access_token || p.accessToken || ''),
        tasks: Array.isArray(p.tasks) ? (p.tasks as string[]) : [],
      }));
    });
  }

  /**
   * Get page access token for a specific page
   */
  async getPageAccessToken(userAccessToken: string, pageId: string): Promise<string> {
    return platformFetch('facebook', async () => {
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${pageId}?fields=access_token&access_token=${userAccessToken}`,
        {}
      );

      if (response.ok) {
        const data = (await response.json()) as { access_token?: string } | null;
        if (typeof data?.access_token === 'string' && data.access_token.length > 0) {
          return data.access_token;
        }
      } else {
        const error = await response.text();
        logger.warn('Direct Facebook page token fetch failed, falling back to /me/accounts', {
          errorMessage: error,
          status: response.status,
          pageId,
        });
      }

      const pages = await this.getUserPages(userAccessToken);
      const matched = pages.find((p) => p.id === pageId && p.accessToken);
      if (matched) {
        return matched.accessToken;
      }

      throw new Error(`Page token fetch failed for page ${pageId}`);
    });
  }

  async publish(accessToken: string, input: PublishInput): Promise<PublishResult> {
    return platformFetch('facebook', async () => {
      // 1. Fetch user's pages to implicitly get a Page Access Token and Page ID
      const pagesRes = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/me/accounts?fields=id,access_token&access_token=${accessToken}`,
        {}
      );
      if (!pagesRes.ok) {
        const errText = await pagesRes.text();
        throw new Error(`Failed to fetch Facebook Pages: ${errText}`);
      }
      const pagesData = await pagesRes.json();
      if (!pagesData.data || pagesData.data.length === 0) {
        throw new Error('No Facebook Pages found. You must create at least one Facebook Page to publish.');
      }

      const page = pagesData.data[0];
      const pageAccessToken = page.access_token;
      const pageId = page.id;

      const mediaUrls = input.mediaUrls || [];
      let platformPostId: string;
      let platformUrl: string;

      if (mediaUrls.length === 0) {
        // Text post
        const result = await this.publishTextPost(pageAccessToken, pageId, input.content);
        platformPostId = result.id;
        platformUrl = await this.resolvePostPermalink(pageAccessToken, platformPostId, pageId);
      } else if (mediaUrls.length === 1) {
        const mediaUrl = mediaUrls[0];
        const isVideo = this.isVideoUrl(mediaUrl);

        if (isVideo) {
          // Video post
          const result = await this.publishVideoPost(
            pageAccessToken,
            pageId,
            mediaUrl,
            input.content,
            input.videoCover
          );
          platformPostId = result.id;
          platformUrl = await this.resolvePostPermalink(pageAccessToken, platformPostId, pageId, true);
        } else {
          // Image post
          const result = await this.publishImagePost(pageAccessToken, pageId, mediaUrl, input.content);
          platformPostId = result.id;
          platformUrl = await this.resolvePostPermalink(pageAccessToken, platformPostId, pageId);
        }
      } else {
        // Multiple images - use multi-photo post
        const result = await this.publishMultiImagePost(pageAccessToken, pageId, mediaUrls, input.content);
        platformPostId = result.id;
        platformUrl = await this.resolvePostPermalink(pageAccessToken, platformPostId, pageId);
      }

      // If firstComment is provided, add it as a comment using the Page Access Token
      if (input.firstComment) {
        try {
          await this.addComment(pageAccessToken, platformPostId, input.firstComment);
        } catch (commentError) {
          const err = commentError instanceof Error ? commentError : new Error(String(commentError));
          logger.warn('Facebook first comment failed', { error: err });
          // Don't fail the main post if comment fails
        }
      }

      return {
        platformPostId,
        platformUrl,
        publishedAt: new Date(),
      };
    });
  }

  private async publishTextPost(pageAccessToken: string, pageId: string, message: string): Promise<{ id: string }> {
    const params = new URLSearchParams({
      message,
      access_token: pageAccessToken,
    });

    const response = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!response.ok) {
      const error = await response.text();
      logger.error('Facebook text post failed', { errorMessage: error, status: response.status });
      throw new Error(`Text post failed: ${error}`);
    }

    return response.json();
  }

  private async publishImagePost(pageAccessToken: string, pageId: string, imageUrl: string, message: string): Promise<{ id: string }> {
    // First, upload photo as unpublished
    const uploadParams = new URLSearchParams({
      url: imageUrl,
      published: 'false',
      access_token: pageAccessToken,
    });

    const uploadResponse = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/photos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: uploadParams.toString(),
    });

    if (!uploadResponse.ok) {
      const error = await uploadResponse.text();
      logger.error('Facebook photo upload failed', { errorMessage: error, status: uploadResponse.status });
      throw new Error(`Photo upload failed: ${error}`);
    }

    const uploadData = await uploadResponse.json();
    const mediaId = uploadData.id;

    // Now publish post with attached media
    const postParams = new URLSearchParams({
      attached_media: JSON.stringify([{ media_fbid: mediaId }]),
      access_token: pageAccessToken,
    });
    if (message && message.trim()) {
      postParams.set('message', message);
    }

    const postResponse = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: postParams.toString(),
    });

    if (!postResponse.ok) {
      const error = await postResponse.text();
      logger.error('Facebook image post failed', { errorMessage: error, status: postResponse.status });
      throw new Error(`Image post failed: ${error}`);
    }

    return postResponse.json();
  }

  private async publishMultiImagePost(pageAccessToken: string, pageId: string, imageUrls: string[], message: string): Promise<{ id: string }> {
    // Upload all photos as unpublished
    const mediaIds: string[] = [];

    for (const imageUrl of imageUrls) {
      const uploadParams = new URLSearchParams({
        url: imageUrl,
        published: 'false',
        access_token: pageAccessToken,
      });

      const uploadResponse = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: uploadParams.toString(),
      });

      if (!uploadResponse.ok) {
        const error = await uploadResponse.text();
        throw new Error(`Photo upload failed: ${error}`);
      }

      const uploadData = await uploadResponse.json();
      mediaIds.push(uploadData.id);
    }

    // Publish post with all attached media
    const postParams = new URLSearchParams({
      attached_media: JSON.stringify(mediaIds.map(id => ({ media_fbid: id }))),
      access_token: pageAccessToken,
    });
    if (message && message.trim()) {
      postParams.set('message', message);
    }

    const postResponse = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: postParams.toString(),
    });

    if (!postResponse.ok) {
      const error = await postResponse.text();
      throw new Error(`Multi-image post failed: ${error}`);
    }

    return postResponse.json();
  }

  private async publishVideoPost(
    pageAccessToken: string,
    pageId: string,
    videoUrl: string,
    description: string,
    videoCover?: PublishInput['videoCover']
  ): Promise<{ id: string }> {
    // Facebook accepts `file_url` and publishes/transcodes asynchronously once `/videos` returns an ID.
    const uploadParams = new URLSearchParams({
      file_url: videoUrl,
      access_token: pageAccessToken,
    });
    if (description && description.trim()) {
      uploadParams.set('description', description);
    }

    const uploadResponse = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/videos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: uploadParams.toString(),
    });

    if (!uploadResponse.ok) {
      const error = await uploadResponse.text();
      logger.error('Facebook video upload failed', { errorMessage: error, status: uploadResponse.status });
      throw new Error(`Video upload failed: ${error}`);
    }

    const uploadData = await uploadResponse.json();
    const videoId = uploadData.id;

    // Skip polling completely when no custom cover thumbnail needs to be attached.
    if (!videoCover?.coverImageUrl) {
      return { id: videoId };
    }

    // Wait briefly (non-fatal) before attaching a custom thumbnail so we never fail or duplicate an uploaded video.
    const ready = await this.waitForVideoReady(pageAccessToken, videoId);
    if (!ready) {
      logger.warn('Facebook video still processing after short wait; skipping custom thumbnail so published video succeeds', {
        videoId,
      });
      return { id: videoId };
    }

    // Apply custom thumbnail/cover image if provided (non-fatal: never fail an already-published video)
    try {
      await this.setVideoCustomThumbnail(pageAccessToken, videoId, videoCover.coverImageUrl);
    } catch (thumbErr) {
      logger.warn('Facebook custom video thumbnail failed (video published successfully)', {
        videoId,
        error: thumbErr instanceof Error ? thumbErr.message : String(thumbErr),
      });
    }

    return { id: videoId };
  }

  /**
   * Uploads a custom preferred cover thumbnail for a Facebook Page video using
   * `POST /{video_id}/thumbnails` (multipart/form-data).
   */
  private async setVideoCustomThumbnail(
    pageAccessToken: string,
    videoId: string,
    coverImageUrl: string
  ): Promise<boolean> {
    const imgRes = await fetch(coverImageUrl);
    if (!imgRes.ok) {
      logger.warn('Could not fetch Facebook cover image URL', {
        videoId,
        status: imgRes.status,
      });
      return false;
    }

    const contentType = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      logger.warn('Facebook cover image URL did not return an image content-type', {
        videoId,
        contentType,
      });
      return false;
    }

    const bytes = await imgRes.arrayBuffer();
    const ext = contentType.includes('png') ? 'png' : 'jpg';
    const formData = new FormData();
    formData.append('access_token', pageAccessToken);
    formData.append('is_preferred', 'true');
    formData.append('source', new Blob([bytes], { type: contentType }), `cover.${ext}`);

    const thumbRes = await fetchWithRetry(`${FACEBOOK_API_BASE}/${videoId}/thumbnails`, {
      method: 'POST',
      body: formData,
    });

    if (!thumbRes.ok) {
      const errText = await thumbRes.text().catch(() => '');
      logger.warn('Facebook video thumbnail upload rejected', {
        videoId,
        status: thumbRes.status,
        error: errText.slice(0, 200),
      });
      return false;
    }

    return true;
  }

  private async waitForVideoReady(
    accessToken: string,
    videoId: string,
    delaysMs: number[] = [2000, 3000, 4000, 5000, 6000]
  ): Promise<boolean> {
    for (const delayMs of delaysMs) {
      if (delayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }

      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${videoId}?fields=status&access_token=${accessToken}`,
        {}
      );

      if (!response.ok) continue;

      const data = await response.json();
      if (data.status?.video_status === 'ready') return true;
      if (data.status?.video_status === 'error') {
        logger.warn('Facebook video status reported error during thumbnail readiness check', { videoId });
        return false;
      }
    }
    return false;
  }

  private async addComment(accessToken: string, postId: string, message: string): Promise<void> {
    const params = new URLSearchParams({
      message,
      access_token: accessToken,
    });

    const response = await fetchWithRetry(`${FACEBOOK_API_BASE}/${postId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!response.ok) {
      const error = await response.text();
      logger.error('Facebook comment failed', { errorMessage: error, status: response.status });
      throw new Error(`Comment failed: ${error}`);
    }
  }

  private isVideoUrl(url: string): boolean {
    const videoExtensions = ['.mp4', '.mov', '.avi', '.mkv', '.webm'];
    const lowerUrl = url.toLowerCase();
    return videoExtensions.some(ext => lowerUrl.includes(ext)) || lowerUrl.includes('video/');
  }

  /**
   * Resolves the canonical live URL for a published Facebook post or video.
   * Queries the Graph API for the post's permalink_url using the Page Access Token.
   * If Graph API returns permalink_url, returns it directly.
   * Otherwise, falls back to the deterministic canonical post URL (facebook.com/{pageId}/posts/{postId}).
   */
  async resolvePostPermalink(
    pageAccessToken: string,
    platformPostId: string,
    pageId?: string,
    isVideo = false
  ): Promise<string> {
    const fallbackUrl = formatFacebookPostUrl(platformPostId, pageId, isVideo);

    try {
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${platformPostId}?fields=permalink_url&access_token=${pageAccessToken}`,
        { method: 'GET' },
        { maxRetries: 0 }
      );

      if (response.ok) {
        const data = await response.json();
        if (data && typeof data.permalink_url === 'string' && data.permalink_url.trim().length > 0) {
          return data.permalink_url.trim();
        }
      } else {
        const errText = await response.text();
        logger.warn('Facebook permalink_url query returned non-ok status, using canonical fallback', {
          status: response.status,
          error: errText,
          platformPostId,
        });
      }
    } catch (err) {
      logger.warn('Facebook permalink_url query failed, using canonical fallback', {
        error: err instanceof Error ? err.message : String(err),
        platformPostId,
      });
    }

    return fallbackUrl;
  }

  private async resolveTokenForPost(accessToken: string, platformPostId: string): Promise<string> {
    const match = platformPostId.match(/^(\d+)_/);
    try {
      if (match) {
        const cacheKey = `${accessToken.slice(-24)}:${match[1]}`;
        const cached = this.pageTokenCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return cached.token;
        }
        const pageToken = await this.getPageAccessToken(accessToken, match[1]);
        if (pageToken) {
          if (this.pageTokenCache.size > 100) {
            const oldestKey = this.pageTokenCache.keys().next().value;
            if (oldestKey) this.pageTokenCache.delete(oldestKey);
          }
          this.pageTokenCache.set(cacheKey, {
            token: pageToken,
            expiresAt: Date.now() + PAGE_TOKEN_CACHE_TTL_MS,
          });
          return pageToken;
        }
        return accessToken;
      }
      // Video/photo posts may use a bare numeric ID without `{pageId}_`; resolve the Page token.
      if (/^\d+$/.test(platformPostId)) {
        const pages = await this.getUserPages(accessToken);
        return pages.find((p) => p.accessToken)?.accessToken || accessToken;
      }
    } catch (err) {
      if (isSubrequestLimitError(err)) throw err;
      // Fall through to original token when Page lookup fails or token is already a Page token.
    }
    return accessToken;
  }

  private parseInsightValue(rawValue: unknown): number {
    if (typeof rawValue === 'number') {
      return Number.isFinite(rawValue) && rawValue > 0 ? rawValue : 0;
    }
    if (rawValue && typeof rawValue === 'object') {
      return Object.values(rawValue as Record<string, unknown>).reduce<number>((sum, v) => {
        return sum + (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
      }, 0);
    }
    const num = Number(rawValue ?? 0);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }

  async deletePost(accessToken: string, platformPostId: string): Promise<void> {
    return platformFetch('facebook', async () => {
      const token = await this.resolveTokenForPost(accessToken, platformPostId);
      const response = await fetchWithRetry(`${FACEBOOK_API_BASE}/${platformPostId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook delete failed', { errorMessage: error, status: response.status });
        throw new Error(`Delete failed: ${error}`);
      }
    });
  }

  async getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>> {
    return platformFetch('facebook', async () => {
      const token = await this.resolveTokenForPost(accessToken, platformPostId);
      let likes = 0;
      let comments = 0;
      let shares = 0;
      let mediaViews = 0;
      let uniqueMediaViews = 0;
      let legacyImpressions = 0;
      let engagedUsers = 0;
      let clicks = 0;
      const videoViews = 0;

      let subrequestLimitErr: unknown = null;

      // Step 1: Standard Graph API post fields (reactions, comments, shares) — no read_insights required.
      const basicPromise = fetchWithRetry(
        `${FACEBOOK_API_BASE}/${platformPostId}?fields=shares,reactions.summary(total_count),comments.summary(total_count)&access_token=${token}`,
        { method: 'GET' },
        { maxRetries: 1 }
      )
        .then(async (basicRes) => {
          if (basicRes.ok) {
            const basicData = await basicRes.json().catch(() => ({}));
            likes = Number(basicData.reactions?.summary?.total_count ?? 0);
            comments = Number(basicData.comments?.summary?.total_count ?? 0);
            shares = Number(basicData.shares?.count ?? 0);
          } else {
            const errText = await basicRes.text().catch(() => '');
            logger.warn('Facebook basic post engagement fetch returned non-OK', {
              platformPostId,
              status: basicRes.status,
              errorMessage: errText.slice(0, 300),
            });
          }
        })
        .catch((basicErr) => {
          if (isSubrequestLimitError(basicErr)) {
            subrequestLimitErr = basicErr;
            return;
          }
          logger.warn('Facebook basic post engagement fetch threw', { platformPostId, error: basicErr });
        });

      // Step 2: Fetch Insights in a single batched `period=lifetime` request to stay well within
      // Cloudflare Workers' subrequest limit. Fall back sequentially only if Meta rejects a metric
      // in the batch with HTTP 400 (ValidationError).
      const applyInsightsPayload = (insightData: { data?: Array<{ name?: string; values?: Array<{ value?: unknown }> }> }) => {
        for (const metric of insightData.data || []) {
          const values = metric.values || [];
          const latest = values[values.length - 1];
          const val = this.parseInsightValue(latest?.value);
          if (metric.name === 'post_media_view' && val > 0) mediaViews = val;
          if (metric.name === 'post_total_media_view_unique' && val > 0) uniqueMediaViews = val;
          if (metric.name === 'post_impressions' && val > 0) legacyImpressions = val;
          if (metric.name === 'post_impressions_unique' && val > 0 && uniqueMediaViews === 0) uniqueMediaViews = val;
          if (metric.name === 'post_engaged_users' && val > 0) engagedUsers = val;
          if ((metric.name === 'post_clicks' || metric.name === 'post_clicks_total') && val > 0) clicks = val;
          if (metric.name === 'post_reactions_like_total' && val > 0 && likes === 0) likes = val;
        }
      };

      const fetchInsightsMetric = async (metricParam: string): Promise<void> => {
        const insightRes = await fetchWithRetry(
          `${FACEBOOK_API_BASE}/${platformPostId}/insights?metric=${metricParam}&period=lifetime&access_token=${token}`,
          { method: 'GET' },
          { maxRetries: 0 }
        );

        if (!insightRes.ok) {
          const errText = await insightRes.text().catch(() => '');
          logger.warn('Facebook insights metric request failed', {
            platformPostId,
            metric: metricParam,
            status: insightRes.status,
            errorMessage: errText.slice(0, 300),
          });
          return;
        }

        const insightData = await insightRes.json().catch(() => ({}));
        applyInsightsPayload(insightData);
      };

      const insightsPromise = (async () => {
        try {
          await fetchInsightsMetric('post_media_view,post_total_media_view_unique,post_clicks');
        } catch (batchErr) {
          if (isSubrequestLimitError(batchErr)) {
            subrequestLimitErr = batchErr;
            return;
          }
          if (batchErr instanceof ValidationError) {
            logger.warn('Facebook batched insights rejected with 400, trying sequential fallback', {
              platformPostId,
              errorMessage: batchErr.message.slice(0, 300),
            });
            try {
              await fetchInsightsMetric('post_media_view');
            } catch (err) {
              if (isSubrequestLimitError(err)) {
                subrequestLimitErr = err;
                return;
              }
              if (!(err instanceof ValidationError)) {
                logger.warn('Facebook insights metric request failed', {
                  platformPostId,
                  metric: 'post_media_view',
                  errorMessage: err instanceof Error ? err.message.slice(0, 300) : String(err),
                });
              }
            }

            if (mediaViews === 0) {
              try {
                await fetchInsightsMetric('post_total_media_view_unique');
              } catch (err) {
                if (isSubrequestLimitError(err)) {
                  subrequestLimitErr = err;
                  return;
                }
                if (!(err instanceof ValidationError)) {
                  logger.warn('Facebook insights metric request failed', {
                    platformPostId,
                    metric: 'post_total_media_view_unique',
                    errorMessage: err instanceof Error ? err.message.slice(0, 300) : String(err),
                  });
                }
              }
            }

            if (mediaViews === 0 && uniqueMediaViews === 0) {
              try {
                await fetchInsightsMetric('post_impressions,post_impressions_unique');
              } catch (err) {
                if (isSubrequestLimitError(err)) {
                  subrequestLimitErr = err;
                  return;
                }
                if (!(err instanceof ValidationError)) {
                  logger.warn('Facebook insights metric request failed', {
                    platformPostId,
                    metric: 'post_impressions,post_impressions_unique',
                    errorMessage: err instanceof Error ? err.message.slice(0, 300) : String(err),
                  });
                }
              }
            }
          } else {
            logger.warn('Facebook insights metric request failed', {
              platformPostId,
              metric: 'post_media_view,post_total_media_view_unique,post_clicks',
              errorMessage: batchErr instanceof Error ? batchErr.message.slice(0, 300) : String(batchErr),
            });
          }
        }
      })();

      await Promise.all([basicPromise, insightsPromise]);

      if (subrequestLimitErr) {
        throw subrequestLimitErr;
      }

      const resolvedViews = mediaViews || legacyImpressions || uniqueMediaViews;

      return {
        impressions: resolvedViews,
        views: resolvedViews,
        reach: uniqueMediaViews,
        engagedUsers,
        likes,
        comments,
        clicks,
        shares,
        videoViews,
        hasRealData: (likes + comments + shares + resolvedViews) > 0,
      };
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Comment & Messenger automation methods (B-11)
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * Subscribe a Facebook Page to webhook fields (feed + messages).
   * Must be called after OAuth with the Page Access Token.
   */
  async subscribePageWebhook(pageAccessToken: string, pageId: string): Promise<void> {
    return platformFetch('facebook', async () => {
      const params = new URLSearchParams({
        subscribed_fields: 'feed,messages',
        access_token: pageAccessToken,
      });

      let fullSubscribed = false;
      try {
        const response = await fetchWithRetry(
          `${FACEBOOK_API_BASE}/${pageId}/subscribed_apps`,
          { method: 'POST', body: params }
        );
        fullSubscribed = Boolean(response.ok);
      } catch (err) {
        // fetchWithRetry throws AuthenticationError (403) / ValidationError (400) on non-2xx responses;
        // fall through to subscribe 'feed' only when 'pages_messaging' is not granted.
        logger.warn('Facebook page feed+messages subscription failed, falling back to feed only', {
          pageId,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      if (fullSubscribed) {
        logger.info('Facebook page webhook subscribed', { pageId });
        return;
      }

      // Fallback: if 'messages' scope (pages_messaging) was not granted, still subscribe 'feed' for comment automation
      const feedOnlyParams = new URLSearchParams({
        subscribed_fields: 'feed',
        access_token: pageAccessToken,
      });
      const feedResponse = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${pageId}/subscribed_apps`,
        { method: 'POST', body: feedOnlyParams }
      );
      if (!feedResponse.ok) {
        const error = await feedResponse.text();
        logger.error('Facebook page webhook subscription failed', { errorMessage: error, pageId });
        throw new Error(`Page webhook subscription failed: ${error}`);
      }
      logger.info('Facebook page webhook subscribed (feed only)', { pageId });
    });
  }

  /**
   * Post a public reply to a comment on a Facebook Page post.
   * Requires Page Access Token and pages_manage_engagement scope.
   */
  async postCommentReply(pageAccessToken: string, commentId: string, message: string): Promise<{ id: string }> {
    return platformFetch('facebook', async () => {
      const params = new URLSearchParams({ message, access_token: pageAccessToken });
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${commentId}/comments`,
        { method: 'POST', body: params }
      );
      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook comment reply failed', { errorMessage: error, commentId });
        throw new Error(`Comment reply failed: ${error}`);
      }
      return response.json() as Promise<{ id: string }>;
    });
  }

  /**
   * Send a Messenger private reply initiated from a Page comment.
   * Requires Page Access Token and pages_messaging scope.
   * Meta allows this within 7 days of the original comment.
   */
  async sendPrivateReplyFromComment(
    pageAccessToken: string,
    pageId: string,
    commentId: string,
    message: string
  ): Promise<{ message_id: string }> {
    return platformFetch('facebook', async () => {
      const body = JSON.stringify({
        recipient: { comment_id: commentId },
        message: { text: message },
        access_token: pageAccessToken,
      });
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${pageId}/messages`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }
      );
      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook private reply from comment failed', { errorMessage: error, commentId, pageId });
        throw new Error(`Private reply failed: ${error}`);
      }
      return response.json() as Promise<{ message_id: string }>;
    });
  }

  /**
   * Send a Messenger message to a user (24-hour window after last user message).
   */
  async sendMessengerMessage(
    pageAccessToken: string,
    pageId: string,
    recipientId: string,
    message: string
  ): Promise<{ message_id: string }> {
    return platformFetch('facebook', async () => {
      const body = JSON.stringify({
        recipient: { id: recipientId },
        message: { text: message },
        messaging_type: 'RESPONSE',
        access_token: pageAccessToken,
      });
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${pageId}/messages`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }
      );
      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook Messenger message failed', { errorMessage: error, recipientId, pageId });
        throw new Error(`Messenger message failed: ${error}`);
      }
      return response.json() as Promise<{ message_id: string }>;
    });
  }

  /**
   * Hide or unhide a comment on a Facebook Page post.
   * Requires Page Access Token and pages_manage_engagement scope.
   */
  async hideComment(pageAccessToken: string, commentId: string, hide: boolean): Promise<void> {
    return platformFetch('facebook', async () => {
      const params = new URLSearchParams({
        is_hidden: String(hide),
        access_token: pageAccessToken,
      });
      const response = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${commentId}`,
        { method: 'POST', body: params }
      );
      if (!response.ok) {
        const error = await response.text();
        logger.error('Facebook hide comment failed', { errorMessage: error, commentId, hide });
        throw new Error(`Hide comment failed: ${error}`);
      }
    });
  }

  /**
   * Resolve a Messenger sender's display name from their PSID.
   * Tries the Page Conversations API first (covered by `pages_messaging`),
   * then falls back to the Messenger User Profile API (when Business Asset
   * User Profile Access is granted). Never throws — returns null if unavailable.
   */
  async getMessengerSenderName(
    pageAccessToken: string,
    pageId: string,
    senderId: string
  ): Promise<string | null> {
    const token = (pageAccessToken || '').trim();
    const cleanPageId = (pageId || '').trim();
    const cleanSenderId = (senderId || '').trim();
    if (!token || !cleanPageId || !cleanSenderId) return null;

    // Candidate 1: Page Conversations API (participants list)
    try {
      const convUrl =
        `${FACEBOOK_API_BASE}/${encodeURIComponent(cleanPageId)}/conversations` +
        `?platform=messenger&user_id=${encodeURIComponent(cleanSenderId)}` +
        `&fields=participants&access_token=${encodeURIComponent(token)}`;
      const convRes = await fetchWithRetry(convUrl, { method: 'GET' }, { maxRetries: 0 });
      if (convRes.ok) {
        const convData = (await convRes.json().catch(() => null)) as {
          data?: Array<{ participants?: { data?: Array<{ id?: string; name?: string }> } }>;
        } | null;
        const participants = convData?.data?.[0]?.participants?.data || [];
        const exact = participants.find((p) => String(p.id || '') === cleanSenderId);
        const match = exact || participants.find((p) => String(p.id || '') !== cleanPageId);
        if (typeof match?.name === 'string' && match.name.trim()) {
          return match.name.trim();
        }
      }
    } catch (err) {
      logger.debug('Facebook conversations sender name lookup failed', {
        pageId: cleanPageId,
        senderId: cleanSenderId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    // Candidate 2: Messenger User Profile API fallback
    try {
      const profileUrl =
        `${FACEBOOK_API_BASE}/${encodeURIComponent(cleanSenderId)}` +
        `?fields=name,first_name,last_name&access_token=${encodeURIComponent(token)}`;
      const profileRes = await fetchWithRetry(profileUrl, { method: 'GET' }, { maxRetries: 0 });
      if (profileRes.ok) {
        const profileData = (await profileRes.json().catch(() => null)) as {
          name?: string;
          first_name?: string;
          last_name?: string;
        } | null;
        if (typeof profileData?.name === 'string' && profileData.name.trim()) {
          return profileData.name.trim();
        }
        const fullName = [profileData?.first_name, profileData?.last_name]
          .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
          .map((part) => part.trim())
          .join(' ');
        if (fullName) return fullName;
      }
    } catch (err) {
      logger.debug('Facebook user profile sender name lookup failed', {
        pageId: cleanPageId,
        senderId: cleanSenderId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return null;
  }

  async getAccountInsights(
    accessToken: string,
    platformUserId: string,
    options: { since?: Date; until?: Date } = {}
  ): Promise<AccountInsightsResult | null> {
    return platformFetch('facebook', async () => {
      let targetPageId = platformUserId.trim();
      let cleanPageId = encodeURIComponent(targetPageId);
      let pageToken = accessToken;
      let profileRes: Response | null = null;
      let resolvedViaFallback = false;

      try {
        const resolved = await this.getPageAccessToken(accessToken, targetPageId);
        if (resolved) pageToken = resolved;
      } catch {
        // Token may belong to a Facebook User ID rather than a Page ID; fall back below.
      }

      try {
        profileRes = await fetchWithRetry(
          `${FACEBOOK_API_BASE}/${cleanPageId}?fields=followers_count,fan_count&access_token=${encodeURIComponent(pageToken)}`,
          { method: 'GET' },
          { maxRetries: 1 }
        );
      } catch {
        profileRes = null;
      }

      if (profileRes?.status === 401) {
        throw new TokenExpiredError('Facebook token expired or invalid', 'facebook');
      }

      // Facebook connections often store the User ID instead of the Page ID, so `fan_count`
      // returns 400. Resolve the user's managed Page and retry against that Page ID.
      if (!profileRes || !profileRes.ok) {
        try {
          const pages = await this.getUserPages(accessToken);
          const page = pages.find((p) => p.id && p.accessToken);
          if (page) {
            targetPageId = page.id;
            cleanPageId = encodeURIComponent(targetPageId);
            pageToken = page.accessToken;
            resolvedViaFallback = true;
            profileRes = await fetchWithRetry(
              `${FACEBOOK_API_BASE}/${cleanPageId}?fields=followers_count,fan_count&access_token=${encodeURIComponent(pageToken)}`,
              { method: 'GET' },
              { maxRetries: 1 }
            );
          }
        } catch (fallbackErr) {
          if (fallbackErr instanceof TokenExpiredError) {
            throw fallbackErr;
          }
        }
      }

      if (profileRes?.status === 401) {
        throw new TokenExpiredError('Facebook token expired or invalid', 'facebook');
      }
      if (!profileRes || !profileRes.ok) {
        const errText = profileRes ? await profileRes.text().catch(() => '') : '';
        logger.warn('Facebook page profile metrics fetch failed', {
          platformUserId,
          targetPageId,
          resolvedViaFallback,
          status: profileRes?.status,
          body: errText.slice(0, 200),
        });
        return null;
      }

      const profileJson = (await profileRes.json().catch(() => ({}))) as {
        followers_count?: number;
        fan_count?: number;
      };
      const followersCount = Math.max(
        0,
        Number(profileJson.followers_count ?? profileJson.fan_count ?? 0) || 0
      );

      const untilDate = options.until ?? new Date();
      const sinceDate = options.since ?? new Date(untilDate.getTime() - 28 * 24 * 60 * 60 * 1000);
      const sinceUnix = Math.floor(sinceDate.getTime() / 1000);
      const untilUnix = Math.floor(untilDate.getTime() / 1000);

      let followersGained = 0;
      let followersLost = 0;
      let reach = 0;
      let profileViews = 0;
      let hasNativeFollowData = false;
      let permissionLimited = false;

      try {
        const insightsRes = await fetchWithRetry(
          `${FACEBOOK_API_BASE}/${cleanPageId}/insights?metric=page_daily_follows_unique,page_daily_unfollows_unique,page_views_total,page_impressions_unique&period=day&since=${sinceUnix}&until=${untilUnix}&access_token=${encodeURIComponent(pageToken)}`,
          { method: 'GET' },
          { maxRetries: 0 }
        );
        if (insightsRes.status === 400 || insightsRes.status === 403) {
          permissionLimited = true;
        } else if (insightsRes.ok) {
          const json = (await insightsRes.json().catch(() => ({}))) as {
            data?: Array<{ name?: string; values?: Array<{ value?: unknown }> }>;
          };
          for (const metric of json.data || []) {
            const sum = (metric.values || []).reduce((s, v) => s + this.parseInsightValue(v.value), 0);
            if (metric.name === 'page_daily_follows_unique') {
              followersGained = sum;
              hasNativeFollowData = true;
            } else if (metric.name === 'page_daily_unfollows_unique') {
              followersLost = sum;
              hasNativeFollowData = true;
            } else if (metric.name === 'page_views_total') {
              profileViews = sum;
            } else if (metric.name === 'page_impressions_unique') {
              reach = sum;
            }
          }
        }
      } catch {
        permissionLimited = true;
      }

      return {
        platform: 'facebook',
        followersCount,
        followersGained,
        followersLost,
        netFollowers: followersGained - followersLost,
        reach,
        views: reach,
        profileViews,
        accountsEngaged: 0,
        websiteClicks: 0,
        totalInteractions: 0,
        gainLossSource: hasNativeFollowData ? 'native_api' : 'snapshot_delta',
        permissionLimited,
        limitationNote: permissionLimited
          ? 'Detailed daily Page reach/unfollows unlock once Meta approves read_insights. Follower totals are tracked via daily snapshots.'
          : undefined,
        rawMetrics: {
          followersCount,
          fanCount: Number(profileJson.fan_count ?? 0) || 0,
          hasNativeFollowData,
        },
      };
    });
  }

  async getRecentMedia(
    accessToken: string,
    platformUserId: string,
    limit = 20
  ): Promise<NativeMediaPost[]> {
    return platformFetch('facebook', async () => {
      const cleanPageId = encodeURIComponent(platformUserId.trim());
      if (!cleanPageId) return [];
      let pageToken = accessToken;
      try {
        const resolved = await this.getPageAccessToken(accessToken, platformUserId.trim());
        if (resolved) pageToken = resolved;
      } catch {
        // Ignore — token may already be a Page token
      }
      const safeLimit = Math.max(1, Math.min(25, limit));
      const res = await fetchWithRetry(
        `${FACEBOOK_API_BASE}/${cleanPageId}/published_posts?fields=id,message,created_time,permalink_url,full_picture,shares,reactions.summary(total_count),comments.summary(total_count)&limit=${safeLimit}&access_token=${encodeURIComponent(pageToken)}`,
        { method: 'GET' },
        { maxRetries: 1 }
      );
      if (!res.ok) return [];
      const json = (await res.json().catch(() => ({}))) as {
        data?: Array<{
          id: string;
          message?: string;
          created_time?: string;
          permalink_url?: string;
          full_picture?: string;
          shares?: { count?: number };
          reactions?: { summary?: { total_count?: number } };
          comments?: { summary?: { total_count?: number } };
        }>;
      };
      const items = Array.isArray(json.data) ? json.data : [];
      return items.map((item) => {
        const likes = Math.max(0, Number(item.reactions?.summary?.total_count ?? 0) || 0);
        const comments = Math.max(0, Number(item.comments?.summary?.total_count ?? 0) || 0);
        const shares = Math.max(0, Number(item.shares?.count ?? 0) || 0);
        return {
          platformPostId: String(item.id),
          mediaType: item.full_picture ? 'IMAGE' : 'POST',
          caption: String(item.message || ''),
          permalink: item.permalink_url || null,
          thumbnailUrl: item.full_picture || null,
          publishedAt: item.created_time || new Date().toISOString(),
          engagement: {
            likes,
            comments,
            shares,
            views: 0,
            hasRealData: likes + comments + shares > 0,
          },
        };
      });
    });
  }
}

export const facebookAdapter = new FacebookAdapter();
export { formatFacebookPostUrl, normalizeFacebookUrl } from './facebookUrl';