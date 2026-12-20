import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { syncWorkspaceEngagement } from '@/lib/services/analytics/syncEngagement';
import { scheduleService } from '@/lib/services/ScheduleService';
import {
  loadWorkspaceSignalAnalytics,
  parseSignalFilterSearchParams,
} from '@/lib/analytics/signalDataLoader';
import { logger } from '@/lib/logger';
import { isEdgeWorkerRuntime } from '@/lib/auth/password';

export const dynamic = 'force-dynamic';

// Prevent passive background self-heal from firing on every read poll (10-minute cooldown per workspace)
const PASSIVE_SYNC_COOLDOWN_MS = 10 * 60 * 1000;
const lastPassiveSyncByWorkspace = new Map<string, number>();

export async function GET(request: NextRequest) {
  const auth = await getCurrentAuth(request);
  if (!auth) {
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
  const shouldSync = syncParam === 'true';
  const shouldAutoSync = syncParam === 'auto';
  const isBackgroundPoll = request.nextUrl.searchParams.get('poll') === '1';
  let syncSummary = null;

  // Non-blocking background self-heal & passive sync on standard view load.
  // Skip on silent polls and inside Cloudflare Workers (where `after()` shares the 10ms CPU limit;
  // SignalClient invokes `?sync=auto` cleanly on load/poll when stale published metrics exist).
  if (!shouldSync && !shouldAutoSync && !isBackgroundPoll && !isEdgeWorkerRuntime()) {
    const now = Date.now();
    const lastPassiveAt = lastPassiveSyncByWorkspace.get(workspaceId) ?? 0;
    if (now - lastPassiveAt >= PASSIVE_SYNC_COOLDOWN_MS) {
      lastPassiveSyncByWorkspace.set(workspaceId, now);
      try {
        const { after } = await import('next/server');
        if (typeof after === 'function') {
          after(async () => {
            try {
              await scheduleService.processDueScheduledPosts(workspaceId);
              await syncWorkspaceEngagement(workspaceId, { maxPosts: 35, forceRefresh: false });
            } catch {
              // Non-blocking background refresh
            }
          });
        }
      } catch {
        // Ignored outside Next request lifecycle (e.g. direct unit tests)
      }
    }
  } else if (shouldSync) {
    try {
      syncSummary = await syncWorkspaceEngagement(workspaceId, {
        maxPosts: isEdgeWorkerRuntime() ? 8 : 30,
        forceRefresh: true,
      });
    } catch (err) {
      logger.warn('Signal manual sync failed cleanly', {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } else if (shouldAutoSync) {
    try {
      syncSummary = await syncWorkspaceEngagement(workspaceId, {
        maxPosts: isEdgeWorkerRuntime() ? 6 : 16,
        forceRefresh: false,
        staleMs: 5 * 60 * 1000,
      });
    } catch (err) {
      logger.warn('Signal auto sync failed cleanly', {
        workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  try {
    const filters = parseSignalFilterSearchParams(request.nextUrl.searchParams);
    const { analytics } = await loadWorkspaceSignalAnalytics(workspaceId, filters);

    return NextResponse.json(
      {
        ...analytics,
        syncSummary: syncSummary
          ? {
              syncedCount: syncSummary.syncedCount,
              failedCount: syncSummary.failedCount,
              skippedCount: syncSummary.skippedCount,
              unsupportedCount: syncSummary.unsupportedCount,
              expiredTokenCount: syncSummary.expiredTokenCount,
              rateLimitedCount: syncSummary.rateLimitedCount,
              errors: syncSummary.errors.slice(0, 10),
            }
          : null,
      },
      shouldSync || shouldAutoSync
        ? {
            headers: {
              'Cache-Control': 'no-store, no-cache, must-revalidate',
            },
          }
        : undefined
    );
  } catch (err) {
    logger.error('Failed to compute Signal analytics', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: 'Failed to load Signal analytics' },
      { status: 500 }
    );
  }
}
