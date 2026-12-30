import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { logger } from '@/lib/logger';
import {
  POST_CONTEXT_REQUIRED_ERROR,
  getPostAutomationContext,
  listWorkspacePostContexts,
  upsertPostAutomationContext,
  validatePostContextForAutomation,
  verifyInstagramMediaOwnership,
} from '@/lib/services/automation/postContextService';

export const dynamic = 'force-dynamic';

// GET /api/instagram/post-contexts?workspaceId=xxx(&mediaId=yyy)
export async function GET(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const workspaceId = request.nextUrl.searchParams.get('workspaceId')?.trim();
    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess =
      workspaceId === auth.workspaceId || (await verifyWorkspaceAccess(auth.userId, workspaceId));
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const mediaId = request.nextUrl.searchParams.get('mediaId')?.trim();
    if (mediaId) {
      const lookup = await getPostAutomationContext({ workspaceId, mediaId, bypassCache: true });
      const record = lookup.ok ? lookup.record : lookup.record ?? null;
      return NextResponse.json({
        context: record,
      });
    }

    const contexts = await listWorkspacePostContexts(workspaceId);
    return NextResponse.json({ contexts });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/instagram/post-contexts error', { error: err });
    return NextResponse.json({ error: 'Failed to load post contexts' }, { status: 500 });
  }
}

async function handleUpsert(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const { workspaceId, platformMediaId, postContext, automationEnabled } = body as {
      workspaceId?: string;
      platformMediaId?: string;
      postContext?: string;
      automationEnabled?: boolean;
    };

    const cleanWorkspaceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    const cleanMediaId = typeof platformMediaId === 'string' ? platformMediaId.trim() : '';

    if (!cleanWorkspaceId) {
      return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });
    }
    if (!cleanMediaId) {
      return NextResponse.json({ error: 'platformMediaId required' }, { status: 400 });
    }

    const hasAccess =
      cleanWorkspaceId === auth.workspaceId ||
      (await verifyWorkspaceAccess(auth.userId, cleanWorkspaceId));
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const enabled = Boolean(automationEnabled);
    const validation = validatePostContextForAutomation(postContext, enabled);
    if (!validation.valid) {
      return NextResponse.json(
        {
          error: validation.error,
          code:
            validation.error === POST_CONTEXT_REQUIRED_ERROR
              ? 'POST_CONTEXT_REQUIRED'
              : 'INVALID_POST_CONTEXT',
        },
        { status: 400 }
      );
    }

    const ownership = await verifyInstagramMediaOwnership({
      workspaceId: cleanWorkspaceId,
      mediaId: cleanMediaId,
    });
    if (!ownership.owned) {
      return NextResponse.json(
        {
          error: 'You can only manage post context for Instagram posts belonging to your connected account.',
          code: 'MEDIA_OWNERSHIP_DENIED',
        },
        { status: 403 }
      );
    }

    const context = await upsertPostAutomationContext({
      workspaceId: cleanWorkspaceId,
      userId: auth.userId,
      socialAccountId: ownership.socialAccountId,
      platformMediaId: cleanMediaId,
      postContext: validation.trimmedContext,
      automationEnabled: enabled,
    });

    return NextResponse.json({ success: true, context });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('PUT /api/instagram/post-contexts error', { error: err });
    return NextResponse.json({ error: err.message || 'Failed to save post context' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  return handleUpsert(request);
}

export async function POST(request: NextRequest) {
  return handleUpsert(request);
}
