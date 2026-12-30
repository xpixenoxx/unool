import { describe, it, expect } from 'vitest';
import {
  StoryMediaTransformSchema,
  createEmptyStorySlide,
  validateLayerDocument,
} from '../schemas';
import {
  DEFAULT_MEDIA_ADJUSTMENTS,
  buildCssMediaFilter,
  getEffectiveVignette,
  getMediaTintOverlay,
  hasActiveMediaLook,
  splitVideoSlide,
} from '../mediaFilters';
import { computeSlideTransitionState, getRenderRequirements, needsVideoRender } from '../renderer';

describe('Story Media Transform backward compatibility & new layers', () => {
  it('parses legacy StoryMediaTransform without new fields using safe defaults', () => {
    const parsed = StoryMediaTransformSchema.parse({
      fit: 'cover',
      scale: 1.2,
      offsetX: 10,
      offsetY: -20,
    });

    expect(parsed.rotation).toBe(0);
    expect(parsed.flipX).toBe(false);
    expect(parsed.flipY).toBe(false);
    expect(parsed.filterPreset).toBe('none');
    expect(parsed.framePreset).toBe('none');
    expect(parsed.adjustments).toBeUndefined();
    expect(parsed.originalVideoVolume).toBe(1);
    expect(parsed.trimStartSec).toBe(0);
  });

  it('validates drawing and privacy layers cleanly and rejects malformed payloads', () => {
    const valid = validateLayerDocument([
      {
        id: 'drw-1',
        type: 'drawing',
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.6 },
          { x: 0.9, y: 0.8 },
        ],
        strokeColor: '#FFFFFF',
        strokeWidth: 14,
        brushMode: 'highlighter',
        x: 100,
        y: 300,
        width: 400,
        height: 200,
      },
      {
        id: 'prv-1',
        type: 'privacy',
        effect: 'pixelate',
        intensity: 18,
        borderRadius: 24,
        x: 200,
        y: 600,
        width: 300,
        height: 180,
      },
    ]);
    expect(valid.valid).toBe(true);

    const badDraw = validateLayerDocument([
      {
        id: 'drw-bad',
        type: 'drawing',
        points: [{ x: 0.1, y: 0.2 }], // needs >= 2 points
        x: 0,
        y: 0,
        width: 100,
        height: 100,
      },
    ]);
    expect(badDraw.valid).toBe(false);

    const badPrivacy = validateLayerDocument([
      {
        id: 'prv-bad',
        type: 'privacy',
        effect: 'blur',
        intensity: 2, // below min 4
        x: 0,
        y: 0,
        width: 100,
        height: 100,
      },
    ]);
    expect(badPrivacy.valid).toBe(false);
  });
});

describe('Story Media Filter & Adjustment helpers', () => {
  it('returns "none" when no filter or adjustment is active', () => {
    expect(buildCssMediaFilter(undefined)).toBe('none');
    expect(
      buildCssMediaFilter({
        filterPreset: 'none',
        adjustments: { ...DEFAULT_MEDIA_ADJUSTMENTS },
      })
    ).toBe('none');
    expect(hasActiveMediaLook({ filterPreset: 'none', framePreset: 'none', rotation: 0, flipX: false, flipY: false })).toBe(false);
  });

  it('combines filter preset and user adjustments into a valid CSS filter string', () => {
    const css = buildCssMediaFilter({
      filterPreset: 'cinematic',
      adjustments: {
        ...DEFAULT_MEDIA_ADJUSTMENTS,
        brightness: 15,
        exposure: 12,
        contrast: 12,
        saturation: 20,
        temperature: 40,
        sharpness: 40,
        vignette: 10,
      },
    });
    expect(css).toContain('contrast(');
    expect(css).toContain('brightness(');
    expect(css).toContain('saturate(');
    expect(css).toContain('sepia(');
    expect(hasActiveMediaLook({ filterPreset: 'cinematic' })).toBe(true);
  });

  it('computes warm/cool temperature tint overlays and effective vignette', () => {
    const warm = getMediaTintOverlay({
      filterPreset: 'none',
      adjustments: { ...DEFAULT_MEDIA_ADJUSTMENTS, temperature: 60 },
    });
    expect(warm?.color).toBe('#FF9A3D');
    expect((warm?.opacity || 0) > 0).toBe(true);

    const cool = getMediaTintOverlay({
      filterPreset: 'none',
      adjustments: { ...DEFAULT_MEDIA_ADJUSTMENTS, temperature: -60 },
    });
    expect(cool?.color).toBe('#4BA3FF');

    expect(getEffectiveVignette({ filterPreset: 'moody', adjustments: { ...DEFAULT_MEDIA_ADJUSTMENTS, vignette: 20 } })).toBe(55);
  });
});

describe('Video trim & split helpers', () => {
  it('splits a 10s video slide at 4s into [0..4] and [4..10] with unique layer IDs', () => {
    const base = createEmptyStorySlide(0);
    base.sourceMediaType = 'video';
    base.sourceMediaUrl = 'https://cdn.example.com/clip.mp4';
    base.durationSeconds = 10;
    base.layers = [
      {
        id: 'txt-orig',
        type: 'text',
        role: 'headline',
        text: 'Hello',
        x: 100,
        y: 300,
        width: 500,
        height: 120,
        rotation: 0,
        zIndex: 1,
        opacity: 1,
        locked: false,
        visible: true,
        style: {
          fontFamily: 'Inter',
          fontSize: 48,
          fontWeight: 700,
          fontStyle: 'normal',
          color: '#FFFFFF',
          textAlign: 'center',
          lineHeight: 1.2,
          letterSpacing: 0,
        },
        animation: { type: 'none', startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' },
      },
    ];

    const res = splitVideoSlide([base], base.id, 4, 10);
    expect(res).not.toBeNull();
    expect(res!.slides).toHaveLength(2);
    expect(res!.slides[0].orderIndex).toBe(0);
    expect(res!.slides[1].orderIndex).toBe(1);
    expect(res!.slides[0].mediaTransform.trimStartSec).toBe(0);
    expect(res!.slides[0].mediaTransform.trimEndSec).toBe(4);
    expect(res!.slides[0].durationSeconds).toBe(4);
    expect(res!.slides[1].mediaTransform.trimStartSec).toBe(4);
    expect(res!.slides[1].mediaTransform.trimEndSec).toBe(10);
    expect(res!.slides[1].durationSeconds).toBe(6);
    expect(res!.slides[1].layers[0].id).not.toBe(res!.slides[0].layers[0].id);

    // Non-video slides and out-of-bounds splits return null
    const imgSlide = createEmptyStorySlide(0);
    imgSlide.sourceMediaType = 'image';
    expect(splitVideoSlide([imgSlide], imgSlide.id, 2, 5)).toBeNull();
    expect(splitVideoSlide([base], base.id, 0.2, 10)).toBeNull();
    expect(splitVideoSlide([base], base.id, 9.8, 10)).toBeNull();
  });

  it('uses trimmed video duration in getRenderRequirements', () => {
    const slide = createEmptyStorySlide(0);
    slide.sourceMediaType = 'video';
    slide.sourceMediaUrl = 'https://cdn.example.com/clip.mp4';
    slide.durationSeconds = 12;
    slide.mediaTransform = {
      ...slide.mediaTransform,
      trimStartSec: 2,
      trimEndSec: 7.5,
    };

    const req = getRenderRequirements(slide);
    expect(req.outputFormat).toBe('video');
    expect(req.durationSeconds).toBe(5.5);
  });
});

describe('Slide entrance transitions', () => {
  it('triggers video rendering when transition is non-none', () => {
    const slide = createEmptyStorySlide(0);
    slide.sourceMediaType = 'image';
    slide.sourceMediaUrl = 'https://cdn.example.com/photo.jpg';
    slide.transition = { type: 'none', durationMs: 300 };
    expect(needsVideoRender(slide)).toBe(false);

    for (const type of ['fade', 'slide_left', 'zoom'] as const) {
      slide.transition = { type, durationMs: 550 };
      expect(needsVideoRender(slide)).toBe(true);
      expect(getRenderRequirements(slide).hasAnimations).toBe(true);
    }
  });

  it('computes start, mid, and settled transition states accurately', () => {
    expect(computeSlideTransitionState({ type: 'none', durationMs: 300 }, 0)).toEqual({
      active: false,
      opacity: 1,
      translateXPct: 0,
      scale: 1,
    });

    const fadeStart = computeSlideTransitionState({ type: 'fade', durationMs: 500 }, 0);
    expect(fadeStart.active).toBe(true);
    expect(fadeStart.opacity).toBe(0);
    const fadeMid = computeSlideTransitionState({ type: 'fade', durationMs: 500 }, 0.25);
    expect(fadeMid.active).toBe(true);
    expect(fadeMid.opacity).toBeGreaterThan(0.5);
    expect(computeSlideTransitionState({ type: 'fade', durationMs: 500 }, 0.6).active).toBe(false);

    const slideStart = computeSlideTransitionState({ type: 'slide_left', durationMs: 500 }, 0);
    expect(slideStart.active).toBe(true);
    expect(slideStart.translateXPct).toBe(100);
    expect(computeSlideTransitionState({ type: 'slide_left', durationMs: 500 }, 0.5).active).toBe(false);

    const zoomStart = computeSlideTransitionState({ type: 'zoom', durationMs: 500 }, 0);
    expect(zoomStart.active).toBe(true);
    expect(zoomStart.scale).toBeCloseTo(1.18, 2);
    expect(computeSlideTransitionState({ type: 'zoom', durationMs: 500 }, 0.5).scale).toBe(1);
  });
});

describe('Emoji resizing schema bounds', () => {
  it('accepts emoji fontSize from 24px up to 520px and rejects out-of-range values', () => {
    const validLarge = validateLayerDocument([
      {
        id: 'emj-lg',
        type: 'emoji',
        emoji: '🔥',
        fontSize: 460,
        x: 100,
        y: 300,
        width: 622,
        height: 622,
      },
    ]);
    expect(validLarge.valid).toBe(true);

    const validSmall = validateLayerDocument([
      {
        id: 'emj-sm',
        type: 'emoji',
        emoji: '✨',
        fontSize: 24,
        x: 100,
        y: 300,
        width: 48,
        height: 48,
      },
    ]);
    expect(validSmall.valid).toBe(true);

    const tooBig = validateLayerDocument([
      {
        id: 'emj-xl',
        type: 'emoji',
        emoji: '🚀',
        fontSize: 600,
        x: 100,
        y: 300,
        width: 700,
        height: 700,
      },
    ]);
    expect(tooBig.valid).toBe(false);
  });
});
