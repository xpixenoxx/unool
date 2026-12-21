import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { createStoryDraft, getStoryDraftById } from '@/lib/stories/storyService';
import { sanitizeStoryText } from '@/lib/stories/schemas';

export async function POST(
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
  const source = await getStoryDraftById(auth.workspaceId, id);
  if (!source) {
    return NextResponse.json({ error: 'Story draft not found' }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    asTemplate?: boolean;
    templateName?: string;
    title?: string;
  };

  const asTemplate = Boolean(body.asTemplate);
  const newTitle = body.title
    ? sanitizeStoryText(body.title, 160)
    : asTemplate
      ? sanitizeStoryText(body.templateName || `${source.title} Template`, 160)
      : `${source.title} (Copy)`.slice(0, 160);

  const duplicate = await createStoryDraft({
    workspaceId: auth.workspaceId,
    userId: auth.userId,
    title: newTitle,
    selectedDestinations: asTemplate ? [] : source.selectedDestinations,
    brandStyle: source.brandStyle,
    isTemplate: asTemplate,
    templateName: asTemplate ? sanitizeStoryText(body.templateName || newTitle, 120) : null,
    slides: source.slides.map((s, idx) => ({
      ...s,
      id: `slide-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      orderIndex: idx,
      renderedAssetId: asTemplate ? null : s.renderedAssetId,
      renderedUrl: asTemplate ? null : s.renderedUrl,
      renderedMimeType: asTemplate ? null : s.renderedMimeType,
      renderStatus: asTemplate ? 'idle' : s.renderStatus,
      renderError: null,
    })),
  });

  return NextResponse.json({ success: true, draft: duplicate }, { status: 201 });
}
