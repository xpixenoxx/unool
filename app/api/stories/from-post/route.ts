import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAuth } from '@/lib/api/withAuth';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { createStoryDraftFromPost } from '@/lib/stories/storyService';

const BodySchema = z.object({
  postId: z.string().uuid(),
});

export const POST = withAuth(async (req: NextRequest, { userId, workspaceId }) => {
  const roleCheck = await requireWorkspaceRole(userId, workspaceId, ['owner', 'admin', 'editor']);
  if (!roleCheck.allowed) {
    return NextResponse.json({ error: 'Editor permission required' }, { status: 403 });
  }

  const rawBody = await req.json().catch(() => null);
  const parsed = BodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Valid postId UUID is required' }, { status: 400 });
  }

  try {
    const draft = await createStoryDraftFromPost(workspaceId, userId, parsed.data.postId);
    return NextResponse.json({ success: true, draft }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to convert post into Story draft';
    return NextResponse.json({ error: msg }, { status: msg.includes('not found') ? 404 : 500 });
  }
});
