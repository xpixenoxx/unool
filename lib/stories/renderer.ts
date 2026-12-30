import type { StorySlide } from './schemas';

/**
 * Vendor-neutral Story Rendering Service interface.
 *
 * Allows swapping the built-in browser Canvas+WebAudio renderer for an external
 * FFmpeg / Remotion render worker (configured via STORY_RENDER_SERVICE_URL) without
 * coupling the editor or publishing pipeline to a single rendering vendor.
 */

export type RenderOutputFormat = 'image' | 'video';

export interface RenderRequirements {
  outputFormat: RenderOutputFormat;
  width: number;
  height: number;
  durationSeconds: number;
  fps: number;
  hasAnimations: boolean;
  hasAudioMix: boolean;
  requiresImageToVideoConversion: boolean;
}

export interface RenderedSlideOutput {
  blob?: Blob;
  url?: string;
  mimeType: string;
  width: number;
  height: number;
  durationSeconds: number;
  outputFormat: RenderOutputFormat;
  metaCompatible: boolean;
  warning?: string;
}

export interface IStoryRenderer {
  readonly name: string;
  renderSlide(
    slide: StorySlide,
    options?: {
      signal?: AbortSignal;
      onProgress?: (percent: number, stage: string) => void;
    }
  ): Promise<RenderedSlideOutput>;
}

/**
 * Determines whether a slide MUST be rendered to a video file (instead of a static image).
 * Enforces Spec Section 8.1: static images cannot carry a separate audio track through
 * ordinary image publishing, so image + audio must be converted to a video output.
 */
export function needsVideoRender(slide: StorySlide): boolean {
  if (slide.sourceMediaType === 'video') return true;
  if (slide.audioConfig !== null && slide.audioConfig !== undefined) return true;
  const hasLayerAnimation = slide.layers.some(
    (l) => l.visible && l.animation && l.animation.type !== 'none'
  );
  if (hasLayerAnimation) return true;
  const hasAnimatedSticker = slide.layers.some(
    (l) => l.visible && l.type === 'sticker' && l.animatedPreset !== 'none'
  );
  return hasAnimatedSticker;
}

export function getRenderRequirements(slide: StorySlide): RenderRequirements {
  const isVideo = needsVideoRender(slide);
  const hasAudioMix = Boolean(slide.audioConfig);
  const hasAnimations = slide.layers.some(
    (l) =>
      l.visible &&
      ((l.animation && l.animation.type !== 'none') ||
        (l.type === 'sticker' && l.animatedPreset !== 'none'))
  );
  const trimStart = slide.mediaTransform?.trimStartSec ?? 0;
  const trimEnd = slide.mediaTransform?.trimEndSec;
  const hasTrim =
    slide.sourceMediaType === 'video' &&
    typeof trimEnd === 'number' &&
    Number.isFinite(trimEnd) &&
    trimEnd > trimStart;
  const durationSeconds = hasTrim
    ? Math.min(Math.max(Math.round((trimEnd - trimStart) * 10) / 10, 1), 60)
    : Math.min(Math.max(slide.durationSeconds || 5, 3), 60);

  return {
    outputFormat: isVideo ? 'video' : 'image',
    width: slide.canvasWidth || 1080,
    height: slide.canvasHeight || 1920,
    durationSeconds,
    fps: isVideo ? 30 : 1,
    hasAnimations,
    hasAudioMix,
    requiresImageToVideoConversion: slide.sourceMediaType !== 'video' && hasAudioMix,
  };
}

/**
 * Returns a safe fallback mimeType negotiation order for MediaRecorder.
 * Reports honestly whether the browser produced Meta-compatible MP4 or WebM fallback.
 */
export function selectBestVideoRecorderMimeType(
  isTypeSupported: (mime: string) => boolean
): { mimeType: string; metaCompatible: boolean } {
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', metaCompatible: true },
    { mimeType: 'video/mp4', metaCompatible: true },
    { mimeType: 'video/webm;codecs=vp9,opus', metaCompatible: false },
    { mimeType: 'video/webm;codecs=vp8,opus', metaCompatible: false },
    { mimeType: 'video/webm', metaCompatible: false },
  ];
  for (const c of candidates) {
    try {
      if (isTypeSupported(c.mimeType)) return c;
    } catch {
      // ignore browser check exceptions
    }
  }
  return { mimeType: 'video/webm', metaCompatible: false };
}
