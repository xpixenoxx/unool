import { NextRequest, NextResponse } from 'next/server';
import { Receiver } from '@upstash/qstash';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';
import { classifyMetaError } from '@/lib/services/automation/metaErrors';
import { velocityThrottle } from '@/lib/services/automation/velocity';
import {
  resolveCreatorDeliveryLink,
} from '@/lib/services/automation/linkResolver';
import {
  DM_LOG_WINDOW_MS,
  DM_TURN_LIMIT,
  DM_TURN_LIMIT_REASON,
  isInFlightProcessingJob,
  normalizeMetaAutomationConfig,
  runUnifiedMetaCommentPipeline,
  runUnifiedMetaDmPipeline,
} from '@/lib/services/automation/unifiedMetaEngine';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';
import { isPostAllowedByAutomationScope } from '@/lib/services/automation/postScope';
import { resolveEffectivePostScope } from '@/lib/services/automation/postScopeServer';
import { resolveEffectiveCustomCommentTemplates } from '@/lib/services/automation/customCommentTemplatesServer';
import {
  isSoftFollowReminderLog,
  resolveEffectiveFollowReminder,
} from '@/lib/services/automation/followReminder';
import { queueService, type InstagramOutboundJobParams } from '@/lib/services/QueueService';
import { getPlanContext } from '@/lib/entitlements';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import {
  formatFollowGatePublicAsk,
  resolveCommenterFollowStatus,
  checkFollowGateDmEligibility,
} from '@/lib/services/automation/followGatePolicy';
import { drainDmBurstBufferIfLatest } from '@/lib/services/automation/dmDebouncer';
import { loadAdaptiveAiContext } from '@/lib/services/automation/voiceContextLoader';
import {
  classifyStoryEmojiReaction,
  processStoryReplyInbound,
} from '@/lib/stories/storyEngagement';
import {
  getContactAutomationStatus,
} from '@/lib/services/automation/leadCapture';

export const maxDuration = 60;

function getReceiver(): Receiver | null {
  if (!config.QSTASH_CURRENT_SIGNING_KEY || !config.QSTASH_NEXT_SIGNING_KEY) {
    return null;
  }
  return new Receiver({
    currentSigningKey: config.QSTASH_CURRENT_SIGNING_KEY,
    nextSigningKey: config.QSTASH_NEXT_SIGNING_KEY,
  });
}

export async function POST(request: NextRequest) {
  try {
    // ── Signature verification (skip if keys not configured, e.g. dev/test) ──
    const receiver = getReceiver();
    let body: InstagramOutboundJobParams;

    if (receiver) {
      const signature = request.headers.get('upstash-signature');
      if (!signature) {
        logger.warn('QStash instagram-outbound: missing signature header');
        return NextResponse.json({ error: 'Missing signature' }, { status: 401 });
      }
      const rawBody = await request.text();
      const configuredUrl = `${config.NEXT_PUBLIC_APP_URL}/api/webhooks/qstash/instagram-outbound`;
      let isValid = false;
      try {
        isValid = await receiver.verify({
          signature,
          body: rawBody,
          url: configuredUrl,
          clockTolerance: 300,
        });
      } catch {
        isValid = false;
      }

      if (!isValid && request.url && request.url !== configuredUrl) {
        try {
          isValid = await receiver.verify({
            signature,
            body: rawBody,
            url: request.url,
            clockTolerance: 300,
          });
        } catch {
          isValid = false;
        }
      }

      if (!isValid) {
        logger.warn('QStash instagram-outbound: invalid signature');
        return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
      }

      body = JSON.parse(rawBody);
    } else {
      const isProd = config.NODE_ENV === 'production' || process.env.NODE_ENV === 'production';
      if (isProd) {
        logger.error('QStash instagram-outbound: signing keys missing in production — rejecting fail-closed');
        return NextResponse.json({ error: 'Webhook signing keys not configured' }, { status: 503 });
      }
      body = await request.json();
    }

    return await handleJob(body);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('QStash instagram-outbound handler error', { error: err });
    return NextResponse.json({ error: 'Processing failed' }, { status: 500 });
  }
}

async function handleJob(params: InstagramOutboundJobParams) {
  const { jobId, jobType, workspaceId, connectionId, commentId, mediaId, commentText, commenterUsername, commenterId, messageId, senderId, dmText } = params;
  const targetId = commentId || messageId;

  if (!workspaceId || !jobType || !targetId) {
    logger.error('Invalid QStash payload: missing required fields', { params });
    return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
  }

  // ── Idempotency Check: query job state ──
  const { data: existingJob } = await supabaseAdmin
    .from('instagram_outbound_jobs')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('job_type', jobType)
    .eq('target_id', targetId)
    .maybeSingle();

  if (existingJob?.status === 'sent') {
    logger.info('QStash outbound worker: job already sent (idempotent skip)', { jobId, targetId });
    return NextResponse.json({ success: true, message: 'Already sent' }, { status: 200 });
  }

  if (isInFlightProcessingJob(existingJob)) {
    logger.info('QStash outbound worker: job already processing (in-flight dedup skip)', { jobId, targetId });
    return NextResponse.json({ success: true, message: 'Already processing' }, { status: 200 });
  }

  // Update status to processing and increment retry_count
  const currentRetry = (existingJob?.retry_count || 0) + 1;
  const maxRetries = existingJob?.max_retries || 3;

  await supabaseAdmin
    .from('instagram_outbound_jobs')
    .upsert({
      workspace_id: workspaceId,
      job_type: jobType,
      target_id: targetId,
      status: 'processing',
      retry_count: currentRetry,
      max_retries: maxRetries,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'workspace_id,job_type,target_id' });

  // ── Resolve Platform Connection & Decrypt Token ──
  let connQuery = supabaseAdmin
    .from('platform_connections')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('platform', 'instagram')
    .eq('status', 'connected');

  if (connectionId) {
    connQuery = connQuery.eq('id', connectionId);
  }

  const { data: connections } = await connQuery.limit(1);
  const connection = connections?.[0];

  if (!connection) {
    const errorMsg = 'No active connected Instagram connection found for workspace';
    logger.error(errorMsg, { workspaceId, connectionId });
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true }, { status: 200 });
  }

  let accessToken: string;
  try {
    accessToken = await decryptToken(connection.access_token_encrypted);
  } catch (decErr) {
    const errorMsg = 'Failed to decrypt access token for connection';
    logger.error(errorMsg, { connectionId: connection.id, error: decErr });
    void reportOperationalErrorToAdminAudit({
      action: 'system_platform_token_error',
      provider: 'instagram',
      platform: 'instagram',
      service: `ig_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: decErr instanceof Error ? `${errorMsg}: ${decErr.message}` : errorMsg,
    });
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true }, { status: 200 });
  }

  const isEmojiStoryReactionJob =
    jobType === 'dm_reply' && classifyStoryEmojiReaction(dmText || '').isEmojiOnly;

  const groqApiKey =
    config.GROQ_API_KEY ||
    process.env.GROQ_API_KEY ||
    config.OPENAI_API_KEY ||
    process.env.OPENAI_API_KEY;
  if (!groqApiKey && !isEmojiStoryReactionJob) {
    const errorMsg = 'GROQ_API_KEY not configured';
    logger.error(errorMsg);
    void reportOperationalErrorToAdminAudit({
      action: 'system_ai_config_error',
      provider: 'groq',
      platform: 'instagram',
      service: `ig_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: errorMsg,
    });
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true }, { status: 200 });
  }

  const automation = new InstagramCommentAutomation(groqApiKey || '');

  // ── Execute Outbound Job by Type ──
  try {
    if (jobType === 'campaign_nudge') {
      if (!senderId || !dmText) {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, skipped: true, reason: 'missing_nudge_fields' }, { status: 200 });
      }
      // If user already clicked the link or completed the enrollment, cancel nudge silently
      if (params.enrollmentId) {
        const { data: enroll } = await supabaseAdmin
          .from('campaign_enrollments')
          .select('stage, link_clicked_at, nudge_sent_at')
          .eq('id', params.enrollmentId)
          .maybeSingle();
        if (enroll?.link_clicked_at || enroll?.stage === 'clicked' || enroll?.nudge_sent_at) {
          await markJobSent(workspaceId, jobType, targetId);
          return NextResponse.json({ success: true, skipped: true, reason: 'already_clicked' }, { status: 200 });
        }
      }
      const nudgeRes = await automation.sendPrivateMessage(
        accessToken,
        connection.platform_user_id,
        senderId,
        dmText
      );
      if (nudgeRes && params.enrollmentId) {
        await supabaseAdmin
          .from('campaign_enrollments')
          .update({ nudge_sent_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', params.enrollmentId);
      }
      await markJobSent(workspaceId, jobType, targetId);
      return NextResponse.json({ success: true, nudged: Boolean(nudgeRes) }, { status: 200 });
    }

    if (jobType === 'comment_reply') {
      if (!commentId || !commentText) {
        throw new Error('Missing commentId or commentText for comment_reply');
      }

      // Check if comment was already replied in logs
      const { data: commentLogs } = await supabaseAdmin
        .from('instagram_comment_logs')
        .select('auto_replied')
        .eq('comment_id', commentId)
        .limit(1);

      if (commentLogs?.[0]?.auto_replied === true) {
        logger.info('Comment already replied in comment_logs (skip)', { commentId });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, message: 'Already replied' }, { status: 200 });
      }

      // Enforce Meta's 7-day Private Reply / comment reply window (6d 23h safety threshold)
      const META_WINDOW_MS = (6 * 24 + 23) * 60 * 60 * 1000;
      const commentTimeIso = params.commentTimestamp || existingJob?.created_at;
      if (commentTimeIso) {
        const ageMs = Date.now() - new Date(commentTimeIso).getTime();
        if (Number.isFinite(ageMs) && ageMs > META_WINDOW_MS) {
          const expiredMsg = 'Meta 7-day comment reply window expired before delivery';
          logger.warn(expiredMsg, { workspaceId, commentId, commentTimeIso });
          await markDeadLetter(workspaceId, jobType, targetId, expiredMsg, params);
          return NextResponse.json({ error: expiredMsg, expired: true }, { status: 200 });
        }
      }

      // Enforce monthly ig_comments_per_month plan quota (FAIL-CLOSED, UTC month start).
      // `human_ai_replies_per_month` reservation is acquired AFTER enabled/velocity checks so skipped/deferred jobs never leak slots.
      const { checkHumanAiReplyQuota, releaseQuotaReservation: releaseCommentQuota } = await import('@/lib/services/automation/aiQuotaGuard');
      let commentPlanCtx: Awaited<ReturnType<typeof getPlanContext>> | null = null;
      let canAutoHideSpamOnPlan = false;
      try {
        commentPlanCtx = await getPlanContext(connection.user_id || '', workspaceId);
        if (!commentPlanCtx) {
          const missingPlanMsg = 'Plan quota data unavailable — enquiry preserved for human review.';
          logger.warn(missingPlanMsg, { workspaceId, commentId });
          await markDeadLetter(workspaceId, jobType, targetId, missingPlanMsg, params);
          return NextResponse.json({ error: missingPlanMsg, code: 'PLAN_UNAVAILABLE' }, { status: 200 });
        }

        canAutoHideSpamOnPlan = Boolean(commentPlanCtx?.features?.auto_hide_spam);
        const monthlyIgLimit = commentPlanCtx?.limits?.ig_comments_per_month;
        if (typeof monthlyIgLimit === 'number' && monthlyIgLimit > 0) {
          const monthStart = new Date();
          monthStart.setUTCDate(1);
          monthStart.setUTCHours(0, 0, 0, 0);
          const { count: monthlyUsed, error: monthlyErr } = await supabaseAdmin
            .from('instagram_comment_logs')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', workspaceId)
            .eq('auto_replied', true)
            .gte('created_at', monthStart.toISOString());

          if (monthlyErr) {
            const unavailableMsg = 'Usage quota temporarily unavailable — enquiry preserved for human review.';
            logger.warn(unavailableMsg, { workspaceId, commentId, error: monthlyErr.message });
            await markDeadLetter(workspaceId, jobType, targetId, unavailableMsg, params);
            return NextResponse.json({ error: unavailableMsg, code: 'QUOTA_UNAVAILABLE' }, { status: 200 });
          }

          if ((monthlyUsed || 0) >= monthlyIgLimit) {
            const quotaMsg = `Monthly Instagram comment automation limit reached (${monthlyUsed}/${monthlyIgLimit}) for ${commentPlanCtx?.plan} plan`;
            logger.warn(quotaMsg, { workspaceId, commentId });
            await markDeadLetter(workspaceId, jobType, targetId, quotaMsg, params);
            return NextResponse.json({ error: quotaMsg, code: 'PLAN_LIMIT_EXCEEDED' }, { status: 200 });
          }
        }
      } catch (planErr) {
        const unavailableMsg = 'Usage quota temporarily unavailable — enquiry preserved for human review.';
        logger.warn('Failed to check monthly IG comment limit in outbound worker — failing closed', { error: planErr, workspaceId });
        await markDeadLetter(workspaceId, jobType, targetId, unavailableMsg, params);
        return NextResponse.json({ error: unavailableMsg, code: 'QUOTA_UNAVAILABLE' }, { status: 200 });
      }

      // Load config & check rate limit
      const { data: cfg } = await supabaseAdmin
        .from('instagram_automation_config')
        .select('*')
        .eq('workspace_id', workspaceId)
        .single();

      // B-08: Respect enabled flag — skip processing if automation is disabled
      if (cfg?.enabled === false) {
        logger.info('Instagram automation disabled — skipping queued comment_reply job', { workspaceId, commentId });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'automation_disabled' }, { status: 200 });
      }

      // Per-post automation scope check
      const igPostScope = await resolveEffectivePostScope(cfg, workspaceId, 'instagram');
      if (!isPostAllowedByAutomationScope(igPostScope, [mediaId])) {
        logger.info('Instagram queued comment skipped — post not in selected automation scope', {
          workspaceId,
          commentId,
          mediaId,
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'post_not_selected' }, { status: 200 });
      }

      // Respect Audience Vault 24h AI Pause & STOP opt-out on queued comment replies
      if (commenterId) {
        const contactStatus = await getContactAutomationStatus(workspaceId, commenterId, 'instagram');
        if (contactStatus.optedOut || contactStatus.aiPaused) {
          logger.info('Skipping queued comment_reply — contact opted out or AI paused', {
            workspaceId,
            commentId,
            commenterId,
            optedOut: contactStatus.optedOut,
            aiPausedUntil: contactStatus.aiPausedUntil,
          });
          await markJobSent(workspaceId, jobType, targetId);
          return NextResponse.json({ success: true, action: 'contact_paused_or_opted_out' }, { status: 200 });
        }
      }

      // Respect Thread Continuity Chaining toggle on queued nested replies
      if (params.parentId && cfg?.thread_chaining_enabled === false) {
        logger.info('Thread Continuity Chaining disabled — skipping queued nested reply comment', {
          workspaceId,
          commentId,
          parentId: params.parentId,
        });
        await persistCommentLog({
          workspaceId,
          commentId,
          mediaId,
          commentText,
          commenterUsername,
          fields: {
            classification: 'unrelated',
            confidence: 1,
            auto_replied: false,
            delivery_status: 'sent',
            flagged_for_review: false,
            suggested_reply: '',
            reasoning: 'Thread Continuity Chaining disabled — skipped nested reply comment',
            lead_score: 0,
            thread_hook: null,
          },
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'skipped_thread_chaining_disabled' }, { status: 200 });
      }

      const canReply = await velocityThrottle.canReply(workspaceId, cfg?.max_replies_per_hour || 30);
      if (!canReply) {
        const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
        const deferMsg = `Velocity limit reached for comments — re-queued for next hour window (+${delaySeconds}s)`;
        logger.info(deferMsg, { workspaceId, commentId, delaySeconds });
        await supabaseAdmin
          .from('instagram_outbound_jobs')
          .update({
            status: 'queued',
            retry_count: existingJob?.retry_count || 0,
            last_error: deferMsg,
            updated_at: new Date().toISOString(),
          })
          .eq('workspace_id', workspaceId)
          .eq('job_type', jobType)
          .eq('target_id', targetId);

        if (queueService.isAvailable()) {
          await queueService.enqueueInstagramOutboundTask({
            ...params,
            delaySeconds,
          });
        }
        return NextResponse.json({ success: true, deferred: true, delaySeconds }, { status: 200 });
      }

      // Best-effort post caption fetch so replies reference real post context
      let postCaption = '';
      if (mediaId && accessToken) {
        try {
          const apiHost = resolveInstagramApiHost(accessToken);
          const mediaRes = await fetch(
            `${apiHost}/${API_VERSIONS.instagram}/${mediaId}?fields=caption`,
            {
              headers: { Authorization: `Bearer ${accessToken}` },
              signal: AbortSignal.timeout(2500),
            }
          );
          if (mediaRes.ok) {
            const mediaData = await mediaRes.json();
            postCaption = typeof mediaData?.caption === 'string' ? mediaData.caption : '';
          }
        } catch {
          logger.debug('Could not fetch post caption for QStash comment context', { mediaId });
        }
      }

      const [effectiveCommentFollowReminder, effectiveCustomTemplates] = await Promise.all([
        resolveEffectiveFollowReminder(cfg, workspaceId),
        resolveEffectiveCustomCommentTemplates(cfg, workspaceId, 'instagram'),
      ]);
      const normalizedCommentCfg = normalizeMetaAutomationConfig(cfg, 'instagram', {
        responseLanguage: cfg?.response_language || 'auto',
        responseStyle: cfg?.response_style || 'natural_code_mixed',
        writingScript: cfg?.writing_script || 'match_customer',
        followReminderEnabled: effectiveCommentFollowReminder.enabled,
        followReminderMessage: effectiveCommentFollowReminder.message || undefined,
        customCommentRepliesEnabled: effectiveCustomTemplates.enabled,
        customCommentReplyTemplates: effectiveCustomTemplates.templates,
      });
      const brandHandle = connection.username ? `@${connection.username}` : 'our profile';

      const pipelineRes = await runUnifiedMetaCommentPipeline({
        platform: 'instagram',
        workspaceId,
        connectionId: connection.id,
        platformAccountId: connection.platform_user_id,
        brandUsername: connection.username,
        userId: connection.user_id,
        accessToken,
        automation,
        config: normalizedCommentCfg,
        comment: {
          commentId,
          mediaId,
          parentId: params.parentId,
          text: commentText,
          commenterId,
          commenterUsername,
          timestamp: commentTimeIso,
        },
        postCaption,
        triggerSurface: 'comment',
        enableCampaignMatch: false, // Already matched in IG webhook before enqueue
        allowAutoHideSpam: Boolean(cfg?.auto_hide_spam === true || canAutoHideSpamOnPlan),
        checkContactPause: false, // Checked above before velocity deferral
        applyReviewFlagPolicy: false,
        skipEntropyCheckForExplicitLinkRequest: true,
        acquireAiQuota: async () => {
          const q = await checkHumanAiReplyQuota(
            workspaceId,
            commentPlanCtx?.limits?.human_ai_replies_per_month,
            supabaseAdmin,
            { reserve: true }
          );
          return q;
        },
        releaseAiQuota: (key) => releaseCommentQuota(key),
        checkFollowGate: async ({ attachedResource }) => {
          const requireFollowForPost = Boolean(
            cfg?.require_follow_for_dm || attachedResource?.funnel?.require_follow
          );
          if (!requireFollowForPost) {
            return { askToFollow: false, followAskText: '' };
          }
          const followCheck = await resolveCommenterFollowStatus({
            workspaceId,
            accessToken,
            commenterId,
            commenterUsername,
            automation,
          });
          return {
            askToFollow: !followCheck.isFollower,
            followAskText: formatFollowGatePublicAsk(cfg?.follow_ask_message, brandHandle),
          };
        },
        transport: {
          postPublicReply: async (text) => {
            const replyResult = await automation.postPublicReply(
              accessToken,
              mediaId || '',
              commentId,
              text,
              commenterUsername
            );
            return { ok: Boolean(replyResult), replyId: replyResult?.replyId || null };
          },
          sendCommentPrivateReply: async (text) => {
            const dmRes = await automation.sendDmForComment(
              accessToken,
              connection.platform_user_id,
              commentId,
              commenterId,
              text
            );
            return { ok: Boolean(dmRes), messageId: dmRes?.messageId || null };
          },
          hideSpamComment:
            commentId && !commentId.startsWith('test_')
              ? async () => {
                try {
                  const hideHost = resolveInstagramApiHost(accessToken);
                  const hideParams = new URLSearchParams({ hide: 'true', access_token: accessToken });
                  const hideRes = await fetch(
                    `${hideHost}/${API_VERSIONS.instagram}/${commentId}`,
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                      body: hideParams.toString(),
                    }
                  );
                  if (hideRes.ok) {
                    logger.info('Spam comment hidden via Graph API in QStash worker', { commentId });
                  } else {
                    const hideErr = await hideRes.text();
                    logger.warn('Failed to hide spam comment in QStash worker', { commentId, error: hideErr });
                  }
                } catch (hideErr) {
                  logger.warn('Error hiding spam comment in QStash worker', { commentId, error: hideErr });
                }
              }
              : undefined,
        },
      });

      if (pipelineRes.outcome === 'quota_exceeded') {
        const quotaMsg = pipelineRes.quota.reason || 'Monthly Human AI reply quota reached — preserved for human review.';
        logger.warn(quotaMsg, { workspaceId, commentId, used: pipelineRes.quota.used, limit: pipelineRes.quota.limit });
        await markDeadLetter(workspaceId, jobType, targetId, quotaMsg, params);
        return NextResponse.json({ error: quotaMsg, code: pipelineRes.quota.unavailable ? 'QUOTA_UNAVAILABLE' : 'PLAN_LIMIT_EXCEEDED' }, { status: 200 });
      }

      if (pipelineRes.outcome === 'spam_hidden' || pipelineRes.outcome === 'skipped_by_policy') {
        const classified = pipelineRes.classified;
        logger.info('AI classified comment as not needing auto-reply', { commentId, classification: classified.classification });
        const effectiveReasoning = classified.reviewReason || classified.reasoning;
        if (classified.shouldFlagForReview) {
          await flagCommentForDeadLetter(
            workspaceId,
            params,
            effectiveReasoning,
            classified.suggestedReply,
            classified.classification,
            classified.leadScore
          );
        }
        await persistCommentLog({
          workspaceId,
          commentId,
          mediaId,
          commentText,
          commenterUsername,
          fields: {
            classification: classified.classification,
            confidence: classified.confidence,
            auto_replied: false,
            delivery_status: classified.shouldFlagForReview ? 'needs_review' : 'sent',
            flagged_for_review: classified.shouldFlagForReview,
            suggested_reply: classified.suggestedReply || '',
            reasoning: effectiveReasoning,
            lead_score: classified.leadScore ?? 0,
            thread_hook: classified.threadHook ?? null,
          },
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'skipped_by_policy' }, { status: 200 });
      }

      if (pipelineRes.outcome === 'flagged_too_similar') {
        await flagCommentForDeadLetter(workspaceId, params, pipelineRes.reasoning, pipelineRes.finalReply);
        await markDeadLetter(workspaceId, jobType, targetId, pipelineRes.reasoning, params);
        return NextResponse.json({ success: true, flagged: true }, { status: 200 });
      }

      if (pipelineRes.outcome === 'public_reply_failed') {
        throw new Error('Meta API rejected comment reply or returned null');
      }

      if (pipelineRes.outcome === 'replied') {
        await markJobSent(workspaceId, jobType, targetId);
        if (pipelineRes.didSendDm) {
          logger.info('Comment-triggered private reply sent via outbound worker', { commentId });
        } else if (pipelineRes.willPostFollowGate) {
          logger.info('QStash worker posted follow-gate public reply (DM slot preserved)', { commentId });
        }
        await persistCommentLog({
          workspaceId,
          commentId,
          mediaId,
          commentText,
          commenterUsername,
          fields: {
            classification: pipelineRes.classified.classification,
            confidence: pipelineRes.classified.confidence,
            auto_replied: true,
            delivery_status: 'sent',
            reply_sent_at: new Date().toISOString(),
            suggested_reply: pipelineRes.finalReply,
            reasoning: pipelineRes.classified.reasoning,
            lead_score: pipelineRes.classified.leadScore ?? 0,
            thread_hook: pipelineRes.classified.threadHook ?? null,
            dm_sent: pipelineRes.didSendDm,
            dm_message: pipelineRes.didSendDm ? pipelineRes.dmText : null,
          },
        });
        logger.info('QStash outbound worker: comment reply confirmed sent', { commentId, replyId: pipelineRes.replyId });
        return NextResponse.json({ success: true, replyId: pipelineRes.replyId }, { status: 200 });
      }

      await markJobSent(workspaceId, jobType, targetId);
      return NextResponse.json({ success: true, action: pipelineRes.outcome }, { status: 200 });
    }

    if (jobType === 'dm_reply') {
      if (!messageId || !senderId || !dmText) {
        throw new Error('Missing messageId, senderId, or dmText for dm_reply');
      }

      // If this DM job was debounced across rapid-fire messages, drain the Redis burst buffer
      // only if this messageId is still the latest message from this sender.
      let effectiveDmText = dmText;
      if (params.debounced) {
        const burst = await drainDmBurstBufferIfLatest(workspaceId, senderId, messageId, dmText);
        if (!burst.shouldProcess) {
          logger.info('DM burst superseded by newer message — exiting cleanly', { messageId, senderId });
          await markJobSent(workspaceId, jobType, targetId);
          return NextResponse.json({ success: true, coalesced: true }, { status: 200 });
        }
        effectiveDmText = burst.mergedText;
      }

      // Check if DM was already replied in logs
      const { data: dmLogs } = await supabaseAdmin
        .from('instagram_dm_logs')
        .select('auto_replied')
        .eq('message_id', messageId)
        .limit(1);

      if (dmLogs?.[0]?.auto_replied === true) {
        logger.info('DM already replied in dm_logs (skip)', { messageId });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, message: 'Already replied' }, { status: 200 });
      }

      // Load config & check rate limit
      const { data: cfg } = await supabaseAdmin
        .from('instagram_automation_config')
        .select('*')
        .eq('workspace_id', workspaceId)
        .single();

      // Respect Audience Vault 24h AI Pause & STOP opt-out on queued DM replies
      const isEmojiOnlyForPause = classifyStoryEmojiReaction(effectiveDmText).isEmojiOnly;
      const contactStatus = await getContactAutomationStatus(workspaceId, senderId, 'instagram');
      if (contactStatus.optedOut || (contactStatus.aiPaused && !isEmojiOnlyForPause)) {
        logger.info('Skipping queued dm_reply — contact opted out or AI paused', {
          workspaceId,
          messageId,
          senderId,
          optedOut: contactStatus.optedOut,
          aiPausedUntil: contactStatus.aiPausedUntil,
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'contact_paused_or_opted_out' }, { status: 200 });
      }

      const canReply = await velocityThrottle.canReply(`dm:${workspaceId}`, cfg?.dm_max_replies_per_hour || 20);
      if (!canReply) {
        const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
        const deferMsg = `Velocity limit reached for DMs — re-queued for next hour window (+${delaySeconds}s)`;
        logger.info(deferMsg, { workspaceId, messageId, delaySeconds });
        await supabaseAdmin
          .from('instagram_outbound_jobs')
          .update({
            status: 'queued',
            retry_count: existingJob?.retry_count || 0,
            last_error: deferMsg,
            updated_at: new Date().toISOString(),
          })
          .eq('workspace_id', workspaceId)
          .eq('job_type', jobType)
          .eq('target_id', targetId);

        if (queueService.isAvailable()) {
          await queueService.enqueueInstagramOutboundTask({
            ...params,
            delaySeconds,
          });
        }
        return NextResponse.json({ success: true, deferred: true, delaySeconds }, { status: 200 });
      }

      const dmEventObj = {
        messageId,
        senderId,
        senderUsername: params.senderUsername,
        text: effectiveDmText,
        timestamp: new Date().toISOString(),
        ...(params.storyId ? { storyId: params.storyId } : {}),
        ...(params.storyUrl ? { storyUrl: params.storyUrl } : {}),
      };

      const isEmojiOnlyReaction = classifyStoryEmojiReaction(effectiveDmText).isEmojiOnly;
      const isStoryEmojiReaction =
        params.triggerSurface === 'story_reply' && isEmojiOnlyReaction;

      // ── Story Reactions & Context-Aware Story Reply AI (plus standalone emoji reactions) ──
      // Processed BEFORE the 4-DM / 24h conversation limit, follow-gate, and generic
      // `dm_auto_reply_enabled === false` check so Story replies/reactions are never capped
      // or escalated by regular DM turn limits, and standalone emoji reactions only attach
      // a native reaction (never a text DM reply).
      if (params.triggerSurface === 'story_reply' || isEmojiOnlyReaction) {
        let adaptiveStoryCtx: string | undefined;
        if (cfg?.adaptive_voice_enabled && !isEmojiOnlyReaction) {
          const ctx = await loadAdaptiveAiContext(workspaceId, 'dm');
          adaptiveStoryCtx = ctx.combinedPromptBlock || undefined;
        }

        const storyRes = await processStoryReplyInbound({
          supabaseClient: supabaseAdmin,
          workspaceId,
          igUserId: connection.platform_user_id,
          accessToken,
          automation,
          dmEvent: dmEventObj,
          groqApiKey: config.GROQ_API_KEY || process.env.GROQ_API_KEY || '',
          brandUsername: connection.username || undefined,
          brandPersona: cfg?.brand_persona || undefined,
          customInstructions: cfg?.custom_instructions || undefined,
          dmKnowledgeBase: cfg?.dm_knowledge_base || undefined,
          creatorVoiceContext: adaptiveStoryCtx,
          responseLanguage: cfg?.response_language || 'auto',
          responseStyle: cfg?.response_style || 'natural_code_mixed',
          writingScript: cfg?.writing_script || 'match_customer',
          triggerSurface: params.triggerSurface === 'story_reply' ? 'story_reply' : 'dm_keyword',
          reactionOnlyNoDmFallback: params.triggerSurface !== 'story_reply',
          onReplySent: async () => {
            await velocityThrottle.recordReply(`dm:${workspaceId}`);
          },
        });

        if (storyRes.retryable) {
          throw new Error(storyRes.error || 'Story reply send failed — retrying via QStash');
        }

        await markJobSent(workspaceId, jobType, targetId);
        logger.info('QStash outbound worker: Story reply processed', {
          messageId,
          storyId: params.storyId,
          outcome: storyRes.outcome,
          reactionMode: storyRes.reactionMode,
        });
        return NextResponse.json(
          {
            success: storyRes.outcome !== 'reaction_failed' && storyRes.outcome !== 'story_reply_send_failed',
            outcome: storyRes.outcome,
            reactionMode: storyRes.reactionMode,
          },
          { status: 200 }
        );
      }

      // Multi-turn conversation history within a rolling 24-hour window (includes user messages and prior AI replies)
      const dmLogWindowCutoff = new Date(Date.now() - DM_LOG_WINDOW_MS).toISOString();
      const { data: previousLogs } = await supabaseAdmin
        .from('instagram_dm_logs')
        .select('message_text, ai_reply, escalated, follow_verified, follow_status, reasoning, created_at')
        .eq('workspace_id', workspaceId)
        .eq('sender_id', senderId)
        .gte('created_at', dmLogWindowCutoff)
        .order('created_at', { ascending: true })
        .limit(30);

      const conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }> = [];
      let priorTurnCount = 0;
      let alreadyEscalated = false;

      if (previousLogs && previousLogs.length > 0) {
        for (const l of previousLogs) {
          const reasoningStr = String((l as any).reasoning || '');
          const isStoryLog =
            reasoningStr.startsWith('[Story Reaction]') ||
            reasoningStr.startsWith('[Story Reply');
          if (isStoryLog || isSoftFollowReminderLog(l as any)) {
            continue;
          }
          if ((l as any).escalated === true) {
            alreadyEscalated = true;
          }
          if (l.message_text) {
            conversationHistory.push({ role: 'user', text: l.message_text });
          }
          if (l.ai_reply && l.ai_reply !== 'SKIP') {
            conversationHistory.push({ role: 'assistant', text: l.ai_reply });
            priorTurnCount++;
          }
        }
      }

      // Count prior AI turns for ceiling check (4 DMs per rolling 24h window)
      if (priorTurnCount >= DM_TURN_LIMIT) {
        logger.info('QStash outbound worker: DM conversation turn limit reached — escalating', {
          workspaceId,
          senderId,
          priorTurnCount,
          alreadyEscalated,
        });

        let handoffSent = false;
        const handoffText = "Hey! I'm passing your conversation directly over to our team so someone can give you a proper hand from here — they'll reply shortly 😊";
        if (!alreadyEscalated && (cfg?.dm_escalation_enabled ?? true)) {
          const handoffRes = await automation.sendPrivateMessage(
            accessToken,
            connection.platform_user_id,
            senderId,
            handoffText
          );
          handoffSent = !!handoffRes;
        }

        await flagDmForDeadLetter(
          workspaceId,
          params,
          DM_TURN_LIMIT_REASON,
          handoffSent ? handoffText : 'SKIP'
        );
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({
            delivery_status: 'needs_review',
            escalated: true,
            auto_replied: handoffSent,
            ai_reply: handoffSent ? handoffText : 'SKIP',
            reasoning: DM_TURN_LIMIT_REASON,
          })
          .eq('message_id', messageId);

        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json(
          { success: true, skipped: !handoffSent, handoffSent, reason: 'turn_limit_reached', priorTurnCount },
          { status: 200 }
        );
      }

      // Resolve creator delivery link (configured link_url → UNOOL subdomain/slug)
      const resolvedLinkUrl = await resolveCreatorDeliveryLink(workspaceId, {
        configuredLinkUrl: cfg?.link_url,
        brandUsername: connection.username,
      });

      // ── Follow-to-Unlock Gate Enforcement ──────────────────────────────────
      if (cfg?.require_follow_for_dm && !isEmojiOnlyReaction) {
        const eligibility = await checkFollowGateDmEligibility(workspaceId, connection.user_id);
        if (!eligibility.allowed) {
          const skipReason = eligibility.reason || 'Follow gate paused by automation policy/quota';
          await markJobSent(workspaceId, jobType, targetId);
          await flagDmForDeadLetter(workspaceId, params, skipReason);
          await supabaseAdmin
            .from('instagram_dm_logs')
            .update({
              auto_replied: false,
              delivery_status: 'needs_review',
              escalated: true,
              ai_reply: 'SKIP',
              reasoning: skipReason,
            })
            .eq('message_id', messageId);

          return NextResponse.json({ success: true, skipped: true, reason: skipReason }, { status: 200 });
        }

        const followGateResult = await automation.processDmFollowGate({
          dmEvent: dmEventObj,
          config: {
            enabled: cfg?.enabled ?? true,
            autoReplyPositive: cfg?.auto_reply_positive ?? true,
            autoReplyQuestions: cfg?.auto_reply_questions ?? true,
            autoReplyLinkRequests: cfg?.auto_reply_link_requests ?? true,
            autoReplyPurchaseIntent: cfg?.auto_reply_purchase_intent ?? true,
            flagNegative: cfg?.flag_negative ?? true,
            flagSpam: cfg?.flag_spam ?? true,
            dmAutoReplyEnabled: cfg?.dm_auto_reply_enabled ?? true,
            requireFollowForDm: true,
            followAskMessage: cfg?.follow_ask_message || undefined,
            followVerifiedMessage: cfg?.follow_verified_message || undefined,
            linkUrl: resolvedLinkUrl,
          },
          accessToken,
          igUserId: connection.platform_user_id,
          brandUsername: connection.username || 'creator',
          previousLogs: previousLogs || [],
        });

        if (followGateResult.handled) {
          if (!followGateResult.messageId) {
            throw new Error(`Meta API rejected Follow-Gate DM (${followGateResult.action}) or returned null`);
          }

          await markJobSent(workspaceId, jobType, targetId);
          const resolvedSenderUsername =
            dmEventObj.senderUsername || followGateResult.resolvedUsername || params.senderUsername;
          await supabaseAdmin
            .from('instagram_dm_logs')
            .update({
              ...(resolvedSenderUsername ? { sender_username: resolvedSenderUsername } : {}),
              classification: followGateResult.action === 'follow_confirmed' ? 'positive' : 'question',
              confidence: 1.0,
              auto_replied: true,
              delivery_status: 'sent',
              reply_sent_at: new Date().toISOString(),
              ai_reply: followGateResult.replyText,
              reasoning: `Follow gate ${followGateResult.action}: isFollowing=${followGateResult.isFollowing}`,
              follow_verified: followGateResult.isFollowing,
              follow_status: followGateResult.isFollowing ? 'following' : 'not_following',
            })
            .eq('message_id', messageId);

          await velocityThrottle.recordReply(`dm:${workspaceId}`);
          logger.info('QStash outbound worker: follow gate handled DM', {
            messageId,
            action: followGateResult.action,
            isFollowing: followGateResult.isFollowing,
          });
          return NextResponse.json({ success: true, followGateAction: followGateResult.action }, { status: 200 });
        }
      }

      if (cfg?.dm_auto_reply_enabled === false && !isStoryEmojiReaction) {
        const pausedReason = 'DM auto-reply disabled — queued for human review';
        await flagDmForDeadLetter(workspaceId, params, pausedReason);
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({
            auto_replied: false,
            delivery_status: 'needs_review',
            escalated: true,
            reasoning: pausedReason,
          })
          .eq('message_id', messageId);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'queued_for_human_review' }, { status: 200 });
      }

      // Enforce monthly human_ai_replies_per_month plan quota before DM AI calls (FAIL-CLOSED)
      const { checkHumanAiReplyQuota: checkDmAiQuota, releaseQuotaReservation: releaseDmQuota } = await import('@/lib/services/automation/aiQuotaGuard');
      const effectiveDmFollowReminder = await resolveEffectiveFollowReminder(cfg, workspaceId);
      const normalizedDmCfg = normalizeMetaAutomationConfig(cfg, 'instagram', {
        responseLanguage: cfg?.response_language || 'auto',
        responseStyle: cfg?.response_style || 'natural_code_mixed',
        writingScript: cfg?.writing_script || 'match_customer',
        jitterMinSeconds: 2,
        jitterMaxSeconds: 4,
        followReminderEnabled: effectiveDmFollowReminder.enabled,
        followReminderMessage: effectiveDmFollowReminder.message || undefined,
      });

      const dmRes = await runUnifiedMetaDmPipeline({
        platform: 'instagram',
        workspaceId,
        connectionId: connection.id,
        platformAccountId: connection.platform_user_id,
        brandUsername: connection.username,
        brandDisplayName: connection.username ? `@${connection.username}` : 'our product',
        userId: connection.user_id,
        accessToken,
        automation,
        config: normalizedDmCfg,
        dm: {
          messageId,
          senderId,
          senderName: params.senderUsername,
          text: effectiveDmText,
          timestamp: dmEventObj.timestamp,
        },
        conversationHistory,
        priorTurnCount,
        alreadyEscalated,
        contactStatus,
        checkLeadCapture: false,
        checkContactPause: false, // Already checked above before velocity deferral
        enableCampaignMatch: false,
        acquireAiQuota: async () => {
          let dmPlanCtx: Awaited<ReturnType<typeof getPlanContext>> | null = null;
          try {
            dmPlanCtx = await getPlanContext(connection.user_id || '', workspaceId);
          } catch (err) {
            logger.warn('Failed to load DM plan context — failing closed', {
              workspaceId,
              messageId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          return checkDmAiQuota(
            workspaceId,
            dmPlanCtx?.limits?.human_ai_replies_per_month,
            supabaseAdmin,
            { reserve: true }
          );
        },
        releaseAiQuota: (key) => releaseDmQuota(key),
        transport: {
          sendDirectMessage: async (text) => {
            const sendRes = await automation.sendPrivateMessage(
              accessToken,
              connection.platform_user_id,
              senderId,
              text
            );
            return { ok: Boolean(sendRes), messageId: sendRes?.messageId || null };
          },
        },
      });

      if (dmRes.outcome === 'stopped_by_signal') {
        if (dmRes.escalate) {
          await flagDmForDeadLetter(workspaceId, params, dmRes.explanation || 'Escalated by AI stop gate');
        }
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({
            auto_replied: false,
            delivery_status: dmRes.escalate ? 'needs_review' : 'sent',
            escalated: dmRes.escalate,
            ai_reply: 'SKIP',
            reasoning: dmRes.explanation || 'Stopped by conversation stop gate',
          })
          .eq('message_id', messageId);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, stopped: true, reason: dmRes.reason }, { status: 200 });
      }

      if (dmRes.outcome === 'quota_exceeded') {
        const dmQuotaReason = dmRes.quota.reason || 'Monthly Human AI reply quota reached — preserved for human review.';
        logger.warn(dmQuotaReason, { workspaceId, messageId, used: dmRes.quota.used, limit: dmRes.quota.limit });
        await flagDmForDeadLetter(workspaceId, params, dmQuotaReason);
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({
            auto_replied: false,
            delivery_status: 'needs_review',
            escalated: true,
            reasoning: dmQuotaReason,
          })
          .eq('message_id', messageId);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json(
          { error: dmQuotaReason, code: dmRes.quota.unavailable ? 'QUOTA_UNAVAILABLE' : 'PLAN_LIMIT_EXCEEDED' },
          { status: 200 }
        );
      }

      if (dmRes.outcome === 'skipped_by_policy') {
        const classified = dmRes.classified;
        logger.info('AI classified DM as not needing auto-reply', {
          messageId,
          classification: classified.classification,
          alreadyEscalated,
        });
        if (classified.shouldEscalate) {
          let resolvedEscalationUsername = params.senderUsername || '';
          if (!resolvedEscalationUsername && typeof automation.fetchMessagingUserProfile === 'function') {
            const prof = await automation.fetchMessagingUserProfile(accessToken, senderId).catch(() => null);
            if (prof?.username) {
              resolvedEscalationUsername = prof.username;
            }
          }
          await flagDmForDeadLetter(
            workspaceId,
            resolvedEscalationUsername ? { ...params, senderUsername: resolvedEscalationUsername } : params,
            classified.reasoning,
            classified.suggestedReply,
            classified.classification,
            classified.leadScore
          );
          if (resolvedEscalationUsername && !params.senderUsername) {
            await supabaseAdmin
              .from('instagram_dm_logs')
              .update({ sender_username: resolvedEscalationUsername })
              .eq('message_id', messageId);
          }
        }
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({
            classification: classified.classification,
            confidence: classified.confidence,
            auto_replied: dmRes.handoffSent,
            delivery_status: classified.shouldEscalate ? 'needs_review' : 'sent',
            escalated: classified.shouldEscalate,
            ai_reply: dmRes.handoffSent ? dmRes.handoffText : classified.suggestedReply || '',
            reasoning: classified.reasoning,
            ...(dmRes.handoffSent ? { reply_sent_at: new Date().toISOString() } : {}),
          })
          .eq('message_id', messageId);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json(
          { success: true, action: dmRes.handoffSent ? 'escalated_with_handoff' : 'skipped_by_policy' },
          { status: 200 }
        );
      }

      if (dmRes.outcome === 'send_failed') {
        throw new Error('Meta API rejected DM send or returned null');
      }

      if (dmRes.outcome === 'replied') {
        if (dmRes.classified.shouldEscalate) {
          await flagDmForDeadLetter(
            workspaceId,
            params,
            dmRes.classified.reasoning,
            dmRes.finalReply,
            dmRes.classified.classification,
            dmRes.classified.leadScore
          );
        }
        await markJobSent(workspaceId, jobType, targetId);
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({
            classification: dmRes.classified.classification,
            confidence: dmRes.classified.confidence,
            auto_replied: true,
            escalated: dmRes.classified.shouldEscalate,
            delivery_status: 'sent',
            reply_sent_at: new Date().toISOString(),
            ai_reply: dmRes.finalReply,
            reasoning: dmRes.classified.reasoning,
          })
          .eq('message_id', messageId);
        logger.info('QStash outbound worker: DM confirmed sent', { messageId, sentMsgId: dmRes.messageId });
        return NextResponse.json({ success: true, messageId: dmRes.messageId }, { status: 200 });
      }

      await markJobSent(workspaceId, jobType, targetId);
      return NextResponse.json({ success: true, action: dmRes.outcome }, { status: 200 });
    }

    return NextResponse.json({ error: `Unknown jobType: ${jobType}` }, { status: 400 });
  } catch (sendError) {
    const err = sendError instanceof Error ? sendError : new Error(String(sendError));
    logger.error('QStash outbound worker send failure', {
      jobType,
      targetId,
      retry: currentRetry,
      error: err.message,
    });

    void reportOperationalErrorToAdminAudit({
      provider: 'instagram',
      platform: 'instagram',
      service: `ig_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: err,
    });

    // Check if error is permanent or retries exhausted
    const isPermanent = isPermanentMetaError(err.message);
    if (isPermanent || currentRetry >= maxRetries) {
      const errorMsg = `Outbound dispatch failed permanently (${err.message}) after ${currentRetry} attempts`;
      await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
      if (jobType === 'comment_reply') {
        await flagCommentForDeadLetter(workspaceId, params, errorMsg);
      } else {
        await flagDmForDeadLetter(workspaceId, params, errorMsg);
      }
      // Return 200 to QStash so it stops retrying dead-lettered job
      return NextResponse.json({ success: false, deadLetter: true, error: errorMsg }, { status: 200 });
    }

    // Retryable failure — return 500 so QStash retries with exponential backoff
    await supabaseAdmin
      .from('instagram_outbound_jobs')
      .update({
        status: 'queued',
        last_error: err.message,
        updated_at: new Date().toISOString(),
      })
      .eq('workspace_id', workspaceId)
      .eq('job_type', jobType)
      .eq('target_id', targetId);

    return NextResponse.json({ error: err.message, retryable: true }, { status: 500 });
  }
}

function isPermanentMetaError(msg: string): boolean {
  return classifyMetaError(msg).permanent;
}

async function markJobSent(workspaceId: string, jobType: string, targetId: string) {
  await supabaseAdmin
    .from('instagram_outbound_jobs')
    .update({
      status: 'sent',
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', workspaceId)
    .eq('job_type', jobType)
    .eq('target_id', targetId);
}

async function persistCommentLog(input: {
  workspaceId: string;
  commentId: string;
  mediaId?: string;
  commentText?: string;
  commenterUsername?: string;
  fields: Record<string, unknown>;
}) {
  const { workspaceId, commentId, mediaId, commentText, commenterUsername, fields } = input;
  const { data: updatedRows, error: updateErr } = await supabaseAdmin
    .from('instagram_comment_logs')
    .update(fields)
    .eq('comment_id', commentId)
    .select('id');

  if (!updateErr && Array.isArray(updatedRows) && updatedRows.length > 0) {
    return;
  }

  if (updateErr) {
    logger.warn('Failed to update instagram_comment_logs — falling back to upsert', {
      commentId,
      error: updateErr.message,
    });
  }

  const { error: upsertErr } = await supabaseAdmin
    .from('instagram_comment_logs')
    .upsert(
      {
        workspace_id: workspaceId,
        comment_id: commentId,
        media_id: mediaId || '',
        comment_text: commentText || '',
        commenter_username: commenterUsername || 'instagram_user',
        ...fields,
      },
      { onConflict: 'comment_id', ignoreDuplicates: false }
    );

  if (upsertErr) {
    logger.error('Failed to persist instagram_comment_logs in outbound worker', {
      commentId,
      workspaceId,
      error: upsertErr.message,
    });
  }
}

async function markDeadLetter(
  workspaceId: string,
  jobType: string,
  targetId: string,
  lastError: string,
  params: InstagramOutboundJobParams
) {
  await supabaseAdmin
    .from('instagram_outbound_jobs')
    .update({
      status: 'needs_review',
      last_error: lastError,
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', workspaceId)
    .eq('job_type', jobType)
    .eq('target_id', targetId);

  // Update underlying logs table to needs_review/failed (insert if missing)
  if (jobType === 'comment_reply') {
    await persistCommentLog({
      workspaceId,
      commentId: targetId,
      mediaId: params.mediaId,
      commentText: params.commentText,
      commenterUsername: params.commenterUsername,
      fields: {
        classification: 'question',
        confidence: 0,
        suggested_reply: '',
        auto_replied: false,
        delivery_status: 'needs_review',
        flagged_for_review: true,
        last_error: lastError,
        reasoning: sanitizeTriageRationale(lastError, {
          channel: 'comment',
          classification: 'question',
        }),
      },
    });
  } else {
    await supabaseAdmin
      .from('instagram_dm_logs')
      .update({
        delivery_status: 'needs_review',
        escalated: true,
        last_error: lastError,
      })
      .eq('message_id', targetId);
  }
}

async function flagCommentForDeadLetter(
  workspaceId: string,
  params: InstagramOutboundJobParams,
  reasoning: string,
  suggestedReply?: string,
  classification?: string,
  leadScore?: number
) {
  if (!params.commentId) return;
  try {
    const resolvedClassification = classification || 'question';
    const resolvedLeadScore = leadScore ?? 1;
    const priority =
      leadScore !== undefined
        ? (leadScore >= 2 || resolvedClassification === 'negative' || resolvedClassification === 'harmful'
          ? 'high'
          : 'normal')
        : 'high';
    await supabaseAdmin.from('instagram_flagged_comments').upsert({
      workspace_id: workspaceId,
      comment_id: params.commentId,
      media_id: params.mediaId || '',
      comment_text: params.commentText || '',
      commenter_username: params.commenterUsername || '',
      classification: resolvedClassification,
      suggested_reply: suggestedReply || '',
      reasoning: sanitizeTriageRationale(reasoning, {
        channel: 'comment',
        classification: resolvedClassification,
      }),
      status: 'pending',
      priority,
      lead_score: resolvedLeadScore,
    }, { onConflict: 'comment_id', ignoreDuplicates: false });
  } catch (err) {
    logger.warn('Failed to insert dead-letter comment into flagged_comments', { error: err });
  }
}

async function flagDmForDeadLetter(
  workspaceId: string,
  params: InstagramOutboundJobParams,
  reasoning: string,
  suggestedReply?: string,
  classification?: string,
  leadScore?: number
) {
  if (!params.messageId || !params.senderId) return;
  try {
    await supabaseAdmin.from('instagram_flagged_dms').upsert({
      workspace_id: workspaceId,
      message_id: params.messageId,
      sender_id: params.senderId,
      sender_username: params.senderUsername || '',
      message_text: params.dmText || '',
      classification: classification || 'question',
      ai_suggested_reply: suggestedReply && suggestedReply !== 'SKIP' ? suggestedReply : null,
      lead_score: leadScore ?? 1,
      reasoning: sanitizeTriageRationale(reasoning, {
        channel: 'dm',
        classification: classification || 'question',
      }),
      status: 'pending',
    }, { onConflict: 'workspace_id,message_id', ignoreDuplicates: false });
  } catch (err) {
    logger.warn('Failed to insert dead-letter DM into flagged_dms', { error: err });
  }
}
