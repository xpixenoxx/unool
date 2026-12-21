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
  NativeMediaPost,
} from './adapter';
import { platformFetch, fetchWithRetry, TokenExpiredError } from '@/lib/utils/retry';
import { YOUTUBE_LIMITS, validateYouTubeOptions } from './youtube/options';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';
const YOUTUBE_THUMBNAIL_UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';

export interface YouTubeCategoryOption {
  id: string;
  title: string;
}

export interface YouTubePlaylistOption {
  id: string;
  title: string;
  itemCount: number;
  privacyStatus?: string;
}

export interface YouTubeChannelCapabilities {
  channelId: string;
  title: string;
  longUploadsStatus?: string;
  customThumbnailsEligible: boolean | null;
}

export interface YouTubeVideoProcessingInfo {
  processingStatus: 'unknown' | 'processing' | 'succeeded' | 'failed' | 'terminated';
  progress?: number;
  failureReason?: string;
  privacyStatus?: string;
  publishAt?: string;
}

export class YouTubeApiError extends Error {
  readonly status: number;
  readonly reason?: string;

  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.name = 'YouTubeApiError';
    this.status = status;
    this.reason = reason;
  }
}

function parseYouTubeApiError(status: number, bodyText: string, actionLabel: string): Error {
  if (status === 401) {
    return new TokenExpiredError('YouTube access token expired or invalid', 'youtube');
  }
  let reason = '';
  let apiMessage = '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
    };
    reason = parsed.error?.errors?.[0]?.reason || '';
    apiMessage = parsed.error?.errors?.[0]?.message || parsed.error?.message || '';
  } catch {
    apiMessage = bodyText.slice(0, 200);
  }

  const combined = `${reason} ${apiMessage}`.toLowerCase();
  if (combined.includes('quotaexceeded') || combined.includes('dailylimitexceeded')) {
    return new YouTubeApiError(
      `YouTube API daily quota exceeded while trying to ${actionLabel}. Please retry after quota resets.`,
      status,
      reason || 'quotaExceeded'
    );
  }
  if (
    combined.includes('insufficientpermissions') ||
    combined.includes('insufficient authentication scopes') ||
    reason === 'forbidden'
  ) {
    return new YouTubeApiError(
      `Missing YouTube permission to ${actionLabel}. Reconnect your YouTube account in Channels to grant updated permissions.`,
      status,
      reason || 'insufficientPermissions'
    );
  }
  if (combined.includes('commentsdisabled')) {
    return new YouTubeApiError(
      'Comments are disabled on this YouTube video, so the first comment could not be posted.',
      status,
      'commentsDisabled'
    );
  }
  if (combined.includes('customthumbnail') || combined.includes('forbidden')) {
    return new YouTubeApiError(
      apiMessage || `YouTube rejected ${actionLabel} (HTTP ${status}). Verify your channel eligibility.`,
      status,
      reason
    );
  }
  return new YouTubeApiError(
    `YouTube ${actionLabel} failed (HTTP ${status}): ${apiMessage || bodyText.slice(0, 200)}`,
    status,
    reason
  );
}

/**
 * Executes `fetchWithRetry` and converts both non-OK responses and thrown
 * `fetchWithRetry` errors (e.g. `Permission denied (403): {...}`) into readable
 * `YouTubeApiError` / `TokenExpiredError` instances.
 */
async function ytFetch(
  url: string,
  init: RequestInit & { duplex?: 'half' },
  actionLabel: string,
  retryOpts?: Parameters<typeof fetchWithRetry>[2]
): Promise<Response> {
  try {
    const res = await fetchWithRetry(url, init, retryOpts);
    if (!res.ok) {
      throw parseYouTubeApiError(res.status, await res.text().catch(() => ''), actionLabel);
    }
    return res;
  } catch (err) {
    if (err instanceof TokenExpiredError || err instanceof YouTubeApiError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const jsonStart = msg.indexOf('{');
    const extractedBody = jsonStart >= 0 ? msg.slice(jsonStart) : msg;
    const statusMatch = msg.match(/\((\d{3})\)/);
    const status = statusMatch ? Number(statusMatch[1]) : msg.includes('401') ? 401 : msg.includes('403') ? 403 : 500;
    throw parseYouTubeApiError(status, extractedBody, actionLabel);
  }
}

export class YoutubeAdapter implements PlatformAdapter {
  readonly platform = 'youtube' as const;

  get authConfig(): PlatformAuthConfig {
    return {
      clientId: config.YOUTUBE_CLIENT_ID || process.env.YOUTUBE_CLIENT_ID || '',
      clientSecret: config.YOUTUBE_CLIENT_SECRET || process.env.YOUTUBE_CLIENT_SECRET || '',
      redirectUri:
        config.YOUTUBE_REDIRECT_URI ||
        process.env.YOUTUBE_REDIRECT_URI ||
        `${(config.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/auth/platform/callback`,
      scopes: [
        'https://www.googleapis.com/auth/youtube.upload',
        'https://www.googleapis.com/auth/youtube.readonly',
        'https://www.googleapis.com/auth/youtube.force-ssl',
        'https://www.googleapis.com/auth/yt-analytics.readonly',
        'https://www.googleapis.com/auth/yt-analytics-monetary.readonly',
        'openid',
        'email',
        'profile',
      ],
    };
  }

  getAuthUrl(state: string, redirectUri?: string): string {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.authConfig.clientId,
      redirect_uri: effectiveRedirectUri,
      state,
      scope: this.authConfig.scopes.join(' '),
      access_type: 'offline', // Need offline access to get a refresh token
      prompt: 'consent', // Force consent screen to guarantee refresh token
      include_granted_scopes: 'true', // Incremental authorization without breaking existing grants
    });
    return `${GOOGLE_AUTH_URL}?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, _codeVerifier?: string, redirectUri?: string): Promise<TokenResponse> {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: effectiveRedirectUri,
      client_id: this.authConfig.clientId,
      client_secret: this.authConfig.clientSecret,
    });

    return platformFetch('youtube', async () => {
      const response = await fetchWithRetry(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('YouTube token exchange failed', { errorMessage: error, status: response.status });
        throw new Error(`YouTube token exchange failed: ${error}`);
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
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.authConfig.clientId,
      client_secret: this.authConfig.clientSecret,
    });

    return platformFetch('youtube', async () => {
      const response = await fetchWithRetry(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('YouTube token refresh failed', { errorMessage: error, status: response.status });
        throw new Error(`YouTube token refresh failed: ${error}`);
      }

      const data = await response.json();
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || refreshToken, // Google normally doesn't return a new refresh token here
        expiresIn: data.expires_in,
        scope: data.scope,
      };
    });
  }

  async getUserProfile(accessToken: string): Promise<UserProfile> {
    return platformFetch('youtube', async () => {
      const profileResponse = await fetchWithRetry(`${YOUTUBE_API_BASE}/channels?part=snippet&mine=true`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!profileResponse.ok) {
        const error = await profileResponse.text();
        logger.error('YouTube channel fetch failed', { errorMessage: error, status: profileResponse.status });
        if (profileResponse.status === 401) {
          throw new TokenExpiredError('YouTube access token expired or invalid', 'youtube');
        }
        throw new Error(`YouTube channel fetch failed: ${error}`);
      }

      const channelsData = await profileResponse.json();

      if (!channelsData.items || channelsData.items.length === 0) {
        throw new Error('No YouTube channel found for the authenticated user.');
      }

      const channel = channelsData.items[0];

      return {
        platformUserId: channel.id,
        username: channel.snippet.customUrl || channel.snippet.title,
        displayName: channel.snippet.title,
        profileUrl: `https://www.youtube.com/channel/${channel.id}`,
        avatarUrl: channel.snippet.thumbnails?.default?.url,
      };
    });
  }

  async publish(accessToken: string, input: PublishInput): Promise<PublishResult> {
    return platformFetch('youtube', async () => {
      if (!input.mediaUrls || input.mediaUrls.length === 0) {
        throw new Error('YouTube requires a video media URL to publish.');
      }

      // YouTube only supports video - find the first video URL from the media list
      const videoExtensions = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv', '.flv'];
      const videoUrl = input.mediaUrls.find(url => {
        const lowerUrl = url.toLowerCase();
        return videoExtensions.some(ext => lowerUrl.includes(ext)) || lowerUrl.includes('video/');
      });

      if (!videoUrl) {
        throw new Error('YouTube requires video content. No video file found among attached media (only images were attached). YouTube does not support image-only posts.');
      }

      try {
        // 1. Fetch video stream (stream directly to YouTube when Content-Length is known so we stay inside Workers 128MB RAM)
        const videoRes = await fetch(videoUrl);
        if (!videoRes.ok) throw new Error(`Failed to fetch video: ${videoRes.statusText}`);
        const contentType = videoRes.headers.get('content-type') || 'video/mp4';

        if (!contentType.startsWith('video/')) {
          throw new Error('Given URL is not a recognized video format.');
        }

        const rawContentLength = videoRes.headers.get('content-length');
        const parsedContentLength = rawContentLength ? Number(rawContentLength) : NaN;
        let uploadLength: number;
        let uploadBody: BodyInit;
        let isStream = false;

        if (Number.isFinite(parsedContentLength) && parsedContentLength > 0 && videoRes.body) {
          const MAX_STREAM_BYTES = 500 * 1024 * 1024;
          if (parsedContentLength > MAX_STREAM_BYTES) {
            throw new Error(
              `Video file too large (${Math.round(parsedContentLength / 1024 / 1024)}MB). Maximum supported upload size is 500MB.`
            );
          }
          uploadLength = parsedContentLength;
          uploadBody = videoRes.body;
          isStream = true;
        } else {
          const videoBuffer = await videoRes.arrayBuffer();
          const MAX_BUFFERED_BYTES = 80 * 1024 * 1024;
          if (videoBuffer.byteLength > MAX_BUFFERED_BYTES) {
            throw new Error(
              `Video file too large for un-sized upload (${Math.round(videoBuffer.byteLength / 1024 / 1024)}MB). Please compress the video below 80MB.`
            );
          }
          uploadLength = videoBuffer.byteLength;
          uploadBody = videoBuffer;
        }

        // 2. Metadata (snippet, status) — honor explicit youtubeOptions without altering defaults for legacy callers
        const ytOpts = input.youtubeOptions;
        if (ytOpts) {
          const check = validateYouTubeOptions(ytOpts, { fallbackText: input.content });
          if (!check.valid) {
            const firstErr = Object.values(check.errors)[0] || 'Invalid YouTube video metadata.';
            throw new Error(firstErr);
          }
        }

        const effectiveTitle = (ytOpts?.title?.trim() || input.content || 'Uploaded via Unool').slice(
          0,
          YOUTUBE_LIMITS.maxTitleChars
        );
        const effectiveDescription = (
          ytOpts?.description !== undefined ? ytOpts.description : input.content || ''
        ).slice(0, YOUTUBE_LIMITS.maxDescriptionChars);

        const snippet: Record<string, unknown> = {
          title: effectiveTitle,
          description: effectiveDescription,
        };
        if (ytOpts?.categoryId) {
          snippet.categoryId = ytOpts.categoryId;
        }
        if (ytOpts?.tags && ytOpts.tags.length > 0) {
          snippet.tags = ytOpts.tags;
        }

        // Native YouTube scheduling (`status.publishAt`) requires `privacyStatus: 'private'`.
        const status: Record<string, unknown> = ytOpts?.publishAt
          ? {
              privacyStatus: 'private',
              publishAt: ytOpts.publishAt,
            }
          : {
              privacyStatus: ytOpts?.privacyStatus || 'public',
            };

        if (typeof ytOpts?.selfDeclaredMadeForKids === 'boolean') {
          status.selfDeclaredMadeForKids = ytOpts.selfDeclaredMadeForKids;
        }
        if (typeof ytOpts?.containsSyntheticMedia === 'boolean') {
          status.containsSyntheticMedia = ytOpts.containsSyntheticMedia;
        }

        const metadata = { snippet, status };
        const notifySubscribers =
          typeof ytOpts?.notifySubscribers === 'boolean' ? ytOpts.notifySubscribers : true;

        // 3. Initiate resumable upload session
        const initRes = await ytFetch(
          `${YOUTUBE_UPLOAD_URL}?uploadType=resumable&part=snippet,status&notifySubscribers=${notifySubscribers ? 'true' : 'false'}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
              'X-Upload-Content-Length': uploadLength.toString(),
              'X-Upload-Content-Type': contentType,
            },
            body: JSON.stringify(metadata),
          },
          'initialize video upload'
        );

        const uploadLocation = initRes.headers.get('location');
        if (!uploadLocation) {
          throw new Error('Did not receive upload URL location from YouTube.');
        }

        const uploadInit: RequestInit & { duplex?: 'half' } = {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': contentType,
            'Content-Length': uploadLength.toString(),
          },
          body: uploadBody,
          ...(isStream ? { duplex: 'half' as const } : {}),
        };
        const uploadRes = await ytFetch(uploadLocation, uploadInit, 'upload video', isStream ? { maxRetries: 0 } : undefined);

        const videoData = await uploadRes.json();
        const videoId = String(videoData.id || '');
        if (!videoId) {
          throw new Error('YouTube did not return a video ID after upload.');
        }

        const platformUrl =
          ytOpts?.videoType === 'shorts'
            ? `https://www.youtube.com/shorts/${videoId}`
            : `https://www.youtube.com/watch?v=${videoId}`;

        return {
          platformPostId: videoId,
          platformUrl,
          publishedAt: new Date(),
        };

      } catch (error: any) {
        logger.error('YouTube publish failed', { error });
        if (error instanceof TokenExpiredError || error instanceof YouTubeApiError) {
          throw error;
        }
        if (error.message && (error.message.includes('401') || error.message.includes('Token expired'))) {
          throw new TokenExpiredError('Token expired or invalid', 'youtube');
        }
        throw new Error(error.message);
      }
    });
  }

  /** Lists assignable YouTube video categories via `videoCategories.list`. */
  async listVideoCategories(accessToken: string, regionCode = 'US'): Promise<YouTubeCategoryOption[]> {
    return platformFetch('youtube', async () => {
      const safeRegion = /^[A-Z]{2}$/i.test(regionCode) ? regionCode.toUpperCase() : 'US';
      const res = await ytFetch(
        `${YOUTUBE_API_BASE}/videoCategories?part=snippet&regionCode=${safeRegion}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        'load video categories',
        { maxRetries: 1 }
      );
      const data = (await res.json()) as {
        items?: Array<{ id?: string; snippet?: { title?: string; assignable?: boolean } }>;
      };
      return (data.items || [])
        .filter((item) => item.id && item.snippet?.title && item.snippet?.assignable !== false)
        .map((item) => ({
          id: String(item.id),
          title: String(item.snippet!.title),
        }));
    });
  }

  /** Lists playlists owned by the authenticated YouTube channel via `playlists.list`. */
  async listPlaylists(accessToken: string): Promise<YouTubePlaylistOption[]> {
    return platformFetch('youtube', async () => {
      const res = await ytFetch(
        `${YOUTUBE_API_BASE}/playlists?part=snippet,contentDetails,status&mine=true&maxResults=50`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        'load playlists',
        { maxRetries: 1 }
      );
      const data = (await res.json()) as {
        items?: Array<{
          id?: string;
          snippet?: { title?: string };
          contentDetails?: { itemCount?: number };
          status?: { privacyStatus?: string };
        }>;
      };
      return (data.items || [])
        .filter((item) => item.id && item.snippet?.title)
        .map((item) => ({
          id: String(item.id),
          title: String(item.snippet!.title),
          itemCount: Number(item.contentDetails?.itemCount ?? 0),
          privacyStatus: item.status?.privacyStatus,
        }));
    });
  }

  /** Reads connected channel status info including custom thumbnail / long upload hints. */
  async getChannelCapabilities(accessToken: string): Promise<YouTubeChannelCapabilities | null> {
    return platformFetch('youtube', async () => {
      const res = await ytFetch(
        `${YOUTUBE_API_BASE}/channels?part=status,snippet&mine=true`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        'check channel capabilities',
        { maxRetries: 1 }
      );
      const data = (await res.json()) as {
        items?: Array<{
          id?: string;
          snippet?: { title?: string };
          status?: { longUploadsStatus?: string; isLinked?: boolean };
        }>;
      };
      const ch = data.items?.[0];
      if (!ch?.id) return null;
      const longStatus = ch.status?.longUploadsStatus;
      return {
        channelId: String(ch.id),
        title: String(ch.snippet?.title || ''),
        longUploadsStatus: longStatus,
        // YouTube ties custom thumbnail eligibility to phone verification (same gate as long uploads `allowed`).
        customThumbnailsEligible: longStatus ? longStatus === 'allowed' : null,
      };
    });
  }

  /** Fetches video processingDetails and status via `videos.list`. */
  async getVideoProcessingStatus(
    accessToken: string,
    videoId: string
  ): Promise<YouTubeVideoProcessingInfo> {
    return platformFetch('youtube', async () => {
      const res = await ytFetch(
        `${YOUTUBE_API_BASE}/videos?part=processingDetails,status&id=${encodeURIComponent(videoId)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        'check video processing status',
        { maxRetries: 1 }
      );
      const data = (await res.json()) as {
        items?: Array<{
          processingDetails?: {
            processingStatus?: string;
            processingFailureReason?: string;
            processingProgress?: { partsTotal?: number; partsProcessed?: number };
          };
          status?: { privacyStatus?: string; publishAt?: string };
        }>;
      };
      const item = data.items?.[0];
      if (!item) {
        return { processingStatus: 'unknown' };
      }
      const rawStatus = String(item.processingDetails?.processingStatus || 'unknown').toLowerCase();
      const normalizedStatus =
        rawStatus === 'processing' ||
        rawStatus === 'succeeded' ||
        rawStatus === 'failed' ||
        rawStatus === 'terminated'
          ? rawStatus
          : 'unknown';

      const partsTotal = Number(item.processingDetails?.processingProgress?.partsTotal ?? 0);
      const partsProcessed = Number(item.processingDetails?.processingProgress?.partsProcessed ?? 0);
      const progress =
        partsTotal > 0 ? Math.min(100, Math.round((partsProcessed / partsTotal) * 100)) : undefined;

      return {
        processingStatus: normalizedStatus,
        progress,
        failureReason: item.processingDetails?.processingFailureReason,
        privacyStatus: item.status?.privacyStatus,
        publishAt: item.status?.publishAt,
      };
    });
  }

  /** Polls `videos.list` processing status with bounded backoff; never throws on timeout. */
  async waitForVideoProcessing(
    accessToken: string,
    videoId: string,
    maxAttempts = 6
  ): Promise<YouTubeVideoProcessingInfo> {
    const delays = [2000, 3000, 4000, 5000, 6000, 6000];
    let latest: YouTubeVideoProcessingInfo = { processingStatus: 'processing' };
    const limit = Math.min(Math.max(1, maxAttempts), delays.length);

    for (let i = 0; i < limit; i++) {
      try {
        latest = await this.getVideoProcessingStatus(accessToken, videoId);
        if (
          latest.processingStatus === 'succeeded' ||
          latest.processingStatus === 'failed' ||
          latest.processingStatus === 'terminated'
        ) {
          return latest;
        }
      } catch (err) {
        if (err instanceof TokenExpiredError) throw err;
        logger.warn('YouTube processing status poll failed', { videoId, err });
      }
      if (i < limit - 1) {
        await new Promise((r) => setTimeout(r, delays[i]));
      }
    }
    return latest;
  }

  /** Uploads a custom JPEG/PNG thumbnail via `thumbnails.set` as binary media upload. */
  async setCustomThumbnail(
    accessToken: string,
    videoId: string,
    thumbnailUrl: string
  ): Promise<void> {
    return platformFetch('youtube', async () => {
      const imgRes = await fetch(thumbnailUrl);
      if (!imgRes.ok) {
        throw new Error(`Failed to fetch custom thumbnail image (${imgRes.status}).`);
      }
      const contentType = (imgRes.headers.get('content-type') || 'image/jpeg')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (contentType !== 'image/jpeg' && contentType !== 'image/png') {
        throw new Error(`Unsupported thumbnail format (${contentType}). YouTube requires JPEG or PNG.`);
      }
      const bytes = await imgRes.arrayBuffer();
      if (bytes.byteLength > YOUTUBE_LIMITS.maxThumbnailBytes) {
        throw new Error('Custom thumbnail exceeds YouTube\'s 50 MB upload limit.');
      }

      await ytFetch(
        `${YOUTUBE_THUMBNAIL_UPLOAD_URL}?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': contentType,
          },
          body: bytes,
        },
        'upload custom thumbnail',
        { maxRetries: 1 }
      );
    });
  }

  /** Inserts an uploaded video into an existing YouTube playlist via `playlistItems.insert`. */
  async addVideoToPlaylist(
    accessToken: string,
    videoId: string,
    playlistId: string
  ): Promise<{ id?: string }> {
    return platformFetch('youtube', async () => {
      const res = await ytFetch(
        `${YOUTUBE_API_BASE}/playlistItems?part=snippet`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            snippet: {
              playlistId,
              resourceId: {
                kind: 'youtube#video',
                videoId,
              },
            },
          }),
        },
        'add video to playlist',
        { maxRetries: 1 }
      );
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      return { id: data.id };
    });
  }

  /**
   * Publishes a top-level comment on a YouTube video via `commentThreads.insert`.
   * (Do NOT use `comments.insert`, which is only for replies to existing comments.)
   */
  async postTopLevelComment(
    accessToken: string,
    videoId: string,
    textOriginal: string
  ): Promise<{ id?: string }> {
    return platformFetch('youtube', async () => {
      const trimmed = (textOriginal || '').trim().slice(0, YOUTUBE_LIMITS.maxFirstCommentChars);
      if (!trimmed) throw new Error('Comment text cannot be empty.');
      const res = await ytFetch(
        `${YOUTUBE_API_BASE}/commentThreads?part=snippet`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            snippet: {
              videoId,
              topLevelComment: {
                snippet: {
                  textOriginal: trimmed,
                },
              },
            },
          }),
        },
        'post first comment',
        { maxRetries: 1 }
      );
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      return { id: data.id };
    });
  }

  async deletePost(accessToken: string, platformPostId: string): Promise<void> {
    return platformFetch('youtube', async () => {
      const response = await fetchWithRetry(`${YOUTUBE_API_BASE}/videos?id=${platformPostId}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('YouTube video delete failed', { errorMessage: error, status: response.status });
        throw new Error(`YouTube video delete failed: ${error}`);
      }
    });
  }

  async getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>> {
    return platformFetch('youtube', async () => {
      const response = await fetchWithRetry(`${YOUTUBE_API_BASE}/videos?part=statistics&id=${platformPostId}`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('YouTube engagement fetch failed', { errorMessage: error, status: response.status });
        return {};
      }

      const data = await response.json();
      if (!data.items || data.items.length === 0) {
        return {};
      }

      const stats = data.items[0].statistics || {};
      
      return {
        likes: parseInt(stats.likeCount || '0', 10),
        views: parseInt(stats.viewCount || '0', 10),
        comments: parseInt(stats.commentCount || '0', 10),
      };
    });
  }

  async getAccountInsights(
    accessToken: string,
    _platformUserId: string
  ): Promise<AccountInsightsResult | null> {
    return platformFetch('youtube', async () => {
      const res = await fetchWithRetry(
        `${YOUTUBE_API_BASE}/channels?part=statistics&mine=true`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        { maxRetries: 1 }
      );
      if (res.status === 401) {
        throw new TokenExpiredError('YouTube access token expired or invalid', 'youtube');
      }
      if (!res.ok) return null;
      const json = (await res.json().catch(() => ({}))) as {
        items?: Array<{
          statistics?: {
            subscriberCount?: string;
            viewCount?: string;
            videoCount?: string;
          };
        }>;
      };
      const stats = json.items?.[0]?.statistics;
      if (!stats) return null;
      const followersCount = Math.max(0, parseInt(stats.subscriberCount || '0', 10) || 0);
      const views = Math.max(0, parseInt(stats.viewCount || '0', 10) || 0);
      const mediaCount = Math.max(0, parseInt(stats.videoCount || '0', 10) || 0);
      return {
        platform: 'youtube',
        followersCount,
        mediaCount,
        followersGained: 0,
        followersLost: 0,
        netFollowers: 0,
        reach: views,
        views,
        profileViews: 0,
        accountsEngaged: 0,
        websiteClicks: 0,
        totalInteractions: 0,
        gainLossSource: 'snapshot_delta',
        limitationNote: 'YouTube Data API reports cumulative subscribers & views; daily delta is tracked via Unool snapshots.',
        rawMetrics: { subscriberCount: followersCount, viewCount: views, videoCount: mediaCount },
      };
    });
  }

  async getRecentMedia(
    accessToken: string,
    _platformUserId: string,
    limit = 15
  ): Promise<NativeMediaPost[]> {
    return platformFetch('youtube', async () => {
      const headers = { Authorization: `Bearer ${accessToken}` };
      const chRes = await fetchWithRetry(
        `${YOUTUBE_API_BASE}/channels?part=contentDetails&mine=true`,
        { headers },
        { maxRetries: 1 }
      );
      if (chRes.status === 401) {
        throw new TokenExpiredError('YouTube access token expired or invalid', 'youtube');
      }
      if (!chRes.ok) return [];
      const chJson = (await chRes.json().catch(() => ({}))) as {
        items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
      };
      const uploadsId = chJson.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
      if (!uploadsId) return [];

      const safeLimit = Math.max(1, Math.min(20, limit));
      const plRes = await fetchWithRetry(
        `${YOUTUBE_API_BASE}/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(uploadsId)}&maxResults=${safeLimit}`,
        { headers },
        { maxRetries: 1 }
      );
      if (!plRes.ok) return [];
      const plJson = (await plRes.json().catch(() => ({}))) as {
        items?: Array<{
          contentDetails?: { videoId?: string; videoPublishedAt?: string };
          snippet?: {
            title?: string;
            description?: string;
            publishedAt?: string;
            thumbnails?: { high?: { url?: string }; medium?: { url?: string }; default?: { url?: string } };
          };
        }>;
      };
      const plItems = Array.isArray(plJson.items) ? plJson.items : [];
      const videoIds = plItems
        .map((i) => i.contentDetails?.videoId)
        .filter((id): id is string => Boolean(id));
      if (videoIds.length === 0) return [];

      const statsMap = new Map<string, { likes: number; views: number; comments: number }>();
      const vRes = await fetchWithRetry(
        `${YOUTUBE_API_BASE}/videos?part=statistics&id=${encodeURIComponent(videoIds.join(','))}`,
        { headers },
        { maxRetries: 0 }
      ).catch(() => null);
      if (vRes && vRes.ok) {
        const vJson = (await vRes.json().catch(() => ({}))) as {
          items?: Array<{ id: string; statistics?: { likeCount?: string; viewCount?: string; commentCount?: string } }>;
        };
        for (const v of vJson.items || []) {
          statsMap.set(v.id, {
            likes: Math.max(0, parseInt(v.statistics?.likeCount || '0', 10) || 0),
            views: Math.max(0, parseInt(v.statistics?.viewCount || '0', 10) || 0),
            comments: Math.max(0, parseInt(v.statistics?.commentCount || '0', 10) || 0),
          });
        }
      }

      return plItems
        .filter((item) => Boolean(item.contentDetails?.videoId))
        .map((item) => {
          const vid = String(item.contentDetails!.videoId);
          const stats = statsMap.get(vid) || { likes: 0, views: 0, comments: 0 };
          return {
            platformPostId: vid,
            mediaType: 'VIDEO',
            caption: String(item.snippet?.title || item.snippet?.description || ''),
            permalink: `https://www.youtube.com/watch?v=${vid}`,
            thumbnailUrl:
              item.snippet?.thumbnails?.high?.url ||
              item.snippet?.thumbnails?.medium?.url ||
              item.snippet?.thumbnails?.default?.url ||
              null,
            publishedAt: item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || new Date().toISOString(),
            engagement: {
              likes: stats.likes,
              comments: stats.comments,
              shares: 0,
              views: stats.views,
              hasRealData: stats.likes + stats.comments + stats.views > 0,
            },
          };
        });
    });
  }
}

export const youtubeAdapter = new YoutubeAdapter();
