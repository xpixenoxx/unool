import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { runScheduledDailyWinsDigests } from '@/lib/services/automation/dailyWinsDigest';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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

/**
 * GET / POST /api/cron/daily-wins-digest
 * Morning "While You Slept" SignalDM Wins Digest via Resend.
 * Protected by fail-closed timing-safe CRON_SECRET bearer header.
 * Supports optional ?force=1 to bypass the workspace's daily_digest_hour check.
 */
async function handleDailyWinsDigestCron(request: NextRequest): Promise<NextResponse> {
  const authResult = authorizeCronRequest(request);
  if (authResult instanceof NextResponse) return authResult;

  const forceSchedule = request.nextUrl.searchParams.get('force') === '1';

  try {
    const result = await runScheduledDailyWinsDigests({ forceSchedule });

    if (!result.ok) {
      if (result.reason === 'RESEND_API_KEY not configured') {
        return NextResponse.json(
          { ok: false, skipped: true, reason: result.reason },
          { status: 503 }
        );
      }
      return NextResponse.json(
        { error: result.error || 'Digest run failed' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      success: true,
      checked: result.checked,
      sent: result.sent,
      skipped: result.skipped,
      skippedNotDue: result.skippedNotDue,
      skippedNoActivity: result.skippedNoActivity,
      skippedAlreadySent: result.skippedAlreadySent,
      failed: result.failed,
      executedAt: result.executedAt,
    });
  } catch (error) {
    logger.error('daily-wins-digest cron error', {
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return NextResponse.json({ error: 'Digest run failed' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return handleDailyWinsDigestCron(request);
}

export async function POST(request: NextRequest) {
  return handleDailyWinsDigestCron(request);
}
