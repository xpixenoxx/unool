import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAuth } from '@/lib/api/withAuth';
import { STORY_DESIGN_STYLES, STORY_FONT_FAMILIES, HexColorSchema } from '@/lib/stories/schemas';
import { generateStoryDesigns, suggestStoryCopy } from '@/lib/stories/aiDesignGenerator';

const DesignRequestSchema = z.object({
  mode: z.enum(['designs', 'copy']).default('designs'),
  style: z.enum(STORY_DESIGN_STYLES).default('editorial'),
  topic: z.string().max(280).optional(),
  headline: z.string().max(140).optional(),
  body: z.string().max(280).optional(),
  cta: z.string().max(60).optional(),
  hasSourceMedia: z.boolean().default(false),
  sourceMediaType: z.enum(['image', 'video', 'none']).default('none'),
  refinement: z.string().max(160).optional(),
  brandColors: z
    .object({
      primary: HexColorSchema.optional(),
      secondary: HexColorSchema.optional(),
      background: HexColorSchema.optional(),
    })
    .optional(),
  brandFont: z.enum(STORY_FONT_FAMILIES).optional(),
  seed: z.number().int().optional(),
});

export const POST = withAuth(async (req: NextRequest) => {
  const rawBody = await req.json().catch(() => null);
  const parsed = DesignRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid design generation request', details: parsed.error.issues.slice(0, 4) },
      { status: 400 }
    );
  }

  if (parsed.data.mode === 'copy') {
    const copy = await suggestStoryCopy({
      topic: parsed.data.topic || parsed.data.headline || '',
      style: parsed.data.style,
    });
    return NextResponse.json({ success: true, suggestedCopy: copy });
  }

  const result = await generateStoryDesigns({
    style: parsed.data.style,
    headline: parsed.data.headline,
    body: parsed.data.body,
    cta: parsed.data.cta,
    hasSourceMedia: parsed.data.hasSourceMedia,
    sourceMediaType: parsed.data.sourceMediaType,
    refinement: parsed.data.refinement,
    brandColors: parsed.data.brandColors,
    brandFont: parsed.data.brandFont,
    seed: parsed.data.seed,
  });

  return NextResponse.json({
    success: true,
    variations: result.variations,
    suggestedCopy: result.suggestedCopy,
    source: result.source,
  });
});
