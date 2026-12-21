import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { syncWorkspaceAccountInsights } from '@/lib/services/analytics/syncAccountInsights';
import { syncWorkspaceEngagement } from '@/lib/services/analytics/syncEngagement';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_WORKSPACES_PER_RUN = 25;

function timingSafeCompare(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function authorizeCronRequest(request: NextRequest): { ok: true } | NextResponse {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (!cronSecret) {
    if (isProd) {
      return NextResponse.json(
        { error: 'CRON_SECRET is not configured in production' },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const authHeader = request.headers.get('authorization')?.trim() || '';
  const expectedHeader = `Bearer ${cronSecret}`;
  if (!timingSafeCompare(expectedHeader, authHeader)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  return { ok: true };
}

async function handleAnalyticsSnapshotsCron(request: NextRequest): Promise<NextResponse> {
  const authResult = authorizeCronRequest(request);
  if (authResult instanceof NextResponse) return authResult;

  try {
    const { data: activeConns, error: connErr } = await supabaseAdmin
      .from('platform_connections')
      .select('workspace_id')
      .eq('status', 'connected')
      .limit(500);

    if (connErr) {
      logger.error('Analytics snapshots cron failed to list connections', {
        error: new Error(connErr.message),
      });
      return NextResponse.json({ error: 'Failed to list connected workspaces' }, { status: 500 });
    }

    const uniqueWorkspaces = Array.from(
      new Set((activeConns || []).map((r: { workspace_id: string }) => r.workspace_id).filter(Boolean))
    ).slice(0, MAX_WORKSPACES_PER_RUN);

    const totals = {
      workspacesProcessed: 0,
      accountsSynced: 0,
      accountsFailed: 0,
      nativeMediaSynced: 0,
      postsSynced: 0,
    };

    for (const workspaceId of uniqueWorkspaces) {
      try {
        const [acctRes, engRes] = await Promise.allSettled([
          syncWorkspaceAccountInsights(workspaceId, {
            forceRefresh: true,
            maxAccounts: 8,
            includeRecentMedia: true,
            lookbackDays: 7,
          }),
          syncWorkspaceEngagement(workspaceId, {
            maxPosts: 15,
            forceRefresh: false,
          }),
        ]);

        if (acctRes.status === 'fulfilled') {
          totals.accountsSynced += acctRes.value.accountsSynced;
          totals.accountsFailed += acctRes.value.accountsFailed;
          totals.nativeMediaSynced += acctRes.value.nativeMediaSynced;
        }
        if (engRes.status === 'fulfilled') {
          totals.postsSynced += engRes.value.syncedCount;
        }
        totals.workspacesProcessed++;
      } catch (wsErr) {
        logger.warn('Analytics snapshots cron failed for workspace', {
          workspaceId,
          error: wsErr instanceof Error ? wsErr.message : String(wsErr),
        });
      }
    }

    logger.info('Daily analytics snapshots cron completed', totals);

    return NextResponse.json({
      ok: true,
      ...totals,
      executedAt: new Date().toISOString(),
    });
  } catch (err) {
    logger.error('Daily analytics snapshots cron unexpected failure', {
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return handleAnalyticsSnapshotsCron(request);
}

export async function POST(request: NextRequest) {
  return handleAnalyticsSnapshotsCron(request);
}
