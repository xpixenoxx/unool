import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FREE_RETENTION_DAYS = 90;
const PAID_RETENTION_DAYS = 365;
const BATCH_SIZE = 100;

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

function isMissingTableError(error: { code?: string | null; message?: string | null } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    Boolean(error.message && /does not exist|schema cache/i.test(error.message))
  );
}

async function purgeTableForWorkspaces(
  table: string,
  timestampColumn: string,
  workspaceIds: string[],
  cutoffIso: string
): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  let totalPurged = 0;

  for (let i = 0; i < workspaceIds.length; i += BATCH_SIZE) {
    const chunk = workspaceIds.slice(i, i + BATCH_SIZE);
    const { data, error } = await supabaseAdmin
      .from(table)
      .delete()
      .in('workspace_id', chunk)
      .lt(timestampColumn, cutoffIso)
      .select('id');

    if (error) {
      if (isMissingTableError(error)) {
        return totalPurged;
      }
      logger.warn(`DPDP retention purge query failed for ${table}`, {
        table,
        error: new Error(error.message),
      });
      continue;
    }

    totalPurged += Array.isArray(data) ? data.length : 0;
  }

  return totalPurged;
}

async function handleDpdpPurge(request: NextRequest): Promise<NextResponse> {
  const authResult = authorizeCronRequest(request);
  if (authResult instanceof NextResponse) return authResult;

  const now = Date.now();
  const freeCutoffIso = new Date(now - FREE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const paidCutoffIso = new Date(now - PAID_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const purged = {
    workspace_contacts: 0,
    instagram_dm_logs: 0,
    instagram_comment_logs: 0,
    profile_leads: 0,
  };

  try {
    const { data: workspaces, error: wsErr } = await supabaseAdmin
      .from('workspaces')
      .select('id, plan');

    if (wsErr) {
      logger.error('DPDP purge failed to list workspaces', { error: new Error(wsErr.message) });
      return NextResponse.json({ error: 'Failed to load workspaces' }, { status: 500 });
    }

    const freeWorkspaceIds: string[] = [];
    const paidWorkspaceIds: string[] = [];

    for (const ws of (workspaces || []) as Array<{ id: string; plan?: string | null }>) {
      const normalized = (ws.plan || 'spark').toLowerCase().trim();
      if (normalized === 'spark' || normalized === 'free') {
        freeWorkspaceIds.push(ws.id);
      } else {
        paidWorkspaceIds.push(ws.id);
      }
    }

    const freeResults = await Promise.all([
      purgeTableForWorkspaces('workspace_contacts', 'last_interaction_at', freeWorkspaceIds, freeCutoffIso),
      purgeTableForWorkspaces('instagram_dm_logs', 'created_at', freeWorkspaceIds, freeCutoffIso),
      purgeTableForWorkspaces('instagram_comment_logs', 'created_at', freeWorkspaceIds, freeCutoffIso),
      purgeTableForWorkspaces('profile_leads', 'created_at', freeWorkspaceIds, freeCutoffIso),
    ]);

    const paidResults = await Promise.all([
      purgeTableForWorkspaces('workspace_contacts', 'last_interaction_at', paidWorkspaceIds, paidCutoffIso),
      purgeTableForWorkspaces('instagram_dm_logs', 'created_at', paidWorkspaceIds, paidCutoffIso),
      purgeTableForWorkspaces('instagram_comment_logs', 'created_at', paidWorkspaceIds, paidCutoffIso),
      purgeTableForWorkspaces('profile_leads', 'created_at', paidWorkspaceIds, paidCutoffIso),
    ]);

    purged.workspace_contacts = freeResults[0] + paidResults[0];
    purged.instagram_dm_logs = freeResults[1] + paidResults[1];
    purged.instagram_comment_logs = freeResults[2] + paidResults[2];
    purged.profile_leads = freeResults[3] + paidResults[3];

    logger.info('DPDP retention purge completed', {
      freeWorkspaceCount: freeWorkspaceIds.length,
      paidWorkspaceCount: paidWorkspaceIds.length,
      purged,
    });

    return NextResponse.json({
      ok: true,
      retentionDays: { free: FREE_RETENTION_DAYS, paid: PAID_RETENTION_DAYS },
      purged,
      executedAt: new Date(now).toISOString(),
    });
  } catch (err) {
    logger.error('DPDP retention purge unexpected failure', {
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return handleDpdpPurge(request);
}

export async function POST(request: NextRequest) {
  return handleDpdpPurge(request);
}
