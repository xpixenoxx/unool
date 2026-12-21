import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { logger } from '@/lib/logger';
import {
  loadWorkspaceSignalStories,
  syncWorkspaceStoryInsights,
} from '@/lib/stories/storyAnalytics';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = await getCurrentAuth(request);
  if (!auth?.userId || !auth?.workspaceId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const requestedWorkspaceId = request.nextUrl.searchParams.get('workspaceId');
  let workspaceId = auth.workspaceId;

  if (requestedWorkspaceId && requestedWorkspaceId !== auth.workspaceId) {
    const allowed = await verifyWorkspaceAccess(auth.userId, requestedWorkspaceId);
    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    workspaceId = requestedWorkspaceId;
  }

  const syncParam = request.nextUrl.searchParams.get('sync');
  let syncSummary = null;

  if (syncParam === 'true') {
    syncSummary = await syncWorkspaceStoryInsights(workspaceId, {
      forceRefresh: true,
      maxJobs: 10,
    });
  } else if (syncParam === 'auto') {
    syncSummary = await syncWorkspaceStoryInsights(workspaceId, {
      forceRefresh: false,
      maxJobs: 6,
      staleMs: 5 * 60 * 1000,
    });
  }

  try {
    const sp = request.nextUrl.searchParams;
    const payload = await loadWorkspaceSignalStories(workspaceId, {
      range: sp.get('range') || 'all',
      status: sp.get('status') || 'all',
      destination: sp.get('destination') || 'all',
      search: sp.get('search') || '',
      sort: sp.get('sort') || 'newest',
    });

    return NextResponse.json(
      {
        ...payload,
        syncSummary,
      },
      syncParam === 'true' || syncParam === 'auto'
        ? { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } }
        : undefined
    );
  } catch (err) {
    logger.error('Failed to load Signal stories', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: 'Failed to load Stories history' }, { status: 500 });
  }
}
