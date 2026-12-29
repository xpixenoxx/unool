import { logger } from '@/lib/logger';
import { validateExternalInstanceUrl } from '@/lib/auth/platform-connect';
import { validateUrlForFetch } from '@/lib/utils/url-validation';
import { inspectImageBuffer } from '@/lib/media/ImageOptimizer';
import {
  PlatformAdapter,
  PlatformAuthConfig,
  TokenResponse,
  UserProfile,
  PublishInput,
  PublishResult,
} from './adapter';

interface MastodonMediaLimits {
  imageSizeLimit: number;
  videoSizeLimit: number;
  imageMatrixLimit: number;
  videoMatrixLimit: number;
}

const DEFAULT_MASTODON_LIMITS: MastodonMediaLimits = {
  imageSizeLimit: 16 * 1024 * 1024,
  videoSizeLimit: 40 * 1024 * 1024,
  imageMatrixLimit: 16_777_216,
  videoMatrixLimit: 2_304_000,
};

const INSTANCE_LIMITS_TTL_MS = 10 * 60 * 1000;
const instanceLimitsCache = new Map<string, { expiresAt: number; limits: MastodonMediaLimits }>();

const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v)(\?|$)/i;

function isVideoBytes(bytes: Uint8Array): 'mp4' | 'mov' | 'webm' | null {
  if (bytes.length >= 12) {
    // ISO BMFF (MP4 / MOV): bytes 4..7 === "ftyp"
    if (
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70
    ) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
      if (brand.startsWith('qt')) return 'mov';
      return 'mp4';
    }
    // WebM / Matroska EBML header: 1A 45 DF A3
    if (
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      return 'webm';
    }
  }
  return null;
}

function detectMediaFileMeta(
  url: string,
  contentTypeHeader: string | null,
  bytes: Uint8Array,
  declaredType?: 'image' | 'video'
): { filename: string; mimeType: string; isVideo: boolean } {
  // 1. Binary signature inspection (most reliable)
  const videoSig = isVideoBytes(bytes);
  if (videoSig) {
    if (videoSig === 'mov') return { filename: 'video.mov', mimeType: 'video/quicktime', isVideo: true };
    if (videoSig === 'webm') return { filename: 'video.webm', mimeType: 'video/webm', isVideo: true };
    return { filename: 'video.mp4', mimeType: 'video/mp4', isVideo: true };
  }

  const imageSig = inspectImageBuffer(bytes);
  if (imageSig && imageSig.format !== 'unknown') {
    if (imageSig.format === 'png') return { filename: 'image.png', mimeType: 'image/png', isVideo: false };
    if (imageSig.format === 'webp') return { filename: 'image.webp', mimeType: 'image/webp', isVideo: false };
    if (imageSig.format === 'gif') return { filename: 'image.gif', mimeType: 'image/gif', isVideo: false };
    return { filename: 'image.jpg', mimeType: 'image/jpeg', isVideo: false };
  }

  // 2. Content-Type header fallback
  const normalizedHeader = (contentTypeHeader || '').split(';')[0].trim().toLowerCase();
  if (normalizedHeader === 'video/quicktime') return { filename: 'video.mov', mimeType: 'video/quicktime', isVideo: true };
  if (normalizedHeader === 'video/webm') return { filename: 'video.webm', mimeType: 'video/webm', isVideo: true };
  if (normalizedHeader.startsWith('video/')) return { filename: 'video.mp4', mimeType: normalizedHeader || 'video/mp4', isVideo: true };
  if (normalizedHeader === 'image/png') return { filename: 'image.png', mimeType: 'image/png', isVideo: false };
  if (normalizedHeader === 'image/webp') return { filename: 'image.webp', mimeType: 'image/webp', isVideo: false };
  if (normalizedHeader === 'image/gif') return { filename: 'image.gif', mimeType: 'image/gif', isVideo: false };
  if (normalizedHeader === 'image/jpeg' || normalizedHeader === 'image/jpg') {
    return { filename: 'image.jpg', mimeType: 'image/jpeg', isVideo: false };
  }

  // 3. URL extension fallback
  const cleanUrl = url.split('?')[0].split('#')[0].toLowerCase();
  if (cleanUrl.endsWith('.mov')) return { filename: 'video.mov', mimeType: 'video/quicktime', isVideo: true };
  if (cleanUrl.endsWith('.webm')) return { filename: 'video.webm', mimeType: 'video/webm', isVideo: true };
  if (cleanUrl.endsWith('.mp4') || cleanUrl.endsWith('.m4v') || declaredType === 'video') {
    return { filename: 'video.mp4', mimeType: 'video/mp4', isVideo: true };
  }
  if (cleanUrl.endsWith('.png')) return { filename: 'image.png', mimeType: 'image/png', isVideo: false };
  if (cleanUrl.endsWith('.webp')) return { filename: 'image.webp', mimeType: 'image/webp', isVideo: false };
  if (cleanUrl.endsWith('.gif')) return { filename: 'image.gif', mimeType: 'image/gif', isVideo: false };
  return { filename: 'image.jpg', mimeType: 'image/jpeg', isVideo: false };
}

function parseMastodonError(status: number, bodyText: string): string {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: string; error_description?: string };
    detail = (parsed.error || parsed.error_description || '').trim();
  } catch {
    detail = bodyText.trim().slice(0, 240);
  }
  if (!detail) {
    detail = `HTTP ${status}`;
  }
  if (status === 413) {
    return `${detail} (file exceeds the Mastodon instance's upload size limit).`;
  }
  if (status === 403) {
    return `${detail} (check that your Mastodon access token has write:media and write:statuses scopes).`;
  }
  if (status === 422) {
    return `${detail} (unsupported media format, codec, dimensions, or aspect ratio for this Mastodon instance).`;
  }
  return detail;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * MastodonAdapter
 *
 * The user provides their instance URL (e.g., mastodon.social) and a generated Access Token.
 * The "accessToken" stored in the DB is a JSON string:
 * { instanceUrl: string, accessToken: string }
 */
export class MastodonAdapter implements PlatformAdapter {
  readonly platform = 'mastodon' as const; // We will add 'mastodon' to the union type

  // No OAuth — these are unused but required by the interface
  readonly authConfig: PlatformAuthConfig = {
    clientId: '',
    clientSecret: '',
    redirectUri: '',
    scopes: [],
  };

  getAuthUrl(_state: string): string {
    return '';
  }

  async exchangeCodeForToken(_code: string): Promise<TokenResponse> {
    throw new Error('Mastodon does not use OAuth code exchange in this integration');
  }

  async refreshAccessToken(_refreshToken: string): Promise<TokenResponse> {
    return {
      accessToken: _refreshToken,
      expiresIn: 0,
    };
  }

  private async assertSafeHost(rawInstanceUrl: string): Promise<string> {
    const check = await validateExternalInstanceUrl(rawInstanceUrl);
    if (!check.ok) {
      throw new Error(`Invalid or disallowed Mastodon instance URL: ${check.error}`);
    }
    return check.origin.replace(/^https?:\/\//i, '');
  }

  async getUserProfile(tokenData: string): Promise<UserProfile> {
    const { instanceUrl: rawInstanceUrl, accessToken } = this.parseToken(tokenData);
    const instanceUrl = await this.assertSafeHost(rawInstanceUrl);

    const res = await fetch(`https://${instanceUrl}/api/v1/accounts/verify_credentials`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      redirect: 'manual',
    });

    if (!res.ok) {
      throw new Error(`Mastodon login failed: ${res.statusText}`);
    }

    const data = await res.json();

    return {
      platformUserId: data.id,
      username: data.username,
      displayName: data.display_name,
      avatarUrl: data.avatar,
      profileUrl: data.url,
    };
  }

  private async fetchInstanceMediaLimits(instanceUrl: string): Promise<MastodonMediaLimits> {
    const cached = instanceLimitsCache.get(instanceUrl);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.limits;
    }

    try {
      const res = await fetch(`https://${instanceUrl}/api/v2/instance`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          configuration?: {
            media_attachments?: {
              image_size_limit?: number;
              video_size_limit?: number;
              image_matrix_limit?: number;
              video_matrix_limit?: number;
            };
          };
        };
        const ma = data?.configuration?.media_attachments;
        const limits: MastodonMediaLimits = {
          imageSizeLimit:
            typeof ma?.image_size_limit === 'number' && ma.image_size_limit > 0
              ? ma.image_size_limit
              : DEFAULT_MASTODON_LIMITS.imageSizeLimit,
          videoSizeLimit:
            typeof ma?.video_size_limit === 'number' && ma.video_size_limit > 0
              ? ma.video_size_limit
              : DEFAULT_MASTODON_LIMITS.videoSizeLimit,
          imageMatrixLimit:
            typeof ma?.image_matrix_limit === 'number' && ma.image_matrix_limit > 0
              ? ma.image_matrix_limit
              : DEFAULT_MASTODON_LIMITS.imageMatrixLimit,
          videoMatrixLimit:
            typeof ma?.video_matrix_limit === 'number' && ma.video_matrix_limit > 0
              ? ma.video_matrix_limit
              : DEFAULT_MASTODON_LIMITS.videoMatrixLimit,
        };
        instanceLimitsCache.set(instanceUrl, {
          expiresAt: Date.now() + INSTANCE_LIMITS_TTL_MS,
          limits,
        });
        return limits;
      }
    } catch {
      // Non-fatal fallback for instances that don't expose /api/v2/instance
    }

    return DEFAULT_MASTODON_LIMITS;
  }

  private async waitForMediaProcessing(
    instanceUrl: string,
    accessToken: string,
    mediaId: string,
    maxWaitMs = 90_000
  ): Promise<void> {
    const startMs = Date.now();
    const delays = [2_000, 3_000, 4_000, 5_000];
    let attempt = 0;

    while (Date.now() - startMs < maxWaitMs) {
      const waitMs = Math.min(delays[Math.min(attempt, delays.length - 1)], maxWaitMs - (Date.now() - startMs));
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      attempt += 1;

      const pollRes = await fetch(
        `https://${instanceUrl}/api/v1/media/${encodeURIComponent(mediaId)}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        }
      );

      if (pollRes.status === 200) {
        const pollData = (await pollRes.json()) as { url?: string | null };
        if (pollData?.url) {
          return;
        }
        // Still processing on server (url is null)
        continue;
      }

      if (pollRes.status === 206 || pollRes.status === 202) {
        continue;
      }

      const errBody = await pollRes.text().catch(() => '');
      throw new Error(
        `Mastodon media processing failed (${pollRes.status}): ${parseMastodonError(pollRes.status, errBody)}`
      );
    }

    throw new Error(
      `Mastodon (${instanceUrl}) timed out processing the uploaded media after ${Math.round(maxWaitMs / 1000)}s.`
    );
  }

  async publish(tokenData: string, input: PublishInput): Promise<PublishResult> {
    const { instanceUrl: rawInstanceUrl, accessToken } = this.parseToken(tokenData);
    const instanceUrl = await this.assertSafeHost(rawInstanceUrl);

    const mediaIds: string[] = [];

    const normalizedItems: Array<{ url: string; type?: 'image' | 'video'; alt?: string }> =
      Array.isArray(input.mediaItems) && input.mediaItems.length > 0
        ? input.mediaItems
            .filter((m) => Boolean(m?.url))
            .map((m) => ({ url: m.url, type: m.type, alt: m.alt }))
        : (input.mediaUrls || []).filter(Boolean).map((url) => ({ url }));

    if (normalizedItems.length > 0) {
      // Mastodon forbids mixing video with images or attaching more than 1 video per status.
      const firstVideo = normalizedItems.find(
        (m) => m.type === 'video' || VIDEO_EXT_RE.test(m.url)
      );
      const selectedItems = firstVideo ? [firstVideo] : normalizedItems.slice(0, 4);
      const limits = await this.fetchInstanceMediaLimits(instanceUrl);

      for (const item of selectedItems) {
        const mediaCheck = await validateUrlForFetch(item.url);
        if (!mediaCheck.allowed) {
          throw new Error(
            `Mastodon media upload blocked: disallowed URL (${mediaCheck.reason || 'failed SSRF check'}).`
          );
        }

        const res = await fetch(item.url, {
          redirect: 'follow',
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) {
          throw new Error(
            `Mastodon media upload failed: could not download media (${res.status} ${res.statusText}).`
          );
        }

        const bytes = new Uint8Array(await res.arrayBuffer());
        const fileMeta = detectMediaFileMeta(
          item.url,
          res.headers.get('content-type'),
          bytes,
          item.type
        );

        const maxBytes = fileMeta.isVideo ? limits.videoSizeLimit : limits.imageSizeLimit;
        if (bytes.length > maxBytes) {
          const kind = fileMeta.isVideo ? 'video' : 'image';
          throw new Error(
            `Mastodon (${instanceUrl}) rejected the ${kind}: ${formatMb(bytes.length)} exceeds the instance's ${formatMb(maxBytes)} ${kind} limit.`
          );
        }

        if (!fileMeta.isVideo) {
          const header = inspectImageBuffer(bytes);
          if (header && header.width * header.height > limits.imageMatrixLimit) {
            logger.warn('Mastodon: image pixel count exceeds instance image_matrix_limit', {
              instanceUrl,
              width: header.width,
              height: header.height,
              imageMatrixLimit: limits.imageMatrixLimit,
            });
          }
        }

        const formData = new FormData();
        formData.append(
          'file',
          new Blob([bytes], { type: fileMeta.mimeType }),
          fileMeta.filename
        );
        if (item.alt && item.alt.trim()) {
          formData.append('description', item.alt.trim().slice(0, 1500));
        }

        const uploadRes = await fetch(`https://${instanceUrl}/api/v2/media`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          body: formData,
          redirect: 'manual',
          signal: AbortSignal.timeout(60_000),
        });

        if (!uploadRes.ok) {
          const errBody = await uploadRes.text().catch(() => '');
          const parsedErr = parseMastodonError(uploadRes.status, errBody);
          logger.error('Mastodon: media upload rejected', {
            instanceUrl,
            status: uploadRes.status,
            filename: fileMeta.filename,
            mimeType: fileMeta.mimeType,
            sizeBytes: bytes.length,
            error: parsedErr,
          });
          throw new Error(`Mastodon media upload failed (${uploadRes.status}): ${parsedErr}`);
        }

        const uploadData = (await uploadRes.json()) as { id?: string; url?: string | null };
        if (!uploadData?.id) {
          throw new Error('Mastodon media upload succeeded without returning a media ID.');
        }

        // Videos & large images are processed asynchronously on Mastodon (HTTP 202 / url: null).
        if (uploadRes.status === 202 || !uploadData.url) {
          await this.waitForMediaProcessing(instanceUrl, accessToken, uploadData.id);
        }

        mediaIds.push(uploadData.id);
      }
    }

    // Prepare status creation payload
    // Truncate if character count exceeds 500 (Mastodon limit)
    let text = input.content;
    if (text.length > 500) {
      text = text.substring(0, 499) + '…';
    }

    const postBody: Record<string, unknown> = { status: text };
    if (mediaIds.length > 0) {
      postBody.media_ids = mediaIds;
    }

    const createStatus = () =>
      fetch(`https://${instanceUrl}/api/v1/statuses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(postBody),
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });

    let postRes = await createStatus();
    if (!postRes.ok && postRes.status === 422) {
      const firstErrBody = await postRes.text().catch(() => '');
      if (/not finished processing|still processing/i.test(firstErrBody)) {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        postRes = await createStatus();
      } else {
        throw new Error(
          `Mastodon publish failed (422): ${parseMastodonError(422, firstErrBody)}`
        );
      }
    }

    if (!postRes.ok) {
      const errBody = await postRes.text().catch(() => '');
      throw new Error(
        `Mastodon publish failed (${postRes.status}): ${parseMastodonError(postRes.status, errBody)}`
      );
    }

    const postData = await postRes.json();

    return {
      platformPostId: postData.id,
      platformUrl: postData.url,
      publishedAt: new Date(postData.created_at),
    };
  }

  async deletePost(tokenData: string, platformPostId: string): Promise<void> {
    const { instanceUrl: rawInstanceUrl, accessToken } = this.parseToken(tokenData);
    const instanceUrl = await this.assertSafeHost(rawInstanceUrl);

    await fetch(`https://${instanceUrl}/api/v1/statuses/${platformPostId}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      redirect: 'manual',
    });
  }

  async getEngagement(tokenData: string, platformPostId: string): Promise<Record<string, unknown>> {
    const { instanceUrl: rawInstanceUrl, accessToken } = this.parseToken(tokenData);
    const instanceUrl = await this.assertSafeHost(rawInstanceUrl);

    const res = await fetch(`https://${instanceUrl}/api/v1/statuses/${platformPostId}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      redirect: 'manual',
    });

    if (!res.ok) {
      logger.warn('Mastodon: Failed to fetch engagement', { status: res.status, platformPostId });
      return {};
    }

    const data = await res.json();
    return {
      likes: data.favourites_count || 0,
      comments: data.replies_count || 0,
      shares: data.reblogs_count || 0,
    };
  }

  private parseToken(tokenData: string): { instanceUrl: string; accessToken: string } {
    try {
      return JSON.parse(tokenData);
    } catch {
      throw new Error('Invalid Mastodon token format — expected JSON with instanceUrl and accessToken');
    }
  }
}

export const mastodonAdapter = new MastodonAdapter();
