import type { StoryDestination, StorySlide } from './schemas';
import { getAudioCapabilitiesForFormat, getStoryAudioFormatKey } from './audioPolicy';

export interface ConnectionCapabilityInput {
  id: string;
  platform: string;
  status: string;
  platformUserId?: string | null;
  username?: string | null;
  displayName?: string | null;
  expiresAt?: Date | string | null;
  scopes?: string[];
  metadata?: Record<string, unknown> | null;
  hasRefreshToken?: boolean;
}

export interface ValidationMessage {
  code: string;
  message: string;
  field?: string;
}

export interface DestinationValidationResult {
  destination: StoryDestination;
  eligible: boolean;
  canPublishManually: boolean;
  connectionId: string | null;
  accountLabel: string | null;
  issues: ValidationMessage[];
  warnings: ValidationMessage[];
}

/** Current Meta Story publishing limits (verified against Graph API v21.0 docs) */
export const STORY_MEDIA_LIMITS = {
  instagram_story: {
    maxImageBytes: 8 * 1024 * 1024, // 8 MB JPEG/PNG
    maxVideoBytes: 100 * 1024 * 1024, // 100 MB MP4/MOV
    minVideoDurationSec: 3,
    maxVideoDurationSec: 60,
    allowedImageMimes: ['image/jpeg', 'image/png'],
    allowedVideoMimes: ['video/mp4', 'video/quicktime'],
  },
  facebook_story: {
    maxImageBytes: 10 * 1024 * 1024, // 10 MB JPEG/PNG
    maxVideoBytes: 100 * 1024 * 1024, // 100 MB MP4/MOV
    minVideoDurationSec: 3,
    maxVideoDurationSec: 60,
    allowedImageMimes: ['image/jpeg', 'image/png'],
    allowedVideoMimes: ['video/mp4', 'video/quicktime'],
  },
} as const;

function isPrivateOrLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local')
    );
  } catch {
    return true;
  }
}

export function isMetaFetchablePublicUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    return false;
  }
  return !isPrivateOrLocalUrl(trimmed);
}

function hasAnyScope(scopes: string[] | undefined, candidates: string[]): boolean {
  if (!scopes || scopes.length === 0) return false;
  const normalized = new Set(scopes.map((s) => s.toLowerCase().trim()));
  return candidates.some((c) => normalized.has(c.toLowerCase()));
}

function isTokenHardExpired(connection: ConnectionCapabilityInput): boolean {
  if (!connection.expiresAt) return false;
  const expiry = connection.expiresAt instanceof Date ? connection.expiresAt : new Date(connection.expiresAt);
  if (Number.isNaN(expiry.getTime())) return false;
  return expiry.getTime() <= Date.now() && !connection.hasRefreshToken;
}

/**
 * Validates a single slide against a target Story destination's media, audio, and native-feature rules.
 */
export function validateStorySlideForDestination(
  slide: StorySlide,
  destination: StoryDestination
): { issues: ValidationMessage[]; warnings: ValidationMessage[] } {
  const issues: ValidationMessage[] = [];
  const warnings: ValidationMessage[] = [];
  const limits = STORY_MEDIA_LIMITS[destination];

  // Native interactive sticker intent check (Section 10)
  if (slide.nativeFeatureIntent && slide.nativeFeatureIntent.length > 0) {
    issues.push({
      code: 'NATIVE_STICKER_UNSUPPORTED',
      message:
        'Native interactive stickers (polls, quizzes, links, questions, location, mention, music sticker, AR filters) are not supported via the Meta publishing API. Remove them or use manual publishing in the native app.',
      field: 'nativeFeatureIntent',
    });
  }

  // Audio validation (Section 8.1)
  const audioFormatKey = getStoryAudioFormatKey(destination, slide.sourceMediaType);
  const audioPolicy = getAudioCapabilitiesForFormat(audioFormatKey);
  if (slide.audioConfig) {
    if (!slide.audioConfig.rightsConfirmed) {
      issues.push({
        code: 'AUDIO_RIGHTS_UNCONFIRMED',
        message: 'Confirm that you have the rights or license to use the uploaded audio before publishing.',
        field: 'audioConfig.rightsConfirmed',
      });
    }
    if (!audioPolicy.userUploadSupported) {
      issues.push({
        code: 'AUDIO_UNSUPPORTED',
        message: audioPolicy.userUploadNote,
        field: 'audioConfig',
      });
    }
    const hasRenderedVideo =
      Boolean(slide.renderedUrl) &&
      typeof slide.renderedMimeType === 'string' &&
      slide.renderedMimeType.startsWith('video/');

    if (!hasRenderedVideo && slide.sourceMediaType !== 'video') {
      issues.push({
        code: 'AUDIO_REQUIRES_VIDEO_RENDER',
        message:
          'Static images cannot carry a separate audio track. Render this slide as a video with embedded audio before publishing.',
        field: 'renderedUrl',
      });
    } else if (!hasRenderedVideo && slide.sourceMediaType === 'video') {
      warnings.push({
        code: 'AUDIO_NOT_MIXED_YET',
        message: 'Click Render Slide to mix your uploaded audio into the final video before publishing.',
        field: 'renderedUrl',
      });
    }
  }

  // Determine effective publish media (prefer rendered output over raw source)
  const effectiveUrl = slide.renderedUrl || slide.sourceMediaUrl;
  const effectiveMime = slide.renderedMimeType || slide.sourceMediaMimeType || null;
  const hasLayers = slide.layers.some((l) => l.visible);

  if (!effectiveUrl) {
    issues.push({
      code: 'MEDIA_REQUIRED',
      message: hasLayers
        ? 'Render this slide to generate an image or video before publishing.'
        : 'Add an image, video, or design layer to this slide before publishing.',
      field: 'media',
    });
    return { issues, warnings };
  }

  if (hasLayers && !slide.renderedUrl) {
    warnings.push({
      code: 'UNRENDERED_LAYERS',
      message: 'Your text and graphic overlays will not appear unless you render this slide before publishing.',
      field: 'renderedUrl',
    });
  }

  if (!isMetaFetchablePublicUrl(effectiveUrl)) {
    issues.push({
      code: 'MEDIA_URL_NOT_PUBLIC',
      message: 'Meta could not access the media file. Upload or render the slide to a public HTTPS URL first.',
      field: 'media',
    });
  }

  const isVideo =
    (effectiveMime ? effectiveMime.startsWith('video/') : false) ||
    /\.(mp4|mov|m4v|webm)(\?|$)/i.test(effectiveUrl);

  if (isVideo) {
    if (effectiveMime && !limits.allowedVideoMimes.includes(effectiveMime.split(';')[0].trim() as 'video/mp4')) {
      issues.push({
        code: 'MEDIA_FORMAT_INVALID',
        message:
          effectiveMime.includes('webm')
            ? 'This rendered video is WebM. Meta Story API requires MP4 or MOV. Export as MP4 or download to publish manually.'
            : `Unsupported video format (${effectiveMime}). Meta requires MP4 or MOV.`,
        field: 'media',
      });
    }
    if (slide.durationSeconds < limits.minVideoDurationSec || slide.durationSeconds > limits.maxVideoDurationSec) {
      issues.push({
        code: 'MEDIA_DURATION_INVALID',
        message: `The video is outside the supported duration limits (${limits.minVideoDurationSec}–${limits.maxVideoDurationSec}s).`,
        field: 'durationSeconds',
      });
    }
    if (slide.sourceMediaSizeBytes && !slide.renderedUrl && slide.sourceMediaSizeBytes > limits.maxVideoBytes) {
      issues.push({
        code: 'MEDIA_SIZE_INVALID',
        message: `The video exceeds the maximum size (${Math.round(limits.maxVideoBytes / (1024 * 1024))} MB).`,
        field: 'media',
      });
    }
  } else {
    if (effectiveMime && !limits.allowedImageMimes.includes(effectiveMime.split(';')[0].trim() as 'image/jpeg')) {
      issues.push({
        code: 'MEDIA_FORMAT_INVALID',
        message: `Unsupported image format (${effectiveMime}). Render or upload as JPEG or PNG for Story publishing.`,
        field: 'media',
      });
    }
    if (slide.sourceMediaSizeBytes && !slide.renderedUrl && slide.sourceMediaSizeBytes > limits.maxImageBytes) {
      issues.push({
        code: 'MEDIA_SIZE_INVALID',
        message: `The image exceeds the maximum size (${Math.round(limits.maxImageBytes / (1024 * 1024))} MB).`,
        field: 'media',
      });
    }
  }

  // Inform user that decorative overlays are flattened, not native interactive stickers
  if (slide.layers.some((l) => l.visible && (l.type === 'sticker' || l.type === 'gif' || l.type === 'emoji'))) {
    warnings.push({
      code: 'FLATTENED_OVERLAYS',
      message: 'Stickers, emojis, and GIFs are rendered as visual overlays — not native interactive platform stickers.',
    });
  }

  return { issues, warnings };
}

export function validateInstagramStoryDestination(
  connection: ConnectionCapabilityInput | null,
  slides: StorySlide[]
): DestinationValidationResult {
  const issues: ValidationMessage[] = [];
  const warnings: ValidationMessage[] = [];

  if (!connection || connection.platform !== 'instagram' || connection.status !== 'connected') {
    issues.push({
      code: 'NO_CONNECTION',
      message: 'No active Instagram connection. Connect a Professional account in Channels.',
    });
    return {
      destination: 'instagram_story',
      eligible: false,
      canPublishManually: true,
      connectionId: connection?.id ?? null,
      accountLabel: connection?.username ? `@${connection.username}` : null,
      issues,
      warnings,
    };
  }

  if (isTokenHardExpired(connection)) {
    issues.push({
      code: 'TOKEN_EXPIRED',
      message: 'Your Instagram access token has expired. Reconnect this account in Channels.',
    });
  }

  const accountType = String(connection.metadata?.account_type || '').toUpperCase();
  if (accountType === 'PERSONAL') {
    issues.push({
      code: 'ACCOUNT_INELIGIBLE',
      message: 'This Instagram account is not eligible for Story publishing. Switch to a Business or Creator account.',
    });
  }

  const scopes = connection.scopes || [];
  if (
    scopes.length > 0 &&
    !hasAnyScope(scopes, ['instagram_business_content_publish', 'instagram_content_publish'])
  ) {
    issues.push({
      code: 'PERMISSION_DENIED',
      message:
        'This feature requires a permission that has not been granted to the connected Instagram account (content publish).',
    });
  }

  if (slides.length === 0) {
    issues.push({ code: 'NO_SLIDES', message: 'Add at least one Story slide.' });
  } else {
    if (slides.length > 1) {
      warnings.push({
        code: 'MULTI_SLIDE_SEPARATE_JOBS',
        message: `Meta publishes each Story slide separately. Unool will send ${slides.length} sequential Instagram Story jobs.`,
      });
    }
    for (let i = 0; i < slides.length; i++) {
      const slideRes = validateStorySlideForDestination(slides[i], 'instagram_story');
      for (const issue of slideRes.issues) {
        issues.push({ ...issue, message: `Slide ${i + 1}: ${issue.message}` });
      }
      for (const warn of slideRes.warnings) {
        warnings.push({ ...warn, message: `Slide ${i + 1}: ${warn.message}` });
      }
    }
  }

  return {
    destination: 'instagram_story',
    eligible: issues.length === 0,
    canPublishManually: true,
    connectionId: connection.id,
    accountLabel: connection.username ? `@${connection.username}` : connection.displayName || 'Instagram',
    issues,
    warnings,
  };
}

export function validateFacebookStoryDestination(
  connection: ConnectionCapabilityInput | null,
  slides: StorySlide[]
): DestinationValidationResult {
  const issues: ValidationMessage[] = [];
  const warnings: ValidationMessage[] = [];

  if (!connection || connection.platform !== 'facebook' || connection.status !== 'connected') {
    issues.push({
      code: 'NO_CONNECTION',
      message: 'No active Facebook Page connection. Connect your Facebook account in Channels.',
    });
    return {
      destination: 'facebook_story',
      eligible: false,
      canPublishManually: true,
      connectionId: connection?.id ?? null,
      accountLabel: connection?.displayName || null,
      issues,
      warnings,
    };
  }

  if (isTokenHardExpired(connection)) {
    issues.push({
      code: 'TOKEN_EXPIRED',
      message: 'Your Facebook access token has expired. Reconnect this account in Channels.',
    });
  }

  const pageId = connection.metadata?.page_id;
  if (!pageId) {
    warnings.push({
      code: 'PAGE_LOOKUP_REQUIRED',
      message: 'Facebook Page ID will be resolved at publish time. Ensure this account manages a Facebook Page with CREATE_CONTENT permission.',
    });
  }

  const scopes = connection.scopes || [];
  if (scopes.length > 0 && !hasAnyScope(scopes, ['pages_manage_posts'])) {
    issues.push({
      code: 'PERMISSION_DENIED',
      message:
        'This feature requires a permission that has not been granted to the connected Facebook Page (pages_manage_posts).',
    });
  }

  if (slides.length === 0) {
    issues.push({ code: 'NO_SLIDES', message: 'Add at least one Story slide.' });
  } else {
    if (slides.length > 1) {
      warnings.push({
        code: 'MULTI_SLIDE_SEPARATE_JOBS',
        message: `Meta publishes each Facebook Page Story slide separately. Unool will send ${slides.length} sequential Story jobs.`,
      });
    }
    for (let i = 0; i < slides.length; i++) {
      const slideRes = validateStorySlideForDestination(slides[i], 'facebook_story');
      for (const issue of slideRes.issues) {
        issues.push({ ...issue, message: `Slide ${i + 1}: ${issue.message}` });
      }
      for (const warn of slideRes.warnings) {
        warnings.push({ ...warn, message: `Slide ${i + 1}: ${warn.message}` });
      }
    }
  }

  const pageName = typeof connection.metadata?.page_name === 'string' ? connection.metadata.page_name : null;

  return {
    destination: 'facebook_story',
    eligible: issues.length === 0,
    canPublishManually: true,
    connectionId: connection.id,
    accountLabel: pageName || connection.displayName || connection.username || 'Facebook Page',
    issues,
    warnings,
  };
}
