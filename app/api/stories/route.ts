import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAuth } from '@/lib/api/withAuth';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import {
  SelectedDestinationSchema,
  StoryBrandStyleSchema,
  StoryEngagementConfigSchema,
  StorySlideSchema,
  sanitizeStoryText,
} from '@/lib/stories/schemas';
import { createStoryDraft, listStoryDrafts } from '@/lib/stories/storyService';
import { getFeatureFlagsServer } from '@/lib/feature-flags-server';

export const dynamic = 'force-dynamic';

const CreateStoryBodySchema = z.object({
  title: z.string().max(160).optional(),
  selectedDestinations: z.array(SelectedDestinationSchema).max(10).optional(),
  brandStyle: StoryBrandStyleSchema.optional(),
  engagementConfig: StoryEngagementConfigSchema.optional(),
  slides: z.array(StorySlideSchema).max(15).optional(),
  isTemplate: z.boolean().optional(),
  templateName: z.string().max(120).optional().nullable(),
});

export const GET = withAuth(async (req: NextRequest, { workspaceId }) => {
  const templatesOnly = req.nextUrl.searchParams.get('templates') === '1';
  const drafts = await listStoryDrafts(workspaceId, { templatesOnly });
  return NextResponse.json({ success: true, drafts });
});

export const POST = withAuth(async (req: NextRequest, { userId, workspaceId }) => {
  const flags = await getFeatureFlagsServer();
  if (flags.stories_enabled === false) {
    return NextResponse.json(
      { error: 'Stories studio is currently disabled by administrator.', code: 'FEATURE_DISABLED' },
      { status: 403 }
    );
  }

  const roleCheck = await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin', 'editor']);
  if (!roleCheck.allowed) {
    return NextResponse.json(
      { error: 'Editor permission required to create Stories.' },
      { status: 403 }
    );
  }

  const rawBody = await req.json().catch(() => ({}));
  const parsed = CreateStoryBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid Story draft payload', details: parsed.error.issues.slice(0, 5) },
      { status: 400 }
    );
  }

  const draft = await createStoryDraft({
    workspaceId,
    userId,
    title: parsed.data.title ? sanitizeStoryText(parsed.data.title, 160) : 'Untitled Story',
    selectedDestinations: parsed.data.selectedDestinations,
    brandStyle: parsed.data.brandStyle,
    engagementConfig: parsed.data.engagementConfig,
    slides: parsed.data.slides,
    isTemplate: parsed.data.isTemplate,
    templateName: parsed.data.templateName
      ? sanitizeStoryText(parsed.data.templateName, 120)
      : null,
  });

  return NextResponse.json({ success: true, draft }, { status: 201 });
});
