import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { pinterestAdapter } from '@/lib/platforms/PinterestAdapter';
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
    const boardId = searchParams.get('boardId') || undefined;
    const bookmark = searchParams.get('bookmark') || undefined;

    const result = await withPinterestConnection({ workspaceId, connectionId }, (accessToken) =>
      pinterestAdapter.listPins(accessToken, { boardId, bookmark })
    );

    return NextResponse.json({ pins: result.items, bookmark: result.bookmark ?? null });
  } catch (err) {
    logger.warn('GET /api/pinterest/pins failed', { error: err });
    return mapPinterestError(err);
  }
}
