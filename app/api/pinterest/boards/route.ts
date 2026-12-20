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

export async function GET(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const workspaceId = searchParams.get('workspaceId') || auth.workspaceId;
    if (!workspaceId) {
      return NextResponse.json({ error: 'Workspace ID required' }, { status: 400 });
    }

    const roleCheck = await requireWorkspaceRole(auth.userId, workspaceId, ['owner', 'admin', 'editor', 'viewer']);
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const connectionId = searchParams.get('connectionId') || undefined;
    const bookmark = searchParams.get('bookmark') || undefined;

    const result = await withPinterestConnection({ workspaceId, connectionId }, (accessToken) =>
      pinterestAdapter.listBoards(accessToken, bookmark)
    );

    return NextResponse.json({ boards: result.items, bookmark: result.bookmark ?? null });
  } catch (err) {
    logger.warn('GET /api/pinterest/boards failed', { error: err });
    return mapPinterestError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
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

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return NextResponse.json({ error: 'Board name is required' }, { status: 400 });
    }
    if (name.length > 50) {
      return NextResponse.json({ error: 'Board name must be 50 characters or fewer' }, { status: 400 });
    }

    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim().slice(0, 500)
        : undefined;

    const privacy: PinterestBoardPrivacy = VALID_PRIVACY.has(body.privacy) ? body.privacy : 'PUBLIC';
    const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : undefined;

    const board = await withPinterestConnection({ workspaceId, connectionId }, (accessToken) =>
      pinterestAdapter.createBoard(accessToken, { name, description, privacy })
    );

    return NextResponse.json({ board }, { status: 201 });
  } catch (err) {
    logger.warn('POST /api/pinterest/boards failed', { error: err });
    return mapPinterestError(err);
  }
}
