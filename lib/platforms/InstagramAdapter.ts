import { config } from '@/lib/config/schema';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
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
  DailyAccountInsightPoint,
  NativeMediaPost,
  MediaProcessingPendingError,
} from './adapter';
import { platformFetch, fetchWithRetry, TokenExpiredError } from '@/lib/utils/retry';

const META_AUTH_URL = 'https://www.instagram.com/oauth/authorize';
const META_TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const FACEBOOK_API_BASE = `https://graph.facebook.com/${API_VERSIONS.facebook}`;
const DEFAULT_VIDEO_POLL_DELAYS_MS = [1500, 2500, 3500, 5000, 6000, 8000];
const DEFAULT_IMAGE_POLL_DELAYS_MS = [1000, 2000, 3000, 4000, 5000];

export interface InstagramAdapterOptions {
  videoPollDelaysMs?: number[];
  imagePollDelaysMs?: number[];
}

export class InstagramAdapter implements PlatformAdapter {
  readonly platform = 'instagram' as const;
  private readonly videoPollDelaysMs: number[];
  private readonly imagePollDelaysMs: number[];

  constructor(options: InstagramAdapterOptions = {}) {
    this.videoPollDelaysMs = options.videoPollDelaysMs ?? DEFAULT_VIDEO_POLL_DELAYS_MS;
    this.imagePollDelaysMs = options.imagePollDelaysMs ?? DEFAULT_IMAGE_POLL_DELAYS_MS;
  }

  get authConfig(): PlatformAuthConfig {
    return {
      clientId: config.INSTAGRAM_CLIENT_ID || process.env.INSTAGRAM_CLIENT_ID || '',
      clientSecret: config.INSTAGRAM_CLIENT_SECRET || process.env.INSTAGRAM_CLIENT_SECRET || '',
      redirectUri:
        config.INSTAGRAM_REDIRECT_URI ||
        process.env.INSTAGRAM_REDIRECT_URI ||
        `${(config.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/auth/platform/callback`,
      scopes: [
        'instagram_business_basic',
        'instagram_business_manage_messages',
        'instagram_business_manage_comments',
        'instagram_business_content_publish',
        'instagram_business_manage_insights',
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

    return platformFetch('instagram', async () => {
      // Step 1: Exchange code for short-lived token (valid ~1 hour)
      const response = await fetchWithRetry(META_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Instagram token exchange failed', { errorMessage: error, status: response.status });
        throw new Error(`Token exchange failed: ${error}`);
      }

      const shortLivedData = await response.json();
      const shortLivedToken = shortLivedData.access_token;

      // Step 2: Exchange short-lived token for long-lived token (valid ~60 days)
      const longLivedParams = new URLSearchParams({
        grant_type: 'ig_exchange_token',
        client_secret: this.authConfig.clientSecret,
        access_token: shortLivedToken,
      });

      const shortLivedFallback = {
        accessToken: shortLivedToken,
        refreshToken: shortLivedToken,
        expiresIn: shortLivedData.expires_in || 3600,
        scope: shortLivedData.scope,
      };

      try {
        const longLivedResponse = await fetchWithRetry(
          `https://graph.instagram.com/access_token?${longLivedParams.toString()}`,
          {}
        );

        if (!longLivedResponse.ok) {
          const error = await longLivedResponse.text();
          logger.warn('Instagram long-lived token exchange failed, using short-lived token', { errorMessage: error });
          return shortLivedFallback;
        }

        const longLivedData = await longLivedResponse.json();
        return {
          accessToken: longLivedData.access_token,
          refreshToken: longLivedData.access_token,
          expiresIn: longLivedData.expires_in || 5184000,
          scope: shortLivedData.scope,
        };
      } catch (err) {
        if (err instanceof TokenExpiredError) {
          throw err;
        }
        logger.warn('Instagram long-lived token exchange threw error, using short-lived token', {
          errorMessage: err instanceof Error ? err.message : String(err),
        });
        return shortLivedFallback;
      }
    });
  }

  async refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
    const params = new URLSearchParams({
      grant_type: 'ig_refresh_token',
      access_token: refreshToken,
    });

    return platformFetch('instagram', async () => {
      const response = await fetchWithRetry(
        `https://graph.instagram.com/refresh_access_token?${params.toString()}`,
        {}
      );

      if (!response.ok) {
        const error = await response.text();
        logger.error('Instagram token refresh failed', { errorMessage: error, status: response.status });
        throw new Error(`Token refresh failed: ${error}`);
      }

      const data = await response.json();
      return {
        accessToken: data.access_token,
        refreshToken: data.access_token,
        expiresIn: data.expires_in,
      };
    });
  }

  async getUserProfile(accessToken: string): Promise<UserProfile> {
    return platformFetch('instagram', async () => {
      const encodedToken = encodeURIComponent(accessToken);
      const headers = { Authorization: `Bearer ${accessToken}` };
      let profileResponse: Response | null = null;

      try {
        const fullRes = await fetchWithRetry(
          `https://graph.instagram.com/${API_VERSIONS.instagram}/me?fields=id,username,name,profile_picture_url,user_id,account_type&access_token=${encodedToken}`,
          { headers }
        );
        if (fullRes.ok) {
          profileResponse = fullRes;
        } else {
          logger.warn('Instagram full profile fetch failed, falling back to core fields (id,username)');
        }
      } catch (err) {
        if (err instanceof TokenExpiredError) {
          throw err;
        }
        logger.warn('Instagram full profile fetch threw error, falling back to core fields (id,username)', {
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      }

      if (!profileResponse) {
        try {
          const fallbackRes = await fetchWithRetry(
            `https://graph.instagram.com/${API_VERSIONS.instagram}/me?fields=id,username&access_token=${encodedToken}`,
            { headers }
          );
          if (!fallbackRes.ok) {
            if (fallbackRes.status === 401 || fallbackRes.status === 403) {
              throw new TokenExpiredError('Token expired or invalid', 'instagram');
            }
            const error = await fallbackRes.text();
            if (this.isMetaCode100UnsupportedGetError(error)) {
              throw new Error(InstagramAdapter.META_CODE_100_GUIDANCE);
            }
            throw new Error(`Failed to fetch Instagram profile: ${error}`);
          }
          profileResponse = fallbackRes;
        } catch (err) {
          if (err instanceof TokenExpiredError) {
            throw err;
          }
          const msg = err instanceof Error ? err.message : String(err);
          if (msg === InstagramAdapter.META_CODE_100_GUIDANCE) {
            throw err;
          }
          if (this.isMetaCode100UnsupportedGetError(msg)) {
            throw new Error(InstagramAdapter.META_CODE_100_GUIDANCE);
          }
          throw err;
        }
      }

      const profileData = await profileResponse.json();

      return {
        platformUserId: profileData.id,
        username: profileData.username,
        displayName: profileData.name || profileData.username,
        profileUrl: `https://instagram.com/${profileData.username}`,
        avatarUrl: profileData.profile_picture_url,
        instagramBusinessAccountId: profileData.user_id || undefined,
        accountType: profileData.account_type || undefined,
      };
    });
  }

  private static readonly META_CODE_100_GUIDANCE =
    'Instagram could not complete this connection (Meta API code 100). Make sure this Instagram account is a Professional (Creator or Business) account, all requested permissions were approved, and—if the Meta app is not yet approved for Advanced Access—this account has accepted an Instagram Tester invite.';

  private isMetaCode100UnsupportedGetError(text: string): boolean {
    return (
      text.includes('IGApiException') &&
      (text.includes('"code":100') ||
        text.includes('"code": 100') ||
        text.includes('Unsupported request - method type: get'))
    );
  }

  async publish(accessToken: string, input: PublishInput): Promise<PublishResult> {
    return platformFetch('instagram', async () => {
      // Reuse known Instagram account ID to avoid a redundant /me lookup on publish & resumed continuations.
      let igAccountId: string | undefined;
      if (input.pendingMedia?.platform === 'instagram' && input.pendingMedia.igAccountId) {
        igAccountId = input.pendingMedia.igAccountId;
      } else if (
        accessToken.startsWith('IG') &&
        input.platformUserId &&
        /^\d+$/.test(input.platformUserId)
      ) {
        igAccountId = input.platformUserId;
      } else {
        const profileResponse = await fetchWithRetry(
          `https://graph.instagram.com/${API_VERSIONS.instagram}/me?fields=id`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (!profileResponse.ok) {
          const errorText = await profileResponse.text();
          // Check for token expiry — Instagram returns 400 with code 190 for expired tokens
          if (profileResponse.status === 400 && (errorText.includes('190') || errorText.includes('OAuthException') || errorText.includes('Session has expired'))) {
            throw new TokenExpiredError('Instagram access token expired', 'instagram');
          }
          if (profileResponse.status === 401 || profileResponse.status === 403) {
            throw new TokenExpiredError('Instagram access token expired', 'instagram');
          }
          throw new Error(`Could not fetch instagram profile for publishing: ${errorText}`);
        }
        const profileData = await profileResponse.json();
        igAccountId = profileData.id;
      }

      if (!igAccountId) {
        throw new Error('No Instagram account ID found.');
      }

      if (!input.mediaUrls || input.mediaUrls.length === 0) {
        throw new Error('Instagram requires at least one image or video to publish.');
      }

      const mediaUrls = input.mediaUrls.slice(0, 10); // Instagram max 10 for carousel
      let creationId: string;

      if (mediaUrls.length === 1) {
        // Single media
        const mediaUrl = mediaUrls[0];
        const isVideo = input.mediaItems?.[0]?.type === 'video' || this.isVideoUrl(mediaUrl);
        const resuming =
          isVideo &&
          input.pendingMedia?.platform === 'instagram' &&
          Boolean(input.pendingMedia.mediaId);

        if (resuming) {
          creationId = input.pendingMedia!.mediaId;
        } else {
          const containerParams = new URLSearchParams({
            access_token: accessToken,
          });
          if (input.content && input.content.trim()) {
            containerParams.append('caption', input.content);
          }

          if (isVideo) {
            containerParams.append('media_type', 'REELS');
            containerParams.append('video_url', mediaUrl);
            // Instagram overrides `thumb_offset` when `cover_url` is present, so send only the active mode.
            if (input.videoCover?.mode === 'frame' && typeof input.videoCover.thumbOffsetMs === 'number') {
              containerParams.append(
                'thumb_offset',
                String(Math.max(0, Math.round(input.videoCover.thumbOffsetMs)))
              );
            } else if (input.videoCover?.coverImageUrl) {
              containerParams.append('cover_url', input.videoCover.coverImageUrl);
            }
          } else {
            containerParams.append('image_url', mediaUrl);
          }

          const containerRes = await fetchWithRetry(`https://graph.instagram.com/${API_VERSIONS.instagram}/${igAccountId}/media`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: containerParams.toString(),
          });

          if (!containerRes.ok) {
            const error = await containerRes.text();
            throw new Error(`Instagram media container creation failed: ${error}`);
          }
          creationId = (await containerRes.json()).id;
        }

        // Wait for container readiness; hand off video processing via MediaProcessingPendingError instead of timing out.
        const ready = await this.waitForMediaReady(
          accessToken,
          creationId,
          isVideo ? this.videoPollDelaysMs.length : this.imagePollDelaysMs.length,
          resuming,
          isVideo ? this.videoPollDelaysMs : this.imagePollDelaysMs,
          isVideo
        );
        if (!ready && isVideo) {
          throw new MediaProcessingPendingError(
            `Instagram video container ${creationId} still processing`,
            {
              mediaId: creationId,
              platform: 'instagram',
              igAccountId,
              attempt: (input.pendingMedia?.attempt ?? 0) + 1,
              createdAt: input.pendingMedia?.createdAt ?? new Date().toISOString(),
            },
            15
          );
        }
      } else {
        // Carousel
        // Process carousel items in batches of 3 to avoid Instagram rate limiting / connection drops
        const itemIds: string[] = [];
        const batchSize = 3;

        for (let i = 0; i < mediaUrls.length; i += batchSize) {
          const batch = mediaUrls.slice(i, i + batchSize);
          const itemPromises = batch.map(async (url) => {
            const isVid = this.isVideoUrl(url);
            const itemParams = new URLSearchParams({
              access_token: accessToken,
              is_carousel_item: 'true',
            });

            if (isVid) {
              itemParams.append('media_type', 'VIDEO');
              itemParams.append('video_url', url);
            } else {
              itemParams.append('image_url', url);
            }

            const itemRes = await fetchWithRetry(`https://graph.instagram.com/${API_VERSIONS.instagram}/${igAccountId}/media`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: itemParams.toString(),
            });

            if (itemRes.ok) {
              return (await itemRes.json()).id as string;
            } else {
              logger.warn('Failed to upload Instagram carousel item', { url, error: await itemRes.text() });
              return null;
            }
          });

          const createdIds = await Promise.all(itemPromises);
          itemIds.push(...createdIds.filter((id): id is string => id !== null));
        }

        if (itemIds.length === 0) {
          throw new Error('Failed to create any carousel items for Instagram');
        }

        // Brief wait once, then poll carousel items with capped attempts to stay within Workers 50-subrequest limit
        await new Promise(resolve => setTimeout(resolve, 2500));
        await Promise.all(itemIds.map(itemId => this.waitForMediaReady(accessToken, itemId, 4, true)));

        // Create carousel container
        const carouselParams = new URLSearchParams({
          access_token: accessToken,
          media_type: 'CAROUSEL',
          children: itemIds.join(','),
        });
        if (input.content && input.content.trim()) {
          carouselParams.append('caption', input.content);
        }

        const carouselRes = await fetchWithRetry(`https://graph.instagram.com/${API_VERSIONS.instagram}/${igAccountId}/media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: carouselParams.toString(),
        });

        if (!carouselRes.ok) {
          const error = await carouselRes.text();
          throw new Error(`Instagram carousel container creation failed: ${error}`);
        }
        creationId = (await carouselRes.json()).id;

        // Wait for the carousel container itself to be ready
        await this.waitForMediaReady(accessToken, creationId);
      }

      // 2. Publish the Container
      const publishParams = new URLSearchParams({
        creation_id: creationId,
        access_token: accessToken,
      });

      const publishRes = await fetchWithRetry(
        `https://graph.instagram.com/${API_VERSIONS.instagram}/${igAccountId}/media_publish`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: publishParams.toString(),
        }
      );

      if (!publishRes.ok) {
        const error = await publishRes.text();
        throw new Error(`Instagram publishing failed: ${error}`);
      }

      const publishData = await publishRes.json();
      const platformPostId = publishData.id;

      let permalink = '';
      try {
        const mediaRes = await fetchWithRetry(
          `https://graph.instagram.com/${API_VERSIONS.instagram}/${platformPostId}?fields=permalink`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (mediaRes.ok) {
          const mediaData = await mediaRes.json();
          permalink = mediaData.permalink;
        }
      } catch (err) {
        logger.warn('Could not fetch Instagram permalink', { error: err });
      }

      // If firstComment is provided, post it to the newly created media
      if (input.firstComment && input.firstComment.trim()) {
        try {
          const commentParams = new URLSearchParams({
            message: input.firstComment.trim(),
            access_token: accessToken,
          });
          const apiHost = resolveInstagramApiHost(accessToken);
          const commentRes = await fetchWithRetry(
            `${apiHost}/${API_VERSIONS.instagram}/${platformPostId}/comments`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: commentParams.toString(),
            }
          );
          if (!commentRes.ok) {
            const commentErr = await commentRes.text();
            logger.warn('Failed to post first comment on Instagram', { platformPostId, error: commentErr });
          } else {
            logger.info('First comment posted on Instagram', { platformPostId });
          }
        } catch (err) {
          logger.warn('Error posting first comment on Instagram', { platformPostId, error: err });
        }
      }

      return {
        platformPostId,
        platformUrl: permalink || `https://instagram.com/`,
        publishedAt: new Date(),
      };
    });
  }

  private async waitForMediaReady(
    accessToken: string,
    containerId: string,
    maxAttempts = this.imagePollDelaysMs.length,
    skipInitialDelay = false,
    backoffMs: number[] = this.imagePollDelaysMs,
    returnFalseOnTimeout = false
  ): Promise<boolean> {
    const limit = Math.min(maxAttempts, backoffMs.length);
    for (let i = 0; i < limit; i++) {
      if (!(skipInitialDelay && i === 0) && backoffMs[i] > 0) {
        await new Promise(resolve => setTimeout(resolve, backoffMs[i]));
      }
      let statusRes;

      try {
        statusRes = await fetchWithRetry(
          `https://graph.instagram.com/${API_VERSIONS.instagram}/${containerId}?fields=status_code`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
      } catch {
        // fetch network error, skip attempt
        continue;
      }

      if (!statusRes.ok) continue;
      const statusData = await statusRes.json();

      if (statusData.status_code === 'FINISHED') return true;
      if (statusData.status_code === 'ERROR' || statusData.status_code === 'EXPIRED') {
        throw new Error('Instagram media processing failed or expired on Meta servers.');
      }
    }
    if (returnFalseOnTimeout) return false;
    throw new Error('Instagram media processing timeout.');
  }

  private isVideoUrl(url: string): boolean {
    const videoExtensions = ['.mp4', '.mov'];
    const lowerUrl = url.toLowerCase();
    return videoExtensions.some(ext => lowerUrl.includes(ext)) || lowerUrl.includes('video/');
  }

  async deletePost(accessToken: string, platformPostId: string): Promise<void> {
    throw new Error('Instagram API does not currently support deleting posts via public API.');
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

  async getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>> {
    return platformFetch('instagram', async () => {
      const apiHost = resolveInstagramApiHost(accessToken);
      const authHeaders = { Authorization: `Bearer ${accessToken}` };

      // Step 1: Fetch basic engagement — like_count and comments_count are always
      // available on Business/Creator accounts. views/reach/saved/shares live on /insights.
      const response = await fetchWithRetry(
        `${apiHost}/${API_VERSIONS.instagram}/${platformPostId}?fields=like_count,comments_count,media_type`,
        { headers: authHeaders }
      );

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        logger.error('Instagram getEngagement basic fetch failed', { platformPostId, status: response.status, body: errText });
        return {};
      }

      const data = await response.json();
      const likes = Number(data.like_count ?? 0) || 0;
      const comments = Number(data.comments_count ?? 0) || 0;
      const isVideo = data.media_type === 'VIDEO' || data.media_type === 'REELS';

      // Step 2: Query each Insights metric individually in parallel so an unsupported
      // metric (e.g. Meta #100 on `plays` or `shares` for an older/specific media type)
      // never fails `views`, `reach`, or `saved`.
      const metricValues = new Map<string, number>();
      const candidateMetrics = isVideo
        ? ['views', 'reach', 'saved', 'shares', 'plays', 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time']
        : ['views', 'reach', 'saved', 'shares'];

      await Promise.allSettled(
        candidateMetrics.map(async (metricName) => {
          try {
            const insightsRes = await fetchWithRetry(
              `${apiHost}/${API_VERSIONS.instagram}/${platformPostId}/insights?metric=${metricName}&access_token=${encodeURIComponent(accessToken)}`,
              { headers: authHeaders },
              { maxRetries: 1 }
            );
            if (!insightsRes.ok) return;
            const insightsData = await insightsRes.json().catch(() => ({}));
            const entries: Array<{ name?: string; values?: Array<{ value?: unknown }>; total_value?: { value?: unknown } }> =
              insightsData.data || [];
            for (const entry of entries) {
              const name = entry.name || metricName;
              const rawVal = entry.total_value?.value ?? entry.values?.[0]?.value ?? 0;
              metricValues.set(name, this.parseInsightValue(rawVal));
            }
          } catch (insightErr) {
            logger.debug('Instagram single insight metric unavailable (non-critical)', {
              platformPostId,
              metricName,
              error: insightErr instanceof Error ? insightErr.message : String(insightErr),
            });
          }
        })
      );

      const viewsVal = metricValues.get('views') ?? 0;
      const reachVal = metricValues.get('reach') ?? 0;
      const playsVal = metricValues.get('plays') ?? 0;
      const savedVal = metricValues.get('saved') ?? 0;
      const sharesVal = metricValues.get('shares') ?? 0;
      const avgWatchTimeMs = metricValues.get('ig_reels_avg_watch_time') ?? 0;
      const totalWatchTimeMs = metricValues.get('ig_reels_video_view_total_time') ?? 0;
      const resolvedViews = viewsVal > 0 ? viewsVal : reachVal > 0 ? reachVal : playsVal;

      return {
        likes,
        comments,
        shares: sharesVal,
        saves: savedVal,
        saved: savedVal,
        views: resolvedViews,
        reach: reachVal,
        ...(avgWatchTimeMs > 0 ? { avgWatchTimeMs } : {}),
        ...(totalWatchTimeMs > 0 ? { totalWatchTimeMs } : {}),
        hasRealData: likes + comments + sharesVal + savedVal + resolvedViews > 0,
      };
    });
  }

  async getAccountInsights(
    accessToken: string,
    platformUserId: string,
    options: { since?: Date; until?: Date } = {}
  ): Promise<AccountInsightsResult | null> {
    return platformFetch('instagram', async () => {
      const apiHost = resolveInstagramApiHost(accessToken);
      const authHeaders = { Authorization: `Bearer ${accessToken}` };
      const cleanId = encodeURIComponent(platformUserId.trim());
      if (!cleanId) return null;

      const untilDate = options.until ?? new Date();
      const maxWindowMs = 29 * 24 * 60 * 60 * 1000;
      const requestedSince = options.since ?? new Date(untilDate.getTime() - 28 * 24 * 60 * 60 * 1000);
      const clampedSince =
        untilDate.getTime() - requestedSince.getTime() > maxWindowMs
          ? new Date(untilDate.getTime() - maxWindowMs)
          : requestedSince;
      const sinceUnix = Math.floor(clampedSince.getTime() / 1000);
      const untilUnix = Math.floor(untilDate.getTime() / 1000);

      // Step A: Lifetime follower/following/media counts
      let effectiveId = cleanId;
      let profileRes: Response | null = null;
      try {
        profileRes = await fetchWithRetry(
          `${apiHost}/${API_VERSIONS.instagram}/${effectiveId}?fields=followers_count,follows_count,media_count&access_token=${encodeURIComponent(accessToken)}`,
          { headers: authHeaders },
          { maxRetries: 1 }
        );
      } catch (profileErr) {
        if (profileErr instanceof TokenExpiredError) {
          throw profileErr;
        }
        if (!accessToken.startsWith('IG')) {
          throw profileErr;
        }
      }
      if (profileRes?.status === 401) {
        throw new TokenExpiredError('Instagram token expired or invalid', 'instagram');
      }
      // Native IG tokens can resolve reliably via /me if the stored ID differs or is stale.
      if ((!profileRes || !profileRes.ok) && accessToken.startsWith('IG')) {
        const meRes = await fetchWithRetry(
          `${apiHost}/${API_VERSIONS.instagram}/me?fields=id,followers_count,follows_count,media_count&access_token=${encodeURIComponent(accessToken)}`,
          { headers: authHeaders },
          { maxRetries: 1 }
        ).catch(() => null);
        if (meRes?.status === 401) {
          throw new TokenExpiredError('Instagram token expired or invalid', 'instagram');
        }
        if (meRes && meRes.ok) {
          profileRes = meRes;
        }
      }
      if (!profileRes || !profileRes.ok) {
        const errText = profileRes ? await profileRes.text().catch(() => '') : '';
        logger.warn('Instagram account profile metrics fetch failed', {
          platformUserId,
          status: profileRes?.status ?? 0,
          body: errText.slice(0, 200),
        });
        return null;
      }

      const profileJson = (await profileRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (typeof profileJson.id === 'string' && profileJson.id.trim()) {
        effectiveId = encodeURIComponent(profileJson.id.trim());
      }
      const followersCount = Math.max(0, Number(profileJson.followers_count ?? 0) || 0);
      const followsCount =
        profileJson.follows_count !== undefined ? Math.max(0, Number(profileJson.follows_count) || 0) : undefined;
      const mediaCount =
        profileJson.media_count !== undefined ? Math.max(0, Number(profileJson.media_count) || 0) : undefined;

      // Step B: Account insights (reach, profile_views, accounts_engaged, profile_links_taps, views, total_interactions)
      let reach = 0;
      let views = 0;
      let profileViews = 0;
      let accountsEngaged = 0;
      let websiteClicks = 0;
      let totalInteractions = 0;
      let followersGained = 0;
      let followersLost = 0;
      let hasNativeFollowBreakdown = false;
      let thresholdLimited = followersCount < 100;
      const dailyMap = new Map<string, DailyAccountInsightPoint>();

      const getDailyPoint = (dateStr: string): DailyAccountInsightPoint => {
        const existing = dailyMap.get(dateStr);
        if (existing) return existing;
        const created: DailyAccountInsightPoint = {
          date: dateStr,
          followersGained: 0,
          followersLost: 0,
          netFollowers: 0,
          reach: 0,
          views: 0,
          profileViews: 0,
          accountsEngaged: 0,
          websiteClicks: 0,
          totalInteractions: 0,
        };
        dailyMap.set(dateStr, created);
        return created;
      };

      const applyTotalInsightEntries = (
        entries: Array<{
          name?: string;
          total_value?: { value?: unknown };
          values?: Array<{ value?: unknown; end_time?: string }>;
        }>
      ) => {
        for (const entry of entries) {
          if (!entry?.name) continue;
          const value =
            entry.total_value?.value !== undefined
              ? this.parseInsightValue(entry.total_value.value)
              : (entry.values || []).reduce((sum, v) => sum + this.parseInsightValue(v.value), 0);
          switch (entry.name) {
            case 'reach':
              reach = value;
              break;
            case 'views':
              views = value;
              break;
            case 'profile_views':
              profileViews = value;
              break;
            case 'accounts_engaged':
              accountsEngaged = value;
              break;
            case 'profile_links_taps':
              websiteClicks = value;
              break;
            case 'total_interactions':
              totalInteractions = value;
              break;
          }
        }
      };

      const fetchBatchedTotalInsights = async (): Promise<void> => {
        const metricSets = [
          'reach,views,profile_views,accounts_engaged,profile_links_taps,total_interactions',
          'reach,profile_views,accounts_engaged,total_interactions',
        ];
        for (let i = 0; i < metricSets.length; i++) {
          try {
            const res = await fetchWithRetry(
              `${apiHost}/${API_VERSIONS.instagram}/${effectiveId}/insights?metric=${metricSets[i]}&metric_type=total_value&period=day&since=${sinceUnix}&until=${untilUnix}&access_token=${encodeURIComponent(accessToken)}`,
              { headers: authHeaders },
              { maxRetries: 0 }
            );
            if (res.ok) {
              const json = (await res.json().catch(() => ({}))) as {
                data?: Array<{
                  name?: string;
                  total_value?: { value?: unknown };
                  values?: Array<{ value?: unknown; end_time?: string }>;
                }>;
              };
              applyTotalInsightEntries(json.data || []);
              return;
            }
            if (res.status !== 400 || i === metricSets.length - 1) {
              return;
            }
          } catch (batchErr) {
            const statusCode =
              batchErr && typeof batchErr === 'object' && 'statusCode' in batchErr
                ? Number((batchErr as { statusCode?: unknown }).statusCode)
                : 0;
            if (statusCode !== 400 || i === metricSets.length - 1) {
              return;
            }
          }
        }
      };

      const fetchFollowsAndUnfollows = async (): Promise<void> => {
        const res = await fetchWithRetry(
          `${apiHost}/${API_VERSIONS.instagram}/${effectiveId}/insights?metric=follows_and_unfollows&metric_type=total_value&breakdown=follow_type&period=day&since=${sinceUnix}&until=${untilUnix}&access_token=${encodeURIComponent(accessToken)}`,
          { headers: authHeaders },
          { maxRetries: 0 }
        );
        if (!res.ok) return;
        const json = (await res.json().catch(() => ({}))) as {
          data?: Array<{
            total_value?: {
              breakdowns?: Array<{
                results?: Array<{ dimension_values?: string[]; value?: unknown }>;
              }>;
            };
          }>;
        };
        const entry = json.data?.[0];
        const results = entry?.total_value?.breakdowns?.[0]?.results || [];
        if (results.length === 0) {
          return;
        }
        for (const r of results) {
          const key = String(r.dimension_values?.[0] || '').toUpperCase();
          const val = this.parseInsightValue(r.value);
          if (key === 'FOLLOWER' || key === 'FOLLOW') {
            followersGained += val;
            hasNativeFollowBreakdown = true;
          } else if (key === 'NON_FOLLOWER' || key === 'UNFOLLOW') {
            followersLost += val;
            hasNativeFollowBreakdown = true;
          }
        }
      };

      const fetchDailyFollowerCount = async (): Promise<void> => {
        const res = await fetchWithRetry(
          `${apiHost}/${API_VERSIONS.instagram}/${effectiveId}/insights?metric=follower_count&period=day&since=${sinceUnix}&until=${untilUnix}&access_token=${encodeURIComponent(accessToken)}`,
          { headers: authHeaders },
          { maxRetries: 0 }
        );
        if (!res.ok) return;
        const json = (await res.json().catch(() => ({}))) as {
          data?: Array<{ values?: Array<{ value?: unknown; end_time?: string }> }>;
        };
        const values = json.data?.[0]?.values || [];
        for (const v of values) {
          if (!v.end_time) continue;
          const dateKey = String(v.end_time).slice(0, 10);
          const pt = getDailyPoint(dateKey);
          const delta = Number(v.value ?? 0) || 0;
          pt.netFollowers = delta;
          if (delta > 0) pt.followersGained = delta;
          if (delta < 0) pt.followersLost = Math.abs(delta);
        }
      };

      await Promise.allSettled([
        fetchBatchedTotalInsights(),
        fetchFollowsAndUnfollows(),
        fetchDailyFollowerCount(),
      ]);

      // Step C: Demographics (strictly >= 100 followers on Meta Graph API)
      let demographics: AccountDemographics | undefined;
      if (followersCount < 100) {
        thresholdLimited = true;
        demographics = {
          thresholdLimited: true,
          thresholdReason:
            'Instagram requires 100+ followers to unlock Meta age, gender, and location demographics.',
        };
      } else {
        const parseBreakdown = async (
          breakdown: 'age' | 'gender' | 'country' | 'city'
        ): Promise<Record<string, number>> => {
          const res = await fetchWithRetry(
            `${apiHost}/${API_VERSIONS.instagram}/${effectiveId}/insights?metric=follower_demographics&timeframe=last_30_days&metric_type=total_value&breakdown=${breakdown}&access_token=${encodeURIComponent(accessToken)}`,
            { headers: authHeaders },
            { maxRetries: 0 }
          );
          if (!res.ok) return {};
          const json = (await res.json().catch(() => ({}))) as {
            data?: Array<{
              total_value?: {
                breakdowns?: Array<{
                  results?: Array<{ dimension_values?: string[]; value?: unknown }>;
                }>;
              };
            }>;
          };
          const results = json.data?.[0]?.total_value?.breakdowns?.[0]?.results || [];
          const out: Record<string, number> = {};
          for (const r of results) {
            const label = String(r.dimension_values?.[0] || '').trim();
            const val = this.parseInsightValue(r.value);
            if (label && val > 0) out[label] = (out[label] || 0) + val;
          }
          return out;
        };

        const [ageRes, genderRes, countryRes, cityRes] = await Promise.allSettled([
          parseBreakdown('age'),
          parseBreakdown('gender'),
          parseBreakdown('country'),
          parseBreakdown('city'),
        ]);

        const ageMap = ageRes.status === 'fulfilled' ? ageRes.value : {};
        const genderMap = genderRes.status === 'fulfilled' ? genderRes.value : {};
        const countryMap = countryRes.status === 'fulfilled' ? countryRes.value : {};
        const cityMap = cityRes.status === 'fulfilled' ? cityRes.value : {};

        const toSortedList = (map: Record<string, number>, max = 10) =>
          Object.entries(map)
            .map(([name, value]) => ({ name, value }))
            .sort((a, b) => b.value - a.value)
            .slice(0, max);

        const hasAny =
          Object.keys(ageMap).length > 0 ||
          Object.keys(genderMap).length > 0 ||
          Object.keys(countryMap).length > 0 ||
          Object.keys(cityMap).length > 0;

        demographics = hasAny
          ? {
            age: ageMap,
            gender: genderMap,
            topCountries: toSortedList(countryMap, 8),
            topCities: toSortedList(cityMap, 8),
            thresholdLimited: false,
          }
          : {
            thresholdLimited: true,
            thresholdReason:
              'Meta did not return demographic breakdowns yet (typically requires 100+ active followers).',
          };
      }

      const netFollowers = followersGained - followersLost;
      const gainLossSource: AccountInsightsResult['gainLossSource'] = hasNativeFollowBreakdown
        ? 'native_api'
        : 'snapshot_delta';
      if (!hasNativeFollowBreakdown) {
        thresholdLimited = true;
      }

      return {
        platform: 'instagram',
        followersCount,
        followsCount,
        mediaCount,
        followersGained,
        followersLost,
        netFollowers,
        reach,
        views,
        profileViews,
        accountsEngaged,
        websiteClicks,
        totalInteractions,
        gainLossSource,
        thresholdLimited,
        limitationNote: thresholdLimited
          ? followersCount < 100
            ? 'Instagram hides granular follows/unfollows & demographics below 100 followers. Daily net growth is tracked via Unool snapshots.'
            : 'Meta returned partial follows/unfollows data. Unool supplements missing days via daily snapshots.'
          : undefined,
        demographics,
        dailySeries: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
        rawMetrics: { hasNativeFollowBreakdown, followersCount, followsCount, mediaCount },
      };
    });
  }

  async getRecentMedia(
    accessToken: string,
    platformUserId: string,
    limit = 25
  ): Promise<NativeMediaPost[]> {
    return platformFetch('instagram', async () => {
      const apiHost = resolveInstagramApiHost(accessToken);
      const authHeaders = { Authorization: `Bearer ${accessToken}` };
      const cleanId = encodeURIComponent(platformUserId.trim());
      if (!cleanId) return [];

      const safeLimit = Math.max(1, Math.min(30, limit));
      const res = await fetchWithRetry(
        `${apiHost}/${API_VERSIONS.instagram}/${cleanId}/media?fields=id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count&limit=${safeLimit}&access_token=${encodeURIComponent(accessToken)}`,
        { headers: authHeaders },
        { maxRetries: 1 }
      );
      if (res.status === 401) {
        throw new TokenExpiredError('Instagram token expired or invalid', 'instagram');
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        logger.warn('Instagram getRecentMedia failed', {
          platformUserId,
          status: res.status,
          body: errText.slice(0, 200),
        });
        return [];
      }

      const json = (await res.json().catch(() => ({}))) as {
        data?: Array<{
          id: string;
          caption?: string;
          media_type?: string;
          media_product_type?: string;
          permalink?: string;
          thumbnail_url?: string;
          media_url?: string;
          timestamp?: string;
          like_count?: number;
          comments_count?: number;
        }>;
      };
      const items = Array.isArray(json.data) ? json.data : [];

      const mapped: NativeMediaPost[] = items.map((item) => {
        const mediaType = String(item.media_product_type || item.media_type || 'IMAGE').toUpperCase();
        const likes = Math.max(0, Number(item.like_count ?? 0) || 0);
        const comments = Math.max(0, Number(item.comments_count ?? 0) || 0);
        return {
          platformPostId: String(item.id),
          mediaType,
          caption: String(item.caption || ''),
          permalink: item.permalink || null,
          thumbnailUrl: item.thumbnail_url || item.media_url || null,
          publishedAt: item.timestamp || new Date().toISOString(),
          engagement: {
            likes,
            comments,
            shares: 0,
            saves: 0,
            views: 0,
            hasRealData: likes + comments > 0,
          },
        };
      });

      // Bounded enrichment of the 6 newest native posts for views/reach/saves/shares (Workers subrequest safe)
      await Promise.allSettled(
        mapped.slice(0, 6).map(async (post) => {
          try {
            const enriched = await this.getEngagement(accessToken, post.platformPostId);
            if (enriched && Object.keys(enriched).length > 0) {
              post.engagement = { ...post.engagement, ...enriched };
            }
          } catch {
            // Keep basic like_count/comments_count if insights call fails
          }
        })
      );

      return mapped;
    });
  }
}

export const instagramAdapter = new InstagramAdapter();
