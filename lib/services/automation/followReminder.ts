import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import type {
  ButtonTemplateButton,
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
 * Formats the non-blocking DM reminder text sent right AFTER the requested link.
 */
export function formatFollowReminderDmMessage(
  customMessage: string | null | undefined,
  opts: { username?: string | null; brandUsername?: string | null }
): string {
  return interpolateFollowReminderTemplate(customMessage, opts).trim();
}

/**
 * Builds the native Instagram DM button card actions for the soft follow reminder:
 * - Follow (web_url deep link into the creator's Instagram profile — closest native follow
 *   experience allowed by Meta's Instagram Messaging API)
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
 * Sends a non-blocking Instagram DM follow reminder card (with `Follow`, `Maybe later`,
 * and `Close ✕` buttons) right AFTER the requested link has already been delivered.
 *
 * Behavior:
 * - Only runs when `followReminderEnabled` is true AND `requireFollowForDm` is false.
 * - Only runs when the delivered DM actually included a link.
 * - Appears EVERY time the user is not following (checked live via Meta `checkUserFollowStatus`).
 * - Stops automatically as soon as the user follows (`'following'`).
 * - Closing / tapping "Maybe later" dismisses cleanly with zero force-follow.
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
  automation: Pick<
    InstagramCommentAutomation,
    'checkUserFollowStatus' | 'sendButtonTemplateMessage' | 'sendQuickReplyMessage'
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
    const buttons = buildFollowReminderButtons(brandUsername);

    let sendRes: { messageId: string } | null = null;
    if (typeof automation.sendButtonTemplateMessage === 'function') {
      sendRes = await automation.sendButtonTemplateMessage(
        accessToken,
        igUserId,
        recipientId,
        reminderText,
        buttons
      );
    } else if (typeof automation.sendQuickReplyMessage === 'function') {
      const cleanHandle = sanitizeInstagramHandle(brandUsername);
      const fallbackText = cleanHandle
        ? `${reminderText}\n\n👉 Follow: https://instagram.com/${cleanHandle}`
        : reminderText;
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
          message_text: '[Soft Follow Reminder sent after link delivery]',
          classification: 'positive',
          confidence: 1.0,
          ai_reply: reminderText,
          auto_replied: true,
          escalated: false,
          lead_score: 1,
          follow_verified: false,
          follow_status: 'reminder_sent',
          reasoning: 'follow_reminder_sent: non-blocking DM reminder card sent after link delivery',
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
