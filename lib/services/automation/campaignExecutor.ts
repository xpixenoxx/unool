import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import {
  InstagramCommentAutomation,
  sanitizeOutboundLinks,
  type MessagingUserProfile,
} from '@/lib/services/InstagramCommentAutomation';
import { classifyMetaError } from '@/lib/services/automation/metaErrors';
import {
  hasRecentCampaignEnrollment,
  pickRotatingPublicReply,
  selectAbVariant,
  type InstagramCampaign,
} from '@/lib/services/automation/campaignMatcher';
import { lexicalEntropyGuard } from '@/lib/services/automation/lexical';
import { detectMessageLanguageHint } from '@/lib/services/automation/aiReplyQuality';
import {
  buildMultilingualPromptBlock,
  deriveConversationLanguageContext,
} from '@/lib/services/automation/multilingualEngine';
import { GroqProvider } from '@/lib/ai/providers/GroqProvider';
import { config } from '@/lib/config/schema';
import { z } from 'zod';
import { upsertWorkspaceContact, type LeadCaptureState } from '@/lib/services/automation/leadCapture';
import { createTrackedLink } from '@/lib/services/automation/trackedLinks';
import {
  rewriteWorkspaceUnoolSubdomainUrl,
  rewriteWorkspaceUnoolSubdomainsInText,
} from '@/lib/services/automation/linkResolver';
import { computeContactIntentScore } from '@/lib/services/automation/intentScore';
import { dispatchWorkspaceWebhooks } from '@/lib/services/automation/leadSync';
import { recordBudgetedNotification } from '@/lib/services/automation/notificationBudget';
import { queueService } from '@/lib/services/QueueService';
import {
  formatFollowGatePublicAsk,
  ensureFollowerLinkPublicReply,
  resolveCommenterFollowStatus,
} from '@/lib/services/automation/followGatePolicy';

export interface CampaignTransport {
  postPublicReply?: (text: string) => Promise<{ ok: boolean; replyId?: string | null }>;
  sendCommentPrivateReply?: (text: string) => Promise<{ ok: boolean; messageId?: string | null }>;
  sendDirectMessage?: (text: string) => Promise<{ ok: boolean; messageId?: string | null }>;
}

export interface ExecuteCampaignInput {
  platform?: 'instagram' | 'facebook';
  workspaceId: string;
  connectionId: string;
  igUserId: string;
  brandUsername: string;
  accessToken: string;
  automation: InstagramCommentAutomation;
  campaign: InstagramCampaign;
  surface: InstagramCampaign['trigger_surface'];
  triggerEventId: string; // commentId or messageId
  mediaId?: string | null;
  platformUserId?: string | null; // commenter IGSID or DM senderId
  username?: string | null;
  inboundText: string;
  recentPublicReplies?: string[];
  vipFollowerThreshold?: number;
  profile?: MessagingUserProfile | null;
  existingEnrollmentId?: string | null;
  transport?: CampaignTransport;
}

/**
 * Schedules a delayed QStash follow-up nudge for an enrollment and saves its QStash message ID
 * so clicking `/go/[code]` can cancel it automatically.
 */
export async function scheduleCampaignNudge(params: {
  workspaceId: string;
  connectionId: string;
  platformUserId: string;
  username?: string | null;
  brandUsername: string;
  campaignId: string;
  enrollmentId: string;
  nudgeDelayMinutes?: number | null;
  nudgeText?: string | null;
  linkUrl?: string | null;
}): Promise<string | null> {
  if (
    !params.nudgeText?.trim() ||
    !params.enrollmentId ||
    !params.platformUserId ||
    !queueService.isAvailable()
  ) {
    return null;
  }

  const delaySec = Math.max(300, Math.min(22 * 3600, (params.nudgeDelayMinutes || 180) * 60));
  const cleanBrand = params.brandUsername.startsWith('@')
    ? params.brandUsername
    : `@${params.brandUsername}`;

  const nudgeMsgId = await queueService.enqueueInstagramOutboundTask({
    jobId: `nudge_${params.enrollmentId}`,
    jobType: 'campaign_nudge',
    workspaceId: params.workspaceId,
    connectionId: params.connectionId,
    messageId: `nudge_${params.enrollmentId}`,
    senderId: params.platformUserId,
    senderUsername: params.username || undefined,
    dmText: interpolateTemplate(params.nudgeText, {
      username: params.username ? `@${params.username}` : 'there',
      brand: cleanBrand,
      link: params.linkUrl || '',
    }),
    enrollmentId: params.enrollmentId,
    campaignId: params.campaignId,
    delaySeconds: delaySec,
  });

  if (nudgeMsgId) {
    await supabaseAdmin
      .from('campaign_enrollments')
      .update({ nudge_qstash_id: nudgeMsgId })
      .eq('id', params.enrollmentId);
  }

  return nudgeMsgId;
}

export interface ExecuteCampaignResult {
  executed: boolean;
  skippedReason?: string;
  publicReplySent: boolean;
  dmSent: boolean;
  dmText?: string;
  publicReplyText?: string;
  enrollmentId?: string;
  abVariant?: 'A' | 'B';
  couponCode?: string | null;
}

function interpolateTemplate(
  template: string,
  vars: Record<string, string | null | undefined>
): string {
  let out = template || '';
  for (const [k, v] of Object.entries(vars)) {
    const val = (v ?? '').trim();
    const pattern = val.startsWith('@')
      ? new RegExp(`@?\\{\\{?${k}\\}?\\}`, 'gi')
      : new RegExp(`\\{\\{?${k}\\}?\\}`, 'gi');
    out = out.replace(pattern, val);
  }
  return out.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

async function claimUniqueCoupon(
  campaignId: string,
  contactId: string | null,
  workspaceId: string
): Promise<string | null> {
  if (!contactId) return null;
  try {
    if (typeof (supabaseAdmin as any).rpc === 'function') {
      const { data, error } = await (supabaseAdmin as any).rpc('claim_campaign_coupon', {
        p_campaign_id: campaignId,
        p_contact_id: contactId,
        p_workspace_id: workspaceId,
      });
      if (!error && typeof data === 'string' && data.trim()) {
        return data.trim();
      }
    }
  } catch (err) {
    logger.debug('claimUniqueCoupon skipped', {
      campaignId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return null;
}

const humanizedOpeningSchema = z.object({
  publicReply: z.string().min(4).max(220),
  dmOpener: z.string().min(4).max(260),
});

const BANNED_ROBOTIC_PHRASES = /\b(check\s+(?:your\s+)?(?:dm|dms|inbox)|dm\s+sent|link\s+in\s+dm|link\s+sent|sent\s+you\s+a\s+dm|thanks\s+for\s+reaching\s+out)\b/i;

/**
 * Anti-"Check DM 🚀" Human Starter Generator (`humanize_opening`).
 * Wraps 100% deterministic campaign links & atomic coupons inside a unique,
 * commenter-specific, thread-entropy-checked human public reply (with a threadHook
 * question) and a natural conversational Turn-1 DM opener.
 */
export async function generateHumanizedCampaignOpening(params: {
  platform?: 'instagram' | 'facebook';
  workspaceId: string;
  mediaId?: string | null;
  campaignName: string;
  brandUsername: string;
  commenterUsername?: string;
  inboundText: string;
  baseDmBody: string;
  recentThreadReplies: string[];
}): Promise<{ publicReply: string | null; dmLeadIn: string | null }> {
  const apiKey = config.GROQ_API_KEY || process.env.GROQ_API_KEY;
  if (!apiKey) {
    return { publicReply: null, dmLeadIn: null };
  }

  const platform = params.platform || 'instagram';
  const lexicalKey = platform === 'facebook' ? `fb:${params.workspaceId}` : params.workspaceId;
  const platformLabel = platform === 'facebook' ? 'Facebook' : 'Instagram';

  try {
    const recent =
      params.recentThreadReplies.length > 0
        ? params.recentThreadReplies
        : await lexicalEntropyGuard.getRecentReplies(lexicalKey, 25, params.mediaId || undefined);

    const langCtx = deriveConversationLanguageContext(params.inboundText, []);
    const languageBlock = buildMultilingualPromptBlock(langCtx, 'comment');
    const languageHint = detectMessageLanguageHint(params.inboundText);
    const groq = new GroqProvider(apiKey, 'openai/gpt-oss-20b');

    const prompt = `You write natural, human-sounding ${platformLabel} replies for ${params.brandUsername} (campaign: "${params.campaignName}").
Commenter: ${params.commenterUsername ? `@${params.commenterUsername}` : 'a follower'}
Their exact comment/message: "${params.inboundText.slice(0, 240)}"
Core offer context: "${params.baseDmBody.slice(0, 220)}"
${languageHint ? `Language mirror: ${languageHint}` : ''}
${languageBlock}
Recent replies on this thread (NEVER repeat their first 2 words or phrasing):
${recent.slice(-8).map((r, idx) => `${idx + 1}. "${r}"`).join('\n') || '(none yet)'}

STRICT RULES:
1. NEVER write "Sent!", "Link sent", "DM sent", "Hey!", "Great!", or "Thanks for reaching out".
2. publicReply (max 24 words): Reference what they wrote in their SAME language/script (if Romanized Telugu/Hindi/Tamil, reply in natural spoken Telugu+English / Hinglish — NOT pure English!), let them know casually you dropped the link/details in their DM/inbox, and optionally end with a short natural question. Max 1 emoji.
3. dmOpener (1 short sentence, max 22 words): A warm, human conversational opening line in their SAME language/script acknowledging their comment BEFORE we append the exact resource link below it. Do NOT invent any URLs, prices, or promo codes.

Return ONLY valid JSON:
{"publicReply": "...", "dmOpener": "..."}`;

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<null>((resolve) => {
      timeoutHandle = setTimeout(() => resolve(null), 3500);
    });

    const genResult = await Promise.race([
      groq.generateObject(prompt, humanizedOpeningSchema, {
        model: 'openai/gpt-oss-20b',
        temperature: 0.78,
        maxTokens: 2000,
      }),
      timeoutPromise,
    ]).finally(() => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    });

    if (!genResult || !genResult.ok) {
      return { publicReply: null, dmLeadIn: null };
    }

    const rawPub = sanitizeOutboundLinks(genResult.value.publicReply.trim(), []);
    const rawDmLead = sanitizeOutboundLinks(genResult.value.dmOpener.trim(), []);

    const pubValid =
      rawPub.length >= 8 &&
      !BANNED_ROBOTIC_PHRASES.test(rawPub) &&
      !lexicalEntropyGuard.isTooSimilar(rawPub, recent);

    if (pubValid) {
      lexicalEntropyGuard.recordReply(lexicalKey, rawPub, params.mediaId || undefined);
    }

    const dmValid = rawDmLead.length >= 6 && !BANNED_ROBOTIC_PHRASES.test(rawDmLead);

    return {
      publicReply: pubValid ? rawPub : null,
      dmLeadIn: dmValid ? rawDmLead : null,
    };
  } catch (err) {
    logger.debug('generateHumanizedCampaignOpening fallback triggered', {
      workspaceId: params.workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { publicReply: null, dmLeadIn: null };
  }
}

/**
 * Executes a matched deterministic SignalDM campaign across Comments, Live Comments,
 * Story Replies, Story Mentions, Reel Shares, Ad Referrals, or DM Keywords.
 */
export async function executeMatchedCampaign(
  input: ExecuteCampaignInput
): Promise<ExecuteCampaignResult> {
  const {
    platform = 'instagram',
    workspaceId,
    connectionId,
    igUserId,
    brandUsername,
    accessToken,
    automation,
    campaign,
    surface,
    triggerEventId,
    mediaId,
    platformUserId,
    username,
    inboundText,
    recentPublicReplies = [],
    vipFollowerThreshold = 10000,
    transport,
  } = input;

  const isFacebook = platform === 'facebook';
  const userKey = platformUserId || username || triggerEventId;

  const postPub = async (text: string): Promise<boolean> => {
    if (transport?.postPublicReply) {
      const r = await transport.postPublicReply(text);
      return Boolean(r?.ok);
    }
    const r = await automation.postPublicReply(
      accessToken,
      mediaId || '',
      triggerEventId,
      text,
      username || undefined
    );
    return Boolean(r);
  };

  const sendCommentDm = async (text: string): Promise<boolean> => {
    if (transport?.sendCommentPrivateReply) {
      const r = await transport.sendCommentPrivateReply(text);
      return Boolean(r?.ok);
    }
    const r = await automation.sendDmForComment(
      accessToken,
      igUserId,
      triggerEventId,
      platformUserId || undefined,
      text
    );
    return Boolean(r);
  };

  const sendDirectDm = async (text: string): Promise<boolean> => {
    if (transport?.sendDirectMessage) {
      const r = await transport.sendDirectMessage(text);
      return Boolean(r?.ok);
    }
    const r = await automation.sendPrivateMessage(
      accessToken,
      igUserId,
      platformUserId || '',
      text
    );
    return Boolean(r);
  };

  // 1. Per-user-per-post deduplication
  if (campaign.dedup_user_post_hours > 0 && platformUserId) {
    const alreadyEnrolled = await hasRecentCampaignEnrollment(
      workspaceId,
      campaign.id,
      platformUserId,
      mediaId,
      campaign.dedup_user_post_hours
    );
    if (alreadyEnrolled) {
      return {
        executed: false,
        skippedReason: 'dedup_window_active',
        publicReplySent: false,
        dmSent: false,
      };
    }
  }

  // 2. Fetch consented messaging profile if we have a DM-surface IGSID
  const isDmSurface =
    surface === 'story_reply' ||
    surface === 'story_mention' ||
    surface === 'dm_keyword' ||
    surface === 'ad_referral' ||
    surface === 'reel_share' ||
    surface === 'post_share';

  let profile = input.profile || null;
  if (!isFacebook && !profile && isDmSurface && platformUserId) {
    profile = await automation.fetchMessagingUserProfile(accessToken, platformUserId);
  }

  // 3. Upsert Audience Vault contact + compute intent score
  const resolvedUsername = profile?.username || username || undefined;
  const intent = computeContactIntentScore({
    leadScoreLegacy: 2,
    classification: 'link_request',
    isFollowing: profile?.isUserFollowBusiness,
    isVip: Boolean(
      profile?.isVerifiedUser ||
        (typeof profile?.followerCount === 'number' && profile.followerCount >= vipFollowerThreshold)
    ),
    inboundText,
    lastInteractionAt: new Date().toISOString(),
  });

  const contact = platformUserId
    ? await upsertWorkspaceContact({
        workspaceId,
        platform,
        platformUserId,
        ...(isFacebook ? { fullName: resolvedUsername || null } : { username: resolvedUsername }),
        profile,
        incrementComments: !isDmSurface,
        incrementDms: isDmSurface,
        intentScore: intent.score,
        lastCampaignId: campaign.id,
        addTags: [campaign.name.slice(0, 32)],
        vipFollowerThreshold,
      })
    : null;

  if (contact?.opted_out) {
    return {
      executed: false,
      skippedReason: 'contact_opted_out',
      publicReplySent: false,
      dmSent: false,
    };
  }

  // VIP real-time ping (respecting Notification Budget with VIP bypass)
  if (contact?.is_vip) {
    void recordBudgetedNotification({
      workspaceId,
      type: 'vip_dm',
      title: `VIP @${resolvedUsername || 'creator'} triggered "${campaign.name}"`,
      body: inboundText.slice(0, 200),
      dedupKey: `vip:${campaign.id}:${userKey}`,
    });
  }

  // 4. Select A/B Variant & create enrollment record
  const abVariant = selectAbVariant(campaign, userKey);
  const rawDmTemplateRaw =
    abVariant === 'B' && campaign.ab_variant_b_dm?.trim()
      ? campaign.ab_variant_b_dm
      : campaign.dm_message;
  const rawDmTemplate =
    rawDmTemplateRaw && /\.unool\.co/i.test(rawDmTemplateRaw)
      ? await rewriteWorkspaceUnoolSubdomainsInText(workspaceId, rawDmTemplateRaw)
      : rawDmTemplateRaw;
  const rawCtaUrlRaw =
    abVariant === 'B' && campaign.ab_variant_b_cta_url?.trim()
      ? campaign.ab_variant_b_cta_url
      : campaign.dm_cta_url;
  const rawCtaUrl = rawCtaUrlRaw
    ? await rewriteWorkspaceUnoolSubdomainUrl(workspaceId, rawCtaUrlRaw)
    : rawCtaUrlRaw;

  let enrollmentId: string | undefined;
  let isNewEnrollment = true;
  if (input.existingEnrollmentId?.trim()) {
    enrollmentId = input.existingEnrollmentId.trim();
    isNewEnrollment = false;
    try {
      await supabaseAdmin
        .from('campaign_enrollments')
        .update({
          contact_id: contact?.id || null,
          ...(profile?.isUserFollowBusiness === true ? { follow_verified: true } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', enrollmentId);
    } catch {
      // Non-fatal
    }
  } else {
    try {
      const { data: enrollRow } = await supabaseAdmin
        .from('campaign_enrollments')
        .insert({
          workspace_id: workspaceId,
          campaign_id: campaign.id,
          contact_id: contact?.id || null,
          platform_user_id: userKey,
          media_id: mediaId || null,
          trigger_event_id: triggerEventId,
          ab_variant: abVariant,
          stage: 'triggered',
          follow_verified: Boolean(profile?.isUserFollowBusiness),
        })
        .select('id')
        .maybeSingle();
      enrollmentId = enrollRow?.id;
    } catch {
      // Non-fatal
    }
  }

  // 5. Claim atomic unique coupon if needed
  const needsCoupon =
    rawDmTemplate.includes('{{coupon}}') || rawDmTemplate.includes('{coupon}');
  const couponCode = needsCoupon
    ? await claimUniqueCoupon(campaign.id, contact?.id || null, workspaceId)
    : null;

  // 6. Generate tracked link (/go/[code]) for CTR & nudge cancellation
  const tracked = rawCtaUrl
    ? await createTrackedLink({
        workspaceId,
        destinationUrl: rawCtaUrl,
        campaignId: campaign.id,
        enrollmentId: enrollmentId || null,
        contactId: contact?.id || null,
        postId: campaign.post_id || null,
        abVariant,
      })
    : { shortUrl: '', code: null };

  const cleanBrand = brandUsername.startsWith('@') ? brandUsername : `@${brandUsername}`;
  const baseDmMessage = interpolateTemplate(rawDmTemplate, {
    username: resolvedUsername ? `@${resolvedUsername}` : 'there',
    brand: cleanBrand,
    link: tracked.shortUrl || rawCtaUrl || '',
    coupon: couponCode || '',
  });

  // Anti-"Check DM 🚀" Human Starter Mode (default ON unless explicitly set false)
  const shouldHumanize = campaign.humanize_opening !== false;
  const humanized = shouldHumanize
    ? await generateHumanizedCampaignOpening({
        platform,
        workspaceId,
        mediaId,
        campaignName: campaign.name,
        brandUsername: cleanBrand,
        commenterUsername: resolvedUsername,
        inboundText,
        baseDmBody: baseDmMessage,
        recentThreadReplies: recentPublicReplies,
      })
    : { publicReply: null, dmLeadIn: null };

  const finalDmMessage = humanized.dmLeadIn
    ? `${humanized.dmLeadIn}\n\n${baseDmMessage}`
    : baseDmMessage;

  const finalDmWithLink =
    tracked.shortUrl && !finalDmMessage.includes(tracked.shortUrl) && !campaign.dm_card_title
      ? `${finalDmMessage}\n\n${tracked.shortUrl}`
      : finalDmMessage;

  let publicReplySent = false;
  let publicReplyText: string | undefined;
  let dmSent = false;
  let commentFollowVerified = false;
  let dmFollowVerified = false;

  // ── COMMENT / LIVE COMMENT EXECUTION PATH ─────────────────────────────────
  if (!isDmSurface) {
    // When Opening DM Button is enabled (IG only), skip the pre-DM follow check so we can
    // open the 24h DM window first; Follow-Gate + Lead Capture run on postback tap.
    if (!isFacebook && campaign.dm_opening_enabled) {
      const rotatingPublic = pickRotatingPublicReply(campaign.public_replies || [], recentPublicReplies);
      const chosenPublic =
        humanized.publicReply ||
        rotatingPublic ||
        (surface === 'comment'
          ? ensureFollowerLinkPublicReply(null, recentPublicReplies, inboundText)
          : null);
      if (chosenPublic && surface === 'comment') {
        const rawFormattedPublic = humanized.publicReply
          ? chosenPublic
          : interpolateTemplate(chosenPublic, {
              username: resolvedUsername ? `@${resolvedUsername}` : 'there',
              brand: cleanBrand,
            });
        const formattedPublic = ensureFollowerLinkPublicReply(
          rawFormattedPublic,
          recentPublicReplies,
          inboundText
        );
        const pubRes = await automation.postPublicReply(
          accessToken,
          mediaId || '',
          triggerEventId,
          formattedPublic,
          resolvedUsername
        );
        if (pubRes) {
          publicReplySent = true;
          publicReplyText = formattedPublic;
        }
      }

      const openPrompt = interpolateTemplate(
        campaign.dm_opening_text || 'Hey! Tap below and I will send it right over 👇',
        { username: resolvedUsername ? `@${resolvedUsername}` : 'there', brand: cleanBrand }
      );
      const openRes = await automation.sendOpeningDmButton(
        accessToken,
        igUserId,
        triggerEventId,
        openPrompt,
        campaign.dm_opening_button_title || 'Send it to me',
        `OPEN_CAMPAIGN:${campaign.id}:${enrollmentId || ''}`
      );
      dmSent = Boolean(openRes);

      if (dmSent || publicReplySent) {
        try {
          const nowIso = new Date().toISOString();
          await Promise.allSettled([
            isNewEnrollment
              ? supabaseAdmin
                  .from('instagram_campaigns')
                  .update({
                    total_sends: (campaign.total_sends || 0) + 1,
                    updated_at: nowIso,
                  })
                  .eq('id', campaign.id)
              : Promise.resolve(),
            enrollmentId
              ? supabaseAdmin
                  .from('campaign_enrollments')
                  .update({
                    stage: dmSent ? 'opening_sent' : 'triggered',
                    dm_sent_at: dmSent ? nowIso : null,
                    updated_at: nowIso,
                  })
                  .eq('id', enrollmentId)
              : Promise.resolve(),
          ]);
          void dispatchWorkspaceWebhooks(workspaceId, 'campaign.triggered', {
            campaignId: campaign.id,
            campaignName: campaign.name,
            surface,
            username: resolvedUsername || null,
            abVariant,
            couponCode: null,
            dmSent,
            publicReplySent,
          });
        } catch {
          // Non-fatal
        }
      }

      return {
        executed: true,
        publicReplySent,
        publicReplyText,
        dmSent,
        dmText: openPrompt,
        enrollmentId,
        abVariant,
        couponCode: null,
      };
    }

    // Follow-gate verification BEFORE replying to a direct comment link request (IG only)
    if (!isFacebook && campaign.require_follow) {
      const followCheck = await resolveCommenterFollowStatus({
        workspaceId,
        accessToken,
        commenterId: platformUserId,
        commenterUsername: resolvedUsername,
        automation,
      });
      if (!followCheck.isFollower) {
        if (surface === 'comment') {
          const askPublic = formatFollowGatePublicAsk(campaign.follow_ask_text, cleanBrand);
          const pubRes = await automation.postPublicReply(
            accessToken,
            mediaId || '',
            triggerEventId,
            askPublic,
            resolvedUsername
          );
          if (pubRes) {
            publicReplySent = true;
            publicReplyText = askPublic;
          }
        }
        if (enrollmentId) {
          await supabaseAdmin
            .from('campaign_enrollments')
            .update({ stage: 'follow_gate_pending', updated_at: new Date().toISOString() })
            .eq('id', enrollmentId);
        }
        return {
          executed: true,
          publicReplySent,
          publicReplyText,
          dmSent: false,
          enrollmentId,
          abVariant,
          couponCode,
        };
      }
      commentFollowVerified = true;
    }

    // Always post BOTH a public reply AND a DM for verified followers on comments
    const willSendDmToFollower = Boolean(finalDmWithLink);
    const rotatingPublic = pickRotatingPublicReply(campaign.public_replies || [], recentPublicReplies);
    const chosenPublic =
      humanized.publicReply ||
      rotatingPublic ||
      (surface === 'comment' && willSendDmToFollower
        ? ensureFollowerLinkPublicReply(null, recentPublicReplies, inboundText)
        : null);
    if (chosenPublic && surface === 'comment') {
      const rawFormattedPublic = humanized.publicReply
        ? chosenPublic
        : interpolateTemplate(chosenPublic, {
            username: resolvedUsername ? `@${resolvedUsername}` : 'there',
            brand: cleanBrand,
          });
      const formattedPublic = willSendDmToFollower
        ? ensureFollowerLinkPublicReply(rawFormattedPublic, recentPublicReplies, inboundText)
        : rawFormattedPublic;
      const pubResOk = await postPub(formattedPublic);
      if (pubResOk) {
        publicReplySent = true;
        publicReplyText = formattedPublic;
      } else {
        logger.warn('Campaign public reply returned null before DM dispatch', {
          platform,
          workspaceId,
          campaignId: campaign.id,
          commentId: triggerEventId,
        });
      }
    }

    // Comment-triggered Email/Phone lead capture on Facebook (no IG postback buttons on FB)
    const commentNeedsEmail =
      isFacebook &&
      Boolean(platformUserId) &&
      campaign.capture_email &&
      !(campaign.skip_if_already_captured && contact?.email);
    const commentNeedsPhone =
      isFacebook &&
      Boolean(platformUserId) &&
      !commentNeedsEmail &&
      campaign.capture_phone &&
      !(campaign.skip_if_already_captured && contact?.phone);

    if (commentNeedsEmail || commentNeedsPhone) {
      const promptText = interpolateTemplate(
        campaign.capture_prompt ||
          (commentNeedsEmail
            ? 'Drop your best email below and I will send your access right over 👇'
            : 'Drop your WhatsApp / phone number below so I can send your access right over 👇'),
        { username: resolvedUsername ? `@${resolvedUsername}` : 'there', brand: cleanBrand }
      );
      const nextCaptureState: LeadCaptureState = {
        campaignId: campaign.id,
        awaiting: commentNeedsEmail ? 'email' : 'phone',
        deliveryMessage: finalDmMessage,
        ctaUrl: tracked.shortUrl || rawCtaUrl || null,
        ctaTitle: campaign.dm_cta_title || null,
        sendEmailDelivery: campaign.send_email_delivery,
        emailSubject: campaign.email_subject || null,
        emailBody: campaign.email_body || null,
        confirmText: campaign.capture_confirm_text || null,
        attempts: 0,
        startedAt: new Date().toISOString(),
        enrollmentId: enrollmentId || null,
        nudgeEnabled: false,
        nudgeDelayMinutes: campaign.nudge_delay_minutes ?? 180,
        nudgeText: null,
        connectionId,
        brandUsername: cleanBrand,
      };
      await upsertWorkspaceContact({
        workspaceId,
        platform,
        platformUserId: platformUserId!,
        leadCaptureState: nextCaptureState,
      });
      dmSent = await sendCommentDm(promptText);
      if (enrollmentId) {
        await supabaseAdmin
          .from('campaign_enrollments')
          .update({
            stage: 'lead_capture_pending',
            dm_sent_at: dmSent ? new Date().toISOString() : null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', enrollmentId);
      }
      if (dmSent || publicReplySent) {
        try {
          if (isNewEnrollment) {
            await supabaseAdmin
              .from('instagram_campaigns')
              .update({
                total_sends: (campaign.total_sends || 0) + 1,
                updated_at: new Date().toISOString(),
              })
              .eq('id', campaign.id);
          }
        } catch {
          // Non-fatal
        }
      }
      return {
        executed: true,
        publicReplySent,
        publicReplyText,
        dmSent,
        dmText: promptText,
        enrollmentId,
        abVariant,
        couponCode,
      };
    }

    // Direct Private Reply (Card on IG or Text on IG/FB)
    if (finalDmWithLink) {
      if (!isFacebook && campaign.dm_card_title && (tracked.shortUrl || rawCtaUrl)) {
        const cardRes = await automation.sendGenericTemplateCard(
          accessToken,
          igUserId,
          { commentId: triggerEventId },
          [
            {
              title: campaign.dm_card_title,
              subtitle: campaign.dm_card_subtitle || finalDmMessage.slice(0, 80),
              image_url: campaign.dm_card_image_url || undefined,
              buttons: [
                {
                  type: 'web_url',
                  title: campaign.dm_cta_title || 'Open Link',
                  url: tracked.shortUrl || rawCtaUrl!,
                },
              ],
            },
          ],
          finalDmWithLink
        );
        dmSent = Boolean(cardRes);
      } else {
        dmSent = await sendCommentDm(finalDmWithLink);
      }

      // Closed-DM Public Fallback if Private Reply failed and fallback is configured
      if (!dmSent && !publicReplySent && campaign.closed_dm_public_fallback?.trim() && surface === 'comment') {
        const fallbackPub = interpolateTemplate(campaign.closed_dm_public_fallback, {
          username: resolvedUsername ? `@${resolvedUsername}` : 'there',
          brand: cleanBrand,
          link: tracked.shortUrl || rawCtaUrl || '',
        });
        if (await postPub(fallbackPub)) {
          publicReplySent = true;
          publicReplyText = fallbackPub;
        }
      }

      // Schedule unclicked follow-up nudge for direct comment-to-DM deliveries (IG only)
      if (
        !isFacebook &&
        dmSent &&
        campaign.nudge_enabled &&
        campaign.nudge_text?.trim() &&
        enrollmentId &&
        platformUserId
      ) {
        await scheduleCampaignNudge({
          workspaceId,
          connectionId,
          platformUserId,
          username: resolvedUsername,
          brandUsername: cleanBrand,
          campaignId: campaign.id,
          enrollmentId,
          nudgeDelayMinutes: campaign.nudge_delay_minutes,
          nudgeText: campaign.nudge_text,
          linkUrl: tracked.shortUrl || rawCtaUrl || '',
        });
      }
    }
  } else if (platformUserId) {
    // ── 24H DM SURFACE PATH (Story Reply / Story Mention / DM Keyword / Ad / Reel Share / Messenger) ──
    if (!isFacebook) {
      await automation.sendSenderAction(accessToken, igUserId, platformUserId, 'mark_seen');
      await automation.sendSenderAction(accessToken, igUserId, platformUserId, 'typing_on');
    }

    // Step A: Follow-Gate check inside DM campaign (IG only)
    if (!isFacebook && campaign.require_follow && profile?.isUserFollowBusiness === false) {
      const cleanSenderHandle = resolvedUsername ? `@${resolvedUsername.replace(/^@+/, '')}` : '';
      const isRetry =
        /^CONFIRM_CAMPAIGN_FOLLOW:/i.test(inboundText) ||
        /i(?:'ve|’ve|ve|\s+have)?\s*followed/i.test(inboundText);
      const defaultAsk =
        `Hey ${cleanSenderHandle || 'there'}! 👋 Before we unlock the good stuff, we have one tiny question… 👀\n\nAre you following ${cleanBrand} yet? 💜\n\nHit the Follow button if you haven't already, then tap I've Followed! below so we can check!`;
      const askText = isRetry
        ? `Hold on, detective! 🕵️ We couldn't spot your follow just yet!\n\nMake sure you're following ${cleanBrand} and give it another try. Hit I've Followed! once you're in. 👀`
        : interpolateTemplate(campaign.follow_ask_text || defaultAsk, {
            username: cleanSenderHandle || 'there',
            brand: cleanBrand,
            author: cleanBrand,
          });
      const gateRes = await automation.sendButtonTemplateMessage(
        accessToken,
        igUserId,
        platformUserId,
        askText,
        [
          {
            type: 'postback',
            title: "I've Followed!",
            payload: `CONFIRM_CAMPAIGN_FOLLOW:${campaign.id}:${enrollmentId || ''}`,
          },
        ]
      );
      dmSent = Boolean(gateRes);
      if (enrollmentId) {
        await supabaseAdmin
          .from('campaign_enrollments')
          .update({ stage: 'follow_gate_pending', dm_sent_at: new Date().toISOString() })
          .eq('id', enrollmentId);
      }
      return {
        executed: true,
        publicReplySent: false,
        dmSent,
        dmText: askText,
        enrollmentId,
        abVariant,
        couponCode,
      };
    }

    if (campaign.require_follow && profile?.isUserFollowBusiness === true) {
      dmFollowVerified = true;
    }

    // Step B: Conversational Lead Capture (Email / Phone) before final delivery
    const needsEmail = campaign.capture_email && !(campaign.skip_if_already_captured && contact?.email);
    const needsPhone =
      !needsEmail && campaign.capture_phone && !(campaign.skip_if_already_captured && contact?.phone);

    if (needsEmail || needsPhone) {
      const promptText = interpolateTemplate(
        campaign.capture_prompt ||
          (needsEmail
            ? 'Drop your best email below and I will send your access right over 👇'
            : 'Drop your WhatsApp / phone number below so I can send your access right over 👇'),
        { username: resolvedUsername ? `@${resolvedUsername}` : 'there', brand: cleanBrand }
      );
      const nextCaptureState: LeadCaptureState = {
        campaignId: campaign.id,
        awaiting: needsEmail ? 'email' : 'phone',
        deliveryMessage: finalDmMessage,
        ctaUrl: tracked.shortUrl || rawCtaUrl || null,
        ctaTitle: campaign.dm_cta_title || null,
        sendEmailDelivery: campaign.send_email_delivery,
        emailSubject: campaign.email_subject || null,
        emailBody: campaign.email_body || null,
        confirmText: campaign.capture_confirm_text || null,
        attempts: 0,
        startedAt: new Date().toISOString(),
        enrollmentId: enrollmentId || null,
        nudgeEnabled: Boolean(campaign.nudge_enabled),
        nudgeDelayMinutes: campaign.nudge_delay_minutes ?? 180,
        nudgeText: campaign.nudge_text || null,
        connectionId,
        brandUsername: cleanBrand,
      };
      await upsertWorkspaceContact({
        workspaceId,
        platform,
        platformUserId,
        leadCaptureState: nextCaptureState,
      });
      dmSent = await sendDirectDm(promptText);
      if (enrollmentId) {
        await supabaseAdmin
          .from('campaign_enrollments')
          .update({
            stage: 'lead_capture_pending',
            dm_sent_at: new Date().toISOString(),
            ...(dmFollowVerified ? { follow_verified: true } : {}),
            updated_at: new Date().toISOString(),
          })
          .eq('id', enrollmentId);
      }
      return {
        executed: true,
        publicReplySent: false,
        dmSent,
        dmText: promptText,
        enrollmentId,
        abVariant,
        couponCode,
      };
    }

    // Step C: Direct DM Delivery (Rich Card on IG or Text on IG/FB + Extra Multi-Bubbles)
    if (!isFacebook && campaign.dm_card_title && (tracked.shortUrl || rawCtaUrl)) {
      const cardRes = await automation.sendGenericTemplateCard(
        accessToken,
        igUserId,
        { id: platformUserId },
        [
          {
            title: campaign.dm_card_title,
            subtitle: campaign.dm_card_subtitle || finalDmMessage.slice(0, 80),
            image_url: campaign.dm_card_image_url || undefined,
            buttons: [
              {
                type: 'web_url',
                title: campaign.dm_cta_title || 'Open Link',
                url: tracked.shortUrl || rawCtaUrl!,
              },
            ],
          },
        ],
        finalDmWithLink
      );
      dmSent = Boolean(cardRes);
    } else if (finalDmWithLink) {
      dmSent = await sendDirectDm(finalDmWithLink);
    }

    // Extra multi-bubble pacing messages
    if (dmSent && Array.isArray(campaign.dm_extra_bubbles) && campaign.dm_extra_bubbles.length > 0) {
      for (const extraRaw of campaign.dm_extra_bubbles.slice(0, 2)) {
        const extra = interpolateTemplate(extraRaw, {
          username: resolvedUsername ? `@${resolvedUsername}` : 'there',
          brand: cleanBrand,
          link: tracked.shortUrl || rawCtaUrl || '',
          coupon: couponCode || '',
        });
        if (extra) {
          await sendDirectDm(extra);
        }
      }
    }

    // Schedule unclicked follow-up nudge via QStash (IG only — cancelled automatically when /go/[code] is clicked!)
    if (!isFacebook && dmSent && campaign.nudge_enabled && campaign.nudge_text?.trim() && enrollmentId) {
      await scheduleCampaignNudge({
        workspaceId,
        connectionId,
        platformUserId,
        username: resolvedUsername,
        brandUsername: cleanBrand,
        campaignId: campaign.id,
        enrollmentId,
        nudgeDelayMinutes: campaign.nudge_delay_minutes,
        nudgeText: campaign.nudge_text,
        linkUrl: tracked.shortUrl || rawCtaUrl || '',
      });
    }
  }

  // 7. Update campaign send counters & enrollment completion
  if (dmSent || publicReplySent) {
    try {
      await Promise.allSettled([
        isNewEnrollment
          ? supabaseAdmin
              .from('instagram_campaigns')
              .update({
                total_sends: (campaign.total_sends || 0) + 1,
                updated_at: new Date().toISOString(),
              })
              .eq('id', campaign.id)
          : Promise.resolve(),
        enrollmentId
          ? supabaseAdmin
              .from('campaign_enrollments')
              .update({
                stage: dmSent ? 'delivered' : 'triggered',
                dm_sent_at: dmSent ? new Date().toISOString() : null,
                coupon_code: couponCode || null,
                ...(commentFollowVerified || dmFollowVerified ? { follow_verified: true } : {}),
                updated_at: new Date().toISOString(),
              })
              .eq('id', enrollmentId)
          : Promise.resolve(),
      ]);
      void dispatchWorkspaceWebhooks(workspaceId, 'campaign.triggered', {
        campaignId: campaign.id,
        campaignName: campaign.name,
        surface,
        username: resolvedUsername || null,
        abVariant,
        couponCode,
        dmSent,
        publicReplySent,
      });
    } catch {
      // Non-fatal
    }
  }

  return {
    executed: true,
    publicReplySent,
    dmSent,
    dmText: finalDmWithLink,
    publicReplyText,
    enrollmentId,
    abVariant,
    couponCode,
  };
}

export { classifyMetaError };
