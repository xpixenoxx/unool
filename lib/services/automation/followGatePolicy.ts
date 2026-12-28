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

const CHECK_YOUR_DM_VARIANTS = [
  'Check your DM! Sent the link over 📩',
  'Just sent it over — check your DM! 📩',
  'Done! Check your DM for the link 📩',
  'Check your DM, just dropped the link there! 📩',
];

const CHECK_YOUR_DM_REGIONAL_VARIANTS: Partial<Record<string, string[]>> = {
  te: [
    'Check your DM! Link pampincha 📩',
    'DM chudu! Details pampincha 📩',
  ],
  hi: [
    'Check your DM! Link bhej diya 📩',
    'DM dekho, details bhej di hain 📩',
  ],
  ta: [
    'Check your DM! Link anuppi iruken 📩',
    'DM paaru, details anuppi iruken 📩',
  ],
};

const ASK_TO_DM_OR_FOLLOW_REGEX =
  /\b(?:dm\s+us|message\s+us|send\s+us\s+a?\s*dm|inbox\s+us|follow\s+@)/i;
const ALREADY_SAYS_CHECK_DM_REGEX =
  /\bcheck\s+(?:your\s+)?dms?\b|\bsent\b.*\bdm|\bdropped\b.*\bdm|\binbox\b|\bdm\s+(?:chudu|dekho|paaru|pampincha|bhej|anupp)|\b(?:pampincha|bhej\s*diya|anuppi)\b/i;

/**
 * Ensures the public reply sent to a verified follower whose link was dispatched via DM
 * tells them to "check your DM" — never "DM us link".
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
    !ASK_TO_DM_OR_FOLLOW_REGEX.test(trimmed) &&
    ALREADY_SAYS_CHECK_DM_REGEX.test(trimmed)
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

  let pool = CHECK_YOUR_DM_VARIANTS;
  if (inboundText?.trim()) {
    const lang = analyzeMessageLanguage(inboundText);
    const regional = CHECK_YOUR_DM_REGIONAL_VARIANTS[lang.primaryLanguage];
    if (regional && regional.length > 0 && lang.script === 'romanized') {
      pool = regional;
    }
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
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);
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
