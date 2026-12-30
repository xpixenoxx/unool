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
  MediaProcessingPendingError,
  type PendingMediaState,
} from './adapter';
import { isValidHttpUrl } from './pinterest/options';
import { platformFetch, fetchWithRetry, TokenExpiredError } from '@/lib/utils/retry';

const PINTEREST_AUTH_URL = 'https://www.pinterest.com/oauth/';
const VIDEO_URL_PATTERN = /\.(mp4|mov|m4v|webm)(\?|$)/i;
const MAX_CAROUSEL_IMAGES = 5;
const DEFAULT_VIDEO_POLL_INTERVAL_MS = 2000;
const DEFAULT_VIDEO_MAX_POLL_ATTEMPTS = 30;
const DEFAULT_VIDEO_POLL_DELAYS_MS = [2000, 3000, 4000, 5000, 6000, 8000];

export type PinterestBoardPrivacy = 'PUBLIC' | 'PROTECTED' | 'SECRET';

export interface PinterestBoard {
  id: string;
  name: string;
  description?: string;
  privacy?: PinterestBoardPrivacy;
  pinCount?: number;
  mediaUrl?: string;
}

export interface PinterestPin {
  id: string;
  title?: string;
  description?: string;
  link?: string;
  altText?: string;
  boardId?: string;
  createdAt?: string;
  mediaUrl?: string;
}

export interface PinterestAdapterOptions {
  videoPollIntervalMs?: number;
  videoMaxPollAttempts?: number;
  videoPollDelaysMs?: number[];
}

interface NormalizedMediaItem {
  url: string;
  type: 'image' | 'video';
  alt?: string;
}

function mapBoard(raw: Record<string, any>): PinterestBoard {
  const media = raw.media && typeof raw.media === 'object' ? raw.media : undefined;
  return {
    id: String(raw.id),
    name: String(raw.name ?? ''),
    description: typeof raw.description === 'string' ? raw.description : undefined,
    privacy: raw.privacy as PinterestBoardPrivacy | undefined,
    pinCount: typeof raw.pin_count === 'number' ? raw.pin_count : undefined,
    mediaUrl:
      typeof media?.image_cover_url === 'string'
        ? media.image_cover_url
        : Array.isArray(media?.pin_thumbnail_urls) && typeof media.pin_thumbnail_urls[0] === 'string'
          ? media.pin_thumbnail_urls[0]
          : undefined,
  };
}

function extractPinMediaUrl(raw: Record<string, any>): string | undefined {
  const images = raw.media?.images;
  if (images && typeof images === 'object') {
    const preferred = images['600x'] || images['1200x'] || images['400x300'] || images.originals;
    if (preferred && typeof preferred.url === 'string') {
      return preferred.url;
    }
    const first = Object.values(images).find(
      (v: any) => v && typeof v === 'object' && typeof v.url === 'string'
    ) as { url?: string } | undefined;
    if (first?.url) return first.url;
  }
  if (typeof raw.media?.cover_image_url === 'string') {
    return raw.media.cover_image_url;
  }
  return undefined;
}

function mapPin(raw: Record<string, any>): PinterestPin {
  return {
    id: String(raw.id),
    title: typeof raw.title === 'string' ? raw.title : undefined,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    link: typeof raw.link === 'string' ? raw.link : undefined,
    altText: typeof raw.alt_text === 'string' ? raw.alt_text : undefined,
    boardId: typeof raw.board_id === 'string' ? raw.board_id : undefined,
    createdAt: typeof raw.created_at === 'string' ? raw.created_at : undefined,
    mediaUrl: extractPinMediaUrl(raw),
  };
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class PinterestAdapter implements PlatformAdapter {
  readonly platform = 'pinterest' as const;
  private readonly videoPollDelaysMs: number[];

  constructor(options: PinterestAdapterOptions = {}) {
    if (options.videoPollDelaysMs && options.videoPollDelaysMs.length > 0) {
      this.videoPollDelaysMs = options.videoPollDelaysMs;
    } else if (
      options.videoPollIntervalMs !== undefined ||
      options.videoMaxPollAttempts !== undefined
    ) {
      const intervalMs = options.videoPollIntervalMs ?? DEFAULT_VIDEO_POLL_INTERVAL_MS;
      const maxAttempts = options.videoMaxPollAttempts ?? DEFAULT_VIDEO_MAX_POLL_ATTEMPTS;
      this.videoPollDelaysMs = Array.from({ length: maxAttempts }, () => intervalMs);
    } else {
      this.videoPollDelaysMs = DEFAULT_VIDEO_POLL_DELAYS_MS;
    }
  }

  private get apiBase(): string {
    const useSandbox = config.PINTEREST_USE_SANDBOX || process.env.PINTEREST_USE_SANDBOX === 'true';
    return useSandbox ? 'https://api-sandbox.pinterest.com/v5' : 'https://api.pinterest.com/v5';
  }

  private get tokenUrl(): string {
    return `${this.apiBase}/oauth/token`;
  }

  get authConfig(): PlatformAuthConfig {
    return {
      clientId: config.PINTEREST_CLIENT_ID || process.env.PINTEREST_CLIENT_ID || '',
      clientSecret: config.PINTEREST_CLIENT_SECRET || process.env.PINTEREST_CLIENT_SECRET || '',
      redirectUri:
        config.PINTEREST_REDIRECT_URI ||
        process.env.PINTEREST_REDIRECT_URI ||
        `${(config.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/auth/platform/callback`,
      scopes: ['user_accounts:read', 'pins:read', 'pins:write', 'boards:read', 'boards:write'],
    };
  }

  getAuthUrl(state: string, redirectUri?: string): string {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.authConfig.clientId,
      redirect_uri: effectiveRedirectUri,
      state,
      scope: this.authConfig.scopes.join(','),
    });
    return `${PINTEREST_AUTH_URL}?${params.toString()}`;
  }

  private getBasicAuthHeader(): string {
    return 'Basic ' + Buffer.from(`${this.authConfig.clientId}:${this.authConfig.clientSecret}`).toString('base64');
  }

  private parseErrorMessage(errorText: string): string {
    try {
      const parsed = JSON.parse(errorText);
      if (parsed.code === 29 || parsed.message?.includes('Trial access')) {
        return 'Your Pinterest app is on Trial Access and cannot create Pins in production. Please apply for "Standard Access" in your Pinterest Developer Dashboard (or set PINTEREST_USE_SANDBOX=true for testing).';
      }
      return parsed.message || parsed.error || errorText;
    } catch {
      return errorText;
    }
  }

  private normalizeMediaItems(input: PublishInput): NormalizedMediaItem[] {
    if (Array.isArray(input.mediaItems) && input.mediaItems.length > 0) {
      return input.mediaItems
        .filter((m) => m && typeof m.url === 'string' && m.url.trim().length > 0)
        .map((m) => ({
          url: m.url.trim(),
          type: m.type === 'video' ? 'video' : 'image',
          alt: typeof m.alt === 'string' && m.alt.trim() ? m.alt.trim() : undefined,
        }));
    }

    return (input.mediaUrls || [])
      .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      .map((u) => {
        const trimmed = u.trim();
        return {
          url: trimmed,
          type: VIDEO_URL_PATTERN.test(trimmed) ? 'video' : 'image',
        };
      });
  }

  async exchangeCodeForToken(code: string, _codeVerifier?: string, redirectUri?: string): Promise<TokenResponse> {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: effectiveRedirectUri,
    });

    return platformFetch('pinterest', async () => {
      const response = await fetchWithRetry(this.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: this.getBasicAuthHeader(),
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Pinterest token exchange failed', { errorMessage: error, status: response.status });
        throw new Error(`Pinterest token exchange failed: ${error}`);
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
    });

    return platformFetch('pinterest', async () => {
      const response = await fetchWithRetry(this.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: this.getBasicAuthHeader(),
        },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Pinterest token refresh failed', { errorMessage: error, status: response.status });
        throw new Error(`Pinterest token refresh failed: ${error}`);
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

  async getUserProfile(accessToken: string): Promise<UserProfile> {
    return platformFetch('pinterest', async () => {
      const profileResponse = await fetchWithRetry(`${this.apiBase}/user_account`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!profileResponse.ok) {
        const error = await profileResponse.text();
        logger.error('Pinterest userinfo fetch failed', { errorMessage: error, status: profileResponse.status });
        if (profileResponse.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Pinterest userinfo fetch failed: ${error}`);
      }

      const profile = await profileResponse.json();

      return {
        platformUserId: profile.id ?? profile.username,
        username: profile.username,
        displayName: profile.username,
        profileUrl:
          profile.website_url ||
          (profile.username ? `https://www.pinterest.com/${profile.username}/` : undefined),
        avatarUrl: profile.profile_image,
        accountType: typeof profile.account_type === 'string' ? profile.account_type : undefined,
      };
    });
  }

  async listBoards(
    accessToken: string,
    bookmark?: string
  ): Promise<{ items: PinterestBoard[]; bookmark?: string }> {
    return platformFetch('pinterest', async () => {
      const params = new URLSearchParams({ page_size: '100' });
      if (bookmark) params.set('bookmark', bookmark);

      const response = await fetchWithRetry(`${this.apiBase}/boards?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Pinterest boards fetch failed', { errorMessage: errorText, status: response.status });
        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Failed to fetch Pinterest boards (${response.status}): ${this.parseErrorMessage(errorText)}`);
      }

      const data = await response.json();
      const items = Array.isArray(data.items) ? data.items.map(mapBoard) : [];
      return {
        items,
        bookmark: typeof data.bookmark === 'string' ? data.bookmark : undefined,
      };
    });
  }

  async createBoard(
    accessToken: string,
    input: { name: string; description?: string; privacy?: PinterestBoardPrivacy }
  ): Promise<PinterestBoard> {
    return platformFetch('pinterest', async () => {
      const body: Record<string, unknown> = {
        name: input.name.trim().slice(0, 50),
        privacy: input.privacy || 'PUBLIC',
      };
      if (input.description?.trim()) {
        body.description = input.description.trim().slice(0, 500);
      }

      const response = await fetchWithRetry(`${this.apiBase}/boards`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Pinterest board creation failed', { errorMessage: errorText, status: response.status });
        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Failed to create Pinterest board (${response.status}): ${this.parseErrorMessage(errorText)}`);
      }

      const created = await response.json();
      return mapBoard(created);
    });
  }

  async updateBoard(
    accessToken: string,
    boardId: string,
    input: { name?: string; description?: string; privacy?: PinterestBoardPrivacy }
  ): Promise<PinterestBoard> {
    return platformFetch('pinterest', async () => {
      const body: Record<string, unknown> = {};
      if (input.name !== undefined) body.name = input.name.trim().slice(0, 50);
      if (input.description !== undefined) body.description = input.description.trim().slice(0, 500);
      if (input.privacy !== undefined) body.privacy = input.privacy;

      const response = await fetchWithRetry(`${this.apiBase}/boards/${encodeURIComponent(boardId)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Pinterest board update failed', { errorMessage: errorText, status: response.status });
        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Failed to update Pinterest board (${response.status}): ${this.parseErrorMessage(errorText)}`);
      }

      const updated = await response.json();
      return mapBoard(updated);
    });
  }

  async deleteBoard(accessToken: string, boardId: string): Promise<void> {
    return platformFetch('pinterest', async () => {
      const response = await fetchWithRetry(`${this.apiBase}/boards/${encodeURIComponent(boardId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Pinterest board delete failed', { errorMessage: errorText, status: response.status });
        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Failed to delete Pinterest board (${response.status}): ${this.parseErrorMessage(errorText)}`);
      }
    });
  }

  async listPins(
    accessToken: string,
    options?: { boardId?: string; bookmark?: string; pageSize?: number }
  ): Promise<{ items: PinterestPin[]; bookmark?: string }> {
    return platformFetch('pinterest', async () => {
      const params = new URLSearchParams({
        page_size: String(Math.min(Math.max(options?.pageSize ?? 50, 1), 100)),
      });
      if (options?.bookmark) params.set('bookmark', options.bookmark);

      const endpoint = options?.boardId
        ? `${this.apiBase}/boards/${encodeURIComponent(options.boardId)}/pins?${params.toString()}`
        : `${this.apiBase}/pins?${params.toString()}`;

      const response = await fetchWithRetry(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Pinterest pins fetch failed', { errorMessage: errorText, status: response.status });
        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Failed to fetch Pinterest pins (${response.status}): ${this.parseErrorMessage(errorText)}`);
      }

      const data = await response.json();
      const items = Array.isArray(data.items) ? data.items.map(mapPin) : [];
      return {
        items,
        bookmark: typeof data.bookmark === 'string' ? data.bookmark : undefined,
      };
    });
  }

  async updatePin(
    accessToken: string,
    pinId: string,
    input: { title?: string; description?: string; link?: string; altText?: string; boardId?: string }
  ): Promise<PinterestPin> {
    return platformFetch('pinterest', async () => {
      const body: Record<string, unknown> = {};
      if (input.title !== undefined) body.title = input.title.trim().slice(0, 100);
      if (input.description !== undefined) body.description = input.description.trim().slice(0, 800);
      if (input.link !== undefined) {
        const trimmedLink = input.link.trim().slice(0, 2048);
        if (trimmedLink && isValidHttpUrl(trimmedLink)) {
          body.link = trimmedLink;
        }
      }
      if (input.altText !== undefined) body.alt_text = input.altText.trim().slice(0, 500);
      if (input.boardId !== undefined && input.boardId.trim()) body.board_id = input.boardId.trim();

      const response = await fetchWithRetry(`${this.apiBase}/pins/${encodeURIComponent(pinId)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.error('Pinterest pin update failed', { errorMessage: errorText, status: response.status });
        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Failed to update Pinterest pin (${response.status}): ${this.parseErrorMessage(errorText)}`);
      }

      const updated = await response.json();
      return mapPin(updated);
    });
  }

  private async registerAndUploadVideoMedia(accessToken: string, videoUrl: string): Promise<string> {
    // Step 1: Register media upload intent with Pinterest
    const registerRes = await fetchWithRetry(`${this.apiBase}/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ media_type: 'video' }),
    });

    if (!registerRes.ok) {
      const errorText = await registerRes.text();
      logger.error('Pinterest video media registration failed', { errorMessage: errorText, status: registerRes.status });
      if (registerRes.status === 401) {
        throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
      }
      throw new Error(`Pinterest video registration failed (${registerRes.status}): ${this.parseErrorMessage(errorText)}`);
    }

    const registered = await registerRes.json();
    const mediaId: string = registered.media_id;
    const uploadUrl: string = registered.upload_url;
    const uploadParameters: Record<string, string> = registered.upload_parameters || {};

    if (!mediaId || !uploadUrl) {
      throw new Error('Pinterest video registration response missing media_id or upload_url');
    }

    // Step 2: Download video binary and POST multipart/form-data to pre-signed S3 upload_url
    const videoFetchRes = await fetch(videoUrl);
    if (!videoFetchRes.ok) {
      throw new Error(`Failed to download video asset for Pinterest upload (${videoFetchRes.status})`);
    }
    const contentType = videoFetchRes.headers.get('content-type') || 'video/mp4';
    const arrayBuffer = await videoFetchRes.arrayBuffer();

    // S3 pre-signed POST requires all policy fields BEFORE the file field, and NO Authorization header
    const formData = new FormData();
    for (const [key, value] of Object.entries(uploadParameters)) {
      formData.append(key, String(value));
    }
    formData.append('file', new Blob([arrayBuffer], { type: contentType }), 'video.mp4');

    const uploadRes = await fetch(uploadUrl, {
      method: 'POST',
      body: formData,
    });

    if (!uploadRes.ok) {
      const uploadErr = await uploadRes.text();
      logger.error('Pinterest S3 video upload failed', { errorMessage: uploadErr, status: uploadRes.status, mediaId });
      throw new Error(`Pinterest video upload failed (${uploadRes.status}): ${uploadErr}`);
    }

    return mediaId;
  }

  private async pollVideoMediaReady(
    accessToken: string,
    mediaId: string,
    context: { boardId?: string; pendingMedia?: PendingMediaState; skipInitialDelay?: boolean } = {}
  ): Promise<string> {
    const delays = this.videoPollDelaysMs;
    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (!(context.skipInitialDelay && attempt === 0) && delays[attempt] > 0) {
        await sleep(delays[attempt]);
      }

      const statusRes = await fetchWithRetry(`${this.apiBase}/media/${encodeURIComponent(mediaId)}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!statusRes.ok) {
        const errorText = await statusRes.text();
        if (statusRes.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        if (statusRes.status === 404) {
          throw new Error(`Pinterest media ${mediaId} expired or not found`);
        }
        throw new Error(`Pinterest video status check failed (${statusRes.status}): ${this.parseErrorMessage(errorText)}`);
      }

      const statusData = await statusRes.json();
      if (statusData.status === 'succeeded') {
        return mediaId;
      }
      if (statusData.status === 'failed') {
        throw new Error(`Pinterest video processing failed for media ${mediaId}`);
      }
    }

    throw new MediaProcessingPendingError(
      `Pinterest video processing timed out for media ${mediaId}`,
      {
        mediaId,
        platform: 'pinterest',
        ...(context.boardId ? { boardId: context.boardId } : {}),
        attempt: (context.pendingMedia?.attempt ?? 0) + 1,
        createdAt: context.pendingMedia?.createdAt ?? new Date().toISOString(),
      },
      20
    );
  }

  async publish(accessToken: string, input: PublishInput): Promise<PublishResult> {
    return platformFetch('pinterest', async () => {
      const mediaItems = this.normalizeMediaItems(input);
      if (mediaItems.length === 0) {
        throw new Error('Pinterest requires at least one media URL (image or video) to create a Pin.');
      }

      const opts = input.pinterestOptions;
      let boardId =
        opts?.boardId?.trim() ||
        (input.pendingMedia?.platform === 'pinterest' ? input.pendingMedia.boardId?.trim() : undefined) ||
        undefined;

      // If no boardId was explicitly selected, fetch user boards and pick the first (or auto-create "Unool")
      if (!boardId) {
        const boardsRes = await fetchWithRetry(`${this.apiBase}/boards`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });

        if (!boardsRes.ok) {
          const errorText = await boardsRes.text();
          logger.error('Pinterest boards fetch failed', { errorMessage: errorText, status: boardsRes.status });

          if (boardsRes.status === 401) {
            throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
          }

          throw new Error(`Failed to fetch Pinterest boards (${boardsRes.status}): ${this.parseErrorMessage(errorText)}`);
        }

        const boardsData = await boardsRes.json();
        boardId = boardsData.items?.[0]?.id;

        if (!boardId) {
          logger.info('No Pinterest boards found, attempting to auto-create default board "Unool"');
          try {
            const createBoardRes = await fetchWithRetry(`${this.apiBase}/boards`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                name: 'Unool',
                description: 'Pins published via Unool',
                privacy: 'PUBLIC',
              }),
            });

            if (createBoardRes.ok) {
              const createdBoard = await createBoardRes.json();
              boardId = createdBoard.id;
              logger.info('Created default Pinterest board', { boardId });
            } else {
              const createErr = await createBoardRes.text();
              logger.warn('Failed to auto-create Pinterest board', { error: createErr, status: createBoardRes.status });
            }
          } catch (err) {
            logger.warn('Error during Pinterest board creation attempt', { error: err });
          }

          if (!boardId) {
            throw new Error('No Pinterest boards found for your account. Please create at least one board on Pinterest first.');
          }
        }
      }

      const videoItem = mediaItems.find((m) => m.type === 'video');
      const imageItems = mediaItems.filter((m) => m.type === 'image');
      const firstImage = imageItems[0];

      // Pinterest title is max 100 characters; description is max 800 characters
      const title = (opts?.title?.trim() || input.content.split('\n')[0] || 'Pin').slice(0, 100).trim();
      const description = input.content.slice(0, 800).trim();
      const rawLink = opts?.link?.trim();
      const sanitizedLink = rawLink && isValidHttpUrl(rawLink) ? rawLink.slice(0, 2048) : undefined;
      const altText = (opts?.altText?.trim() || firstImage?.alt?.trim() || '').slice(0, 500).trim() || undefined;

      let mediaSource: Record<string, unknown>;
      if (videoItem) {
        let mediaId: string;
        if (input.pendingMedia?.platform === 'pinterest' && input.pendingMedia.mediaId) {
          mediaId = await this.pollVideoMediaReady(accessToken, input.pendingMedia.mediaId, {
            boardId,
            pendingMedia: input.pendingMedia,
            skipInitialDelay: true,
          });
        } else {
          const uploadedMediaId = await this.registerAndUploadVideoMedia(accessToken, videoItem.url);
          mediaId = await this.pollVideoMediaReady(accessToken, uploadedMediaId, {
            boardId,
            skipInitialDelay: false,
          });
        }
        const coverUrl =
          opts?.coverImageUrl?.trim() && isValidHttpUrl(opts.coverImageUrl.trim())
            ? opts.coverImageUrl.trim()
            : firstImage?.url;

        mediaSource = coverUrl
          ? {
              source_type: 'video_id',
              media_id: mediaId,
              cover_image_url: coverUrl,
            }
          : {
              source_type: 'video_id',
              media_id: mediaId,
              cover_image_key_frame_time: opts?.coverImageKeyFrameTime ?? 1,
            };
      } else if (imageItems.length >= 2) {
        const carouselItems = imageItems.slice(0, MAX_CAROUSEL_IMAGES).map((img) => ({
          url: img.url,
          title,
          description,
          ...(sanitizedLink ? { link: sanitizedLink } : {}),
        }));
        mediaSource = {
          source_type: 'multiple_image_urls',
          items: carouselItems,
        };
      } else {
        mediaSource = {
          source_type: 'image_url',
          url: imageItems[0].url,
        };
      }

      const postBody: Record<string, unknown> = {
        board_id: boardId,
        title,
        description,
        media_source: mediaSource,
      };
      if (sanitizedLink) postBody.link = sanitizedLink;
      if (altText) postBody.alt_text = altText;
      if (opts?.boardSectionId?.trim()) postBody.board_section_id = opts.boardSectionId.trim();

      let response: Response;
      try {
        response = await fetchWithRetry(`${this.apiBase}/pins`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(postBody),
        });
      } catch (fetchErr) {
        if (fetchErr instanceof TokenExpiredError) {
          throw fetchErr;
        }
        const rawMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        logger.error('Pinterest publish failed', { errorMessage: rawMsg });
        if (rawMsg.includes('"code":29') || rawMsg.includes('"code": 29') || /trial access/i.test(rawMsg)) {
          throw new Error(
            'Your Pinterest app is on Trial Access and cannot create Pins in production. Please apply for "Standard Access" in your Pinterest Developer Dashboard (or set PINTEREST_USE_SANDBOX=true for testing).'
          );
        }
        throw fetchErr;
      }

      if (!response.ok) {
        const error = await response.text();
        logger.error('Pinterest publish failed', { errorMessage: error, status: response.status });

        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }

        throw new Error(`Pinterest publish failed (${response.status}): ${this.parseErrorMessage(error)}`);
      }

      const postData = await response.json();

      return {
        platformPostId: postData.id,
        platformUrl: `https://www.pinterest.com/pin/${postData.id}/`,
        publishedAt: new Date(),
      };
    });
  }

  async deletePost(accessToken: string, platformPostId: string): Promise<void> {
    return platformFetch('pinterest', async () => {
      const response = await fetchWithRetry(`${this.apiBase}/pins/${encodeURIComponent(platformPostId)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Pinterest delete chunk failed', { errorMessage: error, status: response.status });
        if (response.status === 401) {
          throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
        }
        throw new Error(`Pinterest delete failed: ${error}`);
      }
    });
  }

  async getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>> {
    return platformFetch('pinterest', async () => {
      const end = new Date();
      const start = new Date(end.getTime() - 89 * 24 * 60 * 60 * 1000);
      const startDate = start.toISOString().split('T')[0];
      const endDate = end.toISOString().split('T')[0];

      let response = await fetchWithRetry(
        `${this.apiBase}/pins/${encodeURIComponent(platformPostId)}/analytics?start_date=${startDate}&end_date=${endDate}&metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );

      // Compatibility fallback if older proxy/sandbox expects legacy parameter names
      if (!response.ok && response.status === 400) {
        response = await fetchWithRetry(
          `${this.apiBase}/pins/${encodeURIComponent(platformPostId)}/analytics?start_date=${startDate}&end_date=${endDate}&metric_types=IMPRESSIONS,SAVES,PIN_CLICKS`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          }
        );
      }

      if (!response.ok) {
        const error = await response.text();
        logger.error('Pinterest engagement fetch failed', { errorMessage: error, status: response.status });
        return {};
      }

      const data = await response.json();
      const metrics = data.all?.summary_metrics || data.summary_metrics || data.all || {};

      const saves = Number(metrics.SAVE ?? metrics.SAVES ?? 0);
      const impressions = Number(metrics.IMPRESSION ?? metrics.IMPRESSIONS ?? 0);
      const pinClicks = Number(metrics.PIN_CLICK ?? metrics.PIN_CLICKS ?? 0);
      const outboundClicks = Number(metrics.OUTBOUND_CLICK ?? 0);
      const clicks = pinClicks + outboundClicks;

      return {
        likes: 0, // Pinterest does not expose traditional likes on pin analytics; uses saves/clicks
        saves,
        impressions,
        views: impressions,
        clicks,
        outboundClicks,
      };
    });
  }

  async getAccountInsights(
    accessToken: string,
    _platformUserId: string,
    options: { since?: Date; until?: Date } = {}
  ): Promise<AccountInsightsResult | null> {
    return platformFetch('pinterest', async () => {
      const headers = { Authorization: `Bearer ${accessToken}` };
      const acctRes = await fetchWithRetry(`${this.apiBase}/user_account`, { headers }, { maxRetries: 1 });
      if (acctRes.status === 401) {
        throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
      }
      if (!acctRes.ok) return null;
      const acct = (await acctRes.json().catch(() => ({}))) as {
        follower_count?: number;
        following_count?: number;
        pin_count?: number;
        monthly_views?: number;
      };

      const end = options.until ?? new Date();
      const start = options.since ?? new Date(end.getTime() - 29 * 24 * 60 * 60 * 1000);
      const startDate = start.toISOString().split('T')[0];
      const endDate = end.toISOString().split('T')[0];

      let impressions = Number(acct.monthly_views ?? 0) || 0;
      let saves = 0;
      let clicks = 0;
      let engagement = 0;

      const analyticsRes = await fetchWithRetry(
        `${this.apiBase}/user_account/analytics?start_date=${startDate}&end_date=${endDate}&metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK,ENGAGEMENT`,
        { headers },
        { maxRetries: 0 }
      ).catch(() => null);

      if (analyticsRes && analyticsRes.ok) {
        const json = (await analyticsRes.json().catch(() => ({}))) as {
          all?: { summary_metrics?: Record<string, number> };
          summary_metrics?: Record<string, number>;
        };
        const metrics = json.all?.summary_metrics || json.summary_metrics || {};
        impressions = Math.max(impressions, Number(metrics.IMPRESSION ?? 0) || 0);
        saves = Math.max(0, Number(metrics.SAVE ?? 0) || 0);
        clicks = Math.max(0, (Number(metrics.PIN_CLICK ?? 0) || 0) + (Number(metrics.OUTBOUND_CLICK ?? 0) || 0));
        engagement = Math.max(0, Number(metrics.ENGAGEMENT ?? 0) || 0);
      }

      return {
        platform: 'pinterest',
        followersCount: Math.max(0, Number(acct.follower_count ?? 0) || 0),
        followsCount: acct.following_count !== undefined ? Math.max(0, Number(acct.following_count) || 0) : undefined,
        mediaCount: acct.pin_count !== undefined ? Math.max(0, Number(acct.pin_count) || 0) : undefined,
        followersGained: 0,
        followersLost: 0,
        netFollowers: 0,
        reach: impressions,
        views: impressions,
        profileViews: 0,
        accountsEngaged: engagement,
        websiteClicks: clicks,
        totalInteractions: saves + clicks + engagement,
        gainLossSource: 'snapshot_delta',
        limitationNote: 'Pinterest API v5 reports total followers; daily net follower change is calculated via Unool snapshots.',
        rawMetrics: { saves, clicks, engagement, monthlyViews: acct.monthly_views ?? 0 },
      };
    });
  }

  async getRecentMedia(
    accessToken: string,
    _platformUserId: string,
    limit = 20
  ): Promise<NativeMediaPost[]> {
    return platformFetch('pinterest', async () => {
      const safeLimit = Math.max(1, Math.min(25, limit));
      const res = await fetchWithRetry(
        `${this.apiBase}/pins?page_size=${safeLimit}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        { maxRetries: 1 }
      );
      if (res.status === 401) {
        throw new TokenExpiredError('Pinterest access token expired or invalid', 'pinterest');
      }
      if (!res.ok) return [];
      const json = (await res.json().catch(() => ({}))) as { items?: Array<Record<string, any>> };
      const items = Array.isArray(json.items) ? json.items : [];
      return items.map((raw) => ({
        platformPostId: String(raw.id),
        mediaType: raw.media?.media_type ? String(raw.media.media_type).toUpperCase() : 'PIN',
        caption: [raw.title, raw.description].filter(Boolean).join(' — '),
        permalink: `https://www.pinterest.com/pin/${raw.id}/`,
        thumbnailUrl: extractPinMediaUrl(raw) || null,
        publishedAt: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
        engagement: { likes: 0, saves: 0, views: 0, clicks: 0, hasRealData: false },
      }));
    });
  }
}

export const pinterestAdapter = new PinterestAdapter();
