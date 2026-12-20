import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { pinterestAdapter, type PinterestBoardPrivacy } from '@/lib/platforms/PinterestAdapter';
import {
  withPinterestConnection,
  PinterestConnectionNotFoundError,
  PinterestTokenDecryptError,
} from '@/lib/platforms/pinterest/connectionHelper';
import { TokenExpiredError } from '@/lib/utils/retry';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const VALID_PRIVACY = new Set<PinterestBoardPrivacy>(['PUBLIC', 'PROTECTED', 'SECRET']);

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
  context: { params: Promise<{ boardId: string }> }
) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { boardId } = await context.params;
    if (!boardId?.trim()) {
      return NextResponse.json({ error: 'Board ID is required' }, { status: 400 });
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

    const updates: { name?: string; description?: string; privacy?: PinterestBoardPrivacy } = {};
    if (typeof body.name === 'string') {
      const trimmed = body.name.trim();
      if (!trimmed || trimmed.length > 50) {
        return NextResponse.json({ error: 'Board name must be between 1 and 50 characters' }, { status: 400 });
      }
      updates.name = trimmed;
    }
    if (typeof body.description === 'string') {
      updates.description = body.description.trim().slice(0, 500);
    }
    if (body.privacy !== undefined) {
      if (!VALID_PRIVACY.has(body.privacy)) {
        return NextResponse.json({ error: 'Invalid board privacy value' }, { status: 400 });
      }
      updates.privacy = body.privacy;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'No fields provided to update' }, { status: 400 });
    }

    const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : undefined;

    const board = await withPinterestConnection({ workspaceId, connectionId }, (accessToken) =>
      pinterestAdapter.updateBoard(accessToken, boardId.trim(), updates)
    );

    return NextResponse.json({ board });
  } catch (err) {
    logger.warn('PATCH /api/pinterest/boards/[boardId] failed', { error: err });
    return mapPinterestError(err);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ boardId: string }> }
) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { boardId } = await context.params;
    if (!boardId?.trim()) {
      return NextResponse.json({ error: 'Board ID is required' }, { status: 400 });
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
      pinterestAdapter.deleteBoard(accessToken, boardId.trim())
    );

    return NextResponse.json({ success: true });
  } catch (err) {
    logger.warn('DELETE /api/pinterest/boards/[boardId] failed', { error: err });
    return mapPinterestError(err);
  }
}
