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
export const DM_FOLLOW_REMINDER_WINDOW_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_FOLLOW_REMINDER_MESSAGE =
  "By the way, feel free to follow @{author} if you'd like to catch new updates and drops! 💜";

/**
 * Distinct, warm, zero-pressure follow reminder copy for inbound DM conversations
 * (greetings, questions, general chat — never says "Hope that helps!" out of context).
 */
export const SOFT_FOLLOW_REMINDER_DM_VARIANTS: readonly string[] = [
  "By the way, feel free to follow @{author} if you'd like to stay in the loop on what's coming next! ✨",
  "If you enjoy what we share, give @{author} a quick follow so we stay connected here! 🙌",
  "Quick heads-up — you can follow @{author} anytime to catch our latest updates and drops first. 💜",
  "Glad you popped in! Tap Follow on @{author} if you want to see our newest posts as they go live. 🚀",
  "No pressure at all, just a friendly nudge — follow @{author} if you'd like to see more from us! 😊",
  "Want first dibs on new updates? Feel free to hit Follow on @{author} whenever you like! 🌟",
  "Always nice chatting with you! Follow @{author} if you'd love to catch future reels and tips. 💫",
  "Just a tiny reminder — following @{author} keeps our latest updates right in your feed (totally up to you!). ✨",
  "If our vibe clicks with you, hit Follow on @{author} so you never miss what we post next. 🔥",
  "Drop a follow on @{author} anytime if you'd like more behind-the-scenes and new drops! 🙌",
  "We're always sharing fresh ideas over at @{author} — feel free to follow along if you're into that! 💡",
  "Totally optional, of course — tap Follow on @{author} if you'd like to keep up with our newest stuff! 💜",
  "Stick around if you like what we're building — a quick follow on @{author} keeps you posted. ✨",
  "Quick reminder: you can follow @{author} right here to catch upcoming launches and tips. 🚀",
  "Love having you in the DMs! Hit Follow on @{author} if you want to stay updated on new posts. 😊",
  "Feel free to join the community over at @{author} anytime — no pressure, close this whenever! 👋",
];

/**
 * Distinct, warm, zero-pressure follow reminder copy for comment-to-DM link drops.
 */
export const SOFT_FOLLOW_REMINDER_LINK_VARIANTS: readonly string[] = [
  "Hope that link comes in handy! 🙌 Follow @{author} if you'd like to catch the next drop too. 💜",
  "Enjoy the resource! ✨ Feel free to follow @{author} so you don't miss future freebies and updates.",
  "There you go! If you find this useful, tap Follow on @{author} for more drops like this. 🚀",
  "Glad we could send that over! Give @{author} a quick follow anytime if you want more like it. 😊",
  "Save that link — and if you want first access to the next post's resources, follow @{author}! 🌟",
  "No pressure at all! If you liked that post, following @{author} keeps new guides coming your way. 💡",
  "All yours! 🙌 Hit Follow on @{author} if you'd love to see more drops like this in your feed.",
  "Quick friendly nudge — follow @{author} so next time we drop a resource, it lands right on your feed. ✨",
  "Hope you love what's inside! Tap Follow on @{author} anytime to stay in the loop. 💜",
  "Sent it right over — feel free to follow @{author} for more useful links and updates (totally optional!). 👋",
  "Happy to share! Follow @{author} if you want to catch the next reel and its bonus link first. 🔥",
  "Enjoy! 💫 If you're into content like that post, a quick follow on @{author} keeps you updated.",
  "Take your time checking it out — and hit Follow on @{author} whenever you feel like joining in! 😊",
  "More helpful drops are always on the way at @{author} — tap Follow if you'd like to stay tuned! 🚀",
];

export type FollowReminderContext = 'dm' | 'comment_link';

function pickRandomIndex(length: number): number {
  if (length <= 1) return 0;
  try {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % length;
  } catch {
    return Math.floor(Math.random() * length);
  }
}

export function pickFreshFollowReminderMessage(params: {
  customMessage?: string | null;
  context?: FollowReminderContext;
  recentMessages?: string[];
  username?: string | null;
  brandUsername?: string | null;
}): string {
  if (params.customMessage && params.customMessage.trim()) {
    return interpolateFollowReminderTemplate(params.customMessage, {
      username: params.username,
      brandUsername: params.brandUsername,
    }).trim();
  }

  const pool =
    params.context === 'comment_link'
      ? SOFT_FOLLOW_REMINDER_LINK_VARIANTS
      : SOFT_FOLLOW_REMINDER_DM_VARIANTS;

  const renderedPool = pool.map((tpl) =>
    interpolateFollowReminderTemplate(tpl, {
      username: params.username,
      brandUsername: params.brandUsername,
    }).trim()
  );

  const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const recentSet = new Set((params.recentMessages || []).map(normalize).filter(Boolean));
  const unseen = renderedPool.filter((msg) => !recentSet.has(normalize(msg)));

  if (unseen.length > 0) {
    return unseen[pickRandomIndex(unseen.length)];
  }

  // If all variants have been seen, avoid repeating the single most recent one
  const lastSent = params.recentMessages?.[0] ? normalize(params.recentMessages[0]) : '';
  const notLast = renderedPool.filter((msg) => normalize(msg) !== lastSent);
  const finalPool = notLast.length > 0 ? notLast : renderedPool;
  return finalPool[pickRandomIndex(finalPool.length)];
}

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
 * Builds the 2 clean stacked buttons for the separate Soft Follow Reminder DM card:
 * - Follow (opens the creator's Instagram profile directly inside the IG app)
 * - Maybe later (postback that dismisses the reminder for the 24h DM window without forcing a follow)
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
  buttons.push({
    type: 'postback',
    title: FOLLOW_REMINDER_LATER_LABEL,
    payload: FOLLOW_REMINDER_DISMISS_PAYLOAD,
  });
  return buttons.slice(0, 2);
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
 * Sends the separate Box 2 Soft Follow Reminder card (`Follow` / `Maybe later`)
 * right AFTER Box 1 (either a comment-triggered link DM OR any inbound DM greeting/reply).
 *
 * Behavior:
 * - Only runs when `followReminderEnabled` is true AND `requireFollowForDm` is false.
 * - In direct DMs (`context: 'dm'`), asks at most once per rolling 24-hour window so
 *   ongoing conversations are never interrupted again.
 * - On comment-triggered link DMs (`context: 'comment_link'`), asks every time they
 *   aren't following (checked live via Meta `checkUserFollowStatus`).
 * - Stops automatically as soon as the user follows (`'following'`).
 * - Whether the user follows, clicks "Maybe later", or ignores it, normal DM
 *   conversation continues uninterrupted up to the workspace's 4-DM/24h ceiling.
 * - Never throws or blocks Box 1 delivery.
 */
export async function loadRecentFollowReminderState(
  workspaceId: string,
  senderId: string
): Promise<{ recentMessages: string[]; alreadyRemindedIn24h: boolean }> {
  if (!workspaceId || !senderId) {
    return { recentMessages: [], alreadyRemindedIn24h: false };
  }
  try {
    const { data } = await supabaseAdmin
      .from('instagram_dm_logs')
      .select('ai_reply, follow_status, reasoning, created_at')
      .eq('workspace_id', workspaceId)
      .eq('sender_id', senderId)
      .order('created_at', { ascending: false })
      .limit(20);

    const nowMs = Date.now();
    const recentMessages: string[] = [];
    let alreadyRemindedIn24h = false;

    for (const row of data || []) {
      const r = row as {
        ai_reply?: string | null;
        follow_status?: string | null;
        reasoning?: string | null;
        created_at?: string | null;
      };
      if (!isSoftFollowReminderLog(r)) continue;

      const status = String(r.follow_status || '').toLowerCase();
      const reason = String(r.reasoning || '').toLowerCase();
      if (
        (status === 'reminder_sent' || reason.startsWith('follow_reminder_sent')) &&
        typeof r.ai_reply === 'string' &&
        r.ai_reply.trim()
      ) {
        recentMessages.push(r.ai_reply.trim());
      }

      const createdMs = r.created_at ? Date.parse(r.created_at) : NaN;
      if (!Number.isFinite(createdMs) || nowMs - createdMs < DM_FOLLOW_REMINDER_WINDOW_MS) {
        alreadyRemindedIn24h = true;
      }
    }

    return { recentMessages, alreadyRemindedIn24h };
  } catch {
    return { recentMessages: [], alreadyRemindedIn24h: false };
  }
}

export async function dispatchSoftFollowReminderDm(params: {
  workspaceId: string;
  accessToken: string;
  igUserId: string;
  recipientId: string;
  recipientUsername?: string | null;
  brandUsername?: string | null;
  context?: FollowReminderContext;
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
    context = 'dm',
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
    const { recentMessages, alreadyRemindedIn24h } = await loadRecentFollowReminderState(
      workspaceId,
      recipientId
    );

    if (context === 'dm' && alreadyRemindedIn24h) {
      return { sent: false, skippedReason: 'already_reminded_in_24h_window' };
    }

    if (typeof automation.checkUserFollowStatus === 'function') {
      const followStatus = await automation.checkUserFollowStatus(accessToken, recipientId);
      if (followStatus === 'following') {
        return { sent: false, skippedReason: 'already_following' };
      }
    }

    const cleanHandle = sanitizeInstagramHandle(brandUsername);
    const reminderText = pickFreshFollowReminderMessage({
      customMessage: followReminderMessage,
      context,
      recentMessages,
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
        [{ title: FOLLOW_REMINDER_LATER_LABEL, payload: FOLLOW_REMINDER_DISMISS_PAYLOAD }]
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
