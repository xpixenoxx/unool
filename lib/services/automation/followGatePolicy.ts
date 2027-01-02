import { isAutomationEnabledServer } from '@/lib/feature-flags-server';
import { getPlanContext } from '@/lib/entitlements';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import { analyzeMessageLanguage } from '@/lib/services/automation/multilingualEngine';

/**
 * Formats the public comment prompt shown when In-DM Follow Gate is enabled,
 * honoring a creator's customized followAskMessage before falling back to default copy.
 */
export function formatFollowGatePublicAsk(
  customMessage: string | null | undefined,
  brandHandle: string
): string {
  const trimmed = customMessage?.trim();
  if (trimmed) {
    return trimmed.replace(/\{\{?handle\}?\}/gi, brandHandle);
  }
  return `👋 Follow ${brandHandle} and DM us "link" to get the link! 🚀`;
}

const INBOX_HANDOFF_VARIANTS = [
  'Dropped the link in your inbox 📩',
  'Shared the details right in your inbox 📩',
  'Just dropped those details in your inbox 📩',
  'Added the link in your inbox for you 📩',
];

const INBOX_HANDOFF_REGIONAL_VARIANTS: Partial<Record<string, string[]>> = {
  te: [
    'Details mee inbox lo share chesanu 📩',
    'Link inbox lo pettanu, okasari chudandi 📩',
  ],
  hi: [
    'Details aapke inbox mein share kar di hain 📩',
    'Link inbox mein drop kar diya hai 📩',
  ],
  ta: [
    'Details unga inbox-la share panniruken 📩',
    'Link inbox-la anuppi vachiruken 📩',
  ],
};

const ASK_TO_DM_OR_FOLLOW_REGEX =
  /\b(?:dm\s+us|message\s+us|send\s+us\s+a?\s*dm|inbox\s+us|follow\s+@)/i;
const BANNED_BOT_CUE_REGEX =
  /\b(?:check\s+(?:your\s+)?(?:dm|dms|inbox)|dm\s+sent|link\s+in\s+dm|link\s+sent|sent\s+you\s+a\s+dm|thanks\s+for\s+reaching\s+out)\b/i;
const ALREADY_SAYS_INBOX_REGEX =
  /\binbox\b|\b(?:pampincha|share\s+chesanu|pettanu|share\s+kar\s+di|drop\s+kar\s+diya|share\s+panniruken|anuppi\s+vachiruken)\b/i;

export const PUBLIC_REPLY_URL_REGEX =
  /https?:\/\/[^\s)"'<>]+|www\.[^\s)"'<>]+|\b[a-z0-9-]+\.unool\.co(?:\/[^\s)"'<>]*)?/i;

const BARE_RESOURCE_COMMENT_REGEX =
  /^(?:(?:hi|hey|hello|yo|pls|plz|please|bro|sis|bhai|yaar|boss|sir|mam|maam|dude|friend|need|want|send|share|drop|give|dm|inbox|me|the|this|that|your|for|a|an|in|commenting|here|please|link|resource)\s+)*(?:links?|resources?|guides?|pdfs?|templates?|checklists?|materials?|kits?|ebooks?|cheatsheets?|cheat\s+sheet|notes|slides)(?:\s+(?:pls|plz|please|bro|sis|bhai|yaar|boss|sir|mam|maam|dude|friend|too|now|dm|inbox|in\s+dm|asap|pampinchu|pampandi|pampu|bhejo|bhej\s*do|de\s*do|dedo|chahiye|kavali|anuppu|anuppunga|kudu|kodi))*$/i;

const EXPLICIT_ASK_RESOURCE_REGEX =
  /\b(?:send|share|drop|give|dm|inbox|post|provide|need|want|get|where(?:'s|\s+is|\s+are)|can\s+(?:i|you)\s+(?:get|have|send|share)|could\s+you\s+(?:send|share)|(?:pls|plz|please)\s+(?:send|share)|commenting\s+for|here\s+for)\s+(?:me\s+|us\s+)?(?:the\s+|a\s+|that\s+|this\s+|your\s+)?(?:links?|resources?|pdf(?:\s+guide)?|guides?|templates?|checklists?|materials?|kits?|ebooks?|cheatsheets?|cheat\s+sheet)\b|\bfor\s+(?:the\s+)?(?:links?|resources?)\b/i;

const RESOURCE_WITH_REQUEST_CUE_REGEX =
  /\b(?:links?|resources?|pdf(?:\s+guide)?|guides?|templates?|checklists?|materials?|kits?|ebooks?|cheatsheets?|cheat\s+sheet)(?:\s+(?:please|pls|plz|bro|bhai|yaar|boss|sir|mam|maam|pampinchu|pampandi|pampu|bhejo|bhej\s*do|de\s*do|dedo|chahiye|kavali|anuppu|anuppunga|kudu|kodi|send|share|in\s+dm|dm|inbox)\b|\s*\?+)/i;

/**
 * Detects explicit comment requests asking for a post's link or downloadable resource
 * (English + Romanized Hindi/Telugu/Tamil/Kannada) without colliding with general
 * business/contact/store/product enquiries.
 */
export function isExplicitCommentLinkOrResourceRequest(text: string | null | undefined): boolean {
  const raw = (text || '').trim();
  if (!raw) return false;
  const cleaned = raw
    .replace(/@[\w.]+/g, ' ')
    .replace(/[!.,;:()[\]{}"'`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return false;

  const bareCandidate = cleaned.replace(/\?+/g, '').trim();
  if (bareCandidate && BARE_RESOURCE_COMMENT_REGEX.test(bareCandidate)) {
    return true;
  }
  if (EXPLICIT_ASK_RESOURCE_REGEX.test(cleaned)) {
    return true;
  }
  return RESOURCE_WITH_REQUEST_CUE_REGEX.test(cleaned);
}

const UNIQUE_REPLY_OPENERS = [
  'Done!',
  'Sent!',
  'On its way!',
  'All yours!',
  'Boom —',
  'There you go!',
  'Got it!',
  'Yep!',
  'Sorted!',
  'Just now —',
  'Okay!',
  'Hey!',
];
const UNIQUE_REPLY_BODIES = [
  'the link just landed in your inbox',
  'peek in your inbox, it is there',
  'dropped it in your inbox',
  'slid it into your inbox',
  'it is waiting in your inbox',
  'your inbox has a little something for you',
  'peek at your inbox for the link',
  'sent it over, take a look in your inbox',
];
const UNIQUE_REPLY_CLOSERS = ['📩', '👀', '🙌', '💌', '🚀', ''];

function normalizeForReplyCompare(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/@[\w.]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sharesWordPhrase(a: string, b: string, size = 3): boolean {
  const wa = a.split(' ').filter(Boolean);
  const wb = b.split(' ').filter(Boolean);
  if (wa.length < size || wb.length < size) return false;
  const grams = new Set<string>();
  for (let i = 0; i <= wb.length - size; i++) grams.add(wb.slice(i, i + size).join(' '));
  for (let i = 0; i <= wa.length - size; i++) {
    if (grams.has(wa.slice(i, i + size).join(' '))) return true;
  }
  return false;
}

type ReplyRepetitionLevel = 'identical' | 'same_opening' | 'shared_phrase' | 'unique';

function classifyReplyRepetition(candidate: string, recentReplies: string[]): ReplyRepetitionLevel {
  const c = normalizeForReplyCompare(candidate);
  const cOpening = c.split(' ').slice(0, 2).join(' ');
  let level: ReplyRepetitionLevel = 'unique';
  for (const prev of recentReplies.slice(0, 30)) {
    const p = normalizeForReplyCompare(prev);
    if (!p) continue;
    if (p === c) return 'identical';
    if (cOpening && p.split(' ').slice(0, 2).join(' ') === cOpening) level = 'same_opening';
    else if (level === 'unique' && sharesWordPhrase(c, p, 3)) level = 'shared_phrase';
  }
  return level;
}

/**
 * Builds a fresh "check your DM" public reply (hundreds of combinations) that avoids
 * repeating any recent reply's wording, opening, or multi-word phrase.
 */
function generateUniqueCheckDmReply(recentReplies: string[]): string {
  const combos: string[] = [];
  for (const opener of UNIQUE_REPLY_OPENERS) {
    for (const body of UNIQUE_REPLY_BODIES) {
      const text = opener.endsWith('!')
        ? body.charAt(0).toUpperCase() + body.slice(1)
        : body;
      for (const closer of UNIQUE_REPLY_CLOSERS) {
        combos.push(`${opener} ${text}${closer ? ` ${closer}` : '!'}`);
      }
    }
  }
  // Fisher-Yates shuffle so every call explores a different order
  for (let i = combos.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [combos[i], combos[j]] = [combos[j], combos[i]];
  }
  const levels = combos.map((c) => ({ c, level: classifyReplyRepetition(c, recentReplies) }));
  const pick =
    levels.find((x) => x.level === 'unique') ||
    levels.find((x) => x.level === 'shared_phrase') ||
    levels.find((x) => x.level === 'same_opening') ||
    levels[0];
  return pick.c;
}

/**
 * Ensures the public reply sent to a verified follower whose link is dispatched via DM
 * directs them naturally to their inbox — never "DM us link" and never robotic
 * "Check your DM!" spam phrases banned by `BANNED_ROBOTIC_PHRASES`.
 */
export function ensureFollowerLinkPublicReply(
  candidateReply: string | null | undefined,
  recentReplies: string[] = [],
  inboundText?: string
): string {
  const trimmed = (candidateReply || '').trim();
  if (
    trimmed &&
    trimmed !== 'SKIP' &&
    !PUBLIC_REPLY_URL_REGEX.test(trimmed) &&
    !ASK_TO_DM_OR_FOLLOW_REGEX.test(trimmed) &&
    !BANNED_BOT_CUE_REGEX.test(trimmed) &&
    ALREADY_SAYS_INBOX_REGEX.test(trimmed) &&
    classifyReplyRepetition(trimmed, recentReplies) === 'unique'
  ) {
    return trimmed;
  }

  const normalizedRecentOpenings = new Set(
    recentReplies.slice(0, 10).map((r) =>
      (r || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .join(' ')
    )
  );

  let pool = INBOX_HANDOFF_VARIANTS;
  let useGenerator = true;
  if (inboundText?.trim()) {
    const lang = analyzeMessageLanguage(inboundText);
    const regional = INBOX_HANDOFF_REGIONAL_VARIANTS[lang.primaryLanguage];
    if (regional && regional.length > 0 && lang.script === 'romanized') {
      pool = regional;
      useGenerator = false;
    }
  }

  if (useGenerator) {
    return generateUniqueCheckDmReply(recentReplies);
  }

  for (const variant of pool) {
    const opening = variant
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join(' ');
    if (!normalizedRecentOpenings.has(opening)) {
      return variant;
    }
  }
  return pool[0];
}

export interface CommenterFollowCheckResult {
  isFollower: boolean;
  status: 'following' | 'not_following' | 'unknown';
  source: 'meta_live' | 'cached_verified' | 'unverified';
}

/**
 * Verifies whether an Instagram commenter follows the creator account BEFORE replying
 * to a link request in comments.
 *
 * Strategy:
 * 1. Collect candidate IGSIDs from the comment webhook `from.id` plus any consented
 *    DM IGSID stored in `workspace_contacts` / `instagram_dm_logs`.
 * 2. Query Meta's live `is_user_follow_business` field via `automation.checkUserFollowStatus`.
 *    (Falls back cleanly if mocked automations don't implement it.)
 * 3. If Meta returns `unknown` (e.g. comment-only user has not yet granted DM consent),
 *    fall back to cached verified follower status from prior DM follow-gate checks.
 * 4. If still unverified, returns `isFollower: false, source: 'unverified'` so the caller
 *    asks the user to follow `@author` and DM "link" (which grants consent and unlocks
 *    live verification inside DMs).
 */
export async function resolveCommenterFollowStatus(params: {
  workspaceId: string;
  accessToken: string;
  commenterId?: string | null;
  commenterUsername?: string | null;
  automation?: {
    checkUserFollowStatus?: (
      token: string,
      igsid: string
    ) => Promise<'following' | 'not_following' | 'unknown'>;
    checkUserFollowsBusiness?: (token: string, igsid: string) => Promise<boolean>;
  };
}): Promise<CommenterFollowCheckResult> {
  const { workspaceId, accessToken, commenterId, commenterUsername, automation } = params;
  const cleanUsername = commenterUsername ? commenterUsername.replace(/^@/, '').trim() : '';
  const candidateIds: string[] = [];
  const addCandidateId = (id?: string | null) => {
    const cleaned = (id || '').trim();
    if (cleaned && !candidateIds.includes(cleaned)) {
      candidateIds.push(cleaned);
    }
  };

  addCandidateId(commenterId);

  let cachedIsFollowing: boolean | null = null;
  let matchedContactId: string | null = null;

  // Step 1: Best-effort lookup of stored consented DM IGSID and cached follow status
  if (workspaceId && (commenterId || cleanUsername)) {
    try {
      if (commenterId) {
        const { data: contactById } = await supabaseAdmin
          .from('workspace_contacts')
          .select('id, platform_user_id, is_following_business')
          .eq('workspace_id', workspaceId)
          .eq('platform', 'instagram')
          .eq('platform_user_id', commenterId.trim())
          .maybeSingle();
        if (contactById) {
          matchedContactId = contactById.id || null;
          addCandidateId(contactById.platform_user_id);
          if (typeof contactById.is_following_business === 'boolean') {
            cachedIsFollowing = contactById.is_following_business;
          } else if (typeof (contactById as unknown as { is_following?: unknown }).is_following === 'boolean') {
            cachedIsFollowing = (contactById as unknown as { is_following: boolean }).is_following;
          }
        }
      }

      if (!matchedContactId && cleanUsername) {
        const { data: contactByName } = await supabaseAdmin
          .from('workspace_contacts')
          .select('id, platform_user_id, is_following_business')
          .eq('workspace_id', workspaceId)
          .eq('platform', 'instagram')
          .ilike('username', cleanUsername)
          .maybeSingle();
        if (contactByName) {
          matchedContactId = contactByName.id || null;
          addCandidateId(contactByName.platform_user_id);
          if (typeof contactByName.is_following_business === 'boolean') {
            cachedIsFollowing = contactByName.is_following_business;
          } else if (typeof (contactByName as unknown as { is_following?: unknown }).is_following === 'boolean') {
            cachedIsFollowing = (contactByName as unknown as { is_following: boolean }).is_following;
          }
        }
      }
    } catch (contactErr) {
      logger.debug('resolveCommenterFollowStatus: workspace_contacts lookup skipped', {
        workspaceId,
        error: contactErr instanceof Error ? contactErr.message : String(contactErr),
      });
    }

    try {
      let dmLog: {
        sender_id?: string | null;
        follow_status?: string | null;
        follow_verified?: boolean | null;
      } | null = null;

      if (commenterId) {
        const { data } = await supabaseAdmin
          .from('instagram_dm_logs')
          .select('sender_id, follow_status, follow_verified')
          .eq('workspace_id', workspaceId)
          .eq('sender_id', commenterId.trim())
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        dmLog = data || null;
      }

      if (!dmLog && cleanUsername) {
        const { data } = await supabaseAdmin
          .from('instagram_dm_logs')
          .select('sender_id, follow_status, follow_verified')
          .eq('workspace_id', workspaceId)
          .ilike('sender_username', cleanUsername)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        dmLog = data || null;
      }

      if (dmLog) {
        addCandidateId(dmLog.sender_id);
        if (cachedIsFollowing === null) {
          if (dmLog.follow_status === 'following' || dmLog.follow_verified === true) {
            cachedIsFollowing = true;
          } else if (dmLog.follow_status === 'not_following') {
            cachedIsFollowing = false;
          }
        }
      }
    } catch (dmErr) {
      logger.debug('resolveCommenterFollowStatus: instagram_dm_logs lookup skipped', {
        workspaceId,
        error: dmErr instanceof Error ? dmErr.message : String(dmErr),
      });
    }
  }

  // Step 2: Live Meta Graph API check across candidate IGSIDs
  if (accessToken && typeof automation?.checkUserFollowStatus === 'function') {
    for (const igsid of candidateIds) {
      try {
        const liveStatus = await automation.checkUserFollowStatus(accessToken, igsid);
        if (liveStatus === 'following' || liveStatus === 'not_following') {
          const isFollower = liveStatus === 'following';
          if (matchedContactId) {
            void supabaseAdmin
              .from('workspace_contacts')
              .update({ is_following_business: isFollower })
              .eq('id', matchedContactId)
              .then(
                () => {},
                () => {}
              );
          }
          return {
            isFollower,
            status: liveStatus,
            source: 'meta_live',
          };
        }
      } catch (liveErr) {
        logger.debug('resolveCommenterFollowStatus: live check failed for candidate', {
          workspaceId,
          igsid,
          error: liveErr instanceof Error ? liveErr.message : String(liveErr),
        });
      }
    }
  }

  // Step 3: Cached verified follower status fallback when Meta returned unknown
  if (cachedIsFollowing === true) {
    return {
      isFollower: true,
      status: 'following',
      source: 'cached_verified',
    };
  }
  if (cachedIsFollowing === false) {
    return {
      isFollower: false,
      status: 'not_following',
      source: 'cached_verified',
    };
  }

  return {
    isFollower: false,
    status: 'unknown',
    source: 'unverified',
  };
}

/**
 * Shared guard for In-DM Follow-to-Unlock automation across synchronous webhook
 * and asynchronous QStash worker paths:
 *  1. Respects admin global `automation_enabled` kill switch.
 *  2. Enforces monthly `ig_comments_per_month` quota (combined IG replies + follow-gate DMs).
 */
export async function checkFollowGateDmEligibility(
  workspaceId: string,
  userId?: string | null
): Promise<{ allowed: boolean; reason?: string }> {
  try {
    const globalEnabled = await isAutomationEnabledServer();
    if (!globalEnabled) {
      return { allowed: false, reason: 'Automation disabled by administrator' };
    }
  } catch (flagErr) {
    logger.warn('Failed to verify automation feature flag for follow gate', {
      workspaceId,
      error: flagErr,
    });
  }

  try {
    const planCtx = await getPlanContext(userId || '', workspaceId);
    if (planCtx && planCtx.planStatus && planCtx.planStatus !== 'active' && planCtx.planStatus !== 'trialing') {
      return { allowed: false, reason: `Workspace plan status is ${planCtx.planStatus}` };
    }

    const monthlyLimit = planCtx?.limits?.ig_comments_per_month;
    if (typeof monthlyLimit === 'number' && monthlyLimit >= 0) {
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);
      const monthIso = monthStart.toISOString();

      let commentsUsed = 0;
      let dmGateUsed = 0;

      try {
        const { count } = await supabaseAdmin
          .from('instagram_comment_logs')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', workspaceId)
          .eq('auto_replied', true)
          .gte('created_at', monthIso);
        commentsUsed = count || 0;
      } catch {
        commentsUsed = 0;
      }

      try {
        const { count } = await supabaseAdmin
          .from('instagram_dm_logs')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', workspaceId)
          .eq('auto_replied', true)
          .in('follow_status', ['not_following', 'following'])
          .gte('created_at', monthIso);
        dmGateUsed = count || 0;
      } catch {
        dmGateUsed = 0;
      }

      if (commentsUsed + dmGateUsed >= monthlyLimit) {
        return {
          allowed: false,
          reason: `Monthly Instagram automation quota reached (${commentsUsed + dmGateUsed}/${monthlyLimit})`,
        };
      }
    }
  } catch (err) {
    logger.warn('Follow-gate eligibility quota check error', { workspaceId, error: err });
  }

  return { allowed: true };
}
