import {
  STORY_FILTER_PRESETS,
  STORY_FRAME_PRESETS,
  type StoryFilterPreset,
  type StoryFramePreset,
  type StoryMediaAdjustments,
  type StoryMediaTransform,
  type StorySlide,
} from './schemas';

export { STORY_FILTER_PRESETS, STORY_FRAME_PRESETS };
export type { StoryFilterPreset, StoryFramePreset, StoryMediaAdjustments };

export interface StoryFilterPresetMeta {
  id: StoryFilterPreset;
  label: string;
  cssFilter: string;
  tintColor?: string;
  tintOpacity?: number;
  defaultVignette?: number;
  swatchGradient: string;
}

export const STORY_FILTER_META: readonly StoryFilterPresetMeta[] = [
  {
    id: 'none',
    label: 'Original',
    cssFilter: '',
    swatchGradient: 'linear-gradient(135deg, #F5EFE6 0%, #C8B7A6 100%)',
  },
  {
    id: 'editorial_warm',
    label: 'Editorial',
    cssFilter: 'contrast(1.04) saturate(1.12) sepia(0.14)',
    tintColor: '#E89B5B',
    tintOpacity: 0.08,
    swatchGradient: 'linear-gradient(135deg, #F6CFA3 0%, #C8613D 100%)',
  },
  {
    id: 'vivid',
    label: 'Vivid',
    cssFilter: 'contrast(1.1) saturate(1.38) brightness(1.03)',
    swatchGradient: 'linear-gradient(135deg, #FF7A59 0%, #FFB703 55%, #2EC4B6 100%)',
  },
  {
    id: 'cinematic',
    label: 'Cinematic',
    cssFilter: 'contrast(1.16) saturate(0.88) brightness(0.96)',
    tintColor: '#1D4B63',
    tintOpacity: 0.1,
    defaultVignette: 24,
    swatchGradient: 'linear-gradient(135deg, #1D4B63 0%, #C97A40 100%)',
  },
  {
    id: 'moody',
    label: 'Moody',
    cssFilter: 'contrast(1.14) saturate(0.75) brightness(0.88)',
    defaultVignette: 35,
    swatchGradient: 'linear-gradient(135deg, #2D2A32 0%, #5B4E4A 100%)',
  },
  {
    id: 'vintage',
    label: 'Vintage',
    cssFilter: 'sepia(0.32) contrast(0.95) saturate(0.85) brightness(1.03)',
    tintColor: '#C89B62',
    tintOpacity: 0.1,
    defaultVignette: 20,
    swatchGradient: 'linear-gradient(135deg, #DEC39A 0%, #8C6D46 100%)',
  },
  {
    id: 'bw',
    label: 'Film B&W',
    cssFilter: 'grayscale(1) contrast(1.22) brightness(0.98)',
    defaultVignette: 18,
    swatchGradient: 'linear-gradient(135deg, #ECECEC 0%, #1F1F1F 100%)',
  },
  {
    id: 'crisp',
    label: 'Crisp',
    cssFilter: 'contrast(1.15) saturate(1.08) brightness(1.04)',
    swatchGradient: 'linear-gradient(135deg, #E8F1F5 0%, #4A7C9B 100%)',
  },
] as const;

export const STORY_FRAME_META: readonly { id: StoryFramePreset; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'thin_border', label: 'Editorial' },
  { id: 'polaroid', label: 'Polaroid' },
  { id: 'matte_rounded', label: 'Matte' },
  { id: 'cinematic_bars', label: 'Cinema' },
] as const;

export const DEFAULT_MEDIA_ADJUSTMENTS: StoryMediaAdjustments = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  exposure: 0,
  temperature: 0,
  sharpness: 0,
  vignette: 0,
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getFilterMeta(preset?: StoryFilterPreset): StoryFilterPresetMeta {
  return STORY_FILTER_META.find((m) => m.id === preset) ?? STORY_FILTER_META[0];
}

export function buildCssMediaFilter(transform?: Partial<StoryMediaTransform> | null): string {
  if (!transform) return 'none';
  const meta = getFilterMeta(transform.filterPreset);
  const adj = transform.adjustments;
  const parts: string[] = [];

  if (meta.cssFilter) {
    parts.push(meta.cssFilter);
  }

  if (adj) {
    const brightness = clamp(1 + (adj.brightness || 0) / 150 + (adj.exposure || 0) / 120, 0.2, 2.2);
    if (Math.abs(brightness - 1) > 0.005) {
      parts.push(`brightness(${brightness.toFixed(3)})`);
    }

    const contrast = clamp(1 + (adj.contrast || 0) / 120 + (adj.sharpness || 0) / 400, 0.3, 2.2);
    if (Math.abs(contrast - 1) > 0.005) {
      parts.push(`contrast(${contrast.toFixed(3)})`);
    }

    const saturation = clamp(1 + (adj.saturation || 0) / 100, 0, 2.5);
    if (Math.abs(saturation - 1) > 0.005) {
      parts.push(`saturate(${saturation.toFixed(3)})`);
    }

    const temp = adj.temperature || 0;
    if (temp > 0) {
      parts.push(`sepia(${clamp(temp / 320, 0, 0.35).toFixed(3)})`);
    } else if (temp < 0) {
      parts.push(`hue-rotate(${clamp(temp / 8, -14, 0).toFixed(2)}deg)`);
    }
  }

  return parts.length > 0 ? parts.join(' ') : 'none';
}

export function getMediaTintOverlay(
  transform?: Partial<StoryMediaTransform> | null
): { color: string; opacity: number } | null {
  if (!transform) return null;
  const meta = getFilterMeta(transform.filterPreset);
  const temp = transform.adjustments?.temperature || 0;

  if (Math.abs(temp) >= 5) {
    const isWarm = temp > 0;
    const tempOpacity = clamp(Math.abs(temp) / 480, 0, 0.22);
    if (meta.tintColor && meta.tintOpacity) {
      return {
        color: isWarm ? '#FF9A3D' : '#4BA3FF',
        opacity: clamp(tempOpacity + meta.tintOpacity * 0.45, 0, 0.28),
      };
    }
    return {
      color: isWarm ? '#FF9A3D' : '#4BA3FF',
      opacity: tempOpacity,
    };
  }

  if (meta.tintColor && meta.tintOpacity && meta.tintOpacity > 0) {
    return { color: meta.tintColor, opacity: meta.tintOpacity };
  }

  return null;
}

export function getEffectiveVignette(transform?: Partial<StoryMediaTransform> | null): number {
  if (!transform) return 0;
  const meta = getFilterMeta(transform.filterPreset);
  const base = meta.defaultVignette || 0;
  const user = transform.adjustments?.vignette || 0;
  return clamp(base + user, 0, 100);
}

export function hasActiveMediaLook(transform?: Partial<StoryMediaTransform> | null): boolean {
  if (!transform) return false;
  if (transform.filterPreset && transform.filterPreset !== 'none') return true;
  if (transform.framePreset && transform.framePreset !== 'none') return true;
  if (transform.rotation && Math.abs(transform.rotation) > 0.1) return true;
  if (transform.flipX || transform.flipY) return true;
  const adj = transform.adjustments;
  if (!adj) return false;
  return (
    Math.abs(adj.brightness || 0) > 0 ||
    Math.abs(adj.contrast || 0) > 0 ||
    Math.abs(adj.saturation || 0) > 0 ||
    Math.abs(adj.exposure || 0) > 0 ||
    Math.abs(adj.temperature || 0) > 0 ||
    (adj.sharpness || 0) > 0 ||
    (adj.vignette || 0) > 0
  );
}

export function getEffectiveVideoClipDuration(
  slide: Pick<StorySlide, 'sourceMediaType' | 'durationSeconds' | 'mediaTransform'>
): number {
  if (slide.sourceMediaType === 'video') {
    const start = slide.mediaTransform?.trimStartSec ?? 0;
    const end = slide.mediaTransform?.trimEndSec;
    if (typeof end === 'number' && Number.isFinite(end) && end > start) {
      return Math.max(1, Math.min(60, Math.round((end - start) * 10) / 10));
    }
  }
  return Math.min(Math.max(slide.durationSeconds || 5, 3), 60);
}

export function splitVideoSlide(
  slides: StorySlide[],
  slideId: string,
  splitAtSec: number,
  totalSourceDurationSec?: number
): { slides: StorySlide[]; secondSlideId: string } | null {
  const idx = slides.findIndex((s) => s.id === slideId);
  if (idx === -1) return null;
  const target = slides[idx];
  if (target.sourceMediaType !== 'video') return null;

  const start = target.mediaTransform?.trimStartSec ?? 0;
  const end =
    target.mediaTransform?.trimEndSec ??
    (typeof totalSourceDurationSec === 'number' && totalSourceDurationSec > start
      ? totalSourceDurationSec
      : start + Math.max(target.durationSeconds || 5, 1));

  if (!Number.isFinite(splitAtSec) || splitAtSec <= start + 0.4 || splitAtSec >= end - 0.4) {
    return null;
  }

  const roundedSplit = Math.round(splitAtSec * 10) / 10;
  const durA = Math.max(1, Math.round((roundedSplit - start) * 10) / 10);
  const durB = Math.max(1, Math.round((end - roundedSplit) * 10) / 10);
  const secondSlideId = `slide-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const slideA: StorySlide = {
    ...target,
    mediaTransform: {
      ...target.mediaTransform,
      trimStartSec: start,
      trimEndSec: roundedSplit,
    },
    durationSeconds: durA,
    renderedUrl: null,
    renderedMimeType: null,
    renderStatus: 'idle',
  };

  const slideB: StorySlide = {
    ...target,
    id: secondSlideId,
    mediaTransform: {
      ...target.mediaTransform,
      trimStartSec: roundedSplit,
      trimEndSec: Math.round(end * 10) / 10,
    },
    layers: target.layers.map((l, layerIdx) => ({
      ...l,
      id: `${l.type}-${Date.now()}-${layerIdx}-${Math.random().toString(36).slice(2, 5)}`,
    })),
    durationSeconds: durB,
    renderedUrl: null,
    renderedMimeType: null,
    renderStatus: 'idle',
  };

  const nextSlides = [
    ...slides.slice(0, idx),
    slideA,
    slideB,
    ...slides.slice(idx + 1),
  ].map((s, orderIndex) => ({ ...s, orderIndex }));

  return { slides: nextSlides, secondSlideId };
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function drawCanvasVignetteAndFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  transform?: Partial<StoryMediaTransform> | null
): void {
  if (!transform) return;

  // 1. Color tint overlay (preset + temperature)
  const tint = getMediaTintOverlay(transform);
  if (tint) {
    ctx.save();
    ctx.globalAlpha = tint.opacity;
    ctx.fillStyle = tint.color;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 2. Radial vignette
  const vignette = getEffectiveVignette(transform);
  if (vignette > 0) {
    const cx = width / 2;
    const cy = height / 2;
    const innerR = Math.min(width, height) * 0.34;
    const outerR = Math.hypot(cx, cy) * 1.02;
    const alpha = clamp((vignette / 100) * 0.72, 0, 0.78);
    ctx.save();
    const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(0,0,0,${alpha.toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 3. Decorative frame overlay
  const frame = transform.framePreset || 'none';
  if (frame === 'none') return;

  ctx.save();
  if (frame === 'thin_border') {
    const pad = Math.round(width * 0.04);
    ctx.strokeStyle = 'rgba(255, 253, 249, 0.88)';
    ctx.lineWidth = Math.max(2, Math.round(width * 0.0055));
    ctx.strokeRect(pad, pad, width - pad * 2, height - pad * 2);
  } else if (frame === 'polaroid') {
    const side = Math.round(width * 0.055);
    const top = Math.round(height * 0.055);
    const bottom = Math.round(height * 0.145);
    ctx.fillStyle = '#FFFDF9';
    ctx.fillRect(0, 0, width, top);
    ctx.fillRect(0, height - bottom, width, bottom);
    ctx.fillRect(0, 0, side, height);
    ctx.fillRect(width - side, 0, side, height);
    ctx.strokeStyle = 'rgba(35, 28, 22, 0.08)';
    ctx.lineWidth = Math.max(1, Math.round(width * 0.002));
    ctx.strokeRect(side, top, width - side * 2, height - top - bottom);
  } else if (frame === 'matte_rounded') {
    const padX = Math.round(width * 0.055);
    const padY = Math.round(height * 0.045);
    const r = Math.round(width * 0.06);
    ctx.fillStyle = '#F5EFE6';
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    traceRoundedRect(ctx, padX, padY, width - padX * 2, height - padY * 2, r);
    ctx.fill('evenodd');
  } else if (frame === 'cinematic_bars') {
    const barH = Math.round(height * 0.115);
    ctx.fillStyle = '#0B0908';
    ctx.fillRect(0, 0, width, barH);
    ctx.fillRect(0, height - barH, width, barH);
  }
  ctx.restore();
}
