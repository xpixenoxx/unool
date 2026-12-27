import { supabaseAdmin } from '@/lib/supabase/admin';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { recordBudgetedNotification } from '@/lib/services/automation/notificationBudget';

export interface LocalClockInfo {
  timezone: string;
  localDate: string; // YYYY-MM-DD
  hour: number; // 0..23
  minute: number; // 0..59
}

export interface ExpiringBuyerLead {
  contactId: string;
  username: string;
  fullName: string | null;
  intentScore: number;
  isVip: boolean;
  email: string | null;
  phone: string | null;
  hoursRemaining: number;
  lastDmAt: string;
}

export interface RecentCapturedLead {
  contactId: string;
  username: string;
  email: string | null;
  phone: string | null;
  isVip: boolean;
  consentAt: string;
}

export interface DigestNextAction {
  priority: 'urgent' | 'high' | 'medium';
  title: string;
  subtitle: string;
  href: string;
}

export interface DailyWinsSnapshot {
  windowStartIso: string;
  windowEndIso: string;
  repliesSent24h: number;
  commentDmsSent24h: number;
  dmRepliesSent24h: number;
  dmsSent24h: number;
  leadsCaptured24h: number;
  clicks24h: number;
  followUnlocks24h: number;
  pendingTriageCount: number;
  activeCampaignsCount: number;
  totalActivity: number;
  expiringHotLeads: ExpiringBuyerLead[];
  recentCapturedLeads: RecentCapturedLead[];
  topNextAction: DigestNextAction | null;
}

export interface DigestDispatchResult {
  status: 'sent' | 'skipped' | 'failed';
  reason?: string;
  recipientEmail?: string;
  messageId?: string;
  error?: string;
  snapshot?: DailyWinsSnapshot;
  localDate?: string;
  timezone?: string;
}

export interface WorkspaceOwnerInfo {
  workspaceName: string;
  ownerId: string;
  email: string;
  fullName: string | null;
}

const DEFAULT_DIGEST_FROM = 'Unool SignalDM <digest@unool.co>';
const HOURS_24_MS = 24 * 60 * 60 * 1000;
const HOURS_16_MS = 16 * 60 * 60 * 1000;

export function normalizeDigestHour(value: unknown, fallback = 8): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(23, Math.floor(num)));
}

function formatClockParts(timezone: string, now: Date): LocalClockInfo {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const pick = (type: Intl.DateTimeFormatPartTypes, fallback: string) =>
    parts.find((p) => p.type === type)?.value || fallback;

  const year = pick('year', '1970');
  const month = pick('month', '01');
  const day = pick('day', '01');
  const rawHour = parseInt(pick('hour', '0'), 10);
  const rawMinute = parseInt(pick('minute', '0'), 10);
  const hour = Number.isFinite(rawHour) ? (rawHour === 24 ? 0 : rawHour) : 0;
  const minute = Number.isFinite(rawMinute) ? rawMinute : 0;

  return {
    timezone,
    localDate: `${year}-${month}-${day}`,
    hour,
    minute,
  };
}

export function resolveLocalClock(timezone?: string | null, now: Date = new Date()): LocalClockInfo {
  const candidate = (timezone || 'UTC').trim() || 'UTC';
  try {
    return formatClockParts(candidate, now);
  } catch {
    return formatClockParts('UTC', now);
  }
}

export function isWorkspaceDueForDigest(params: {
  dailyDigestHour?: number | null;
  timezone?: string | null;
  now?: Date;
}): LocalClockInfo & { due: boolean; targetHour: number } {
  const clock = resolveLocalClock(params.timezone, params.now ?? new Date());
  const targetHour = normalizeDigestHour(params.dailyDigestHour, 8);
  return {
    ...clock,
    targetHour,
    due: clock.hour === targetHour,
  };
}

export function resolveDigestFromAddress(): string {
  const configured =
    process.env.RESEND_DIGEST_FROM_EMAIL?.trim() || process.env.RESEND_FROM_EMAIL?.trim();
  if (!configured) return DEFAULT_DIGEST_FROM;
  if (configured.includes('<') && configured.includes('>')) return configured;
  return `Unool SignalDM <${configured}>`;
}

export function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function safeCount(
  label: string,
  workspaceId: string,
  query: PromiseLike<{ count?: number | null; error?: { message?: string } | null }>
): Promise<number> {
  try {
    const res = await query;
    if (res?.error) {
      logger.warn('Daily digest count query returned error', {
        workspaceId,
        label,
        error: res.error.message || String(res.error),
      });
      return 0;
    }
    return typeof res?.count === 'number' ? res.count : 0;
  } catch (err) {
    logger.warn('Daily digest count query threw', {
      workspaceId,
      label,
      error: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
}

async function safeRows<T>(
  label: string,
  workspaceId: string,
  query: PromiseLike<{ data?: T[] | null; error?: { message?: string } | null }>
): Promise<T[]> {
  try {
    const res = await query;
    if (res?.error) {
      logger.warn('Daily digest row query returned error', {
        workspaceId,
        label,
        error: res.error.message || String(res.error),
      });
      return [];
    }
    return Array.isArray(res?.data) ? res.data : [];
  } catch (err) {
    logger.warn('Daily digest row query threw', {
      workspaceId,
      label,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

interface RawExpiringContact {
  id: string;
  username?: string | null;
  full_name?: string | null;
  platform_user_id?: string | null;
  intent_score?: number | null;
  is_vip?: boolean | null;
  email?: string | null;
  phone?: string | null;
  last_dm_at?: string | null;
}

interface RawCapturedContact {
  id: string;
  username?: string | null;
  platform_user_id?: string | null;
  email?: string | null;
  phone?: string | null;
  is_vip?: boolean | null;
  consent_at?: string | null;
}

export async function computeDailyWinsSnapshot(
  workspaceId: string,
  now: Date = new Date()
): Promise<DailyWinsSnapshot> {
  const nowMs = now.getTime();
  const windowEndIso = now.toISOString();
  const windowStartIso = new Date(nowMs - HOURS_24_MS).toISOString();
  const sixteenHoursAgoIso = new Date(nowMs - HOURS_16_MS).toISOString();

  const [
    repliesSent24h,
    commentDmsSent24h,
    dmRepliesSent24h,
    followUnlocks24h,
    leadsCaptured24h,
    clicks24h,
    flaggedCommentsPending,
    flaggedDmsPending,
    activeCampaignsCount,
    rawExpiringLeads,
    rawRecentLeads,
  ] = await Promise.all([
    safeCount(
      'comment_auto_replies_24h',
      workspaceId,
      supabaseAdmin
        .from('instagram_comment_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('auto_replied', true)
        .gte('created_at', windowStartIso)
    ),
    safeCount(
      'comment_dms_sent_24h',
      workspaceId,
      supabaseAdmin
        .from('instagram_comment_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('dm_sent', true)
        .gte('created_at', windowStartIso)
    ),
    safeCount(
      'dm_auto_replies_24h',
      workspaceId,
      supabaseAdmin
        .from('instagram_dm_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('auto_replied', true)
        .gte('created_at', windowStartIso)
    ),
    safeCount(
      'follow_unlocks_24h',
      workspaceId,
      supabaseAdmin
        .from('instagram_dm_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('follow_verified', true)
        .gte('created_at', windowStartIso)
    ),
    safeCount(
      'leads_captured_24h',
      workspaceId,
      supabaseAdmin
        .from('workspace_contacts')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .gte('consent_at', windowStartIso)
        .or('email.not.is.null,phone.not.is.null')
    ),
    safeCount(
      'clicks_24h',
      workspaceId,
      supabaseAdmin
        .from('tracked_link_clicks')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .gte('clicked_at', windowStartIso)
    ),
    safeCount(
      'flagged_comments_pending',
      workspaceId,
      supabaseAdmin
        .from('instagram_flagged_comments')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('status', 'pending')
    ),
    safeCount(
      'flagged_dms_pending',
      workspaceId,
      supabaseAdmin
        .from('instagram_flagged_dms')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('status', 'pending')
    ),
    safeCount(
      'active_campaigns',
      workspaceId,
      supabaseAdmin
        .from('instagram_campaigns')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('is_active', true)
    ),
    safeRows<RawExpiringContact>(
      'expiring_hot_leads',
      workspaceId,
      supabaseAdmin
        .from('workspace_contacts')
        .select('id, username, full_name, platform_user_id, intent_score, is_vip, email, phone, last_dm_at')
        .eq('workspace_id', workspaceId)
        .gte('last_dm_at', windowStartIso)
        .lte('last_dm_at', sixteenHoursAgoIso)
        .or('intent_score.gte.55,is_vip.eq.true')
        .order('last_dm_at', { ascending: true })
        .limit(8)
    ),
    safeRows<RawCapturedContact>(
      'recent_captured_leads',
      workspaceId,
      supabaseAdmin
        .from('workspace_contacts')
        .select('id, username, platform_user_id, email, phone, is_vip, consent_at')
        .eq('workspace_id', workspaceId)
        .gte('consent_at', windowStartIso)
        .or('email.not.is.null,phone.not.is.null')
        .order('consent_at', { ascending: false })
        .limit(5)
    ),
  ]);

  const expiringHotLeads: ExpiringBuyerLead[] = [];
  for (const c of rawExpiringLeads) {
    if (!c.last_dm_at) continue;
    const lastDmMs = Date.parse(c.last_dm_at);
    if (!Number.isFinite(lastDmMs)) continue;
    const hoursRemaining = Math.round(((HOURS_24_MS - (nowMs - lastDmMs)) / 3600000) * 10) / 10;
    if (hoursRemaining > 0 && hoursRemaining <= 8) {
      expiringHotLeads.push({
        contactId: c.id,
        username: c.username || c.platform_user_id || 'follower',
        fullName: c.full_name ?? null,
        intentScore: Number(c.intent_score || 0),
        isVip: Boolean(c.is_vip),
        email: c.email ?? null,
        phone: c.phone ?? null,
        hoursRemaining,
        lastDmAt: c.last_dm_at,
      });
    }
  }
  expiringHotLeads.sort((a, b) => a.hoursRemaining - b.hoursRemaining);

  const recentCapturedLeads: RecentCapturedLead[] = rawRecentLeads
    .filter((c) => Boolean(c.consent_at && (c.email || c.phone)))
    .map((c) => ({
      contactId: c.id,
      username: c.username || c.platform_user_id || 'follower',
      email: c.email ?? null,
      phone: c.phone ?? null,
      isVip: Boolean(c.is_vip),
      consentAt: c.consent_at as string,
    }));

  const dmsSent24h = commentDmsSent24h + dmRepliesSent24h;
  const pendingTriageCount = flaggedCommentsPending + flaggedDmsPending;
  const totalActivity =
    repliesSent24h + dmsSent24h + leadsCaptured24h + clicks24h + followUnlocks24h;

  let topNextAction: DigestNextAction | null = null;
  if (expiringHotLeads.length > 0) {
    const first = expiringHotLeads[0];
    topNextAction = {
      priority: 'urgent',
      title: `${expiringHotLeads.length} hot buyer${expiringHotLeads.length > 1 ? 's' : ''} closing 24h DM window`,
      subtitle: `@${first.username} (Intent ${first.intentScore}/100) has ${first.hoursRemaining}h left before Meta closes direct replies.`,
      href: '/dashboard/automation?tab=leads',
    };
  } else if (pendingTriageCount > 0) {
    topNextAction = {
      priority: 'high',
      title: `Review ${pendingTriageCount} item${pendingTriageCount > 1 ? 's' : ''} in Triage Queue`,
      subtitle: 'Your edits automatically train Unool AI to match your voice.',
      href: '/dashboard/automation?tab=inbox',
    };
  } else if (activeCampaignsCount === 0) {
    topNextAction = {
      priority: 'medium',
      title: 'Launch your first Keyword → DM Campaign',
      subtitle: 'Activate a playbook in 60 seconds to convert comments into DMs and leads.',
      href: '/dashboard/automation?tab=campaigns',
    };
  }

  return {
    windowStartIso,
    windowEndIso,
    repliesSent24h,
    commentDmsSent24h,
    dmRepliesSent24h,
    dmsSent24h,
    leadsCaptured24h,
    clicks24h,
    followUnlocks24h,
    pendingTriageCount,
    activeCampaignsCount,
    totalActivity,
    expiringHotLeads,
    recentCapturedLeads,
    topNextAction,
  };
}

export async function resolveWorkspaceOwner(workspaceId: string): Promise<WorkspaceOwnerInfo | null> {
  const { data: ws, error: wsError } = await supabaseAdmin
    .from('workspaces')
    .select('name, owner_id')
    .eq('id', workspaceId)
    .maybeSingle();

  if (wsError || !ws?.owner_id) {
    logger.warn('Daily digest failed to resolve workspace owner', {
      workspaceId,
      error: wsError?.message || 'missing owner_id',
    });
    return null;
  }

  const workspaceName = ws.name || 'Your Workspace';

  const { data: owner, error: userError } = await supabaseAdmin
    .from('users')
    .select('email, full_name')
    .eq('id', ws.owner_id)
    .maybeSingle();

  if (userError) {
    logger.warn('Daily digest public.users lookup returned error, trying auth fallback', {
      workspaceId,
      ownerId: ws.owner_id,
      error: userError.message,
    });
  }

  if (owner?.email) {
    return {
      workspaceName,
      ownerId: ws.owner_id,
      email: owner.email,
      fullName: owner.full_name || null,
    };
  }

  try {
    const authRes = await supabaseAdmin.auth.admin.getUserById(ws.owner_id);
    const authUser = authRes?.data?.user;
    if (authUser?.email) {
      const metaFullName =
        typeof authUser.user_metadata?.full_name === 'string'
          ? authUser.user_metadata.full_name
          : null;
      return {
        workspaceName,
        ownerId: ws.owner_id,
        email: authUser.email,
        fullName: metaFullName,
      };
    }
  } catch (err) {
    logger.warn('Daily digest auth.admin.getUserById fallback failed', {
      workspaceId,
      ownerId: ws.owner_id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return null;
}

export function renderDailyWinsDigestEmail(params: {
  ownerName: string | null;
  workspaceName: string;
  snapshot: DailyWinsSnapshot;
  appUrl: string;
  timezone: string;
  isManualTest?: boolean;
}): { subject: string; html: string } {
  const { ownerName, workspaceName, snapshot, appUrl, timezone, isManualTest } = params;
  const safeBaseUrl = appUrl.replace(/\/+$/, '');
  const totalInteractions = snapshot.repliesSent24h + snapshot.dmsSent24h;

  const baseSubject =
    snapshot.totalActivity === 0 && snapshot.expiringHotLeads.length > 0
      ? `Action needed: ${snapshot.expiringHotLeads.length} hot buyer(s) closing 24h DM window`
      : `While you slept: ${snapshot.dmsSent24h} DMs, ${snapshot.leadsCaptured24h} leads, ${snapshot.clicks24h} clicks`;

  const subject = isManualTest ? `[Live Snapshot] ${baseSubject}` : baseSubject;

  const greeting = ownerName ? `Good morning, ${escapeHtml(ownerName)}` : 'Good morning';
  const safeWorkspace = escapeHtml(workspaceName);
  const safeTz = escapeHtml(timezone);

  const secondaryPills: string[] = [];
  if (snapshot.followUnlocks24h > 0) {
    secondaryPills.push(
      `<span style="display:inline-block;padding:4px 10px;background:#ECFDF5;color:#065F46;border-radius:999px;font-size:12px;font-weight:600;margin-right:8px">${snapshot.followUnlocks24h} follow unlock${snapshot.followUnlocks24h > 1 ? 's' : ''}</span>`
    );
  }
  if (snapshot.pendingTriageCount > 0) {
    secondaryPills.push(
      `<span style="display:inline-block;padding:4px 10px;background:#FEF3C7;color:#92400E;border-radius:999px;font-size:12px;font-weight:600">${snapshot.pendingTriageCount} waiting in triage</span>`
    );
  }

  const expiringSection =
    snapshot.expiringHotLeads.length > 0
      ? `<div style="padding:14px 16px;background:#FEF3C7;border:1px solid #FDE68A;border-radius:12px;margin:16px 0;color:#92400E">
          <div style="font-weight:700;font-size:13px;margin-bottom:6px">${snapshot.expiringHotLeads.length} hot buyer(s) closing Meta's 24h DM window</div>
          <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.6">
            ${snapshot.expiringHotLeads
              .slice(0, 3)
              .map(
                (lead) =>
                  `<li><strong>@${escapeHtml(lead.username)}</strong>${lead.isVip ? ' (VIP)' : ''} — Intent ${lead.intentScore}/100 · ${lead.hoursRemaining}h left</li>`
              )
              .join('')}
          </ul>
        </div>`
      : '';

  const recentLeadsSection =
    snapshot.recentCapturedLeads.length > 0
      ? `<div style="padding:14px 16px;background:#FFFFFF;border:1px solid #E4D9C8;border-radius:12px;margin:16px 0">
          <div style="font-weight:700;font-size:13px;color:#3D2B1F;margin-bottom:6px">Recent Leads Captured (Last 24h)</div>
          <ul style="margin:0;padding-left:18px;font-size:13px;color:#6E5A48;line-height:1.6">
            ${snapshot.recentCapturedLeads
              .slice(0, 3)
              .map((lead) => {
                const contactValue = lead.email || lead.phone || '';
                return `<li><strong>@${escapeHtml(lead.username)}</strong>${lead.isVip ? ' (VIP)' : ''} — ${escapeHtml(contactValue)}</li>`;
              })
              .join('')}
          </ul>
        </div>`
      : '';

  const nextActionSection = snapshot.topNextAction
    ? `<div style="padding:14px 16px;background:#FFFFFF;border:1px solid #E4D9C8;border-radius:12px;margin:16px 0">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#8B7355;margin-bottom:4px">Top Next Action</div>
        <div style="font-weight:700;font-size:14px;color:#3D2B1F;margin-bottom:4px">${escapeHtml(snapshot.topNextAction.title)}</div>
        <div style="font-size:13px;color:#6E5A48">${escapeHtml(snapshot.topNextAction.subtitle)}</div>
      </div>`
    : '';

  const ctaHref = snapshot.topNextAction
    ? `${safeBaseUrl}${snapshot.topNextAction.href}`
    : `${safeBaseUrl}/dashboard/automation`;

  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#FAF7F2;color:#3D2B1F;border-radius:16px;border:1px solid #E4D9C8">
    <p style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#8B7355;margin:0 0 8px;font-weight:700">Unool Daily SignalDM Brief · ${safeWorkspace}${isManualTest ? ' · Live Snapshot' : ''}</p>
    <h2 style="margin:0 0 16px;font-size:22px;color:#3D2B1F">${greeting}</h2>
    <table style="width:100%;border-collapse:separate;border-spacing:8px 0;margin:0 -8px 14px">
      <tr>
        <td style="width:33.3%;padding:12px;background:#FFFFFF;border:1px solid #E4D9C8;border-radius:12px;vertical-align:top">
          <div style="font-size:22px;font-weight:700;color:#3D2B1F">${totalInteractions}</div>
          <div style="font-size:12px;color:#6E5A48;margin-top:2px">Replies &amp; DMs</div>
          <div style="font-size:11px;color:#8B7355;margin-top:2px">${snapshot.repliesSent24h} replies · ${snapshot.dmsSent24h} DMs</div>
        </td>
        <td style="width:33.3%;padding:12px;background:#FFFFFF;border:1px solid #E4D9C8;border-radius:12px;vertical-align:top">
          <div style="font-size:22px;font-weight:700;color:#3D2B1F">${snapshot.leadsCaptured24h}</div>
          <div style="font-size:12px;color:#6E5A48;margin-top:2px">Leads Captured</div>
        </td>
        <td style="width:33.3%;padding:12px;background:#FFFFFF;border:1px solid #E4D9C8;border-radius:12px;vertical-align:top">
          <div style="font-size:22px;font-weight:700;color:#3D2B1F">${snapshot.clicks24h}</div>
          <div style="font-size:12px;color:#6E5A48;margin-top:2px">Link Clicks</div>
        </td>
      </tr>
    </table>
    ${secondaryPills.length > 0 ? `<div style="margin:0 0 12px">${secondaryPills.join('')}</div>` : ''}
    ${expiringSection}
    ${recentLeadsSection}
    ${nextActionSection}
    <p style="margin:20px 0 16px">
      <a href="${escapeHtml(ctaHref)}" style="display:inline-block;padding:12px 20px;background:#3D2B1F;color:#FFFFFF;text-decoration:none;border-radius:10px;font-weight:600;font-size:14px">Open Command Center</a>
    </p>
    <p style="font-size:11px;color:#8B7355;margin:0;border-top:1px solid #E4D9C8;padding-top:12px">
      Real-time window: Last 24 hours (${escapeHtml(snapshot.windowStartIso.slice(0, 16).replace('T', ' '))}Z → ${escapeHtml(snapshot.windowEndIso.slice(0, 16).replace('T', ' '))}Z) · Scheduled timezone: ${safeTz}
    </p>
  </div>`;

  return { subject, html };
}

export async function sendWorkspaceDailyDigest(params: {
  workspaceId: string;
  mode: 'scheduled' | 'manual_test';
  dailyDigestHour?: number | null;
  timezone?: string | null;
  forceSchedule?: boolean;
  now?: Date;
}): Promise<DigestDispatchResult> {
  const resendKey = config.RESEND_API_KEY || process.env.RESEND_API_KEY;
  if (!resendKey) {
    return {
      status: 'failed',
      reason: 'resend_not_configured',
      error: 'RESEND_API_KEY is not configured',
    };
  }

  const now = params.now ?? new Date();
  const dueInfo = isWorkspaceDueForDigest({
    dailyDigestHour: params.dailyDigestHour,
    timezone: params.timezone,
    now,
  });

  if (params.mode === 'scheduled' && !params.forceSchedule && !dueInfo.due) {
    return {
      status: 'skipped',
      reason: 'not_due_hour',
      localDate: dueInfo.localDate,
      timezone: dueInfo.timezone,
    };
  }

  const dedupKey = `daily_digest:${dueInfo.localDate}`;

  if (params.mode === 'scheduled') {
    try {
      const { data: existingLog } = await supabaseAdmin
        .from('automation_notification_log')
        .select('id')
        .eq('workspace_id', params.workspaceId)
        .eq('dedup_key', dedupKey)
        .limit(1)
        .maybeSingle();

      if (existingLog?.id) {
        return {
          status: 'skipped',
          reason: 'already_sent_today',
          localDate: dueInfo.localDate,
          timezone: dueInfo.timezone,
        };
      }
    } catch (err) {
      logger.warn('Daily digest dedup pre-check failed; continuing to atomic claim', {
        workspaceId: params.workspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const snapshot = await computeDailyWinsSnapshot(params.workspaceId, now);

  if (
    params.mode === 'scheduled' &&
    snapshot.totalActivity === 0 &&
    snapshot.expiringHotLeads.length === 0
  ) {
    return {
      status: 'skipped',
      reason: 'no_activity',
      snapshot,
      localDate: dueInfo.localDate,
      timezone: dueInfo.timezone,
    };
  }

  const owner = await resolveWorkspaceOwner(params.workspaceId);
  if (!owner?.email) {
    return {
      status: 'skipped',
      reason: 'owner_email_missing',
      snapshot,
      localDate: dueInfo.localDate,
      timezone: dueInfo.timezone,
    };
  }

  if (params.mode === 'scheduled') {
    const budget = await recordBudgetedNotification({
      workspaceId: params.workspaceId,
      type: 'daily_digest',
      title: `While You Slept — ${snapshot.leadsCaptured24h} leads & ${snapshot.dmsSent24h} DMs`,
      dedupKey,
      channel: 'email',
    });
    if (!budget.allowed) {
      return {
        status: 'skipped',
        reason: budget.reason || 'deduplicated',
        snapshot,
        localDate: dueInfo.localDate,
        timezone: dueInfo.timezone,
      };
    }
  }

  const appUrl = (config.NEXT_PUBLIC_APP_URL || 'https://unool.co').replace(/\/+$/, '');
  const { subject, html } = renderDailyWinsDigestEmail({
    ownerName: owner.fullName,
    workspaceName: owner.workspaceName,
    snapshot,
    appUrl,
    timezone: dueInfo.timezone,
    isManualTest: params.mode === 'manual_test',
  });

  const rollbackDedup = async () => {
    if (params.mode !== 'scheduled') return;
    try {
      await supabaseAdmin
        .from('automation_notification_log')
        .delete()
        .eq('workspace_id', params.workspaceId)
        .eq('dedup_key', dedupKey);
    } catch (rollbackErr) {
      logger.warn('Failed to roll back daily digest dedup claim after send failure', {
        workspaceId: params.workspaceId,
        dedupKey,
        error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
      });
    }
  };

  try {
    const { Resend } = await import('resend');
    const resend = new Resend(resendKey);
    const sendRes = await resend.emails.send({
      from: resolveDigestFromAddress(),
      to: owner.email,
      subject,
      html,
    });

    if (sendRes?.error) {
      const errorMsg = sendRes.error.message || String(sendRes.error);
      await rollbackDedup();
      logger.warn('Failed to send daily wins digest email', {
        workspaceId: params.workspaceId,
        error: errorMsg,
      });
      return {
        status: 'failed',
        reason: 'resend_error',
        error: errorMsg,
        recipientEmail: owner.email,
        snapshot,
        localDate: dueInfo.localDate,
        timezone: dueInfo.timezone,
      };
    }

    return {
      status: 'sent',
      recipientEmail: owner.email,
      messageId: sendRes?.data?.id || undefined,
      snapshot,
      localDate: dueInfo.localDate,
      timezone: dueInfo.timezone,
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    await rollbackDedup();
    logger.warn('Exception while sending daily wins digest email', {
      workspaceId: params.workspaceId,
      error: errorMsg,
    });
    return {
      status: 'failed',
      reason: 'resend_error',
      error: errorMsg,
      recipientEmail: owner.email,
      snapshot,
      localDate: dueInfo.localDate,
      timezone: dueInfo.timezone,
    };
  }
}

export interface ScheduledDigestBatchResult {
  ok: boolean;
  checked: number;
  sent: number;
  skipped: number;
  skippedNotDue: number;
  skippedNoActivity: number;
  skippedAlreadySent: number;
  failed: number;
  executedAt: string;
  error?: string;
  reason?: string;
}

/**
 * Runs scheduled Daily Wins Digest checks for all eligible workspaces.
 * Shared by both the Cloudflare Workers Cron Trigger (`scheduled` handler)
 * and the authenticated HTTP cron route (`/api/cron/daily-wins-digest`).
 */
export async function runScheduledDailyWinsDigests(options?: {
  forceSchedule?: boolean;
  now?: Date;
}): Promise<ScheduledDigestBatchResult> {
  const now = options?.now ?? new Date();
  const executedAt = now.toISOString();
  const resendKey = config.RESEND_API_KEY || process.env.RESEND_API_KEY;

  if (!resendKey) {
    return {
      ok: false,
      checked: 0,
      sent: 0,
      skipped: 0,
      skippedNotDue: 0,
      skippedNoActivity: 0,
      skippedAlreadySent: 0,
      failed: 0,
      executedAt,
      reason: 'RESEND_API_KEY not configured',
    };
  }

  try {
    const { data: configs, error: cfgErr } = await supabaseAdmin
      .from('instagram_automation_config')
      .select('workspace_id, daily_digest_enabled, daily_digest_hour, active_hours_timezone')
      .eq('enabled', true)
      .eq('daily_digest_enabled', true)
      .limit(200);

    if (cfgErr) {
      logger.error('daily-wins-digest failed to load configs', {
        error: new Error(cfgErr.message),
      });
      return {
        ok: false,
        checked: 0,
        sent: 0,
        skipped: 0,
        skippedNotDue: 0,
        skippedNoActivity: 0,
        skippedAlreadySent: 0,
        failed: 0,
        executedAt,
        error: 'Failed to load digest configs',
      };
    }

    const eligible = Array.isArray(configs) ? configs : [];

    let sent = 0;
    let skipped = 0;
    let skippedNotDue = 0;
    let skippedNoActivity = 0;
    let skippedAlreadySent = 0;
    let failed = 0;

    for (const row of eligible) {
      const result = await sendWorkspaceDailyDigest({
        workspaceId: row.workspace_id,
        mode: 'scheduled',
        dailyDigestHour: row.daily_digest_hour,
        timezone: row.active_hours_timezone,
        forceSchedule: options?.forceSchedule,
        now,
      });

      if (result.status === 'sent') {
        sent++;
      } else if (result.status === 'failed') {
        failed++;
      } else {
        skipped++;
        if (result.reason === 'not_due_hour') skippedNotDue++;
        else if (result.reason === 'no_activity') skippedNoActivity++;
        else if (
          result.reason === 'already_sent_today' ||
          result.reason === 'deduplicated'
        ) {
          skippedAlreadySent++;
        }
      }
    }

    return {
      ok: true,
      checked: eligible.length,
      sent,
      skipped,
      skippedNotDue,
      skippedNoActivity,
      skippedAlreadySent,
      failed,
      executedAt,
    };
  } catch (error) {
    logger.error('daily-wins-digest batch error', {
      error: error instanceof Error ? error : new Error(String(error)),
    });
    return {
      ok: false,
      checked: 0,
      sent: 0,
      skipped: 0,
      skippedNotDue: 0,
      skippedNoActivity: 0,
      skippedAlreadySent: 0,
      failed: 0,
      executedAt,
      error: 'Digest run failed',
    };
  }
}
