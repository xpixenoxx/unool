import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { pinterestAdapter } from '@/lib/platforms/PinterestAdapter';
import { isValidHttpUrl } from '@/lib/platforms/pinterest/options';
import {
  withPinterestConnection,
  PinterestConnectionNotFoundError,
  PinterestTokenDecryptError,
} from '@/lib/platforms/pinterest/connectionHelper';
import { TokenExpiredError } from '@/lib/utils/retry';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

function mapPinterestError(err: unknown): NextResponse {
  if (err instanceof PinterestConnectionNotFoundError) {
    return NextResponse.json({ error: err.message, code: 'NO_CONNECTION' }, { status: 404 });
  }
  if (err instanceof PinterestTokenDecryptError || err instanceof TokenExpiredError) {
    return NextResponse.json({ error: err.message, code: 'TOKEN_EXPIRED' }, { status: 401 });
  }
  const message = err instanceof Error ? err.message : 'Pinterest request failed';
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ pinId: string }> }
) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { pinId } = await context.params;
    if (!pinId?.trim()) {
      return NextResponse.json({ error: 'Pin ID is required' }, { status: 400 });
    }

    const body = await request.json();
    const workspaceId = (typeof body.workspaceId === 'string' && body.workspaceId.trim()) || auth.workspaceId;
    if (!workspaceId) {
      return NextResponse.json({ error: 'Workspace ID required' }, { status: 400 });
    }

    const roleCheck = await requireWorkspaceRole(auth.userId, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const updates: { title?: string; description?: string; link?: string; altText?: string; boardId?: string } = {};
    if (typeof body.title === 'string') updates.title = body.title.trim().slice(0, 100);
    if (typeof body.description === 'string') updates.description = body.description.trim().slice(0, 800);
    if (typeof body.link === 'string' && body.link.trim()) {
      if (!isValidHttpUrl(body.link.trim())) {
        return NextResponse.json({ error: 'Destination link must start with http:// or https://' }, { status: 400 });
      }
      updates.link = body.link.trim().slice(0, 2048);
    }
    if (typeof body.altText === 'string') updates.altText = body.altText.trim().slice(0, 500);
    if (typeof body.boardId === 'string' && body.boardId.trim()) updates.boardId = body.boardId.trim();

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'No fields provided to update' }, { status: 400 });
    }

    const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : undefined;

    const pin = await withPinterestConnection({ workspaceId, connectionId }, (accessToken) =>
      pinterestAdapter.updatePin(accessToken, pinId.trim(), updates)
    );

    return NextResponse.json({ pin });
  } catch (err) {
    logger.warn('PATCH /api/pinterest/pins/[pinId] failed', { error: err });
    return mapPinterestError(err);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ pinId: string }> }
) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { pinId } = await context.params;
    if (!pinId?.trim()) {
      return NextResponse.json({ error: 'Pin ID is required' }, { status: 400 });
    }

    const { searchParams } = new URL(request.url);
    const workspaceId = searchParams.get('workspaceId') || auth.workspaceId;
    if (!workspaceId) {
      return NextResponse.json({ error: 'Workspace ID required' }, { status: 400 });
    }

    const roleCheck = await requireWorkspaceRole(auth.userId, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const connectionId = searchParams.get('connectionId') || undefined;

    await withPinterestConnection({ workspaceId, connectionId }, (accessToken) =>
      pinterestAdapter.deletePost(accessToken, pinId.trim())
    );

    return NextResponse.json({ success: true });
  } catch (err) {
    logger.warn('DELETE /api/pinterest/pins/[pinId] failed', { error: err });
    return mapPinterestError(err);
  }
}
