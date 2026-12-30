import { z } from 'zod';

/**
 * Versioned schema for Unool Story editable layer documents.
 * Keep backward-compatible migrations here whenever STORY_LAYER_SCHEMA_VERSION increments.
 */
export const STORY_LAYER_SCHEMA_VERSION = 1 as const;
export const STORY_CANVAS_WIDTH = 1080 as const;
export const STORY_CANVAS_HEIGHT = 1920 as const;
export const STORY_MAX_LAYERS_PER_SLIDE = 20 as const;
export const STORY_AI_MAX_LAYERS = 12 as const;
export const STORY_MAX_SLIDES_PER_DRAFT = 15 as const;

export const STORY_FONT_FAMILIES = [
  'Inter',
  'Georgia',
  'Cormorant Garamond',
  'Playfair Display',
  'DM Sans',
  'Space Grotesk',
  'Montserrat',
  'Lora',
  'Bebas Neue',
  'Courier New',
] as const;

export type StoryFontFamily = (typeof STORY_FONT_FAMILIES)[number];

export const STORY_DESIGN_STYLES = [
  'minimal',
  'professional',
  'aesthetic',
  'promotional',
  'playful',
  'luxury',
  'editorial',
  'bold',
] as const;

export type StoryDesignStyle = (typeof STORY_DESIGN_STYLES)[number];

export const STORY_DESTINATIONS = ['instagram_story', 'facebook_story'] as const;
export type StoryDestination = (typeof STORY_DESTINATIONS)[number];

export const STORY_DRAFT_STATUSES = [
  'draft',
  'rendering',
  'ready',
  'scheduled',
  'publishing',
  'published',
  'partially_published',
  'failed',
  'manual_required',
] as const;
export type StoryDraftStatus = (typeof STORY_DRAFT_STATUSES)[number];

export const STORY_JOB_STATUSES = [
  'pending',
  'queued',
  'publishing',
  'published',
  'failed',
  'manual_required',
  'cancelled',
] as const;
export type StoryJobStatus = (typeof STORY_JOB_STATUSES)[number];

export const STORY_ANIMATION_TYPES = [
  'none',
  'fade_in',
  'fade_out',
  'slide_left',
  'slide_right',
  'slide_up',
  'slide_down',
  'zoom_in',
  'zoom_out',
  'pop',
  'typewriter',
  'highlight',
] as const;
export type StoryAnimationType = (typeof STORY_ANIMATION_TYPES)[number];

export const STORY_ANIMATION_EASINGS = ['linear', 'ease_in', 'ease_out', 'ease_in_out', 'spring'] as const;
export type StoryAnimationEasing = (typeof STORY_ANIMATION_EASINGS)[number];

export const STORY_SHAPE_TYPES = [
  'rectangle',
  'rounded_rect',
  'circle',
  'pill',
  'line',
  'arrow',
  'triangle',
  'star',
] as const;
export type StoryShapeType = (typeof STORY_SHAPE_TYPES)[number];

export const NATIVE_UNSUPPORTED_FEATURES = [
  'native_music_sticker',
  'poll_sticker',
  'quiz_sticker',
  'question_sticker',
  'interactive_link_sticker',
  'location_sticker',
  'mention_sticker',
  'instagram_gif_search',
  'ar_filter',
] as const;
export type NativeUnsupportedFeature = (typeof NATIVE_UNSUPPORTED_FEATURES)[number];

/** Safe-zone pixel boundaries on a 1080×1920 9:16 vertical canvas */
export const STORY_SAFE_ZONES = {
  instagram_story: { top: 250, bottom: 270, left: 60, right: 60 },
  facebook_story: { top: 220, bottom: 260, left: 60, right: 60 },
} as const;

/**
 * Strips ASCII control characters and raw HTML angle-bracket tags from user/AI text
 * while keeping line breaks, punctuation, and emoji intact.
 */
export function sanitizeStoryText(input: string, maxLength = 500): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .slice(0, maxLength);
}

/** Validates safe HTTP(S) URLs and rejects javascript:/data:/blob: protocols */
export function isSafeHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export const HexColorSchema = z
  .string()
  .regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, 'Invalid hex color');

export const SafeAssetUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    (val) => isSafeHttpUrl(val) || val.startsWith('/api/media/') || val.startsWith('/'),
    'Asset URL must be http(s) or a relative media path'
  );

export const LayerAnimationSchema = z.object({
  type: z.enum(STORY_ANIMATION_TYPES).default('none'),
  startTimeSec: z.number().min(0).max(60).default(0),
  durationSec: z.number().min(0.1).max(30).default(0.6),
  delaySec: z.number().min(0).max(30).default(0),
  easing: z.enum(STORY_ANIMATION_EASINGS).default('ease_out'),
  direction: z.enum(['normal', 'reverse']).optional(),
});

export type LayerAnimation = z.infer<typeof LayerAnimationSchema>;

export const AssetLicenseMetadataSchema = z.object({
  source: z.enum(['user_upload', 'unool_builtin', 'licensed_catalog', 'media_library']).default('user_upload'),
  license: z.string().max(200).optional(),
  attribution: z.string().max(300).optional(),
  isNativePlatformSticker: z.literal(false).default(false),
});

export type AssetLicenseMetadata = z.infer<typeof AssetLicenseMetadataSchema>;

const BaseLayerSchema = z.object({
  id: z.string().min(1).max(80),
  x: z.number().finite().min(-1080).max(2160),
  y: z.number().finite().min(-1920).max(3840),
  width: z.number().finite().min(4).max(2160),
  height: z.number().finite().min(4).max(3840),
  rotation: z.number().finite().min(-360).max(360).default(0),
  zIndex: z.number().int().min(0).max(1000).default(1),
  opacity: z.number().finite().min(0).max(1).default(1),
  locked: z.boolean().default(false),
  visible: z.boolean().default(true),
  alt: z.string().max(300).optional(),
  animation: LayerAnimationSchema.default({
    type: 'none',
    startTimeSec: 0,
    durationSec: 0.6,
    delaySec: 0,
    easing: 'ease_out',
  }),
});

export const TextLayerStyleSchema = z.object({
  fontFamily: z.enum(STORY_FONT_FAMILIES).default('Inter'),
  fontSize: z.number().finite().min(14).max(220).default(56),
  fontWeight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)]).default(700),
  fontStyle: z.enum(['normal', 'italic']).default('normal'),
  color: HexColorSchema.default('#FFFFFF'),
  textAlign: z.enum(['left', 'center', 'right']).default('center'),
  lineHeight: z.number().finite().min(0.8).max(3).default(1.2),
  letterSpacing: z.number().finite().min(-10).max(40).default(0),
  backgroundColor: HexColorSchema.optional(),
  backgroundPadding: z.number().finite().min(0).max(60).optional(),
  borderRadius: z.number().finite().min(0).max(100).optional(),
  strokeColor: HexColorSchema.optional(),
  strokeWidth: z.number().finite().min(0).max(20).optional(),
  shadowColor: HexColorSchema.optional(),
  shadowBlur: z.number().finite().min(0).max(60).optional(),
  uppercase: z.boolean().optional(),
});

export type TextLayerStyle = z.infer<typeof TextLayerStyleSchema>;

export const TextLayerSchema = BaseLayerSchema.extend({
  type: z.literal('text'),
  role: z.enum(['headline', 'body', 'cta', 'caption', 'badge']).optional(),
  text: z.string().max(500).transform((v) => sanitizeStoryText(v, 500)),
  style: TextLayerStyleSchema.default({}),
});

export const ShapeLayerSchema = BaseLayerSchema.extend({
  type: z.literal('shape'),
  shapeType: z.enum(STORY_SHAPE_TYPES).default('rounded_rect'),
  fillColor: HexColorSchema.default('#C8613D'),
  strokeColor: HexColorSchema.optional(),
  strokeWidth: z.number().finite().min(0).max(30).default(0),
  borderRadius: z.number().finite().min(0).max(500).default(24),
});

export const EmojiLayerSchema = BaseLayerSchema.extend({
  type: z.literal('emoji'),
  emoji: z.string().min(1).max(16),
  fontSize: z.number().finite().min(24).max(320).default(120),
});

export const ImageOverlayLayerSchema = BaseLayerSchema.extend({
  type: z.literal('image'),
  assetId: z.string().uuid().optional(),
  url: SafeAssetUrlSchema,
  fit: z.enum(['cover', 'contain']).default('contain'),
  borderRadius: z.number().finite().min(0).max(500).default(0),
  assetMetadata: AssetLicenseMetadataSchema.default({
    source: 'user_upload',
    isNativePlatformSticker: false,
  }),
});

export const StickerLayerSchema = BaseLayerSchema.extend({
  type: z.literal('sticker'),
  stickerId: z.string().min(1).max(120),
  label: z.string().max(120),
  svgMarkup: z.string().max(20000).optional(),
  url: SafeAssetUrlSchema.optional(),
  tintColor: HexColorSchema.optional(),
  animatedPreset: z.enum(['none', 'pulse', 'float', 'bounce', 'wiggle']).default('none'),
  assetMetadata: AssetLicenseMetadataSchema.default({
    source: 'unool_builtin',
    license: 'First-party Unool vector graphic',
    isNativePlatformSticker: false,
  }),
});

export const GifLayerSchema = BaseLayerSchema.extend({
  type: z.literal('gif'),
  assetId: z.string().uuid().optional(),
  url: SafeAssetUrlSchema,
  label: z.string().max(120).optional(),
  assetMetadata: AssetLicenseMetadataSchema.default({
    source: 'user_upload',
    isNativePlatformSticker: false,
  }),
});

export const STORY_FILTER_PRESETS = [
  'none',
  'editorial_warm',
  'vivid',
  'cinematic',
  'moody',
  'vintage',
  'bw',
  'crisp',
] as const;

export type StoryFilterPreset = (typeof STORY_FILTER_PRESETS)[number];

export const STORY_FRAME_PRESETS = [
  'none',
  'thin_border',
  'polaroid',
  'matte_rounded',
  'cinematic_bars',
] as const;

export type StoryFramePreset = (typeof STORY_FRAME_PRESETS)[number];

export const DrawingPointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
});

export const DrawingLayerSchema = BaseLayerSchema.extend({
  type: z.literal('drawing'),
  points: z.array(DrawingPointSchema).min(2).max(1500),
  strokeColor: HexColorSchema.default('#FFFFFF'),
  strokeWidth: z.number().finite().min(2).max(64).default(12),
  brushMode: z.enum(['pen', 'highlighter']).default('pen'),
});

export const PrivacyLayerSchema = BaseLayerSchema.extend({
  type: z.literal('privacy'),
  effect: z.enum(['blur', 'pixelate']).default('blur'),
  intensity: z.number().finite().min(4).max(40).default(16),
  borderRadius: z.number().finite().min(0).max(240).default(24),
});

export const StoryLayerSchema = z.discriminatedUnion('type', [
  TextLayerSchema,
  ShapeLayerSchema,
  EmojiLayerSchema,
  ImageOverlayLayerSchema,
  StickerLayerSchema,
  GifLayerSchema,
  DrawingLayerSchema,
  PrivacyLayerSchema,
]);

export type StoryLayer = z.infer<typeof StoryLayerSchema>;
export type TextLayer = z.infer<typeof TextLayerSchema>;
export type ShapeLayer = z.infer<typeof ShapeLayerSchema>;
export type EmojiLayer = z.infer<typeof EmojiLayerSchema>;
export type ImageOverlayLayer = z.infer<typeof ImageOverlayLayerSchema>;
export type StickerLayer = z.infer<typeof StickerLayerSchema>;
export type GifLayer = z.infer<typeof GifLayerSchema>;
export type DrawingLayer = z.infer<typeof DrawingLayerSchema>;
export type PrivacyLayer = z.infer<typeof PrivacyLayerSchema>;

export const StoryMediaAdjustmentsSchema = z.object({
  brightness: z.number().finite().min(-100).max(100).default(0),
  contrast: z.number().finite().min(-100).max(100).default(0),
  saturation: z.number().finite().min(-100).max(100).default(0),
  exposure: z.number().finite().min(-100).max(100).default(0),
  temperature: z.number().finite().min(-100).max(100).default(0),
  sharpness: z.number().finite().min(0).max(100).default(0),
  vignette: z.number().finite().min(0).max(100).default(0),
});

export type StoryMediaAdjustments = z.infer<typeof StoryMediaAdjustmentsSchema>;

export const StoryMediaTransformSchema = z.object({
  fit: z.enum(['cover', 'contain', 'fill']).default('cover'),
  scale: z.number().finite().min(0.25).max(4).default(1),
  offsetX: z.number().finite().min(-1080).max(1080).default(0),
  offsetY: z.number().finite().min(-1920).max(1920).default(0),
  cropX: z.number().finite().min(0).max(1).optional(),
  cropY: z.number().finite().min(0).max(1).optional(),
  cropWidth: z.number().finite().min(0.05).max(1).optional(),
  cropHeight: z.number().finite().min(0.05).max(1).optional(),
  trimStartSec: z.number().finite().min(0).max(600).default(0),
  trimEndSec: z.number().finite().min(0).max(600).optional(),
  originalVideoVolume: z.number().finite().min(0).max(1).default(1),
  rotation: z.number().finite().min(-180).max(180).default(0),
  flipX: z.boolean().default(false),
  flipY: z.boolean().default(false),
  filterPreset: z.enum(STORY_FILTER_PRESETS).default('none'),
  adjustments: StoryMediaAdjustmentsSchema.optional(),
  framePreset: z.enum(STORY_FRAME_PRESETS).default('none'),
});

export type StoryMediaTransform = z.infer<typeof StoryMediaTransformSchema>;

export const StoryBackgroundTreatmentSchema = z.object({
  mode: z.enum(['solid', 'gradient', 'blur_fill']).default('solid'),
  gradientFrom: HexColorSchema.optional(),
  gradientTo: HexColorSchema.optional(),
  gradientAngle: z.number().finite().min(0).max(360).optional(),
});

export type StoryBackgroundTreatment = z.infer<typeof StoryBackgroundTreatmentSchema>;

export const StoryTransitionSchema = z.object({
  type: z.enum(['none', 'fade', 'slide_left', 'zoom']).default('none'),
  durationMs: z.number().int().min(0).max(2000).default(300),
});

export type StoryTransition = z.infer<typeof StoryTransitionSchema>;

export const StoryVoiceoverTrackSchema = z.object({
  assetId: z.string().uuid().optional(),
  url: SafeAssetUrlSchema,
  filename: z.string().max(255).optional(),
  durationSec: z.number().finite().min(0).max(600).optional(),
  startOffsetSec: z.number().finite().min(0).max(60).default(0),
  volume: z.number().finite().min(0).max(1).default(1),
});

export const StoryAudioConfigSchema = z.object({
  sourceType: z.literal('user_upload'),
  assetId: z.string().uuid().optional(),
  url: SafeAssetUrlSchema,
  filename: z.string().max(255),
  mimeType: z.string().max(120),
  durationSec: z.number().finite().min(0.1).max(600).optional(),
  trimStartSec: z.number().finite().min(0).max(600).default(0),
  trimEndSec: z.number().finite().min(0).max(600).optional(),
  startOffsetSec: z.number().finite().min(0).max(60).default(0),
  musicVolume: z.number().finite().min(0).max(1).default(0.8),
  originalVideoVolume: z.number().finite().min(0).max(1).default(1),
  fadeInSec: z.number().finite().min(0).max(10).default(0.5),
  fadeOutSec: z.number().finite().min(0).max(10).default(0.8),
  rightsConfirmed: z.boolean().default(false),
  rightsConfirmedAt: z.string().datetime().optional(),
  rightsConfirmedBy: z.string().uuid().optional(),
  voiceover: StoryVoiceoverTrackSchema.optional(),
});

export type StoryAudioConfig = z.infer<typeof StoryAudioConfigSchema>;

export const SelectedDestinationSchema = z.object({
  destination: z.enum(STORY_DESTINATIONS),
  platformConnectionId: z.string().uuid().optional().nullable(),
  accountLabel: z.string().max(200).optional(),
  pageId: z.string().max(120).optional(),
});

export type SelectedDestination = z.infer<typeof SelectedDestinationSchema>;

export const StoryBrandStyleSchema = z.object({
  primaryColor: HexColorSchema.optional(),
  secondaryColor: HexColorSchema.optional(),
  backgroundColor: HexColorSchema.optional(),
  fontFamily: z.enum(STORY_FONT_FAMILIES).optional(),
  stylePreset: z.enum(STORY_DESIGN_STYLES).optional(),
});

export type StoryBrandStyle = z.infer<typeof StoryBrandStyleSchema>;

export const STORY_REACTION_PRESETS = ['❤️', '🔥', '🙌', '😍', '👏', '✨', '🫶', '💯'] as const;

export const StoryEngagementConfigSchema = z.object({
  enabled: z.boolean().default(true),
  positiveReactionEmoji: z.string().trim().min(1).max(16).default('❤️'),
  customReactions: z.array(z.string().trim().min(1).max(16)).max(12).default([]),
  flagNegativeReactions: z.boolean().default(true),
  autoReplyStoryMessages: z.boolean().default(true),
  flagNegativeMessages: z.boolean().default(true),
  storyContextSummary: z
    .string()
    .max(500)
    .transform((v) => sanitizeStoryText(v, 500))
    .optional(),
  replyToneNote: z
    .string()
    .max(240)
    .transform((v) => sanitizeStoryText(v, 240))
    .optional(),
});

export type StoryEngagementConfig = z.infer<typeof StoryEngagementConfigSchema>;

export function createDefaultStoryEngagementConfig(): StoryEngagementConfig {
  return {
    enabled: true,
    positiveReactionEmoji: '❤️',
    customReactions: [],
    flagNegativeReactions: true,
    autoReplyStoryMessages: true,
    flagNegativeMessages: true,
  };
}

export const StorySlideSchema = z.object({
  id: z.string().min(1).max(80),
  storyDraftId: z.string().uuid().optional(),
  orderIndex: z.number().int().min(0).max(STORY_MAX_SLIDES_PER_DRAFT - 1),
  sourceMediaAssetId: z.string().uuid().nullable().optional(),
  sourceMediaUrl: SafeAssetUrlSchema.nullable().optional(),
  sourceMediaType: z.enum(['image', 'video', 'none']).default('none'),
  sourceMediaMimeType: z.string().max(120).optional().nullable(),
  sourceMediaSizeBytes: z.number().int().nonnegative().optional().nullable(),
  canvasWidth: z.number().int().min(100).max(4096).default(STORY_CANVAS_WIDTH),
  canvasHeight: z.number().int().min(100).max(4096).default(STORY_CANVAS_HEIGHT),
  aspectRatio: z.string().default('9:16'),
  backgroundColor: HexColorSchema.default('#14110F'),
  backgroundTreatment: StoryBackgroundTreatmentSchema.default({ mode: 'solid' }),
  mediaTransform: StoryMediaTransformSchema.default({}),
  durationSeconds: z.number().finite().min(1).max(60).default(5),
  transition: StoryTransitionSchema.default({ type: 'none', durationMs: 300 }),
  schemaVersion: z.literal(STORY_LAYER_SCHEMA_VERSION).default(STORY_LAYER_SCHEMA_VERSION),
  layers: z.array(StoryLayerSchema).max(STORY_MAX_LAYERS_PER_SLIDE).default([]),
  audioConfig: StoryAudioConfigSchema.nullable().optional(),
  nativeFeatureIntent: z.array(z.enum(NATIVE_UNSUPPORTED_FEATURES)).optional(),
  renderedAssetId: z.string().uuid().nullable().optional(),
  renderedUrl: SafeAssetUrlSchema.nullable().optional(),
  renderedMimeType: z.string().max(120).nullable().optional(),
  renderStatus: z.enum(['idle', 'rendering', 'ready', 'failed']).default('idle'),
  renderError: z.string().max(500).nullable().optional(),
});

export type StorySlide = z.infer<typeof StorySlideSchema>;

export const StoryDraftPayloadSchema = z.object({
  title: z.string().min(1).max(160).transform((v) => sanitizeStoryText(v, 160)),
  selectedDestinations: z.array(SelectedDestinationSchema).max(10).default([]),
  brandStyle: StoryBrandStyleSchema.default({}),
  engagementConfig: StoryEngagementConfigSchema.optional(),
  isTemplate: z.boolean().optional(),
  templateName: z.string().max(120).optional().nullable(),
  slides: z.array(StorySlideSchema).min(1).max(STORY_MAX_SLIDES_PER_DRAFT),
});

export type StoryDraftPayload = z.infer<typeof StoryDraftPayloadSchema>;

/** AI-generated structured design variation (validated before returning to editor) */
export const AiDesignVariationSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().min(1).max(80),
  rationale: z.string().max(240),
  style: z.enum(STORY_DESIGN_STYLES),
  backgroundColor: HexColorSchema.default('#14110F'),
  backgroundTreatment: StoryBackgroundTreatmentSchema.optional(),
  mediaFit: z.enum(['cover', 'contain']).default('cover'),
  layers: z.array(StoryLayerSchema).min(1).max(STORY_AI_MAX_LAYERS),
});

export type AiDesignVariation = z.infer<typeof AiDesignVariationSchema>;

export const AiDesignsResponseSchema = z.object({
  variations: z.array(AiDesignVariationSchema).length(3),
  suggestedCopy: z
    .object({
      headline: z.string().max(140),
      body: z.string().max(280),
      cta: z.string().max(60),
    })
    .optional(),
});

export type AiDesignsResponse = z.infer<typeof AiDesignsResponseSchema>;

export const StoryMediaAssetSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  kind: z.enum(['source', 'audio', 'sticker', 'rendered']),
  r2Key: z.string(),
  url: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  fileSizeBytes: z.number().nonnegative(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  durationSeconds: z.number().nullable().optional(),
  licenseMetadata: z.record(z.unknown()).default({}),
  rightsConfirmedAt: z.string().nullable().optional(),
  expiresAt: z.string().nullable().optional(),
  createdAt: z.string(),
});

export type StoryMediaAsset = z.infer<typeof StoryMediaAssetSchema>;

export function createEmptyStorySlide(orderIndex = 0): StorySlide {
  return {
    id: `slide-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    orderIndex,
    sourceMediaAssetId: null,
    sourceMediaUrl: null,
    sourceMediaType: 'none',
    sourceMediaMimeType: null,
    sourceMediaSizeBytes: null,
    canvasWidth: STORY_CANVAS_WIDTH,
    canvasHeight: STORY_CANVAS_HEIGHT,
    aspectRatio: '9:16',
    backgroundColor: '#1E1814',
    backgroundTreatment: {
      mode: 'gradient',
      gradientFrom: '#2C211A',
      gradientTo: '#14110F',
      gradientAngle: 160,
    },
    mediaTransform: {
      fit: 'cover',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      trimStartSec: 0,
      originalVideoVolume: 1,
      rotation: 0,
      flipX: false,
      flipY: false,
      filterPreset: 'none',
      framePreset: 'none',
    },
    durationSeconds: 5,
    transition: { type: 'none', durationMs: 300 },
    schemaVersion: STORY_LAYER_SCHEMA_VERSION,
    layers: [],
    audioConfig: null,
    renderedAssetId: null,
    renderedUrl: null,
    renderedMimeType: null,
    renderStatus: 'idle',
    renderError: null,
  };
}

/**
 * Normalizes and validates an unknown layer document (e.g., from DB or AI output).
 * Rejects invalid coordinates, unsupported fonts, excessive layers, or malformed animations.
 */
export function validateLayerDocument(
  rawLayers: unknown,
  options?: { maxLayers?: number }
): { valid: true; layers: StoryLayer[] } | { valid: false; errors: string[] } {
  const maxLayers = options?.maxLayers ?? STORY_MAX_LAYERS_PER_SLIDE;
  if (!Array.isArray(rawLayers)) {
    return { valid: false, errors: ['Layers must be an array'] };
  }
  if (rawLayers.length > maxLayers) {
    return { valid: false, errors: [`Maximum of ${maxLayers} layers allowed per slide`] };
  }
  const parsed = z.array(StoryLayerSchema).safeParse(rawLayers);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'layer'}: ${i.message}`),
    };
  }
  return { valid: true, layers: parsed.data };
}

/**
 * Detects whether a layer exceeds safe zones (useful for editor warnings and AI validation).
 */
export function isLayerWithinSafeZone(
  layer: Pick<StoryLayer, 'x' | 'y' | 'width' | 'height'>,
  destination: StoryDestination = 'instagram_story'
): boolean {
  const zone = STORY_SAFE_ZONES[destination];
  const minX = zone.left;
  const maxX = STORY_CANVAS_WIDTH - zone.right;
  const minY = zone.top;
  const maxY = STORY_CANVAS_HEIGHT - zone.bottom;
  return (
    layer.x >= minX - 24 &&
    layer.y >= minY - 24 &&
    layer.x + layer.width <= maxX + 24 &&
    layer.y + layer.height <= maxY + 24
  );
}
