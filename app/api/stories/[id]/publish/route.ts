import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { STORY_DESTINATIONS } from '@/lib/stories/schemas';
import { publishStoryDraft } from '@/lib/stories/storyService';
import { logger } from '@/lib/logger';
import { getFeatureFlagsServer } from '@/lib/feature-flags-server';

export const maxDuration = 300;

const PublishBodySchema = z.object({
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
      { error: 'Stories publishing is currently disabled by administrator.', code: 'FEATURE_DISABLED' },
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
      { error: 'Editor permission required to publish Stories.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Invalid Story draft ID' }, { status: 400 });
  }

  const rawBody = await request.json().catch(() => ({}));
  const parsed = PublishBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid publish request' }, { status: 400 });
  }

  try {
    const result = await publishStoryDraft({
      workspaceId: auth.workspaceId,
      draftId: id,
      destinationFilter: parsed.data.destinationFilter,
    });

    logger.info('Story publish completed', {
      draftId: id,
      workspaceId: auth.workspaceId,
      status: result.status,
      jobCount: result.jobs.length,
    });

    return NextResponse.json({
      success: result.status === 'published' || result.status === 'partially_published',
      status: result.status,
      jobs: result.jobs,
      hasTransientFailure: result.hasTransientFailure,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Story publishing failed';
    return NextResponse.json(
      { error: msg },
      { status: msg.includes('not found') ? 404 : 400 }
    );
  }
}
