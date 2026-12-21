import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { queueService } from '@/lib/services/QueueService';
import { STORY_DESTINATIONS } from '@/lib/stories/schemas';
import { getStoryDraftById, scheduleStoryDraft } from '@/lib/stories/storyService';
import { getFeatureFlagsServer } from '@/lib/feature-flags-server';

const ScheduleBodySchema = z.object({
  scheduledAt: z.string().datetime(),
  destinationFilter: z.array(z.enum(STORY_DESTINATIONS)).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getCurrentAuth(request);
  if (!auth?.userId || !auth?.workspaceId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const flags = await getFeatureFlagsServer();
  if (flags.stories_enabled === false) {
    return NextResponse.json(
      { error: 'Stories scheduling is currently disabled by administrator.', code: 'FEATURE_DISABLED' },
      { status: 403 }
    );
  }

  const roleCheck = await requireWorkspaceRole(auth.userId, auth.workspaceId, [
    'owner',
    'admin',
    'editor',
  ]);
  if (!roleCheck.allowed) {
    return NextResponse.json(
      { error: 'Editor permission required to schedule Stories.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Invalid Story draft ID' }, { status: 400 });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = ScheduleBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'A valid future ISO scheduledAt timestamp is required.' },
      { status: 400 }
    );
  }

  try {
    const scheduledAt = new Date(parsed.data.scheduledAt);
    const { draft, qstashMessageId } = await scheduleStoryDraft({
      workspaceId: auth.workspaceId,
      draftId: id,
      scheduledAt,
      destinationFilter: parsed.data.destinationFilter,
    });
    return NextResponse.json({
      success: true,
      draft,
      qstashMessageId,
      deliveryMode: qstashMessageId ? 'qstash' : 'cron_fallback',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to schedule Story';
    return NextResponse.json(
      { error: msg },
      { status: msg.includes('not found') ? 404 : 400 }
    );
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
  const existing = await getStoryDraftById(auth.workspaceId, id);
  if (!existing) {
    return NextResponse.json({ error: 'Story draft not found' }, { status: 404 });
  }

  if (existing.qstashMessageId) {
    await queueService.cancelScheduledTask(existing.qstashMessageId).catch(() => {});
  }

  await supabaseAdmin
    .from('story_drafts')
    .update({
      status: 'draft',
      scheduled_at: null,
      qstash_message_id: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('workspace_id', auth.workspaceId);

  return NextResponse.json({ success: true });
}
