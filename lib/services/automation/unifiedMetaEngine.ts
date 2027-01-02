import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  InstagramCommentAutomation,
  type AutomationConfig,
  type ClassifiedComment,
  type ClassifiedDM,
  type CommentEvent,
  type ConversationMessage,
  type DmEvent,
} from '@/lib/services/InstagramCommentAutomation';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { ContentHumanizer } from '@/lib/ai/engines/ContentHumanizer';
import { velocityThrottle } from './velocity';
import { lexicalEntropyGuard } from './lexical';
import { resolveCommentReviewFlag } from './reviewPolicy';
import { sanitizeTriageRationale } from './triageRationale';
import {
  buildPostResourceDmMessage,
  hasCommenterReceivedPostResourceDm,
  resolveCreatorDeliveryLink,
  resolvePostAttachedResource,
  resolveWorkspaceSubdomainUrl,
  type ResolvedPostAttachedResource,
} from './linkResolver';
import { preparePostResourceDmDelivery } from './postResourceFunnel';
import { trackPromotionalCommentEvent } from './promotionalLinkEngine';
import { loadCommentThreadContext } from './commentIntentEngine';
import {
  getPostAutomationContext,
  listWorkspacePostContexts,
} from './postContextService';
import {
  loadAdaptiveAiContext,
  recordAiReplyFeedback,
} from './voiceContextLoader';
import { detectConversationStopSignal } from './aiReplyQuality';
import {
  ensureFollowerLinkPublicReply,
  isExplicitCommentLinkOrResourceRequest,
} from './followGatePolicy';
import {
  normalizeCustomCommentTemplates,
  pickRandomCustomCommentTemplate,
  shouldUseCustomCommentTemplate,
} from './customCommentTemplates';
import { dispatchSoftFollowReminderDm } from './followReminder';
import {
  loadActiveWorkspaceCampaigns,
  matchCampaignWaterfall,
  type CampaignMatchResult,
  type CampaignTriggerSurface,
} from './campaignMatcher';
import {
  executeMatchedCampaign,
  scheduleCampaignNudge,
  type ExecuteCampaignResult,
} from './campaignExecutor';
import {
  evaluateLeadCaptureTurn,
  getContactAutomationStatus,
  sendLeadDeliveryEmail,
  upsertWorkspaceContact,
} from './leadCapture';
import { computeContactIntentScore } from './intentScore';
import { dispatchWorkspaceWebhooks } from './leadSync';
import { recordBudgetedNotification } from './notificationBudget';

export type MetaAutomationPlatform = 'instagram' | 'facebook';

export interface NormalizedMetaConfig extends AutomationConfig {
  platform: MetaAutomationPlatform;
  autoReplyComments: boolean;
  autoHideSpam: boolean;
  vipFollowerThreshold: number;
}

export interface MetaCommentTransport {
  postPublicReply: (text: string) => Promise<{ ok: boolean; replyId?: string | null; error?: unknown }>;
  sendCommentPrivateReply?: (
    text: string
  ) => Promise<{ ok: boolean; messageId?: string | null; errorMessage?: string | null }>;
  hideSpamComment?: () => Promise<void>;
}

export interface MetaDmTransport {
  sendDirectMessage: (text: string) => Promise<{ ok: boolean; messageId?: string | null }>;
}

export interface AiQuotaAcquisition {
  allowed: boolean;
  reason?: string;
  unavailable?: boolean;
  used?: number;
  limit?: number;
  reservationKey?: string;
}

export function getMetaVelocityKey(
  platform: MetaAutomationPlatform,
  channel: 'comment' | 'dm',
  workspaceId: string
): string {
  if (platform === 'facebook') {
    return channel === 'dm' ? `fb-dm:${workspaceId}` : `fb:${workspaceId}`;
  }
  return channel === 'dm' ? `dm:${workspaceId}` : workspaceId;
}

export function getMetaLexicalKey(
  platform: MetaAutomationPlatform,
  channel: 'comment' | 'dm',
  workspaceId: string
): string {
  if (platform === 'facebook') {
    return channel === 'dm' ? `fb-dm:${workspaceId}` : `fb:${workspaceId}`;
  }
  return channel === 'dm' ? `ig-dm:${workspaceId}` : workspaceId;
}

/**
 * Shared 45-second in-flight processing dedup guard used by both Facebook and Instagram
 * outbound workers to prevent double-replies on concurrent webhook/QStash retries.
 */
export function isInFlightProcessingJob(
  existingJob: { status?: string | null; updated_at?: string | null } | null | undefined,
  windowMs = 45_000
): boolean {
  if (existingJob?.status !== 'processing' || !existingJob.updated_at) return false;
  const ageMs = Date.now() - Date.parse(existingJob.updated_at);
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < windowMs;
}

/**
 * Normalizes snake_case and camelCase automation config rows from either
 * `instagram_automation_config` or `facebook_automation_config` / `workspaces.settings`.
 */
export function normalizeMetaAutomationConfig(
  rawCfg: Record<string, any> | null | undefined,
  platform: MetaAutomationPlatform,
  overrides: Partial<AutomationConfig> = {}
): NormalizedMetaConfig {
  const cfg = rawCfg || {};
  const isFacebook = platform === 'facebook';
  const dmAutoReplyDefault = isFacebook ? true : true;
  const autoReplyDm =
    overrides.dmAutoReplyEnabled ??
    cfg.auto_reply_dm ??
    cfg.autoReplyDm ??
    cfg.dm_auto_reply_enabled ??
    cfg.dmAutoReplyEnabled ??
    dmAutoReplyDefault;
  const autoReplyComments =
    cfg.auto_reply_comments ?? cfg.autoReplyComments ?? true;

  return {
    platform,
    enabled: overrides.enabled ?? cfg.enabled ?? true,
    autoReplyComments: Boolean(autoReplyComments),
    autoReplyPositive: true,
    autoReplyQuestions: true,
    autoReplyLinkRequests: true,
    autoReplyPurchaseIntent: true,
    linkUrl: overrides.linkUrl ?? cfg.link_url ?? cfg.linkUrl ?? undefined,
    promotionalSubdomainUrl: overrides.promotionalSubdomainUrl,
    brandName: overrides.brandName,
    brandPersona: overrides.brandPersona ?? cfg.brand_persona ?? cfg.brandPersona ?? undefined,
    customInstructions:
      overrides.customInstructions ?? cfg.custom_instructions ?? cfg.customInstructions ?? undefined,
    dmWelcomeMessage:
      overrides.dmWelcomeMessage ?? cfg.dm_welcome_message ?? cfg.dmWelcomeMessage ?? undefined,
    dmTemplate: overrides.dmTemplate ?? cfg.dm_template ?? cfg.dmTemplate ?? undefined,
    dmKnowledgeBase:
      overrides.dmKnowledgeBase ?? cfg.dm_knowledge_base ?? cfg.dmKnowledgeBase ?? undefined,
    autoHideSpam: Boolean(cfg.auto_hide_spam ?? cfg.autoHideSpam ?? (isFacebook ? true : false)),
    flagNegative: overrides.flagNegative ?? cfg.flag_negative ?? cfg.flagNegative ?? true,
    flagSpam: overrides.flagSpam ?? cfg.flag_spam ?? cfg.flagSpam ?? true,
    maxRepliesPerHour:
      overrides.maxRepliesPerHour ??
      cfg.max_replies_per_hour ??
      cfg.maxRepliesPerHour ??
      (isFacebook ? 20 : 30),
    dmMaxRepliesPerHour:
      overrides.dmMaxRepliesPerHour ??
      cfg.dm_max_replies_per_hour ??
      cfg.dmMaxRepliesPerHour ??
      20,
    jitterMinSeconds:
      overrides.jitterMinSeconds ??
      cfg.jitter_min_seconds ??
      cfg.jitterMinSeconds ??
      (isFacebook ? 20 : 25),
    jitterMaxSeconds:
      overrides.jitterMaxSeconds ??
      cfg.jitter_max_seconds ??
      cfg.jitterMaxSeconds ??
      (isFacebook ? 90 : 120),
    threadChainingEnabled:
      overrides.threadChainingEnabled ??
      cfg.thread_chaining_enabled ??
      cfg.threadChainingEnabled ??
      true,
    requireFollowForDm: isFacebook
      ? false
      : Boolean(overrides.requireFollowForDm ?? cfg.require_follow_for_dm ?? cfg.requireFollowForDm ?? false),
    followAskMessage:
      overrides.followAskMessage ?? cfg.follow_ask_message ?? cfg.followAskMessage ?? undefined,
    followVerifiedMessage:
      overrides.followVerifiedMessage ??
      cfg.follow_verified_message ??
      cfg.followVerifiedMessage ??
      undefined,
    followReminderEnabled: isFacebook
      ? false
      : !Boolean(overrides.requireFollowForDm ?? cfg.require_follow_for_dm ?? cfg.requireFollowForDm ?? false) &&
        Boolean(overrides.followReminderEnabled ?? cfg.follow_reminder_enabled ?? cfg.followReminderEnabled ?? false),
    followReminderMessage:
      overrides.followReminderMessage ??
      cfg.follow_reminder_message ??
      cfg.followReminderMessage ??
      undefined,
    aiConfidenceThreshold:
      overrides.aiConfidenceThreshold ??
      cfg.ai_confidence_threshold ??
      cfg.aiConfidenceThreshold ??
      0,
    adaptiveVoiceEnabled: Boolean(
      overrides.adaptiveVoiceEnabled ?? cfg.adaptive_voice_enabled ?? cfg.adaptiveVoiceEnabled ?? false
    ),
    autoStopOnLowQuality:
      overrides.autoStopOnLowQuality ??
      cfg.auto_stop_on_low_quality ??
      cfg.autoStopOnLowQuality ??
      true,
    customCommentRepliesEnabled: Boolean(
      overrides.customCommentRepliesEnabled ??
        cfg.custom_comment_replies_enabled ??
        cfg.customCommentRepliesEnabled ??
        false
    ),
    customCommentReplyTemplates: normalizeCustomCommentTemplates(
      overrides.customCommentReplyTemplates ??
        cfg.custom_comment_reply_templates ??
        cfg.customCommentReplyTemplates
    ),
    responseLanguage: overrides.responseLanguage ?? cfg.response_language ?? cfg.responseLanguage ?? undefined,
    responseStyle: overrides.responseStyle ?? cfg.response_style ?? cfg.responseStyle ?? undefined,
    writingScript: overrides.writingScript ?? cfg.writing_script ?? cfg.writingScript ?? undefined,
    dmAutoReplyEnabled: Boolean(autoReplyDm),
    dmEscalationEnabled:
      overrides.dmEscalationEnabled ??
      cfg.dm_escalation_enabled ??
      cfg.dmEscalationEnabled ??
      true,
    creatorVoiceContext: overrides.creatorVoiceContext,
    allowedFactsText: overrides.allowedFactsText,
    postContext: overrides.postContext,
    requirePostContext: overrides.requirePostContext ?? false,
    vipFollowerThreshold: Number(cfg.vip_follower_threshold ?? cfg.vipFollowerThreshold ?? 10000) || 10000,
  };
}

function safeFormatError(error: unknown): string {
  if (!error) return 'Unknown error';
  if (error instanceof Error) return error.message;
  if (typeof error === 'object') {
    const e = error as { message?: string; details?: string; code?: string };
    return [e.code, e.message, e.details].filter(Boolean).join(': ') || JSON.stringify(error);
  }
  return String(error);
}

// ─── Shared Active Lead-Capture Turn (IG + FB) ───────────────────────────────

export interface HandleMetaLeadCaptureParams {
  platform: MetaAutomationPlatform;
  workspaceId: string;
  connectionId: string;
  brandName: string;
  senderId: string;
  senderName?: string | null;
  dmText: string;
  contactStatus?: Awaited<ReturnType<typeof getContactAutomationStatus>> | null;
  sendDirectMessage: (text: string) => Promise<unknown>;
  scheduleNudge?: boolean;
}

export type HandleMetaLeadCaptureResult =
  | { handled: false }
  | {
      handled: true;
      status: 'captured' | 'declined' | 'reprompt';
      replyText: string;
      email?: string | null;
      phone?: string | null;
      campaignId?: string;
      intentScore?: number;
    };

export async function handleMetaLeadCaptureTurn(
  params: HandleMetaLeadCaptureParams
): Promise<HandleMetaLeadCaptureResult> {
  const {
    platform,
    workspaceId,
    connectionId,
    brandName,
    senderId,
    senderName,
    dmText,
    sendDirectMessage,
  } = params;

  try {
    const status =
      params.contactStatus !== undefined
        ? params.contactStatus
        : typeof getContactAutomationStatus === 'function'
          ? await getContactAutomationStatus(workspaceId, senderId, platform)
          : null;
    const captureState = status?.contact?.lead_capture_state;
    if (!captureState || typeof evaluateLeadCaptureTurn !== 'function') {
      return { handled: false };
    }

    const captureEval = evaluateLeadCaptureTurn(dmText, captureState);
    if (captureEval.status === 'captured') {
      const capturedAt = new Date().toISOString();
      const nextIntent =
        typeof computeContactIntentScore === 'function'
          ? computeContactIntentScore({
              leadScoreLegacy: 3,
              classification: 'purchase_intent',
              hasEmail: Boolean(captureEval.email || status?.contact?.email),
              hasPhone: Boolean(captureEval.phone || status?.contact?.phone),
              isFollowing: status?.contact?.is_following_business,
              isVip: status?.contact?.is_vip,
              totalClicks: status?.contact?.total_clicks || 0,
              totalComments: status?.contact?.total_comments || 0,
              totalDms: (status?.contact?.total_dms || 0) + 1,
              lastInteractionAt: capturedAt,
            })
          : { score: 85 };

      if (typeof upsertWorkspaceContact === 'function') {
        await upsertWorkspaceContact({
          workspaceId,
          platform,
          platformUserId: senderId,
          ...(platform === 'instagram'
            ? { username: senderName || undefined }
            : { fullName: senderName || status?.contact?.full_name || null }),
          email: captureEval.email,
          phone: captureEval.phone,
          consentSource: platform === 'facebook' ? 'facebook_dm_opt_in' : 'instagram_dm_opt_in',
          clearLeadCaptureState: true,
          incrementDms: true,
          intentScore: nextIntent.score,
        });
      }

      await sendDirectMessage(ContentGuard.sanitizeOutput(captureEval.replyText));

      const isBrandMaterialsCapture =
        typeof captureState.campaignId === 'string' &&
        captureState.campaignId.startsWith('brand_materials:');
      let resolvedEnrollmentId = captureState.enrollmentId || null;

      if (!isBrandMaterialsCapture) {
        try {
          if (!resolvedEnrollmentId && captureState.campaignId) {
            const { data: latestEnroll } = await supabaseAdmin
              .from('campaign_enrollments')
              .select('id')
              .eq('workspace_id', workspaceId)
              .eq('campaign_id', captureState.campaignId)
              .eq('platform_user_id', senderId)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            resolvedEnrollmentId = latestEnroll?.id || null;
          }
          if (resolvedEnrollmentId) {
            await supabaseAdmin
              .from('campaign_enrollments')
              .update({
                lead_captured: true,
                stage: 'delivered',
                dm_sent_at: capturedAt,
                updated_at: capturedAt,
              })
              .eq('id', resolvedEnrollmentId);
          }
        } catch {
          // Non-fatal enrollment update
        }
      }

      if (
        platform === 'instagram' &&
        params.scheduleNudge !== false &&
        captureState.nudgeEnabled &&
        captureState.nudgeText &&
        resolvedEnrollmentId &&
        typeof scheduleCampaignNudge === 'function'
      ) {
        void scheduleCampaignNudge({
          workspaceId,
          connectionId: captureState.connectionId || connectionId,
          platformUserId: senderId,
          username: senderName || status?.contact?.username,
          brandUsername: captureState.brandUsername || brandName || 'creator',
          campaignId: captureState.campaignId,
          enrollmentId: resolvedEnrollmentId,
          nudgeDelayMinutes: captureState.nudgeDelayMinutes,
          nudgeText: captureState.nudgeText,
          linkUrl: captureState.ctaUrl,
        });
      }

      if (captureEval.email && captureState.sendEmailDelivery && typeof sendLeadDeliveryEmail === 'function') {
        void sendLeadDeliveryEmail({
          toEmail: captureEval.email,
          recipientName: status?.contact?.full_name || senderName,
          brandName: brandName || 'Unool Creator',
          subject: captureState.emailSubject,
          body: captureState.emailBody,
          resourceUrl: captureState.ctaUrl,
        });
      }

      if (typeof dispatchWorkspaceWebhooks === 'function') {
        void dispatchWorkspaceWebhooks(workspaceId, 'lead.captured', {
          contactId: status?.contact?.id,
          ...(platform === 'instagram'
            ? { username: senderName || status?.contact?.username }
            : { fullName: senderName || status?.contact?.full_name }),
          email: captureEval.email,
          phone: captureEval.phone,
          campaignId: captureState.campaignId,
          intentScore: nextIntent.score,
          platform,
        });
      }

      if (typeof recordBudgetedNotification === 'function') {
        void recordBudgetedNotification({
          workspaceId,
          type: 'hot_lead',
          title: `New lead captured: ${captureEval.email || captureEval.phone}`,
          body:
            platform === 'facebook'
              ? `From Facebook Messenger (${senderName || senderId})`
              : `From @${senderName || status?.contact?.username || senderId}`,
          dedupKey: `lead:${status?.contact?.id || senderId}:${captureEval.email || captureEval.phone}`,
        });
      }

      return {
        handled: true,
        status: 'captured',
        replyText: captureEval.replyText,
        email: captureEval.email,
        phone: captureEval.phone,
        campaignId: captureState.campaignId,
        intentScore: nextIntent.score,
      };
    }

    if (captureEval.status === 'declined') {
      if (typeof upsertWorkspaceContact === 'function') {
        await upsertWorkspaceContact({
          workspaceId,
          platform,
          platformUserId: senderId,
          clearLeadCaptureState: true,
          incrementDms: true,
        });
      }
      if (
        captureState.enrollmentId &&
        !(typeof captureState.campaignId === 'string' && captureState.campaignId.startsWith('brand_materials:'))
      ) {
        try {
          await supabaseAdmin
            .from('campaign_enrollments')
            .update({ stage: 'declined', updated_at: new Date().toISOString() })
            .eq('id', captureState.enrollmentId);
        } catch {
          // Non-fatal
        }
      }
      await sendDirectMessage(ContentGuard.sanitizeOutput(captureEval.replyText));
      return {
        handled: true,
        status: 'declined',
        replyText: captureEval.replyText,
        campaignId: captureState.campaignId,
      };
    }

    if (captureEval.status === 'reprompt') {
      if (typeof upsertWorkspaceContact === 'function') {
        await upsertWorkspaceContact({
          workspaceId,
          platform,
          platformUserId: senderId,
          leadCaptureState: captureEval.nextState,
          incrementDms: true,
        });
      }
      await sendDirectMessage(ContentGuard.sanitizeOutput(captureEval.replyText));
      return {
        handled: true,
        status: 'reprompt',
        replyText: captureEval.replyText,
        campaignId: captureState.campaignId,
      };
    }

    // Expired / no-match fallback: clear stale state and fall through to normal DM flow
    if (typeof upsertWorkspaceContact === 'function') {
      await upsertWorkspaceContact({
        workspaceId,
        platform,
        platformUserId: senderId,
        clearLeadCaptureState: true,
      });
    }
    return { handled: false };
  } catch (err) {
    logger.debug('handleMetaLeadCaptureTurn skipped (non-fatal)', {
      platform,
      workspaceId,
      senderId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { handled: false };
  }
}

// ─── Unified Comment Reply Pipeline (IG + FB) ────────────────────────────────

export interface RunUnifiedCommentPipelineParams {
  platform: MetaAutomationPlatform;
  workspaceId: string;
  connectionId: string;
  platformAccountId?: string;
  brandUsername?: string | null;
  brandDisplayName?: string | null;
  userId?: string | null;
  accessToken?: string;
  automation: InstagramCommentAutomation;
  config: NormalizedMetaConfig;
  comment: {
    commentId: string;
    mediaId?: string;
    parentId?: string;
    text: string;
    commenterId?: string;
    commenterUsername?: string;
    timestamp?: string;
  };
  postCaption?: string;
  triggerSurface?: CampaignTriggerSurface;
  enableCampaignMatch?: boolean;
  allowAutoHideSpam?: boolean;
  /** Whether comment-triggered private reply DMs are permitted (defaults to `config.dmAutoReplyEnabled !== false` on Facebook, `true` on Instagram). */
  allowCommentPrivateReply?: boolean;
  checkContactPause?: boolean;
  applyReviewFlagPolicy?: boolean;
  skipEntropyCheckForExplicitLinkRequest?: boolean;
  preResolvedLinkUrl?: string;
  preResolvedAttachedResource?: ResolvedPostAttachedResource | null;
  preResolvedPromotionalSubdomainUrl?: string | null;
  preLoadedAdaptiveCtx?: { combinedPromptBlock: string; allowedFactsText: string } | null;
  preLoadedPostContext?: string;
  preLoadedRecentReplies?: string[];
  acquireAiQuota?: () => Promise<AiQuotaAcquisition>;
  releaseAiQuota?: (reservationKey?: string) => void;
  checkFollowGate?: (args: {
    attachedResource: ResolvedPostAttachedResource | null;
  }) => Promise<{ askToFollow: boolean; followAskText: string }>;
  beforePublicReply?: () => Promise<void>;
  onClassified?: (classified: ClassifiedComment) => Promise<void>;
  transport: MetaCommentTransport;
}

export type RunUnifiedCommentPipelineResult =
  | { outcome: 'empty_text' }
  | { outcome: 'blocked_by_guard'; reasoning: string }
  | { outcome: 'contact_paused_or_opted_out'; optedOut: boolean; aiPausedUntil?: string | null }
  | { outcome: 'quota_exceeded'; quota: AiQuotaAcquisition }
  | { outcome: 'campaign_executed'; matchedCampaign: CampaignMatchResult; campaignResult: ExecuteCampaignResult }
  | { outcome: 'campaign_skipped'; skippedReason: string; matchedCampaign: CampaignMatchResult }
  | { outcome: 'spam_hidden'; classified: ClassifiedComment }
  | { outcome: 'skipped_by_policy'; classified: ClassifiedComment }
  | { outcome: 'flagged_too_similar'; classified: ClassifiedComment; finalReply: string; reasoning: string }
  | { outcome: 'public_reply_failed'; classified: ClassifiedComment; finalReply: string; error?: unknown }
  | {
      outcome: 'replied';
      classified: ClassifiedComment;
      finalReply: string;
      replyId?: string | null;
      didSendDm: boolean;
      dmText: string;
      dmErrorMessage: string | null;
      willPostFollowGate: boolean;
      shouldSendPostResourceDm: boolean;
      recentReplies: string[];
    };

export async function runUnifiedMetaCommentPipeline(
  params: RunUnifiedCommentPipelineParams
): Promise<RunUnifiedCommentPipelineResult> {
  const {
    platform,
    workspaceId,
    connectionId,
    platformAccountId,
    brandUsername,
    userId,
    accessToken,
    automation,
    config,
    comment,
    postCaption = '',
    triggerSurface = 'comment',
    enableCampaignMatch = false,
    allowAutoHideSpam = config.autoHideSpam,
    allowCommentPrivateReply = platform === 'facebook' ? config.dmAutoReplyEnabled !== false : true,
    checkContactPause = true,
    applyReviewFlagPolicy = true,
    skipEntropyCheckForExplicitLinkRequest = false,
    transport,
  } = params;

  // 1. Empty text guard
  if (!comment.text || !comment.text.trim()) {
    return { outcome: 'empty_text' };
  }

  // 2. ContentGuard incoming pre-filter
  const guardResult = ContentGuard.validateComment(comment.text);
  if (!guardResult.safe && guardResult.violation.level === 'blocked') {
    const reasoning = guardResult.violation.internal || guardResult.violation.message;
    return { outcome: 'blocked_by_guard', reasoning };
  }

  // 3. Per-contact Opt-Out & 24h AI Pause guard
  if (checkContactPause && comment.commenterId && typeof getContactAutomationStatus === 'function') {
    try {
      const contactStatus = await getContactAutomationStatus(workspaceId, comment.commenterId, platform);
      if (contactStatus?.optedOut || contactStatus?.aiPaused) {
        return {
          outcome: 'contact_paused_or_opted_out',
          optedOut: Boolean(contactStatus.optedOut),
          aiPausedUntil: contactStatus.aiPausedUntil,
        };
      }
    } catch {
      // Non-fatal on mocked/unavailable contact store
    }
  }

  // 4. Parallel resource + post context + adaptive voice resolution
  const [activeLinkUrl, attachedResource, promotionalSubdomainUrl, resolvedPostContext, adaptiveCommentCtx] =
    await Promise.all([
      params.preResolvedLinkUrl !== undefined
        ? Promise.resolve(params.preResolvedLinkUrl)
        : typeof resolveCreatorDeliveryLink === 'function'
          ? resolveCreatorDeliveryLink(workspaceId, {
              configuredLinkUrl: config.linkUrl,
              brandUsername: brandUsername || undefined,
              mediaId: comment.mediaId,
              userId: userId || undefined,
              strictPostAttached: true,
            })
          : Promise.resolve(undefined),
      params.preResolvedAttachedResource !== undefined
        ? Promise.resolve(params.preResolvedAttachedResource)
        : typeof resolvePostAttachedResource === 'function'
          ? resolvePostAttachedResource(workspaceId, {
              brandUsername: brandUsername || undefined,
              mediaId: comment.mediaId,
              userId: userId || undefined,
            }).catch(() => null)
          : Promise.resolve(null),
      params.preResolvedPromotionalSubdomainUrl !== undefined
        ? Promise.resolve(params.preResolvedPromotionalSubdomainUrl)
        : typeof resolveWorkspaceSubdomainUrl === 'function'
          ? resolveWorkspaceSubdomainUrl(workspaceId, { ownerUserId: userId || undefined }).catch(() => null)
          : Promise.resolve(null),
      params.preLoadedPostContext !== undefined
        ? Promise.resolve(params.preLoadedPostContext)
        : typeof getPostAutomationContext === 'function'
          ? getPostAutomationContext({ workspaceId, mediaId: comment.mediaId })
              .then((res) => (res?.ok ? res.postContext : undefined))
              .catch(() => undefined)
          : Promise.resolve(undefined),
      params.preLoadedAdaptiveCtx !== undefined
        ? Promise.resolve(params.preLoadedAdaptiveCtx)
        : config.adaptiveVoiceEnabled && typeof loadAdaptiveAiContext === 'function'
          ? loadAdaptiveAiContext(workspaceId, 'comment').catch(() => null)
          : Promise.resolve(null),
    ]);

  const velocityKey = getMetaVelocityKey(platform, 'comment', workspaceId);
  const lexicalKey = getMetaLexicalKey(platform, 'comment', workspaceId);

  // 5. Optional 3-Tier Campaign Waterfall:
  //    Tier 1: Post-Specific Campaign > Tier 2: Post-Attached Brand & Materials > Tier 3: Global Campaign
  if (
    enableCampaignMatch &&
    typeof loadActiveWorkspaceCampaigns === 'function' &&
    typeof matchCampaignWaterfall === 'function' &&
    typeof executeMatchedCampaign === 'function'
  ) {
    try {
      const hasPostAttachedBrandMaterials = Boolean(attachedResource?.url || activeLinkUrl);
      const activeCampaigns = await loadActiveWorkspaceCampaigns(workspaceId, triggerSurface);
      if (Array.isArray(activeCampaigns) && activeCampaigns.length > 0) {
        const matched = matchCampaignWaterfall(activeCampaigns, {
          surface: triggerSurface,
          text: comment.text,
          mediaId: comment.mediaId,
          parentId: comment.parentId,
          hasPostAttachedBrandMaterials,
        });
        if (matched) {
          const recentCampaignReplies =
            params.preLoadedRecentReplies !== undefined
              ? params.preLoadedRecentReplies
              : typeof lexicalEntropyGuard?.getRecentReplies === 'function'
                ? await lexicalEntropyGuard.getRecentReplies(lexicalKey, 10, comment.mediaId)
                : [];
          const execRes = await executeMatchedCampaign({
            platform,
            workspaceId,
            connectionId,
            igUserId: platformAccountId || '',
            brandUsername: brandUsername || 'creator',
            accessToken: accessToken || '',
            automation,
            campaign: matched.campaign,
            surface: triggerSurface,
            triggerEventId: comment.commentId,
            mediaId: comment.mediaId,
            platformUserId: comment.commenterId || null,
            username: comment.commenterUsername,
            inboundText: comment.text,
            recentPublicReplies: recentCampaignReplies,
            vipFollowerThreshold: config.vipFollowerThreshold,
            transport: {
              postPublicReply: async (text) => transport.postPublicReply(text),
              sendCommentPrivateReply: transport.sendCommentPrivateReply
                ? async (text) => transport.sendCommentPrivateReply!(text)
                : undefined,
            },
          });

          if (execRes.executed && (execRes.publicReplySent || execRes.dmSent)) {
            if (execRes.publicReplySent && execRes.publicReplyText) {
              await velocityThrottle.recordReply(velocityKey);
              if (typeof lexicalEntropyGuard?.recordReply === 'function') {
                lexicalEntropyGuard.recordReply(lexicalKey, execRes.publicReplyText, comment.mediaId);
              }
            }
            return {
              outcome: 'campaign_executed',
              matchedCampaign: matched,
              campaignResult: execRes,
            };
          }
          if (
            execRes.skippedReason === 'dedup_window_active' ||
            execRes.skippedReason === 'contact_opted_out'
          ) {
            return {
              outcome: 'campaign_skipped',
              skippedReason: execRes.skippedReason,
              matchedCampaign: matched,
            };
          }
        }
      }
    } catch (campErr) {
      logger.debug('Campaign match step skipped (non-fatal)', {
        platform,
        workspaceId,
        commentId: comment.commentId,
        error: campErr instanceof Error ? campErr.message : String(campErr),
      });
    }
  }

  // 6. Per-commenter-per-post thread-continuity DM dedup
  const allowPostResourceDispatch = config.autoReplyLinkRequests !== false;
  const alreadySentResourceDm =
    allowPostResourceDispatch && activeLinkUrl
      ? typeof hasCommenterReceivedPostResourceDm === 'function'
        ? await hasCommenterReceivedPostResourceDm({
            workspaceId,
            platform,
            mediaId: comment.mediaId,
            commenterId: comment.commenterId,
            commenterUsername: comment.commenterUsername,
          })
        : false
      : false;
  const deliverablePostLinkUrl =
    allowPostResourceDispatch && activeLinkUrl && !alreadySentResourceDm ? activeLinkUrl : undefined;

  // 7. Parallel recent replies + prior comment thread context
  const [recentReplies, threadContext] = await Promise.all([
    params.preLoadedRecentReplies !== undefined
      ? Promise.resolve(params.preLoadedRecentReplies)
      : typeof lexicalEntropyGuard?.getRecentReplies === 'function'
        ? lexicalEntropyGuard.getRecentReplies(lexicalKey, 15, comment.mediaId)
        : Promise.resolve([]),
    typeof loadCommentThreadContext === 'function'
      ? loadCommentThreadContext(workspaceId, comment.mediaId, comment.commenterUsername, 3, platform)
      : Promise.resolve([]),
  ]);

  // 8. Acquire optional AI quota & run unified classifier
  let quotaReservationKey: string | undefined;
  if (params.acquireAiQuota) {
    const quota = await params.acquireAiQuota();
    if (!quota.allowed) {
      return { outcome: 'quota_exceeded', quota };
    }
    quotaReservationKey = quota.reservationKey;
  }

  const isExplicitTextLinkAsk = isExplicitCommentLinkOrResourceRequest(comment.text);
  const effectiveConfig: AutomationConfig = {
    ...config,
    platform,
    linkUrl: deliverablePostLinkUrl,
    promotionalSubdomainUrl:
      deliverablePostLinkUrl && !isExplicitTextLinkAsk ? promotionalSubdomainUrl || null : null,
    brandName: config.brandName ?? brandUsername ?? null,
    postContext: resolvedPostContext,
    requirePostContext: false,
    ...(adaptiveCommentCtx?.combinedPromptBlock
      ? {
          creatorVoiceContext: adaptiveCommentCtx.combinedPromptBlock,
          allowedFactsText: adaptiveCommentCtx.allowedFactsText,
        }
      : {}),
  };

  const commentEvent: CommentEvent = {
    commentId: comment.commentId,
    mediaId: comment.mediaId || '',
    text: comment.text,
    username: comment.commenterUsername || '',
    timestamp: comment.timestamp || new Date().toISOString(),
    ...(comment.parentId ? { parentId: comment.parentId } : {}),
  };

  let classified: ClassifiedComment;
  try {
    try {
      classified = await automation.classifyAndGenerateReply(
        commentEvent,
        postCaption,
        effectiveConfig,
        recentReplies,
        ...(threadContext.length > 0 ? [threadContext] : [])
      );
    } catch (aiErr) {
      const err = aiErr instanceof Error ? aiErr : new Error(String(aiErr));
      logger.error('Error during unified AI comment classification', {
        platform,
        commentId: comment.commentId,
        error: err.message,
      });
      classified = {
        classification: 'unrelated',
        confidence: 0,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: sanitizeTriageRationale(`AI classification exception: ${err.message}`, {
          channel: 'comment',
        }),
      };
    }

    if (applyReviewFlagPolicy && typeof resolveCommentReviewFlag === 'function') {
      classified.shouldFlagForReview = resolveCommentReviewFlag(classified, {
        flagNegative: config.flagNegative,
        flagSpam: config.flagSpam,
      });
    }

    if (params.onClassified) {
      await params.onClassified(classified);
    }
  } finally {
    params.releaseAiQuota?.(quotaReservationKey);
  }

  trackPromotionalCommentEvent({
    event: 'comment_promotional_classified',
    workspaceId,
    platform,
    mediaId: comment.mediaId,
    commentId: comment.commentId,
    promotionalLink: classified.promotionalLink,
  });

  // 9. Spam auto-hide BEFORE !shouldAutoReply early return
  if (
    classified.classification === 'spam' &&
    config.flagSpam !== false &&
    allowAutoHideSpam &&
    transport.hideSpamComment
  ) {
    await transport.hideSpamComment();
    return { outcome: 'spam_hidden', classified };
  }

  // 9b. User-configured Custom Comment Reply Templates (positive & link_request)
  // Replaces AI public reply text verbatim without running humanizer or entropy guard.
  const eligibleForCustomTemplate = shouldUseCustomCommentTemplate({
    classification: classified.classification,
    customCommentRepliesEnabled: config.customCommentRepliesEnabled,
    customCommentReplyTemplates: config.customCommentReplyTemplates,
    autoReplyPositive: config.autoReplyPositive,
    autoReplyLinkRequests: config.autoReplyLinkRequests,
  });
  const pickedCustomTemplate = eligibleForCustomTemplate
    ? pickRandomCustomCommentTemplate(
        config.customCommentReplyTemplates || [],
        recentReplies
      )
    : null;
  const usingCustomTemplate = Boolean(
    pickedCustomTemplate &&
      (classified.shouldAutoReply || classified.stoppedByQualityGate === true)
  );
  if (usingCustomTemplate && pickedCustomTemplate) {
    classified.shouldAutoReply = true;
    classified.suggestedReply = pickedCustomTemplate;
    classified.stoppedByQualityGate = false;
    classified.reasoning = `${classified.reasoning ? `${classified.reasoning} ` : ''}(custom comment template)`.trim();
  }

  if (!usingCustomTemplate && classified.stoppedByQualityGate && typeof recordAiReplyFeedback === 'function') {
    void recordAiReplyFeedback({
      workspaceId,
      channel: 'comment',
      inboundText: comment.text,
      aiDraft: classified.suggestedReply,
      action: 'quality_stopped',
      qualityScore: classified.qualityScore ?? null,
      stopReason: classified.stopReason || 'Quality gate stopped weak reply',
    });
  }

  // 10. Policy skip check
  if (!classified.shouldAutoReply || !classified.suggestedReply || classified.suggestedReply === 'SKIP') {
    return { outcome: 'skipped_by_policy', classified };
  }

  // 11. Humanize + sanitize (custom templates bypass humanizer to stay verbatim)
  let finalReply = classified.suggestedReply;
  if (!usingCustomTemplate) {
    try {
      const humanized = ContentHumanizer.humanize(finalReply, platform);
      finalReply = humanized.humanized || finalReply;
    } catch {
      // Fallback to raw reply
    }
  }
  finalReply = ContentGuard.sanitizeOutput(finalReply);

  // 12. Post-attached resource Auto-DM eligibility
  const isExplicitLinkRequest =
    classified.classification === 'link_request' ||
    Boolean(classified.shouldSendDM) ||
    isExplicitTextLinkAsk;
  const shouldSendPostResourceDm =
    allowCommentPrivateReply &&
    allowPostResourceDispatch &&
    Boolean(deliverablePostLinkUrl) &&
    classified.shouldAutoReply &&
    classified.classification !== 'spam' &&
    classified.classification !== 'negative' &&
    classified.classification !== 'harmful';

  // 13. Optional IG Follow-Gate check
  let willPostFollowGate = false;
  let followAskText = '';
  if (shouldSendPostResourceDm && params.checkFollowGate) {
    const gate = await params.checkFollowGate({ attachedResource });
    willPostFollowGate = gate.askToFollow;
    followAskText = gate.followAskText;
  }

  const publicReplyToPost = willPostFollowGate
    ? followAskText
    : usingCustomTemplate
      ? finalReply
      : shouldSendPostResourceDm && isExplicitLinkRequest
        ? ensureFollowerLinkPublicReply(finalReply, recentReplies, comment.text)
        : finalReply;

  // 14. Anti-duplication check
  const isFactualAnswer =
    classified.classification === 'question' ||
    classified.classification === 'purchase_intent' ||
    Boolean(classified.promotionalLink?.shared);
  const allowedSharedFactsText = [
    resolvedPostContext,
    config.dmKnowledgeBase,
    adaptiveCommentCtx?.allowedFactsText,
  ]
    .filter(Boolean)
    .join('\n');

  const skipEntropy =
    usingCustomTemplate ||
    willPostFollowGate ||
    (skipEntropyCheckForExplicitLinkRequest && shouldSendPostResourceDm && isExplicitLinkRequest);

  if (
    !skipEntropy &&
    typeof lexicalEntropyGuard?.isTooSimilar === 'function' &&
    lexicalEntropyGuard.isTooSimilar(publicReplyToPost, recentReplies, {
      allowedSharedFactsText: allowedSharedFactsText || undefined,
      isFactualAnswer,
    })
  ) {
    return {
      outcome: 'flagged_too_similar',
      classified,
      finalReply: publicReplyToPost,
      reasoning: 'Generated reply too similar to recent replies — flagged for review',
    };
  }

  // 15. Optional pre-send delay + public reply dispatch
  if (params.beforePublicReply) {
    await params.beforePublicReply();
  }

  const pubResult = await transport.postPublicReply(publicReplyToPost);
  if (!pubResult.ok) {
    return {
      outcome: 'public_reply_failed',
      classified,
      finalReply: publicReplyToPost,
      error: pubResult.error,
    };
  }

  // 16. Post-attached resource Auto-DM (including Brand & Materials lead capture funnel)
  let didSendDm = false;
  let sentDmText = '';
  let dmErrorMessage: string | null = null;
  if (
    shouldSendPostResourceDm &&
    deliverablePostLinkUrl &&
    !willPostFollowGate &&
    transport.sendCommentPrivateReply
  ) {
    try {
      const resourceForFunnel = attachedResource || { url: deliverablePostLinkUrl, funnel: null };
      let dmMsg: string;
      if (
        (resourceForFunnel.funnel?.capture_email || resourceForFunnel.funnel?.capture_phone) &&
        typeof preparePostResourceDmDelivery === 'function'
      ) {
        const prepared = await preparePostResourceDmDelivery({
          workspaceId,
          platform,
          connectionId,
          brandUsername: params.brandDisplayName || brandUsername || undefined,
          mediaId: comment.mediaId,
          commentId: comment.commentId,
          commenterId: comment.commenterId,
          commenterUsername: comment.commenterUsername,
          resource: resourceForFunnel,
          suggestedDM: classified.suggestedDM,
        });
        dmMsg = prepared.dmText;
      } else {
        dmMsg =
          typeof buildPostResourceDmMessage === 'function'
            ? buildPostResourceDmMessage({
                url: deliverablePostLinkUrl,
                commenterUsername: comment.commenterUsername,
                suggestedDM: classified.suggestedDM,
                seed: comment.commentId,
              })
            : classified.suggestedDM ||
              `Hey ${comment.commenterUsername ? `@${comment.commenterUsername}` : 'there'}! Here's the link: ${deliverablePostLinkUrl}`;
      }

      const sanitizedDm = ContentGuard.sanitizeOutput(dmMsg);
      const dmRes = await transport.sendCommentPrivateReply(sanitizedDm);
      if (dmRes.ok) {
        didSendDm = true;
        sentDmText = sanitizedDm;
        if (
          platform === 'instagram' &&
          config.followReminderEnabled &&
          !config.requireFollowForDm &&
          comment.commenterId &&
          params.accessToken &&
          params.platformAccountId
        ) {
          await dispatchSoftFollowReminderDm({
            workspaceId,
            accessToken: params.accessToken,
            igUserId: params.platformAccountId,
            recipientId: comment.commenterId,
            recipientUsername: comment.commenterUsername,
            brandUsername,
            context: 'comment_link',
            followReminderEnabled: config.followReminderEnabled,
            requireFollowForDm: config.requireFollowForDm,
            followReminderMessage: config.followReminderMessage,
            automation,
            sourceEventId: comment.commentId,
          });
        }
      } else if (dmRes.errorMessage) {
        dmErrorMessage = dmRes.errorMessage;
      }
    } catch (dmErr) {
      dmErrorMessage = safeFormatError(dmErr);
      logger.warn('Failed to send comment-triggered private reply', {
        platform,
        commentId: comment.commentId,
        errorMessage: dmErrorMessage,
      });
    }
  }

  // 17. Shared bookkeeping: velocity, lexical entropy, promo tracking, Audience Vault CRM
  await velocityThrottle.recordReply(velocityKey);
  if (typeof lexicalEntropyGuard?.recordReply === 'function') {
    lexicalEntropyGuard.recordReply(lexicalKey, publicReplyToPost, comment.mediaId);
  }
  trackPromotionalCommentEvent({
    event: 'comment_promotional_reply_sent',
    workspaceId,
    platform,
    mediaId: comment.mediaId,
    commentId: comment.commentId,
    promotionalLink: classified.promotionalLink,
  });

  if ((comment.commenterId || comment.commenterUsername) && typeof upsertWorkspaceContact === 'function') {
    try {
      const cmtIntent =
        typeof computeContactIntentScore === 'function'
          ? computeContactIntentScore({
              leadScoreLegacy: classified.leadScore,
              classification: classified.classification,
              inboundText: comment.text,
              totalComments: 1,
              lastInteractionAt: new Date().toISOString(),
            })
          : { score: classified.leadScore >= 2 ? 65 : 25 };
      void upsertWorkspaceContact({
        workspaceId,
        platform,
        platformUserId:
          comment.commenterId ||
          (platform === 'facebook'
            ? `fb-commenter:${comment.commenterUsername || comment.commentId}`
            : comment.commenterUsername!),
        ...(platform === 'facebook'
          ? { fullName: comment.commenterUsername || null }
          : { username: comment.commenterUsername || null }),
        incrementComments: true,
        intentScore: cmtIntent.score,
        vipFollowerThreshold: config.vipFollowerThreshold,
      });
    } catch {
      // Non-fatal CRM ingestion
    }
  }

  return {
    outcome: 'replied',
    classified,
    finalReply: publicReplyToPost,
    replyId: pubResult.replyId,
    didSendDm,
    dmText: sentDmText,
    dmErrorMessage,
    willPostFollowGate,
    shouldSendPostResourceDm,
    recentReplies,
  };
}

// ─── Unified DM Reply Pipeline (IG + FB Messenger) ───────────────────────────

export interface RunUnifiedDmPipelineParams {
  platform: MetaAutomationPlatform;
  workspaceId: string;
  connectionId: string;
  platformAccountId?: string;
  brandUsername?: string | null;
  brandDisplayName?: string | null;
  userId?: string | null;
  accessToken?: string;
  automation: InstagramCommentAutomation;
  config: NormalizedMetaConfig;
  dm: {
    messageId: string;
    senderId: string;
    senderName?: string | null;
    text: string;
    timestamp?: string;
  };
  conversationHistory: ConversationMessage[];
  priorTurnCount: number;
  alreadyEscalated?: boolean;
  triggerSurface?: CampaignTriggerSurface;
  checkLeadCapture?: boolean;
  checkContactPause?: boolean;
  enableCampaignMatch?: boolean;
  contactStatus?: Awaited<ReturnType<typeof getContactAutomationStatus>> | null;
  acquireAiQuota?: () => Promise<AiQuotaAcquisition>;
  releaseAiQuota?: (reservationKey?: string) => void;
  beforeDirectMessage?: () => Promise<void>;
  onClassified?: (classified: ClassifiedDM) => Promise<void>;
  transport: MetaDmTransport;
}

export type RunUnifiedDmPipelineResult =
  | { outcome: 'empty_text' }
  | { outcome: 'blocked_by_guard'; reasoning: string }
  | {
      outcome: 'lead_capture_handled';
      leadResult: Extract<HandleMetaLeadCaptureResult, { handled: true }>;
    }
  | { outcome: 'contact_paused_or_opted_out'; optedOut: boolean; aiPausedUntil?: string | null }
  | { outcome: 'campaign_executed'; matchedCampaign: CampaignMatchResult; campaignResult: ExecuteCampaignResult }
  | { outcome: 'turn_limit_reached'; handoffSent: boolean; handoffText: string; priorTurnCount: number }
  | {
      outcome: 'stopped_by_signal';
      escalate: boolean;
      reason?: string;
      explanation: string;
    }
  | { outcome: 'quota_exceeded'; quota: AiQuotaAcquisition }
  | {
      outcome: 'skipped_by_policy';
      classified: ClassifiedDM;
      handoffSent: boolean;
      handoffText: string;
    }
  | { outcome: 'send_failed'; classified: ClassifiedDM; finalReply: string }
  | {
      outcome: 'replied';
      classified: ClassifiedDM;
      finalReply: string;
      messageId?: string | null;
      intentScore: number;
    };

export const DM_LOG_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DM_TURN_LIMIT = 4;
export const DM_TURN_LIMIT_REASON =
  'Conversation turn limit reached (4 replies in 24h); escalated for human handling.';
const DM_TURN_LIMIT_HANDOFF_TEXT =
  "Hey! I'm passing your conversation directly over to our team so someone can give you a proper hand from here — they'll reply shortly 😊";

export async function runUnifiedMetaDmPipeline(
  params: RunUnifiedDmPipelineParams
): Promise<RunUnifiedDmPipelineResult> {
  const {
    platform,
    workspaceId,
    connectionId,
    platformAccountId,
    brandUsername,
    brandDisplayName,
    userId,
    accessToken,
    automation,
    config,
    dm,
    conversationHistory,
    priorTurnCount,
    alreadyEscalated = false,
    triggerSurface = 'dm_keyword',
    checkLeadCapture = true,
    checkContactPause = true,
    enableCampaignMatch = false,
    transport,
  } = params;

  // 1. Empty text guard
  if (!dm.text || !dm.text.trim()) {
    return { outcome: 'empty_text' };
  }

  // 2. ContentGuard incoming pre-filter
  const guardResult = ContentGuard.validateComment(dm.text);
  if (!guardResult.safe && guardResult.violation.level === 'blocked') {
    return {
      outcome: 'blocked_by_guard',
      reasoning: guardResult.violation.internal || guardResult.violation.message,
    };
  }

  // Load contact status once if needed by lead capture or pause guard
  let contactStatus = params.contactStatus;
  if (contactStatus === undefined && (checkLeadCapture || checkContactPause)) {
    try {
      contactStatus =
        typeof getContactAutomationStatus === 'function'
          ? await getContactAutomationStatus(workspaceId, dm.senderId, platform)
          : null;
    } catch {
      contactStatus = null;
    }
  }

  // 3. Active Brand & Materials / Campaign Lead Capture Turn
  if (checkLeadCapture) {
    const leadResult = await handleMetaLeadCaptureTurn({
      platform,
      workspaceId,
      connectionId,
      brandName: brandDisplayName || brandUsername || 'Unool Creator',
      senderId: dm.senderId,
      senderName: dm.senderName,
      dmText: dm.text,
      contactStatus,
      sendDirectMessage: (text) => transport.sendDirectMessage(text),
    });
    if (leadResult.handled) {
      return { outcome: 'lead_capture_handled', leadResult };
    }
  }

  // 4. Per-contact Opt-Out & 24h AI Pause guard
  if (checkContactPause && (contactStatus?.optedOut || contactStatus?.aiPaused)) {
    return {
      outcome: 'contact_paused_or_opted_out',
      optedOut: Boolean(contactStatus.optedOut),
      aiPausedUntil: contactStatus.aiPausedUntil,
    };
  }

  const velocityKey = getMetaVelocityKey(platform, 'dm', workspaceId);
  const lexicalDmKey = getMetaLexicalKey(platform, 'dm', workspaceId);

  // 5. Optional 3-Tier DM Campaign match
  if (
    enableCampaignMatch &&
    typeof loadActiveWorkspaceCampaigns === 'function' &&
    typeof matchCampaignWaterfall === 'function' &&
    typeof executeMatchedCampaign === 'function'
  ) {
    try {
      const activeCampaigns = await loadActiveWorkspaceCampaigns(workspaceId, triggerSurface);
      if (Array.isArray(activeCampaigns) && activeCampaigns.length > 0) {
        const matched = matchCampaignWaterfall(activeCampaigns, {
          surface: triggerSurface,
          text: dm.text,
        });
        if (matched) {
          const execRes = await executeMatchedCampaign({
            platform,
            workspaceId,
            connectionId,
            igUserId: platformAccountId || '',
            brandUsername: brandUsername || brandDisplayName || 'creator',
            accessToken: accessToken || '',
            automation,
            campaign: matched.campaign,
            surface: triggerSurface,
            triggerEventId: dm.messageId,
            platformUserId: dm.senderId,
            username: dm.senderName,
            inboundText: dm.text,
            vipFollowerThreshold: config.vipFollowerThreshold,
            transport: {
              sendDirectMessage: async (text) => transport.sendDirectMessage(text),
            },
          });
          if (execRes.executed && execRes.dmSent) {
            await velocityThrottle.recordReply(velocityKey);
            return {
              outcome: 'campaign_executed',
              matchedCampaign: matched,
              campaignResult: execRes,
            };
          }
        }
      }
    } catch (campErr) {
      logger.debug('DM campaign match skipped (non-fatal)', {
        platform,
        workspaceId,
        messageId: dm.messageId,
        error: campErr instanceof Error ? campErr.message : String(campErr),
      });
    }
  }

  // 6. 4-DM / 24h ceiling check + warm human handoff
  if (priorTurnCount >= DM_TURN_LIMIT) {
    let handoffSent = false;
    const shouldSendHandoff = !alreadyEscalated && config.dmEscalationEnabled !== false;
    if (shouldSendHandoff) {
      const handoffRes = await transport.sendDirectMessage(DM_TURN_LIMIT_HANDOFF_TEXT);
      handoffSent = Boolean(handoffRes.ok);
    }
    return {
      outcome: 'turn_limit_reached',
      handoffSent,
      handoffText: handoffSent ? DM_TURN_LIMIT_HANDOFF_TEXT : 'SKIP',
      priorTurnCount,
    };
  }

  // 7. Intelligent conversation stop-signal detector
  if (config.autoStopOnLowQuality ?? true) {
    const stopSig = detectConversationStopSignal(dm.text, {
      channel: 'dm',
      priorAssistantTurns: priorTurnCount,
    });
    if (stopSig.shouldStop) {
      return {
        outcome: 'stopped_by_signal',
        escalate: Boolean(stopSig.escalate),
        reason: stopSig.reason || undefined,
        explanation: stopSig.explanation || 'Stopped by conversation stop gate',
      };
    }
  }

  // 8. Parallel context loading
  const [resolvedLinkUrl, adaptiveDmCtx, combinedPostContext, recentDmReplies] = await Promise.all([
    typeof resolveCreatorDeliveryLink === 'function'
      ? resolveCreatorDeliveryLink(workspaceId, {
          configuredLinkUrl: config.linkUrl,
          brandUsername: brandUsername || undefined,
          userId: userId || undefined,
        })
      : Promise.resolve(config.linkUrl),
    config.adaptiveVoiceEnabled && typeof loadAdaptiveAiContext === 'function'
      ? loadAdaptiveAiContext(workspaceId, 'dm').catch(() => null)
      : Promise.resolve(null),
    typeof listWorkspacePostContexts === 'function'
      ? listWorkspacePostContexts(workspaceId)
          .then((contexts) => {
            if (!Array.isArray(contexts)) return undefined;
            const enabledTexts = contexts
              .filter(
                (c) =>
                  c?.automation_enabled === true &&
                  typeof c?.post_context === 'string' &&
                  c.post_context.trim().length > 0
              )
              .slice(0, 5)
              .map((c) => c.post_context.trim());
            return enabledTexts.length > 0 ? enabledTexts.join('\n---\n') : undefined;
          })
          .catch(() => undefined)
      : Promise.resolve(undefined),
    typeof lexicalEntropyGuard?.getRecentReplies === 'function'
      ? lexicalEntropyGuard.getRecentReplies(lexicalDmKey, 15)
      : Promise.resolve([]),
  ]);

  // 9. Acquire optional AI quota & run unified DM classifier
  let quotaReservationKey: string | undefined;
  if (params.acquireAiQuota) {
    const quota = await params.acquireAiQuota();
    if (!quota.allowed) {
      return { outcome: 'quota_exceeded', quota };
    }
    quotaReservationKey = quota.reservationKey;
  }

  const dmEventObj: DmEvent = {
    messageId: dm.messageId,
    senderId: dm.senderId,
    senderUsername: dm.senderName || undefined,
    text: dm.text,
    timestamp: dm.timestamp || new Date().toISOString(),
  };

  const effectiveBrandName =
    brandDisplayName || (brandUsername ? `@${brandUsername}` : platform === 'facebook' ? 'our team' : 'our product');

  let classified: ClassifiedDM;
  try {
    classified = await automation.classifyAndReplyDM(
      dmEventObj,
      {
        ...config,
        platform,
        linkUrl: resolvedLinkUrl,
        ...(adaptiveDmCtx?.combinedPromptBlock
          ? {
              creatorVoiceContext: adaptiveDmCtx.combinedPromptBlock,
              allowedFactsText: adaptiveDmCtx.allowedFactsText,
            }
          : {}),
        ...(combinedPostContext ? { postContext: combinedPostContext } : {}),
        recentReplies: recentDmReplies,
      },
      conversationHistory,
      priorTurnCount + 1,
      effectiveBrandName,
      true
    );

    if (params.onClassified) {
      await params.onClassified(classified);
    }
  } finally {
    params.releaseAiQuota?.(quotaReservationKey);
  }

  if (classified.stoppedByQualityGate && typeof recordAiReplyFeedback === 'function') {
    void recordAiReplyFeedback({
      workspaceId,
      channel: 'dm',
      inboundText: dm.text,
      aiDraft: classified.suggestedReply,
      action: 'quality_stopped',
      qualityScore: classified.qualityScore ?? null,
      stopReason: classified.stopReason || 'Quality gate stopped weak DM reply',
    });
  }

  // 10. Policy skip & optional warm escalation handoff
  if (!classified.shouldAutoReply || !classified.suggestedReply || classified.suggestedReply === 'SKIP') {
    let handoffSent = false;
    let handoffReply = classified.suggestedReply || '';
    if (
      classified.shouldEscalate &&
      config.dmEscalationEnabled !== false &&
      !alreadyEscalated &&
      !classified.stoppedByQualityGate &&
      !classified.requiresHumanReview &&
      handoffReply &&
      handoffReply !== 'SKIP' &&
      classified.classification !== 'harmful' &&
      classified.classification !== 'spam' &&
      classified.classification !== 'negative'
    ) {
      try {
        const humanized = ContentHumanizer.humanize(handoffReply, platform);
        handoffReply = humanized.humanized || handoffReply;
      } catch {
        // Fallback to raw
      }
      handoffReply = ContentGuard.sanitizeOutput(handoffReply);
      const handoffRes = await transport.sendDirectMessage(handoffReply);
      handoffSent = Boolean(handoffRes.ok);
      if (handoffSent) {
        await velocityThrottle.recordReply(velocityKey);
      }
    }
    return {
      outcome: 'skipped_by_policy',
      classified,
      handoffSent,
      handoffText: handoffSent ? handoffReply : classified.suggestedReply || '',
    };
  }

  // 11. Humanize + sanitize + optional delay + send
  let finalReply = classified.suggestedReply;
  try {
    const humanized = ContentHumanizer.humanize(finalReply, platform);
    finalReply = humanized.humanized || finalReply;
  } catch {
    // Fallback to raw
  }
  finalReply = ContentGuard.sanitizeOutput(finalReply);

  if (params.beforeDirectMessage) {
    await params.beforeDirectMessage();
  }

  const sendRes = await transport.sendDirectMessage(finalReply);
  if (!sendRes.ok) {
    return { outcome: 'send_failed', classified, finalReply };
  }

  if (
    platform === 'instagram' &&
    config.followReminderEnabled &&
    !config.requireFollowForDm &&
    dm.senderId &&
    params.accessToken &&
    params.platformAccountId
  ) {
    await dispatchSoftFollowReminderDm({
      workspaceId,
      accessToken: params.accessToken,
      igUserId: params.platformAccountId,
      recipientId: dm.senderId,
      recipientUsername: dm.senderName,
      brandUsername,
      context: 'dm',
      followReminderEnabled: config.followReminderEnabled,
      requireFollowForDm: config.requireFollowForDm,
      followReminderMessage: config.followReminderMessage,
      automation,
      sourceEventId: dm.messageId,
    });
  }

  await velocityThrottle.recordReply(velocityKey);
  if (typeof lexicalEntropyGuard?.recordReply === 'function') {
    lexicalEntropyGuard.recordReply(lexicalDmKey, finalReply);
  }

  const dmIntent =
    typeof computeContactIntentScore === 'function'
      ? computeContactIntentScore({
          leadScoreLegacy: classified.leadScore,
          classification: classified.classification,
          inboundText: dm.text,
          isFollowing: contactStatus?.contact?.is_following_business,
          hasEmail: Boolean(contactStatus?.contact?.email),
          hasPhone: Boolean(contactStatus?.contact?.phone),
          totalClicks: contactStatus?.contact?.total_clicks || 0,
          totalComments: contactStatus?.contact?.total_comments || 0,
          totalDms: priorTurnCount + 1,
          lastInteractionAt: new Date().toISOString(),
        })
      : { score: classified.leadScore >= 2 ? 70 : 30 };

  if (typeof upsertWorkspaceContact === 'function') {
    try {
      void upsertWorkspaceContact({
        workspaceId,
        platform,
        platformUserId: dm.senderId,
        ...(platform === 'facebook'
          ? { fullName: dm.senderName || null }
          : { username: dm.senderName || null }),
        incrementDms: true,
        intentScore: dmIntent.score,
        vipFollowerThreshold: config.vipFollowerThreshold,
      });
    } catch {
      // Non-fatal CRM ingestion
    }
  }

  if (typeof dispatchWorkspaceWebhooks === 'function') {
    void dispatchWorkspaceWebhooks(workspaceId, 'dm.replied', {
      messageId: dm.messageId,
      senderId: dm.senderId,
      ...(platform === 'facebook'
        ? { fullName: dm.senderName || null }
        : { username: dm.senderName || null }),
      inboundText: dm.text,
      replyText: finalReply,
      classification: classified.classification,
      intentScore: dmIntent.score,
      platform,
    });
  }

  return {
    outcome: 'replied',
    classified,
    finalReply,
    messageId: sendRes.messageId,
    intentScore: dmIntent.score,
  };
}
