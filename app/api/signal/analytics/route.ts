import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { syncWorkspaceEngagement } from '@/lib/services/analytics/syncEngagement';
import { syncWorkspaceAccountInsights, type AccountSyncSummary } from '@/lib/services/analytics/syncAccountInsights';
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
  const isAudienceView = request.nextUrl.searchParams.get('view') === 'audience';
  let syncSummary = null;
  let accountSyncSummary: AccountSyncSummary | null = null;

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
              await Promise.allSettled([
                syncWorkspaceEngagement(workspaceId, { maxPosts: 35, forceRefresh: false }),
                syncWorkspaceAccountInsights(workspaceId, {
                  maxAccounts: 6,
                  forceRefresh: false,
                  includeRecentMedia: false,
                  staleMs: 10 * 60 * 1000,
                }),
              ]);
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
    const isEdge = isEdgeWorkerRuntime();
    const [engRes, acctRes] = await Promise.allSettled([
      syncWorkspaceEngagement(workspaceId, {
        maxPosts: isEdge ? 8 : 30,
        forceRefresh: true,
      }),
      syncWorkspaceAccountInsights(workspaceId, {
        maxAccounts: isEdge ? 6 : 12,
        forceRefresh: true,
        includeRecentMedia: !isAudienceView,
        lookbackDays: 28,
      }),
    ]);
    if (engRes.status === 'fulfilled') {
      syncSummary = engRes.value;
    } else {
      logger.warn('Signal manual post sync failed cleanly', {
        workspaceId,
        error: engRes.reason instanceof Error ? engRes.reason.message : String(engRes.reason),
      });
    }
    if (acctRes.status === 'fulfilled') {
      accountSyncSummary = acctRes.value;
    } else {
      logger.warn('Signal manual account sync failed cleanly', {
        workspaceId,
        error: acctRes.reason instanceof Error ? acctRes.reason.message : String(acctRes.reason),
      });
    }
  } else if (shouldAutoSync) {
    const isEdge = isEdgeWorkerRuntime();
    const [engRes, acctRes] = await Promise.allSettled([
      syncWorkspaceEngagement(workspaceId, {
        maxPosts: isEdge ? 6 : 16,
        forceRefresh: false,
        staleMs: 5 * 60 * 1000,
      }),
      syncWorkspaceAccountInsights(workspaceId, {
        maxAccounts: isEdge ? 4 : 8,
        forceRefresh: false,
        includeRecentMedia: false,
        staleMs: 5 * 60 * 1000,
      }),
    ]);
    if (engRes.status === 'fulfilled') {
      syncSummary = engRes.value;
    } else {
      logger.warn('Signal auto sync failed cleanly', {
        workspaceId,
        error: engRes.reason instanceof Error ? engRes.reason.message : String(engRes.reason),
      });
    }
    if (acctRes.status === 'fulfilled') {
      accountSyncSummary = acctRes.value;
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
        accountSyncSummary,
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
