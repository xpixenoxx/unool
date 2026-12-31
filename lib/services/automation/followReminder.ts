import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import type {
  ButtonTemplateButton,
  GenericTemplateElement,
  InstagramCommentAutomation,
} from '@/lib/services/InstagramCommentAutomation';

export const FOLLOW_REMINDER_DISMISS_PAYLOAD = 'DISMISS_FOLLOW_REMINDER';
export const FOLLOW_REMINDER_FOLLOW_LABEL = 'Follow';
export const FOLLOW_REMINDER_LATER_LABEL = 'Maybe later';
export const FOLLOW_REMINDER_CLOSE_LABEL = 'Close ✕';

export const DEFAULT_FOLLOW_REMINDER_MESSAGE =
  "Hope that helps! 🙌 If you enjoy content like this, follow @{author} so you don't miss the next drop. 💜";

export interface FollowReminderSetting {
  enabled: boolean;
  message: string | null;
}

const DISMISS_TEXT_REGEX =
  /^(?:dismiss_follow_reminder|close\s*[✕×x]?|maybe\s+later|no\s+thanks|not\s+now|skip|dismiss)$/i;

export function sanitizeInstagramHandle(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9._]/g, '');
}

/**
 * Identifies synthetic Soft Follow Reminder log rows so they NEVER count against
 * the 4-DM/24h conversation turn limit or pollute AI conversation history.
 */
export function isSoftFollowReminderLog(log?: {
  follow_status?: string | null;
  reasoning?: string | null;
} | null): boolean {
  if (!log) return false;
  const status = String(log.follow_status || '').toLowerCase();
  const reason = String(log.reasoning || '').toLowerCase();
  return (
    status === 'reminder_sent' ||
    status === 'reminder_dismissed' ||
    reason.startsWith('follow_reminder_')
  );
}

export function isFollowReminderDismissInput(
  text?: string | null,
  payload?: string | null
): boolean {
  if (
    typeof payload === 'string' &&
    payload.trim().toUpperCase() === FOLLOW_REMINDER_DISMISS_PAYLOAD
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
 * Formats the non-blocking DM reminder text sent as a separate Box 2 right AFTER
 * the AI reply or link DM.
 */
export function formatFollowReminderDmMessage(
  customMessage: string | null | undefined,
  opts: { username?: string | null; brandUsername?: string | null }
): string {
  return interpolateFollowReminderTemplate(customMessage, opts).trim();
}

/**
 * Builds the 3 stacked buttons for the separate Soft Follow Reminder DM card:
 * - Follow (opens the creator's Instagram profile directly inside the IG app)
 * - Maybe later (postback that closes cleanly without forcing a follow)
 * - Close ✕ (postback that closes cleanly without forcing a follow)
 */
export function buildFollowReminderButtons(brandUsername?: string | null): ButtonTemplateButton[] {
  const cleanHandle = sanitizeInstagramHandle(brandUsername);
  const buttons: ButtonTemplateButton[] = [];
  if (cleanHandle) {
    buttons.push({
      type: 'web_url',
      title: FOLLOW_REMINDER_FOLLOW_LABEL,
      url: `https://instagram.com/${cleanHandle}`,
    });
  }
  buttons.push(
    {
      type: 'postback',
      title: FOLLOW_REMINDER_LATER_LABEL,
      payload: FOLLOW_REMINDER_DISMISS_PAYLOAD,
    },
    {
      type: 'postback',
      title: FOLLOW_REMINDER_CLOSE_LABEL,
      payload: FOLLOW_REMINDER_DISMISS_PAYLOAD,
    }
  );
  return buttons.slice(0, 3);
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
 * Checks whether a Soft Follow Reminder was recently sent to this sender
 * (used to recognize plain-text "Maybe later" / "Close" replies cleanly).
 */
export async function hasRecentFollowReminderSent(
  workspaceId: string,
  senderId: string
): Promise<boolean> {
  if (!workspaceId || !senderId) {
    return false;
  }

  try {
    const { data } = await supabaseAdmin
      .from('instagram_dm_logs')
      .select('follow_status, reasoning')
      .eq('workspace_id', workspaceId)
      .eq('sender_id', senderId)
      .order('created_at', { ascending: false })
      .limit(5);

    const latest = data?.[0] as { follow_status?: string | null; reasoning?: string | null } | undefined;
    if (!latest) return false;
    const status = String(latest.follow_status || '').toLowerCase();
    const reason = String(latest.reasoning || '').toLowerCase();
    return status === 'reminder_sent' || reason.includes('follow_reminder_sent');
  } catch {
    return false;
  }
}

/**
 * Sends the separate Box 2 Soft Follow Reminder card (`Follow` / `Maybe later` / `Close ✕`)
 * right AFTER Box 1 (either a comment-triggered link DM OR any inbound DM greeting/reply).
 *
 * Behavior:
 * - Only runs when `followReminderEnabled` is true AND `requireFollowForDm` is false.
 * - Fires for BOTH comment-triggered link DMs AND any inbound DM (e.g. "hi", questions, links).
 * - Appears EVERY time if the user is not following (checked live via Meta `checkUserFollowStatus`).
 * - Stops automatically as soon as the user follows (`'following'`).
 * - Whether the user follows, clicks "Maybe later"/"Close ✕", or ignores it, normal DM
 *   conversation continues uninterrupted up to the workspace's 4-DM/24h ceiling.
 * - Never throws or blocks Box 1 delivery.
 */
export async function dispatchSoftFollowReminderDm(params: {
  workspaceId: string;
  accessToken: string;
  igUserId: string;
  recipientId: string;
  recipientUsername?: string | null;
  brandUsername?: string | null;
  followReminderEnabled?: boolean;
  requireFollowForDm?: boolean;
  followReminderMessage?: string | null;
  automation: Pick<
    InstagramCommentAutomation,
    'checkUserFollowStatus' | 'sendButtonTemplateMessage' | 'sendGenericTemplateCard' | 'sendQuickReplyMessage'
  >;
  sourceEventId?: string | null;
}): Promise<{ sent: boolean; skippedReason?: string; messageId?: string | null }> {
  const {
    workspaceId,
    accessToken,
    igUserId,
    recipientId,
    recipientUsername,
    brandUsername,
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

  try {
    if (typeof automation.checkUserFollowStatus === 'function') {
      const followStatus = await automation.checkUserFollowStatus(accessToken, recipientId);
      if (followStatus === 'following') {
        return { sent: false, skippedReason: 'already_following' };
      }
    }

    const cleanHandle = sanitizeInstagramHandle(brandUsername);
    const reminderText = formatFollowReminderDmMessage(followReminderMessage, {
      username: recipientUsername,
      brandUsername,
    });
    const buttons = buildFollowReminderButtons(brandUsername);
    const fallbackText = cleanHandle
      ? `${reminderText}\n\n👉 Follow: https://instagram.com/${cleanHandle}`
      : reminderText;

    let sendRes: { messageId: string } | null = null;
    if (typeof automation.sendButtonTemplateMessage === 'function') {
      sendRes = await automation.sendButtonTemplateMessage(
        accessToken,
        igUserId,
        recipientId,
        reminderText,
        buttons
      );
    } else if (typeof automation.sendGenericTemplateCard === 'function') {
      const cardElement: GenericTemplateElement = {
        title: cleanHandle ? `Follow @${cleanHandle} 💜`.slice(0, 80) : 'Stay in the loop 💜',
        subtitle: reminderText.slice(0, 80),
        buttons: buttons.map((b) =>
          b.type === 'web_url'
            ? { type: 'web_url', title: b.title, url: b.url || '' }
            : { type: 'postback', title: b.title, payload: b.payload || FOLLOW_REMINDER_DISMISS_PAYLOAD }
        ),
      };
      sendRes = await automation.sendGenericTemplateCard(
        accessToken,
        igUserId,
        { id: recipientId },
        [cardElement],
        fallbackText
      );
    } else if (typeof automation.sendQuickReplyMessage === 'function') {
      sendRes = await automation.sendQuickReplyMessage(
        accessToken,
        igUserId,
        recipientId,
        fallbackText,
        [
          { title: FOLLOW_REMINDER_LATER_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
          { title: FOLLOW_REMINDER_CLOSE_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD },
        ]
      );
    }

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
          message_text: '[Soft Follow Reminder sent]',
          classification: 'positive',
          confidence: 1.0,
          ai_reply: reminderText,
          auto_replied: true,
          escalated: false,
          lead_score: 0,
          follow_verified: false,
          follow_status: 'reminder_sent',
          reasoning: 'follow_reminder_sent: non-blocking Box 2 follow reminder card',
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
