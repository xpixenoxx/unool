import { z } from 'zod';
import { generateWithFallback } from '@/lib/ai/provider';
import { logger } from '@/lib/logger';
import {
  AiDesignsResponseSchema,
  STORY_CANVAS_HEIGHT,
  STORY_CANVAS_WIDTH,
  STORY_DESIGN_STYLES,
  STORY_FONT_FAMILIES,
  sanitizeStoryText,
  type AiDesignVariation,
  type StoryDesignStyle,
  type StoryFontFamily,
  type StoryLayer,
} from './schemas';

export interface GenerateStoryDesignsInput {
  style: StoryDesignStyle;
  headline?: string;
  body?: string;
  cta?: string;
  hasSourceMedia: boolean;
  sourceMediaType: 'image' | 'video' | 'none';
  refinement?: string;
  brandColors?: {
    primary?: string;
    secondary?: string;
    background?: string;
  };
  brandFont?: StoryFontFamily;
  seed?: number;
}

const STYLE_PALETTES: Record<
  StoryDesignStyle,
  {
    bgFrom: string;
    bgTo: string;
    accent: string;
    secondary: string;
    text: string;
    muted: string;
    headlineFont: StoryFontFamily;
    bodyFont: StoryFontFamily;
  }
> = {
  minimal: {
    bgFrom: '#F7F3ED',
    bgTo: '#ECE4D8',
    accent: '#231C16',
    secondary: '#C8613D',
    text: '#231C16',
    muted: '#6E5A48',
    headlineFont: 'DM Sans',
    bodyFont: 'Inter',
  },
  professional: {
    bgFrom: '#16202B',
    bgTo: '#0E151D',
    accent: '#3B82F6',
    secondary: '#E2E8F0',
    text: '#FFFFFF',
    muted: '#CBD5E1',
    headlineFont: 'Inter',
    bodyFont: 'Inter',
  },
  aesthetic: {
    bgFrom: '#EFE6DC',
    bgTo: '#DFCFC0',
    accent: '#9A6B54',
    secondary: '#3D2B1F',
    text: '#2D2118',
    muted: '#6E5A48',
    headlineFont: 'Cormorant Garamond',
    bodyFont: 'Lora',
  },
  promotional: {
    bgFrom: '#1C1611',
    bgTo: '#3D1E14',
    accent: '#C8613D',
    secondary: '#F5B041',
    text: '#FFFFFF',
    muted: '#FDEBD0',
    headlineFont: 'Bebas Neue',
    bodyFont: 'Montserrat',
  },
  playful: {
    bgFrom: '#2C1B47',
    bgTo: '#16213E',
    accent: '#F472B6',
    secondary: '#FACC15',
    text: '#FFFFFF',
    muted: '#F3E8FF',
    headlineFont: 'Space Grotesk',
    bodyFont: 'DM Sans',
  },
  luxury: {
    bgFrom: '#12100E',
    bgTo: '#1F1B17',
    accent: '#D4AF37',
    secondary: '#F5EFE2',
    text: '#FFFDF9',
    muted: '#D6C7A9',
    headlineFont: 'Playfair Display',
    bodyFont: 'Lora',
  },
  editorial: {
    bgFrom: '#FAF7F2',
    bgTo: '#F0E9DE',
    accent: '#C8613D',
    secondary: '#1F1915',
    text: '#1F1915',
    muted: '#5C4D42',
    headlineFont: 'Georgia',
    bodyFont: 'Inter',
  },
  bold: {
    bgFrom: '#111111',
    bgTo: '#242424',
    accent: '#EF4444',
    secondary: '#FACC15',
    text: '#FFFFFF',
    muted: '#E5E7EB',
    headlineFont: 'Montserrat',
    bodyFont: 'Space Grotesk',
  },
};

function makeId(prefix: string, seed: number, index: number): string {
  return `${prefix}-${seed}-${index}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Deterministic structured design generator — guarantees 3 genuinely distinct,
 * safe-zone-compliant editable layer compositions even if the LLM provider is
 * unconfigured or returns invalid JSON.
 */
export function buildDeterministicVariations(
  input: GenerateStoryDesignsInput
): { variations: AiDesignVariation[]; suggestedCopy: { headline: string; body: string; cta: string } } {
  const palette = STYLE_PALETTES[input.style] || STYLE_PALETTES.editorial;
  const accent = input.brandColors?.primary || palette.accent;
  const bgFrom = input.brandColors?.background || palette.bgFrom;
  const bgTo = palette.bgTo;
  const hFont = input.brandFont || palette.headlineFont;
  const bFont = palette.bodyFont;

  // When overlaid on user media, prefer high-contrast readable white text with subtle scrim/pills
  const overlayTextColor = input.hasSourceMedia ? '#FFFFFF' : palette.text;
  const overlayMutedColor = input.hasSourceMedia ? '#F5EFE2' : palette.muted;

  const headline = sanitizeStoryText(
    input.headline?.trim() || 'Something new is here',
    140
  );
  const body = sanitizeStoryText(
    input.body?.trim() || 'Crafted for creators who value clarity, craft, and momentum.',
    260
  );
  const cta = sanitizeStoryText(input.cta?.trim() || 'Tap to learn more', 60);

  const seed = input.seed ?? Date.now();
  const baseAnim = { startTimeSec: 0, durationSec: 0.6, delaySec: 0, easing: 'ease_out' as const };
  const isAltPlacement = /top|upper/i.test(input.refinement || '');
  const isMinimalRefine = /minimal|simpler|clean/i.test(input.refinement || '');
  const isBoldRefine = /bold|prominent|bigger|loud/i.test(input.refinement || '');
  const scaleBoost = isBoldRefine ? 1.15 : isMinimalRefine ? 0.92 : 1;

  // Layout 1: Top-Anchored Editorial Frame (or bottom if flipped)
  const v1Layers: StoryLayer[] = [
    ...(!isMinimalRefine
      ? [
          {
            id: makeId('sh', seed, 1),
            type: 'shape' as const,
            shapeType: 'rounded_rect' as const,
            x: 72,
            y: isAltPlacement ? 1160 : 270,
            width: 936,
            height: 460,
            rotation: 0,
            zIndex: 1,
            opacity: input.hasSourceMedia ? 0.56 : 0.12,
            locked: false,
            visible: true,
            fillColor: input.hasSourceMedia ? '#14110F' : accent,
            strokeWidth: 0,
            borderRadius: 36,
            animation: { ...baseAnim, type: 'fade_in' as const },
          },
        ]
      : []),
    {
      id: makeId('tx', seed, 2),
      type: 'text',
      role: 'headline',
      text: headline,
      x: 112,
      y: isAltPlacement ? 1200 : 320,
      width: 856,
      height: 190,
      rotation: 0,
      zIndex: 2,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: hFont,
        fontSize: Math.round(72 * scaleBoost),
        fontWeight: 700,
        fontStyle: input.style === 'aesthetic' ? 'italic' : 'normal',
        color: overlayTextColor,
        textAlign: 'left',
        lineHeight: 1.08,
        letterSpacing: -1,
        shadowColor: input.hasSourceMedia ? '#000000' : undefined,
        shadowBlur: input.hasSourceMedia ? 16 : undefined,
      },
      animation: { ...baseAnim, type: 'slide_up' },
    },
    {
      id: makeId('tx', seed, 3),
      type: 'text',
      role: 'body',
      text: body,
      x: 112,
      y: isAltPlacement ? 1390 : 520,
      width: 820,
      height: 140,
      rotation: 0,
      zIndex: 3,
      opacity: 0.95,
      locked: false,
      visible: true,
      style: {
        fontFamily: bFont,
        fontSize: 38,
        fontWeight: 500,
        fontStyle: 'normal',
        color: overlayMutedColor,
        textAlign: 'left',
        lineHeight: 1.32,
        letterSpacing: 0,
      },
      animation: { ...baseAnim, type: 'fade_in', delaySec: 0.2 },
    },
    {
      id: makeId('tx', seed, 4),
      type: 'text',
      role: 'cta',
      text: cta,
      x: 112,
      y: 1460,
      width: 480,
      height: 92,
      rotation: 0,
      zIndex: 4,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: bFont,
        fontSize: 34,
        fontWeight: 700,
        fontStyle: 'normal',
        color: '#FFFDF9',
        textAlign: 'center',
        lineHeight: 1.2,
        letterSpacing: 1,
        backgroundColor: accent,
        backgroundPadding: 22,
        borderRadius: 46,
      },
      animation: { ...baseAnim, type: 'pop', delaySec: 0.35 },
    },
  ];

  // Layout 2: Centered Spotlight Card
  const v2Layers: StoryLayer[] = [
    {
      id: makeId('sh', seed, 10),
      type: 'shape',
      shapeType: 'pill',
      x: 340,
      y: 620,
      width: 400,
      height: 10,
      rotation: 0,
      zIndex: 1,
      opacity: 0.9,
      locked: false,
      visible: true,
      fillColor: accent,
      strokeWidth: 0,
      borderRadius: 8,
      animation: { ...baseAnim, type: 'zoom_in' },
    },
    {
      id: makeId('tx', seed, 11),
      type: 'text',
      role: 'headline',
      text: headline,
      x: 90,
      y: 670,
      width: 900,
      height: 240,
      rotation: 0,
      zIndex: 2,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: hFont,
        fontSize: Math.round(80 * scaleBoost),
        fontWeight: 800,
        fontStyle: 'normal',
        color: overlayTextColor,
        textAlign: 'center',
        lineHeight: 1.05,
        letterSpacing: input.style === 'promotional' ? 2 : -1,
        backgroundColor: input.hasSourceMedia && !isMinimalRefine ? '#14110FCC' : undefined,
        backgroundPadding: 26,
        borderRadius: 28,
        shadowColor: input.hasSourceMedia ? '#000000' : undefined,
        shadowBlur: input.hasSourceMedia ? 20 : undefined,
        uppercase: input.style === 'bold' || input.style === 'promotional',
      },
      animation: { ...baseAnim, type: 'zoom_in' },
    },
    {
      id: makeId('tx', seed, 12),
      type: 'text',
      role: 'body',
      text: body,
      x: 130,
      y: 960,
      width: 820,
      height: 160,
      rotation: 0,
      zIndex: 3,
      opacity: 0.95,
      locked: false,
      visible: true,
      style: {
        fontFamily: bFont,
        fontSize: 40,
        fontWeight: 500,
        fontStyle: 'normal',
        color: overlayMutedColor,
        textAlign: 'center',
        lineHeight: 1.35,
        letterSpacing: 0,
        shadowColor: input.hasSourceMedia ? '#000000' : undefined,
        shadowBlur: input.hasSourceMedia ? 14 : undefined,
      },
      animation: { ...baseAnim, type: 'fade_in', delaySec: 0.2 },
    },
    {
      id: makeId('tx', seed, 13),
      type: 'text',
      role: 'cta',
      text: cta,
      x: 270,
      y: 1210,
      width: 540,
      height: 92,
      rotation: 0,
      zIndex: 4,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: bFont,
        fontSize: 34,
        fontWeight: 700,
        fontStyle: 'normal',
        color: '#FFFDF9',
        textAlign: 'center',
        lineHeight: 1.2,
        letterSpacing: 1,
        backgroundColor: accent,
        backgroundPadding: 20,
        borderRadius: 16,
      },
      animation: { ...baseAnim, type: 'slide_up', delaySec: 0.3 },
    },
  ];

  // Layout 3: Bottom Lower-Third Magazine Split
  const v3Layers: StoryLayer[] = [
    {
      id: makeId('sh', seed, 20),
      type: 'shape',
      shapeType: 'rounded_rect',
      x: 68,
      y: 1090,
      width: 944,
      height: 510,
      rotation: 0,
      zIndex: 1,
      opacity: input.hasSourceMedia ? 0.86 : 0.94,
      locked: false,
      visible: true,
      fillColor: '#FFFDF9',
      strokeColor: '#E5DFD5',
      strokeWidth: 4,
      borderRadius: 40,
      animation: { ...baseAnim, type: 'slide_up' },
    },
    {
      id: makeId('sh', seed, 21),
      type: 'shape',
      shapeType: 'line',
      x: 118,
      y: 1142,
      width: 140,
      height: 10,
      rotation: 0,
      zIndex: 2,
      opacity: 1,
      locked: false,
      visible: true,
      fillColor: accent,
      strokeWidth: 0,
      borderRadius: 4,
      animation: { ...baseAnim, type: 'slide_right', delaySec: 0.1 },
    },
    {
      id: makeId('tx', seed, 22),
      type: 'text',
      role: 'headline',
      text: headline,
      x: 118,
      y: 1178,
      width: 844,
      height: 160,
      rotation: 0,
      zIndex: 3,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: 'Playfair Display',
        fontSize: Math.round(62 * scaleBoost),
        fontWeight: 700,
        fontStyle: 'normal',
        color: '#231C16',
        textAlign: 'left',
        lineHeight: 1.1,
        letterSpacing: -0.5,
      },
      animation: { ...baseAnim, type: 'fade_in', delaySec: 0.15 },
    },
    {
      id: makeId('tx', seed, 23),
      type: 'text',
      role: 'body',
      text: body,
      x: 118,
      y: 1346,
      width: 820,
      height: 120,
      rotation: 0,
      zIndex: 4,
      opacity: 0.9,
      locked: false,
      visible: true,
      style: {
        fontFamily: 'Inter',
        fontSize: 34,
        fontWeight: 400,
        fontStyle: 'normal',
        color: '#5C4D42',
        textAlign: 'left',
        lineHeight: 1.3,
        letterSpacing: 0,
      },
      animation: { ...baseAnim, type: 'fade_in', delaySec: 0.25 },
    },
    {
      id: makeId('tx', seed, 24),
      type: 'text',
      role: 'cta',
      text: `${cta} →`,
      x: 118,
      y: 1492,
      width: 600,
      height: 68,
      rotation: 0,
      zIndex: 5,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: 'Inter',
        fontSize: 34,
        fontWeight: 700,
        fontStyle: 'normal',
        color: accent,
        textAlign: 'left',
        lineHeight: 1.2,
        letterSpacing: 0.5,
      },
      animation: { ...baseAnim, type: 'slide_right', delaySec: 0.35 },
    },
  ];

  const variations: AiDesignVariation[] = [
    {
      id: `var-editorial-${seed}`,
      name: 'Editorial Frame',
      rationale: 'Clean left-aligned hierarchy with generous breathing room inside safe zones.',
      style: input.style,
      backgroundColor: bgFrom,
      backgroundTreatment: {
        mode: 'gradient',
        gradientFrom: bgFrom,
        gradientTo: bgTo,
        gradientAngle: 155,
      },
      mediaFit: 'cover',
      layers: v1Layers,
    },
    {
      id: `var-spotlight-${seed}`,
      name: 'Centered Spotlight',
      rationale: 'High-impact centered headline with strong contrast pill CTA for fast scanning.',
      style: input.style,
      backgroundColor: bgTo,
      backgroundTreatment: {
        mode: 'gradient',
        gradientFrom: bgTo,
        gradientTo: bgFrom,
        gradientAngle: 180,
      },
      mediaFit: 'cover',
      layers: v2Layers,
    },
    {
      id: `var-magazine-${seed}`,
      name: 'Magazine Lower-Third',
      rationale: 'Keeps the upper 60% of your media completely unobstructed with a crisp editorial card below.',
      style: input.style,
      backgroundColor: bgFrom,
      backgroundTreatment: {
        mode: 'solid',
      },
      mediaFit: 'cover',
      layers: v3Layers,
    },
  ];

  return {
    variations,
    suggestedCopy: { headline, body, cta },
  };
}

const CopyOnlySchema = z.object({
  headline: z.string().min(1).max(140),
  body: z.string().min(1).max(260),
  cta: z.string().min(1).max(60),
});

export async function generateStoryDesigns(
  input: GenerateStoryDesignsInput
): Promise<{
  variations: AiDesignVariation[];
  suggestedCopy?: { headline: string; body: string; cta: string };
  source: 'ai' | 'template_fallback';
}> {
  const safeStyle = STORY_DESIGN_STYLES.includes(input.style) ? input.style : 'editorial';
  const normalizedInput: GenerateStoryDesignsInput = { ...input, style: safeStyle };

  const prompt = `You are a senior social media art director designing 3 DISTINCT editable vertical 9:16 Story layouts (${STORY_CANVAS_WIDTH}x${STORY_CANVAS_HEIGHT} px).

REQUIREMENTS:
- Keep ALL text and important elements inside Instagram/Facebook safe zones: x in [72, 1008], y in [260, 1620].
- Do NOT replace the user's photo/video — you are creating ONLY layout layer data (text & shape overlays) to sit on top of their media.
- The 3 variations MUST have meaningfully different layout geometry (e.g., Variation 1: top-left editorial frame, Variation 2: centered bold spotlight, Variation 3: bottom lower-third card).
- Allowed fontFamily values ONLY: ${STORY_FONT_FAMILIES.join(', ')}.
- Max 10 layers per variation. Valid hex colors only (#RRGGBB).
- Style requested: ${safeStyle}.
- User has uploaded media: ${input.hasSourceMedia ? `yes (${input.sourceMediaType})` : 'no (use tasteful gradient backgrounds)'}.
- Headline hint: ${sanitizeStoryText(input.headline || '', 140) || '(invent a concise compelling headline)'}
- Body hint: ${sanitizeStoryText(input.body || '', 260) || '(invent concise supporting copy under 16 words)'}
- CTA hint: ${sanitizeStoryText(input.cta || '', 60) || '(invent a short CTA under 4 words)'}
${input.refinement ? `- Refinement request: ${sanitizeStoryText(input.refinement, 160)}` : ''}
${input.brandColors?.primary ? `- Brand primary hex: ${input.brandColors.primary}` : ''}

Return strictly valid JSON matching the requested schema.`;

  try {
    const aiRes = await generateWithFallback(
      prompt,
      { temperature: 0.75, maxTokens: 3200 },
      AiDesignsResponseSchema
    );

    if (aiRes.ok) {
      const validated = AiDesignsResponseSchema.safeParse(aiRes.value);
      if (validated.success) {
        return {
          variations: validated.data.variations,
          suggestedCopy: validated.data.suggestedCopy,
          source: 'ai',
        };
      }
      logger.warn('AI Story designs failed Zod re-validation; using deterministic fallback', {
        issues: validated.error.issues.slice(0, 5),
      });
    } else {
      logger.warn('AI Story designs provider failed; using deterministic fallback', {
        error: aiRes.error.message,
      });
    }
  } catch (err) {
    logger.warn('AI Story designs threw unexpectedly; using deterministic fallback', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const fallback = buildDeterministicVariations(normalizedInput);
  return {
    variations: fallback.variations,
    suggestedCopy: fallback.suggestedCopy,
    source: 'template_fallback',
  };
}

export async function suggestStoryCopy(params: {
  topic: string;
  style: StoryDesignStyle;
}): Promise<{ headline: string; body: string; cta: string }> {
  const safeTopic = sanitizeStoryText(params.topic, 280).trim();
  const prompt = `Write concise, natural Instagram/Facebook Story copy in a ${params.style} tone for this topic: "${safeTopic}".
Return JSON with:
- headline: max 8 words, punchy hook
- body: max 18 words, crisp supporting line
- cta: max 4 words, action phrase (no fake links)`;

  try {
    const res = await generateWithFallback(
      prompt,
      { temperature: 0.7, maxTokens: 400 },
      CopyOnlySchema
    );
    if (res.ok) {
      return {
        headline: sanitizeStoryText(res.value.headline, 140),
        body: sanitizeStoryText(res.value.body, 260),
        cta: sanitizeStoryText(res.value.cta, 60),
      };
    }
  } catch {
    // Fallback below
  }

  return {
    headline: safeTopic.slice(0, 60) || 'Worth sharing today',
    body: 'A quick look behind the scenes — crafted to stand out in the feed.',
    cta: 'Check it out',
  };
}
