import { API_VERSIONS, INSTAGRAM_API_HOSTS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import { logger } from '@/lib/logger';
import { fetchWithRetry } from '@/lib/utils/retry';
import { isMetaFetchablePublicUrl } from '../capabilities';
import { sanitizeMetaError, type SanitizedMetaError } from '../metaErrors';

export interface InstagramStoryPublishInput {
  accessToken: string;
  igUserId?: string | null;
  authMethod?: string;
  mediaUrl: string;
  mediaType: 'image' | 'video';
}

export interface InstagramStoryPublishResult {
  platformMediaId: string;
  containerId: string;
  permalink?: string;
  responseMetadata: Record<string, unknown>;
}

export class StoryAdapterError extends Error {
  readonly sanitized: SanitizedMetaError;

  constructor(sanitized: SanitizedMetaError) {
    super(sanitized.message);
    this.name = 'StoryAdapterError';
    this.sanitized = sanitized;
  }
}

/**
 * Dedicated Instagram Story publishing adapter.
 *
 * Uses Meta's Content Publishing API (`POST /{ig-user-id}/media` with `media_type=STORIES`,
 * poll `status_code`, then `POST /{ig-user-id}/media_publish`).
 * Supports both Instagram Login (`graph.instagram.com`) and Facebook Login (`graph.facebook.com`).
 * Never passes unsupported native interactive stickers or audio_configuration.
 */
export class InstagramStoryAdapter {
  async publishStory(input: InstagramStoryPublishInput): Promise<InstagramStoryPublishResult> {
    if (!isMetaFetchablePublicUrl(input.mediaUrl)) {
      throw new StoryAdapterError({
        code: 'MEDIA_FETCH_FAILED',
        category: 'media_fetch_failed',
        message: 'Meta could not access the media file. Check the asset URL and retry.',
        retryable: false,
      });
    }

    const host = resolveInstagramApiHost(input.accessToken, input.authMethod);
    const base = `${host}/${API_VERSIONS.instagram}`;
    const authHeaders = { Authorization: `Bearer ${input.accessToken}` };

    // Resolve authoritative IG User ID & username.
    // On Instagram Login (`graph.instagram.com`), `/me?fields=id,username` guarantees we
    // publish to the exact account bound to the token (matching `InstagramAdapter.ts`).
    let igUserId = host === INSTAGRAM_API_HOSTS.instagramLogin ? '' : input.igUserId?.trim() || '';
    let publishedUsername: string | undefined;

    if (host === INSTAGRAM_API_HOSTS.instagramLogin || !igUserId) {
      try {
        const meRes = await fetchWithRetry(`${base}/me?fields=id,username`, { headers: authHeaders });
        if (meRes.ok) {
          const meData = (await meRes.json()) as { id?: string; username?: string };
          if (meData.id) igUserId = meData.id;
          if (meData.username) publishedUsername = meData.username;
        } else if (!input.igUserId?.trim()) {
          const errText = await meRes.text().catch(() => '');
          throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'instagram_story' }));
        } else {
          igUserId = input.igUserId.trim();
        }
      } catch (err) {
        if (err instanceof StoryAdapterError) throw err;
        if (input.igUserId?.trim()) {
          igUserId = input.igUserId.trim();
        } else {
          throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'instagram_story' }));
        }
      }
    }

    if (!igUserId) {
      throw new StoryAdapterError({
        code: 'ACCOUNT_INELIGIBLE',
        category: 'account_ineligible',
        message: 'This Instagram account is not eligible for Story publishing.',
        retryable: false,
      });
    }

    // Step 1: Create STORIES media container
    const containerParams = new URLSearchParams({
      media_type: 'STORIES',
      access_token: input.accessToken,
    });
    if (input.mediaType === 'video') {
      containerParams.append('video_url', input.mediaUrl);
    } else {
      containerParams.append('image_url', input.mediaUrl);
    }

    let containerId = '';
    try {
      const containerRes = await fetchWithRetry(`${base}/${igUserId}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: containerParams.toString(),
      });
      if (!containerRes.ok) {
        const errText = await containerRes.text().catch(() => '');
        throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'instagram_story' }));
      }
      const data = (await containerRes.json()) as { id?: string };
      containerId = data.id || '';
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'instagram_story' }));
    }

    if (!containerId) {
      throw new StoryAdapterError({
        code: 'MEDIA_PROCESSING_FAILED',
        category: 'processing_failed',
        message: 'Meta did not return a Story container ID. Please retry.',
        retryable: true,
      });
    }

    // Step 2: Poll container processing status
    await this.waitForContainerReady(base, input.accessToken, containerId);

    // Step 3: Publish container
    const publishParams = new URLSearchParams({
      creation_id: containerId,
      access_token: input.accessToken,
    });

    let platformMediaId = '';
    try {
      const pubRes = await fetchWithRetry(`${base}/${igUserId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: publishParams.toString(),
      });
      if (!pubRes.ok) {
        const errText = await pubRes.text().catch(() => '');
        throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'instagram_story' }));
      }
      const pubData = (await pubRes.json()) as { id?: string };
      platformMediaId = pubData.id || '';
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'instagram_story' }));
    }

    if (!platformMediaId) {
      throw new StoryAdapterError({
        code: 'MEDIA_PROCESSING_FAILED',
        category: 'processing_failed',
        message: 'Meta did not confirm a published Story media ID. Please check Instagram and retry.',
        retryable: true,
      });
    }

    // Step 4: Post-publish verification (confirms the Story exists on Meta's Graph API)
    let permalink: string | undefined;
    let verifiedOnPlatform = false;
    let mediaProductType: string | undefined;
    let verifiedTimestamp: string | undefined;
    try {
      const verifyRes = await fetchWithRetry(
        `${base}/${platformMediaId}?fields=id,media_product_type,media_type,permalink,timestamp`,
        { headers: authHeaders },
        { maxRetries: 0 }
      );
      if (verifyRes.ok) {
        const verifyData = (await verifyRes.json().catch(() => ({}))) as {
          id?: string;
          media_product_type?: string;
          media_type?: string;
          permalink?: string;
          timestamp?: string;
        };
        if (verifyData.id || verifyData.permalink) {
          verifiedOnPlatform = true;
        }
        if (verifyData.permalink) permalink = verifyData.permalink;
        if (verifyData.media_product_type) mediaProductType = verifyData.media_product_type;
        if (verifyData.timestamp) verifiedTimestamp = verifyData.timestamp;
      }
    } catch {
      // Verification fetch is best-effort (Stories expire in 24h)
    }

    if (!permalink && publishedUsername) {
      permalink = `https://www.instagram.com/stories/${publishedUsername}/`;
    }

    logger.info('Instagram Story published successfully', {
      igUserId,
      publishedUsername,
      containerId,
      platformMediaId,
      verifiedOnPlatform,
      mediaType: input.mediaType,
    });

    return {
      platformMediaId,
      containerId,
      permalink,
      responseMetadata: {
        apiVersion: API_VERSIONS.instagram,
        host,
        igUserId,
        publishedUsername: publishedUsername || null,
        containerId,
        mediaType: input.mediaType,
        mediaUrl: input.mediaUrl,
        verifiedOnPlatform,
        mediaProductType: mediaProductType || null,
        publishedAt: verifiedTimestamp || new Date().toISOString(),
        permalink: permalink || null,
      },
    };
  }

  private async waitForContainerReady(
    base: string,
    accessToken: string,
    containerId: string,
    maxAttempts = 8
  ): Promise<void> {
    const backoffMs = [1500, 2500, 3500, 4500, 6000, 8000, 10000, 10000];
    const limit = Math.min(maxAttempts, backoffMs.length);
    for (let i = 0; i < limit; i++) {
      await new Promise((r) => setTimeout(r, backoffMs[i]));
      let statusRes: Response;
      try {
        statusRes = await fetchWithRetry(
          `${base}/${containerId}?fields=status_code`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
          { maxRetries: 0 }
        );
      } catch {
        continue;
      }

      if (!statusRes.ok) continue;
      const data = (await statusRes.json().catch(() => ({}))) as { status_code?: string };
      if (data.status_code === 'FINISHED') return;
      if (data.status_code === 'EXPIRED') {
        throw new StoryAdapterError({
          code: 'MEDIA_PROCESSING_FAILED',
          category: 'processing_failed',
          message: 'Instagram Story container expired before publishing. Please retry.',
          retryable: true,
        });
      }
      if (data.status_code === 'ERROR') {
        throw new StoryAdapterError({
          code: 'MEDIA_PROCESSING_FAILED',
          category: 'processing_failed',
          message: 'Instagram could not finish processing this Story media. Check format and retry.',
          retryable: false,
        });
      }
    }

    throw new StoryAdapterError({
      code: 'TRANSIENT_ERROR',
      category: 'network_transient',
      message: 'Instagram Story processing timed out. Please retry shortly.',
      retryable: true,
    });
  }
}

export const instagramStoryAdapter = new InstagramStoryAdapter();
