import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import type { InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';

export const FOLLOW_REMINDER_DISMISS_PAYLOAD = 'DISMISS_FOLLOW_REMINDER';
export const FOLLOW_REMINDER_CLOSE_LABEL = 'Close ✕';

export const DEFAULT_FOLLOW_REMINDER_MESSAGE =
  "Hope that helps! 🙌 If you enjoy content like this, follow @{author} so you don't miss the next drop. 💜";

export interface FollowReminderSetting {
  enabled: boolean;
  message: string | null;
}

export interface WorkspaceFollowReminderConfig {
  enabled: boolean;
  igUsername: string | null;
  message: string | null;
}

const URL_IN_MESSAGE_REGEX = /(?:https?:\/\/\S+|\b[a-z0-9-]+\.unool\.co(?:\/\S*)?)/i;

const DISMISS_TEXT_REGEX =
  /^(?:dismiss_follow_reminder|close\s*[✕×x]?|maybe\s+later|no\s+thanks|not\s+now|skip|dismiss)$/i;

export function sanitizeInstagramHandle(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9._]/g, '');
}

export function messageContainsDeliverableLink(text?: string | null): boolean {
  return URL_IN_MESSAGE_REGEX.test(String(text || ''));
}

export function isFollowReminderDismissInput(
  text?: string | null,
  quickReplyPayload?: string | null
): boolean {
  if (
    typeof quickReplyPayload === 'string' &&
    quickReplyPayload.trim().toUpperCase() === FOLLOW_REMINDER_DISMISS_PAYLOAD
  ) {
    return true;
  }
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  if (trimmed.toUpperCase() === FOLLOW_REMINDER_DISMISS_PAYLOAD) return true;
  return DISMISS_TEXT_REGEX.test(trimmed);
}

export function interpolateFollowReminderTemplate(
  template: string | null | undefined,
  opts: { username?: string | null; brandUsername?: string | null }
): string {
  const cleanHandle = sanitizeInstagramHandle(opts.brandUsername) || 'creator';
  const cleanUser = sanitizeInstagramHandle(opts.username);
  const base = (template || '').trim() || DEFAULT_FOLLOW_REMINDER_MESSAGE;

  return base
    .replace(/@\{\{?username\}?\}/gi, cleanUser ? `@${cleanUser}` : 'friend')
    .replace(/\{\{?username\}?\}/gi, cleanUser || 'friend')
    .replace(/@?\{\{?(?:author|brand)\}?\}/gi, `@${cleanHandle}`);
}

/**
 * Formats the non-blocking DM reminder sent right AFTER the requested link.
 * Includes a direct 1-tap Instagram profile URL so non-followers can follow easily.
 */
export function formatFollowReminderDmMessage(
  customMessage: string | null | undefined,
  opts: { username?: string | null; brandUsername?: string | null }
): string {
  const cleanHandle = sanitizeInstagramHandle(opts.brandUsername);
  const body = interpolateFollowReminderTemplate(customMessage, opts).trim();
  const profileUrl = cleanHandle ? `https://instagram.com/${cleanHandle}` : '';
  if (profileUrl && !body.toLowerCase().includes(profileUrl.toLowerCase())) {
    return `${body}\n\n👉 Follow: ${profileUrl}`;
  }
  return body;
}

/**
 * Formats the reminder text displayed inside the dismissible web popup modal.
 */
export function formatFollowReminderPopupMessage(
  customMessage: string | null | undefined,
  opts: { brandUsername?: string | null }
): string {
  return interpolateFollowReminderTemplate(customMessage, {
    username: null,
    brandUsername: opts.brandUsername,
  })
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Mirrors follow reminder settings in `workspaces.settings` so toggling works
 * immediately even before the additive SQL migration is applied.
 */
export async function mirrorFollowReminderToWorkspaceSettings(
  workspaceId: string,
  setting: FollowReminderSetting
): Promise<void> {
  const { data: ws } = await supabaseAdmin
    .from('workspaces')
    .select('settings')
    .eq('id', workspaceId)
    .maybeSingle();

  const currentSettings =
    ws?.settings && typeof ws.settings === 'object'
      ? (ws.settings as Record<string, unknown>)
      : {};

  await supabaseAdmin
    .from('workspaces')
    .update({
      settings: {
        ...currentSettings,
        instagramFollowReminder: {
          enabled: Boolean(setting.enabled),
          message: setting.message ? setting.message.trim() : null,
        },
      },
    })
    .eq('id', workspaceId);
}

/**
 * Resolves effective Soft Follow Reminder settings from the DB row first,
 * falling back to `workspaces.settings.instagramFollowReminder` when the
 * additive column has not yet been migrated.
 */
export async function resolveEffectiveFollowReminder(
  configRow: Record<string, any> | null | undefined,
  workspaceId: string
): Promise<FollowReminderSetting> {
  if (configRow && typeof configRow.follow_reminder_enabled === 'boolean') {
    return {
      enabled: Boolean(configRow.follow_reminder_enabled) && !Boolean(configRow.require_follow_for_dm),
      message:
        typeof configRow.follow_reminder_message === 'string' && configRow.follow_reminder_message.trim()
          ? configRow.follow_reminder_message.trim()
          : null,
    };
  }

  try {
    const { data: ws } = await supabaseAdmin
      .from('workspaces')
      .select('settings')
      .eq('id', workspaceId)
      .maybeSingle();
    const mirrored = (ws?.settings as Record<string, any> | null)?.instagramFollowReminder;
    if (mirrored && typeof mirrored === 'object') {
      const requireFollow = Boolean(configRow?.require_follow_for_dm);
      return {
        enabled: Boolean(mirrored.enabled) && !requireFollow,
        message:
          typeof mirrored.message === 'string' && mirrored.message.trim()
            ? mirrored.message.trim()
            : null,
      };
    }
  } catch {
    // Non-fatal fallback
  }

  return { enabled: false, message: null };
}

/**
 * Loads public-safe Follow Reminder configuration for Unool link pages
 * (`/u/[subdomain]/[slug]` and `/go/[code]`), strictly scoped by `workspaceId`.
 */
export async function loadWorkspaceFollowReminderConfig(
  workspaceId: string
): Promise<WorkspaceFollowReminderConfig> {
  if (!workspaceId) {
    return { enabled: false, igUsername: null, message: null };
  }

  try {
    const [{ data: cfg }, { data: igConn }] = await Promise.all([
      supabaseAdmin
        .from('instagram_automation_config')
        .select('*')
        .eq('workspace_id', workspaceId)
        .maybeSingle(),
      supabaseAdmin
        .from('platform_connections')
        .select('username')
        .eq('workspace_id', workspaceId)
        .eq('platform', 'instagram')
        .eq('status', 'connected')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (!cfg || !cfg.enabled || cfg.require_follow_for_dm) {
      return { enabled: false, igUsername: null, message: null };
    }

    const effective = await resolveEffectiveFollowReminder(cfg, workspaceId);
    const igUsername = sanitizeInstagramHandle(igConn?.username);

    if (!effective.enabled || !igUsername) {
      return { enabled: false, igUsername: igUsername || null, message: null };
    }

    return {
      enabled: true,
      igUsername,
      message: formatFollowReminderPopupMessage(effective.message, { brandUsername: igUsername }),
    };
  } catch (err) {
    logger.debug('loadWorkspaceFollowReminderConfig fallback to disabled', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { enabled: false, igUsername: null, message: null };
  }
}

/**
 * Checks whether we have already sent or dismissed a Soft Follow Reminder for this
 * sender in this workspace — guarantees we NEVER nag or force follow once dismissed.
 */
export async function hasPriorFollowReminderState(
  workspaceId: string,
  senderId: string
): Promise<{ alreadyReminded: boolean; dismissed: boolean }> {
  if (!workspaceId || !senderId) {
    return { alreadyReminded: false, dismissed: false };
  }

  try {
    const { data } = await supabaseAdmin
      .from('instagram_dm_logs')
      .select('follow_status, reasoning')
      .eq('workspace_id', workspaceId)
      .eq('sender_id', senderId)
      .order('created_at', { ascending: false })
      .limit(25);

    let alreadyReminded = false;
    let dismissed = false;
    for (const row of data || []) {
      const status = String((row as any)?.follow_status || '').toLowerCase();
      const reason = String((row as any)?.reasoning || '').toLowerCase();
      if (status === 'reminder_dismissed' || reason.includes('follow_reminder_dismissed')) {
        dismissed = true;
        alreadyReminded = true;
      } else if (
        status === 'reminder_sent' ||
        status === 'following' ||
        reason.includes('follow_reminder_sent')
      ) {
        alreadyReminded = true;
      }
    }
    return { alreadyReminded, dismissed };
  } catch {
    return { alreadyReminded: false, dismissed: false };
  }
}

/**
 * Sends a one-time, non-blocking follow reminder DM with a "Close ✕" Quick Reply
 * right AFTER the requested link has already been delivered.
 *
 * Safeguards:
 * - Only runs when `followReminderEnabled` is true AND `requireFollowForDm` is false.
 * - Only runs when the delivered message actually included a link.
 * - Skips existing followers (via live Meta `checkUserFollowStatus`).
 * - Skips anyone who was already reminded or who closed/dismissed it before.
 * - Never throws or blocks link delivery.
 */
export async function dispatchSoftFollowReminderDm(params: {
  workspaceId: string;
  accessToken: string;
  igUserId: string;
  recipientId: string;
  recipientUsername?: string | null;
  brandUsername?: string | null;
  deliveredDmText: string;
  followReminderEnabled?: boolean;
  requireFollowForDm?: boolean;
  followReminderMessage?: string | null;
  automation: Pick<InstagramCommentAutomation, 'checkUserFollowStatus' | 'sendQuickReplyMessage'>;
  sourceEventId?: string | null;
}): Promise<{ sent: boolean; skippedReason?: string; messageId?: string | null }> {
  const {
    workspaceId,
    accessToken,
    igUserId,
    recipientId,
    recipientUsername,
    brandUsername,
    deliveredDmText,
    followReminderEnabled,
    requireFollowForDm,
    followReminderMessage,
    automation,
    sourceEventId,
  } = params;

  if (!followReminderEnabled || requireFollowForDm) {
    return { sent: false, skippedReason: 'disabled_or_force_follow_active' };
  }
  if (!recipientId || !accessToken || !igUserId) {
    return { sent: false, skippedReason: 'missing_transport_context' };
  }
  if (!messageContainsDeliverableLink(deliveredDmText)) {
    return { sent: false, skippedReason: 'no_link_in_delivered_dm' };
  }

  try {
    const prior = await hasPriorFollowReminderState(workspaceId, recipientId);
    if (prior.dismissed) {
      return { sent: false, skippedReason: 'already_dismissed' };
    }
    if (prior.alreadyReminded) {
      return { sent: false, skippedReason: 'already_reminded' };
    }

    if (typeof automation.checkUserFollowStatus === 'function') {
      const followStatus = await automation.checkUserFollowStatus(accessToken, recipientId);
      if (followStatus === 'following') {
        return { sent: false, skippedReason: 'already_following' };
      }
    }

    const reminderText = formatFollowReminderDmMessage(followReminderMessage, {
      username: recipientUsername,
      brandUsername,
    });

    const sendRes = await automation.sendQuickReplyMessage(
      accessToken,
      igUserId,
      recipientId,
      reminderText,
      [{ title: FOLLOW_REMINDER_CLOSE_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD }]
    );

    if (!sendRes?.messageId) {
      return { sent: false, skippedReason: 'meta_send_failed' };
    }

    const logId = `follow_remind_${sourceEventId || Date.now()}_${recipientId}`.slice(0, 120);
    try {
      await supabaseAdmin.from('instagram_dm_logs').upsert(
        {
          workspace_id: workspaceId,
          message_id: logId,
          sender_id: recipientId,
          sender_username: recipientUsername || null,
          message_text: '[Soft Follow Reminder triggered after link delivery]',
          classification: 'positive',
          confidence: 1.0,
          ai_reply: reminderText,
          auto_replied: true,
          escalated: false,
          lead_score: 1,
          follow_verified: false,
          follow_status: 'reminder_sent',
          reasoning: 'follow_reminder_sent: non-blocking reminder sent after link delivery',
          reply_sent_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        },
        { onConflict: 'message_id', ignoreDuplicates: true }
      );
    } catch (logErr) {
      logger.debug('Non-fatal error logging soft follow reminder DM', {
        workspaceId,
        recipientId,
        error: logErr instanceof Error ? logErr.message : String(logErr),
      });
    }

    return { sent: true, messageId: sendRes.messageId };
  } catch (err) {
    logger.warn('Soft follow reminder DM failed (non-blocking)', {
      workspaceId,
      recipientId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { sent: false, skippedReason: 'error' };
  }
}
