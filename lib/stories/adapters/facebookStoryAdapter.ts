import { API_VERSIONS } from '@/lib/platforms/apiVersions';
import { logger } from '@/lib/logger';
import { fetchWithRetry } from '@/lib/utils/retry';
import { facebookAdapter } from '@/lib/platforms/FacebookAdapter';
import { isMetaFetchablePublicUrl } from '../capabilities';
import { sanitizeMetaError } from '../metaErrors';
import { StoryAdapterError } from './instagramStoryAdapter';

export interface FacebookStoryPublishInput {
  accessToken: string;
  pageId?: string | null;
  mediaUrl: string;
  mediaType: 'image' | 'video';
}

export interface FacebookStoryPublishResult {
  platformMediaId: string;
  pageId: string;
  responseMetadata: Record<string, unknown>;
}

const FACEBOOK_API_BASE = `https://graph.facebook.com/${API_VERSIONS.facebook}`;

/**
 * Dedicated Facebook Page Story publishing adapter.
 *
 * Photo Story:
 *   1. POST /{page-id}/photos (url, published=false) -> photo_id
 *   2. POST /{page-id}/photo_stories (photo_id)
 *
 * Video Story (3-phase hosted file upload):
 *   1. POST /{page-id}/video_stories (upload_phase=start) -> video_id, upload_url
 *   2. POST {upload_url} (Authorization: OAuth {pageToken}, file_url: {videoUrl})
 *   3. POST /{page-id}/video_stories (upload_phase=finish, video_id)
 */
export class FacebookStoryAdapter {
  async publishStory(input: FacebookStoryPublishInput): Promise<FacebookStoryPublishResult> {
    if (!isMetaFetchablePublicUrl(input.mediaUrl)) {
      throw new StoryAdapterError({
        code: 'MEDIA_FETCH_FAILED',
        category: 'media_fetch_failed',
        message: 'Meta could not access the media file. Check the asset URL and retry.',
        retryable: false,
      });
    }

    // Resolve Page & Page Access Token + verify CREATE_CONTENT / MANAGE task when returned
    let resolvedPageId = input.pageId?.trim() || '';
    let pageAccessToken = '';

    try {
      const pages = await facebookAdapter.getUserPages(input.accessToken);
      if (!pages || pages.length === 0) {
        throw new StoryAdapterError({
          code: 'ACCOUNT_INELIGIBLE',
          category: 'account_ineligible',
          message: 'No Facebook Pages found for this account. Create or link a Page to publish Stories.',
          retryable: false,
        });
      }

      const targetPage = resolvedPageId
        ? pages.find((p) => p.id === resolvedPageId) || pages[0]
        : pages[0];

      if (
        Array.isArray(targetPage.tasks) &&
        targetPage.tasks.length > 0 &&
        !targetPage.tasks.includes('CREATE_CONTENT') &&
        !targetPage.tasks.includes('MANAGE')
      ) {
        throw new StoryAdapterError({
          code: 'PERMISSION_DENIED',
          category: 'permission_denied',
          message: 'Your Facebook account lacks CREATE_CONTENT permission on this Page.',
          retryable: false,
        });
      }

      resolvedPageId = targetPage.id;
      pageAccessToken = targetPage.accessToken;
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'facebook_story' }));
    }

    if (!pageAccessToken || !resolvedPageId) {
      throw new StoryAdapterError({
        code: 'ACCOUNT_INELIGIBLE',
        category: 'account_ineligible',
        message: 'Could not obtain a valid Facebook Page token for Story publishing.',
        retryable: false,
      });
    }

    if (input.mediaType === 'image') {
      return this.publishPhotoStory(pageAccessToken, resolvedPageId, input.mediaUrl);
    }
    return this.publishVideoStory(pageAccessToken, resolvedPageId, input.mediaUrl);
  }

  private async publishPhotoStory(
    pageAccessToken: string,
    pageId: string,
    imageUrl: string
  ): Promise<FacebookStoryPublishResult> {
    // Step 1: Upload unpublished photo
    let photoId = '';
    try {
      const uploadParams = new URLSearchParams({
        url: imageUrl,
        published: 'false',
        access_token: pageAccessToken,
      });
      const uploadRes = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: uploadParams.toString(),
      });
      if (!uploadRes.ok) {
        const errText = await uploadRes.text().catch(() => '');
        throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'facebook_story' }));
      }
      const uploadData = (await uploadRes.json()) as { id?: string };
      photoId = uploadData.id || '';
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'facebook_story' }));
    }

    if (!photoId) {
      throw new StoryAdapterError({
        code: 'MEDIA_PROCESSING_FAILED',
        category: 'processing_failed',
        message: 'Facebook did not return a photo ID for the Story upload.',
        retryable: false,
      });
    }

    // Step 2: Publish as Page Photo Story
    try {
      const storyParams = new URLSearchParams({
        photo_id: photoId,
        access_token: pageAccessToken,
      });
      const storyRes = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/photo_stories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: storyParams.toString(),
      });
      if (!storyRes.ok) {
        const errText = await storyRes.text().catch(() => '');
        throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'facebook_story' }));
      }
      const storyData = (await storyRes.json()) as { post_id?: string; id?: string; success?: boolean };
      const platformMediaId = storyData.post_id || storyData.id || photoId;

      logger.info('Facebook Page Photo Story published', { pageId, platformMediaId });

      return {
        platformMediaId,
        pageId,
        responseMetadata: {
          apiVersion: API_VERSIONS.facebook,
          photoId,
          mediaType: 'image',
        },
      };
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'facebook_story' }));
    }
  }

  private async publishVideoStory(
    pageAccessToken: string,
    pageId: string,
    videoUrl: string
  ): Promise<FacebookStoryPublishResult> {
    // Phase 1: Start video story upload session
    let videoId = '';
    let uploadUrl = '';
    try {
      const startParams = new URLSearchParams({
        upload_phase: 'start',
        access_token: pageAccessToken,
      });
      const startRes = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/video_stories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: startParams.toString(),
      });
      if (!startRes.ok) {
        const errText = await startRes.text().catch(() => '');
        throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'facebook_story' }));
      }
      const startData = (await startRes.json()) as { video_id?: string; upload_url?: string };
      videoId = startData.video_id || '';
      uploadUrl = startData.upload_url || '';
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'facebook_story' }));
    }

    if (!videoId || !uploadUrl) {
      throw new StoryAdapterError({
        code: 'MEDIA_PROCESSING_FAILED',
        category: 'processing_failed',
        message: 'Facebook did not return a valid video Story upload session.',
        retryable: true,
      });
    }

    // Phase 2: Instruct Meta's upload endpoint to pull the hosted MP4 via file_url
    try {
      const transferRes = await fetchWithRetry(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `OAuth ${pageAccessToken}`,
          file_url: videoUrl,
        },
      });
      if (!transferRes.ok) {
        const errText = await transferRes.text().catch(() => '');
        throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'facebook_story' }));
      }
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'facebook_story' }));
    }

    // Phase 3: Finish and publish the video Story
    try {
      const finishParams = new URLSearchParams({
        upload_phase: 'finish',
        video_id: videoId,
        access_token: pageAccessToken,
      });
      const finishRes = await fetchWithRetry(`${FACEBOOK_API_BASE}/${pageId}/video_stories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: finishParams.toString(),
      });
      if (!finishRes.ok) {
        const errText = await finishRes.text().catch(() => '');
        throw new StoryAdapterError(sanitizeMetaError(errText, { destination: 'facebook_story' }));
      }
      const finishData = (await finishRes.json()) as { post_id?: string; id?: string; success?: boolean };
      const platformMediaId = finishData.post_id || finishData.id || videoId;

      logger.info('Facebook Page Video Story published', { pageId, videoId, platformMediaId });

      return {
        platformMediaId,
        pageId,
        responseMetadata: {
          apiVersion: API_VERSIONS.facebook,
          videoId,
          mediaType: 'video',
        },
      };
    } catch (err) {
      if (err instanceof StoryAdapterError) throw err;
      throw new StoryAdapterError(sanitizeMetaError(err, { destination: 'facebook_story' }));
    }
  }
}

export const facebookStoryAdapter = new FacebookStoryAdapter();
