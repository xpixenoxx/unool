import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import { queueService } from '@/lib/services/QueueService';
import {
  SelectedDestinationSchema,
  StoryBrandStyleSchema,
  StoryEngagementConfigSchema,
  StorySlideSchema,
  sanitizeStoryText,
} from '@/lib/stories/schemas';
import { getStoryDraftById, updateStoryDraft } from '@/lib/stories/storyService';

export const dynamic = 'force-dynamic';

const UpdateStorySchema = z.object({
  title: z.string().min(1).max(160).optional(),
  selectedDestinations: z.array(SelectedDestinationSchema).max(10).optional(),
  brandStyle: StoryBrandStyleSchema.optional(),
  engagementConfig: StoryEngagementConfigSchema.optional(),
  isTemplate: z.boolean().optional(),
  templateName: z.string().max(120).optional().nullable(),
  slides: z.array(StorySlideSchema).min(1).max(15).optional(),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getCurrentAuth(request);
  if (!auth?.userId || !auth?.workspaceId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Invalid Story draft ID' }, { status: 400 });
  }

  try {
    const draft = await getStoryDraftById(auth.workspaceId, id);
    if (!draft) {
      return NextResponse.json({ error: 'Story draft not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, draft });
  } catch (err) {
    logger.error('GET /api/stories/[id] failed', {
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return NextResponse.json({ error: 'Failed to load Story draft' }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getCurrentAuth(request);
  if (!auth?.userId || !auth?.workspaceId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const roleCheck = await requireWorkspaceRole(auth.userId, auth.workspaceId, [
    'owner',
    'admin',
    'editor',
  ]);
  if (!roleCheck.allowed) {
    return NextResponse.json({ error: 'Editor permission required' }, { status: 403 });
  }

  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Invalid Story draft ID' }, { status: 400 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = UpdateStorySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid Story update payload', details: parsed.error.issues.slice(0, 6) },
      { status: 400 }
    );
  }

  try {
    const draft = await updateStoryDraft({
      workspaceId: auth.workspaceId,
      draftId: id,
      title: parsed.data.title ? sanitizeStoryText(parsed.data.title, 160) : undefined,
      selectedDestinations: parsed.data.selectedDestinations,
      brandStyle: parsed.data.brandStyle,
      engagementConfig: parsed.data.engagementConfig,
      isTemplate: parsed.data.isTemplate,
      templateName:
        parsed.data.templateName !== undefined
          ? parsed.data.templateName
            ? sanitizeStoryText(parsed.data.templateName, 120)
            : null
          : undefined,
      slides: parsed.data.slides,
    });
    return NextResponse.json({ success: true, draft });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update Story draft';
    const status = msg.includes('not found') ? 404 : msg.includes('Invalid layer') ? 400 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getCurrentAuth(request);
  if (!auth?.userId || !auth?.workspaceId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const roleCheck = await requireWorkspaceRole(auth.userId, auth.workspaceId, [
    'owner',
    'admin',
    'editor',
  ]);
  if (!roleCheck.allowed) {
    return NextResponse.json({ error: 'Editor permission required' }, { status: 403 });
  }

  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Invalid Story draft ID' }, { status: 400 });
  }

  const existing = await getStoryDraftById(auth.workspaceId, id);
  if (!existing) {
    return NextResponse.json({ error: 'Story draft not found' }, { status: 404 });
  }

  if (existing.qstashMessageId) {
    await queueService.cancelScheduledTask(existing.qstashMessageId).catch(() => {});
  }

  const { error } = await supabaseAdmin
    .from('story_drafts')
    .delete()
    .eq('id', id)
    .eq('workspace_id', auth.workspaceId);

  if (error) {
    logger.error('DELETE /api/stories/[id] failed', { error });
    return NextResponse.json({ error: 'Failed to delete Story draft' }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
