import { describe, it, expect } from 'vitest';
import {
  STORY_LAYER_SCHEMA_VERSION,
  STORY_MAX_LAYERS_PER_SLIDE,
  createEmptyStorySlide,
  isLayerWithinSafeZone,
  sanitizeStoryText,
  validateLayerDocument,
} from '../schemas';
import { getAudioCapabilitiesForFormat, getStoryAudioFormatKey } from '../audioPolicy';
import { buildDeterministicVariations } from '../aiDesignGenerator';
import { getRenderRequirements, needsVideoRender, selectBestVideoRecorderMimeType } from '../renderer';

describe('Story Layer Schemas & Sanitization', () => {
  it('validates a proper editable text & sticker layer document', () => {
    const result = validateLayerDocument([
      {
        id: 'layer-1',
        type: 'text',
        text: 'Hello <b>Stories</b>!',
        x: 100,
        y: 400,
        width: 800,
        height: 160,
        style: { fontFamily: 'Playfair Display', fontSize: 64, color: '#FFFFFF' },
      },
      {
        id: 'layer-2',
        type: 'sticker',
        stickerId: 'unool-badge-new',
        label: 'NEW Pill Badge',
        x: 120,
        y: 300,
        width: 220,
        height: 84,
      },
    ]);

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.layers[0].type).toBe('text');
      if (result.layers[0].type === 'text') {
        expect(result.layers[0].text).toBe('Hello Stories!');
      }
      if (result.layers[1].type === 'sticker') {
        expect(result.layers[1].assetMetadata.isNativePlatformSticker).toBe(false);
      }
    }
  });

  it('rejects unsupported fonts, invalid coordinates, and excessive layer counts', () => {
    const badFont = validateLayerDocument([
      {
        id: 'bad-font',
        type: 'text',
        text: 'Nope',
        x: 100,
        y: 400,
        width: 600,
        height: 100,
        style: { fontFamily: 'Comic Sans MS' },
      },
    ]);
    expect(badFont.valid).toBe(false);

    const badCoord = validateLayerDocument([
      {
        id: 'bad-coord',
        type: 'text',
        text: 'Way off',
        x: 99999,
        y: 400,
        width: 600,
        height: 100,
      },
    ]);
    expect(badCoord.valid).toBe(false);

    const tooMany = Array.from({ length: STORY_MAX_LAYERS_PER_SLIDE + 1 }, (_, i) => ({
      id: `l-${i}`,
      type: 'emoji',
      emoji: '✨',
      x: 100,
      y: 400,
      width: 100,
      height: 100,
    }));
    expect(validateLayerDocument(tooMany).valid).toBe(false);
  });

  it('strips control chars and raw HTML tags in sanitizeStoryText', () => {
    expect(sanitizeStoryText('Hi\u0000<script>alert(1)</script> there')).toBe('Hialert(1) there');
  });

  it('checks safe zones accurately on 1080x1920 vertical canvas', () => {
    expect(isLayerWithinSafeZone({ x: 100, y: 300, width: 880, height: 400 }, 'instagram_story')).toBe(true);
    expect(isLayerWithinSafeZone({ x: 100, y: 20, width: 880, height: 150 }, 'instagram_story')).toBe(false);
  });

  it('creates versioned empty slides', () => {
    const s = createEmptyStorySlide(0);
    expect(s.schemaVersion).toBe(STORY_LAYER_SCHEMA_VERSION);
    expect(s.canvasWidth).toBe(1080);
    expect(s.canvasHeight).toBe(1920);
    expect(s.aspectRatio).toBe('9:16');
  });
});

describe('Audio Feature Policy Matrix (Option A)', () => {
  it('supports user-uploaded audio on Reels and video/image Stories, not static posts or carousels', () => {
    expect(getAudioCapabilitiesForFormat('instagram_reel').userUploadSupported).toBe(true);
    expect(getAudioCapabilitiesForFormat('instagram_story_video').userUploadSupported).toBe(true);
    expect(getAudioCapabilitiesForFormat('instagram_story_image').userUploadSupported).toBe(true);
    expect(getAudioCapabilitiesForFormat('facebook_story_video').userUploadSupported).toBe(true);
    expect(getAudioCapabilitiesForFormat('facebook_story_image').userUploadSupported).toBe(true);
    expect(getAudioCapabilitiesForFormat('facebook_video_reel').userUploadSupported).toBe(true);
    expect(getAudioCapabilitiesForFormat('instagram_image_post').userUploadSupported).toBe(false);
    expect(getAudioCapabilitiesForFormat('instagram_carousel').userUploadSupported).toBe(false);
    expect(getAudioCapabilitiesForFormat('facebook_image_post').userUploadSupported).toBe(false);
  });

  it('requires image-to-video conversion when adding user audio to image Stories', () => {
    expect(getAudioCapabilitiesForFormat('instagram_story_image').requiresVideoConversion).toBe(true);
    expect(getAudioCapabilitiesForFormat('facebook_story_image').requiresVideoConversion).toBe(true);
    expect(getAudioCapabilitiesForFormat('instagram_story_video').requiresVideoConversion).toBe(false);
    expect(getStoryAudioFormatKey('instagram_story', 'image')).toBe('instagram_story_image');
    expect(getStoryAudioFormatKey('facebook_story', 'video')).toBe('facebook_story_video');
  });
});

describe('AI Design Variations & Renderer Requirements', () => {
  it('generates 3 distinct editable safe-zone-compliant variations over user media', () => {
    const { variations } = buildDeterministicVariations({
      style: 'editorial',
      headline: 'Spring Collection',
      body: 'Soft linen tones crafted for quiet days.',
      cta: 'Explore now',
      hasSourceMedia: true,
      sourceMediaType: 'image',
      seed: 12345,
    });

    expect(variations).toHaveLength(3);
    const ids = new Set(variations.map((v) => v.id));
    expect(ids.size).toBe(3);

    for (const v of variations) {
      const check = validateLayerDocument(v.layers, { maxLayers: 12 });
      expect(check.valid).toBe(true);
      const firstText = v.layers.find((l) => l.type === 'text');
      expect(firstText).toBeDefined();
    }
  });

  it('requires video render for image+audio, video source, or animated layers', () => {
    const staticSlide = createEmptyStorySlide(0);
    staticSlide.sourceMediaType = 'image';
    staticSlide.sourceMediaUrl = 'https://cdn.example.com/a.jpg';
    expect(needsVideoRender(staticSlide)).toBe(false);

    const imageWithAudio = {
      ...staticSlide,
      audioConfig: {
        sourceType: 'user_upload' as const,
        url: 'https://cdn.example.com/track.mp3',
        filename: 'track.mp3',
        mimeType: 'audio/mpeg',
        trimStartSec: 0,
        startOffsetSec: 0,
        musicVolume: 0.8,
        originalVideoVolume: 1,
        fadeInSec: 0.5,
        fadeOutSec: 0.5,
        rightsConfirmed: true,
      },
    };
    const req = getRenderRequirements(imageWithAudio);
    expect(req.outputFormat).toBe('video');
    expect(req.requiresImageToVideoConversion).toBe(true);
  });

  it('reports honestly when MediaRecorder only supports WebM', () => {
    const mp4 = selectBestVideoRecorderMimeType((m) => m.includes('mp4'));
    expect(mp4.metaCompatible).toBe(true);

    const webmOnly = selectBestVideoRecorderMimeType((m) => m === 'video/webm');
    expect(webmOnly.metaCompatible).toBe(false);
    expect(webmOnly.mimeType).toBe('video/webm');
  });
});
