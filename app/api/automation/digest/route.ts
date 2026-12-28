import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import {
  computeDailyWinsSnapshot,
  normalizeDigestHour,
  resolveWorkspaceOwner,
  sendWorkspaceDailyDigest,
} from '@/lib/services/automation/dailyWinsDigest';

export const dynamic = 'force-dynamic';

/**
 * GET /api/automation/digest?workspaceId=xxx
 * Returns live 24h digest preview, schedule configuration, recipient email, and last sent timestamp.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const workspaceId = request.nextUrl.searchParams.get('workspaceId');
    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess =
      workspaceId === auth.workspaceId || (await verifyWorkspaceAccess(auth.userId, workspaceId));
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const [cfgRes, lastLogRes, owner, snapshot] = await Promise.all([
      supabaseAdmin
        .from('instagram_automation_config')
        .select('enabled, daily_digest_enabled, daily_digest_hour, active_hours_timezone')
        .eq('workspace_id', workspaceId)
        .maybeSingle(),
      supabaseAdmin
        .from('automation_notification_log')
        .select('created_at')
        .eq('workspace_id', workspaceId)
        .eq('notification_type', 'daily_digest')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      resolveWorkspaceOwner(workspaceId),
      computeDailyWinsSnapshot(workspaceId),
    ]);

    const cfg = cfgRes.data;

    return NextResponse.json({
      ok: true,
      emailConfigured: Boolean(config.RESEND_API_KEY || process.env.RESEND_API_KEY),
      enabled: Boolean(cfg?.enabled),
      dailyDigestEnabled: Boolean(cfg?.daily_digest_enabled),
      dailyDigestHour: normalizeDigestHour(cfg?.daily_digest_hour, 8),
      timezone: cfg?.active_hours_timezone || 'UTC',
      recipientEmail: owner?.email || null,
      lastSentAt: lastLogRes.data?.created_at || null,
      snapshot,
    });
  } catch (error) {
    logger.error('GET /api/automation/digest error', {
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * POST /api/automation/digest
 * Sends an immediate live 24h snapshot digest email to the workspace owner (does not consume the scheduled daily dedup slot).
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : null;
    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess =
      workspaceId === auth.workspaceId || (await verifyWorkspaceAccess(auth.userId, workspaceId));
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { data: cfg } = await supabaseAdmin
      .from('instagram_automation_config')
      .select('daily_digest_hour, active_hours_timezone')
      .eq('workspace_id', workspaceId)
      .maybeSingle();

    const result = await sendWorkspaceDailyDigest({
      workspaceId,
      mode: 'manual_test',
      dailyDigestHour: cfg?.daily_digest_hour,
      timezone: cfg?.active_hours_timezone,
    });

    if (result.status === 'sent') {
      return NextResponse.json({
        ok: true,
        sent: true,
        recipientEmail: result.recipientEmail,
        messageId: result.messageId,
        snapshot: result.snapshot,
      });
    }

    if (result.reason === 'resend_not_configured') {
      return NextResponse.json(
        { ok: false, error: 'Email delivery is not configured (RESEND_API_KEY missing).' },
        { status: 503 }
      );
    }

    if (result.reason === 'owner_email_missing') {
      return NextResponse.json(
        { ok: false, error: 'Workspace owner email could not be resolved.' },
        { status: 400 }
      );
    }

    return NextResponse.json(
      { ok: false, error: result.error || 'Failed to send digest email.' },
      { status: 502 }
    );
  } catch (error) {
    logger.error('POST /api/automation/digest error', {
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
