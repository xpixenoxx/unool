import { NextRequest, NextResponse } from 'next/server';
import { Receiver } from '@upstash/qstash';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';
import { classifyMetaError } from '@/lib/services/automation/metaErrors';
import { ContentHumanizer } from '@/lib/ai/engines/ContentHumanizer';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { velocityThrottle } from '@/lib/services/automation/velocity';
import { lexicalEntropyGuard } from '@/lib/services/automation/lexical';
import {
  buildPostResourceDmMessage,
  hasCommenterReceivedPostResourceDm,
  resolveCreatorDeliveryLink,
  resolvePostAttachedResource,
  resolveWorkspaceSubdomainUrl,
} from '@/lib/services/automation/linkResolver';
import { preparePostResourceDmDelivery } from '@/lib/services/automation/postResourceFunnel';
import { trackPromotionalCommentEvent } from '@/lib/services/automation/promotionalLinkEngine';
import { queueService, type InstagramOutboundJobParams } from '@/lib/services/QueueService';
import { getPlanContext } from '@/lib/entitlements';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import {
  formatFollowGatePublicAsk,
  ensureFollowerLinkPublicReply,
  resolveCommenterFollowStatus,
  checkFollowGateDmEligibility,
} from '@/lib/services/automation/followGatePolicy';
import { drainDmBurstBufferIfLatest } from '@/lib/services/automation/dmDebouncer';
import { loadAdaptiveAiContext, recordAiReplyFeedback } from '@/lib/services/automation/voiceContextLoader';
import { detectConversationStopSignal } from '@/lib/services/automation/aiReplyQuality';
import { loadCommentThreadContext } from '@/lib/services/automation/commentIntentEngine';
import {
  getPostAutomationContext,
  listWorkspacePostContexts,
} from '@/lib/services/automation/postContextService';
import {
  classifyStoryEmojiReaction,
  processStoryReplyInbound,
} from '@/lib/stories/storyEngagement';
import {
  upsertWorkspaceContact,
  getContactAutomationStatus,
} from '@/lib/services/automation/leadCapture';
import { computeContactIntentScore } from '@/lib/services/automation/intentScore';
import { dispatchWorkspaceWebhooks } from '@/lib/services/automation/leadSync';

export const maxDuration = 60;
const DM_LOG_WINDOW_MS = 48 * 60 * 60 * 1000;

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

      // Optional Post-Specific Context lookup (used as primary source of truth when provided)
      const postCtxResult = await getPostAutomationContext({ workspaceId, mediaId });
      const optionalPostContext = postCtxResult.ok ? postCtxResult.postContext : undefined;

      // Resolve STRICTLY post-attached resource URL (never fall back to global link_url or unrelated pages)
      const [activeLinkUrl, attachedResource, promotionalSubdomainUrl] = await Promise.all([
        resolveCreatorDeliveryLink(workspaceId, {
          configuredLinkUrl: cfg?.link_url,
          brandUsername: connection.username,
          mediaId,
          strictPostAttached: true,
        }),
        typeof resolvePostAttachedResource === 'function'
          ? resolvePostAttachedResource(workspaceId, {
              brandUsername: connection.username,
              mediaId,
              userId: connection.user_id,
            }).catch(() => null)
          : Promise.resolve(null),
        resolveWorkspaceSubdomainUrl(workspaceId, {
          ownerUserId: connection.user_id,
        }),
      ]);

      // Thread-continuity dedup: do not re-send the same post resource if already DM'd to this commenter on this post
      const alreadySentResourceDm = activeLinkUrl
        ? typeof hasCommenterReceivedPostResourceDm === 'function'
          ? await hasCommenterReceivedPostResourceDm({
              workspaceId,
              platform: 'instagram',
              mediaId,
              commenterId,
              commenterUsername,
            })
          : false
        : false;
      const deliverablePostLinkUrl = activeLinkUrl && !alreadySentResourceDm ? activeLinkUrl : undefined;

      // Optional Adaptive Creator Voice & Brand Materials Context
      let adaptiveCommentCtx: { combinedPromptBlock: string; allowedFactsText: string } | null = null;
      if (cfg?.adaptive_voice_enabled) {
        adaptiveCommentCtx = await loadAdaptiveAiContext(workspaceId, 'comment');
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

      // Acquire fail-closed human_ai_replies_per_month reservation AFTER enabled/velocity checks
      // so skipped/deferred jobs never leak an in-isolate quota slot.
      const commentAiQuota = await checkHumanAiReplyQuota(
        workspaceId,
        commentPlanCtx.limits?.human_ai_replies_per_month,
        supabaseAdmin,
        { reserve: true }
      );
      if (!commentAiQuota.allowed) {
        const quotaMsg = commentAiQuota.reason || 'Monthly Human AI reply quota reached — preserved for human review.';
        logger.warn(quotaMsg, { workspaceId, commentId, used: commentAiQuota.used, limit: commentAiQuota.limit });
        await markDeadLetter(workspaceId, jobType, targetId, quotaMsg, params);
        return NextResponse.json({ error: quotaMsg, code: commentAiQuota.unavailable ? 'QUOTA_UNAVAILABLE' : 'PLAN_LIMIT_EXCEEDED' }, { status: 200 });
      }
      const commentQuotaReservation = commentAiQuota.reservationKey;

      // Generate AI response with thread-scoped anti-duplication & prior thread context
      let recentReplies: string[] = [];
      let classified;
      try {
        const [loadedRecentReplies, threadContext] = await Promise.all([
          lexicalEntropyGuard.getRecentReplies(workspaceId, 15, mediaId),
          loadCommentThreadContext(workspaceId, mediaId, commenterUsername),
        ]);
        recentReplies = loadedRecentReplies;
        classified = await automation.classifyAndGenerateReply(
          {
            commentId,
            mediaId: mediaId || '',
            text: commentText,
            username: commenterUsername || '',
            timestamp: new Date().toISOString(),
          },
          postCaption,
          {
            enabled: cfg?.enabled ?? true,
            autoReplyPositive: cfg?.auto_reply_positive ?? true,
            autoReplyQuestions: cfg?.auto_reply_questions ?? true,
            autoReplyLinkRequests: cfg?.auto_reply_link_requests ?? true,
            autoReplyPurchaseIntent: cfg?.auto_reply_purchase_intent ?? true,
            linkUrl: deliverablePostLinkUrl,
            promotionalSubdomainUrl: deliverablePostLinkUrl ? promotionalSubdomainUrl || null : null,
            brandName: connection.username || null,
            customInstructions: cfg?.custom_instructions || undefined,
            brandPersona: cfg?.brand_persona || undefined,
            dmTemplate: cfg?.dm_template || undefined,
            dmKnowledgeBase: cfg?.dm_knowledge_base || undefined,
            flagNegative: cfg?.flag_negative ?? true,
            flagSpam: cfg?.flag_spam ?? true,
            maxRepliesPerHour: cfg?.max_replies_per_hour ?? 30,
            jitterMinSeconds: cfg?.jitter_min_seconds ?? 25,
            jitterMaxSeconds: cfg?.jitter_max_seconds ?? 120,
            threadChainingEnabled: cfg?.thread_chaining_enabled ?? true,
            requireFollowForDm: cfg?.require_follow_for_dm ?? false,
            aiConfidenceThreshold: cfg?.ai_confidence_threshold ?? 0,
            adaptiveVoiceEnabled: cfg?.adaptive_voice_enabled ?? false,
            autoStopOnLowQuality: cfg?.auto_stop_on_low_quality ?? true,
            responseLanguage: cfg?.response_language || 'auto',
            responseStyle: cfg?.response_style || 'natural_code_mixed',
            writingScript: cfg?.writing_script || 'match_customer',
            creatorVoiceContext: adaptiveCommentCtx?.combinedPromptBlock || undefined,
            allowedFactsText: adaptiveCommentCtx?.allowedFactsText || undefined,
            postContext: optionalPostContext,
            requirePostContext: false,
          },
          recentReplies,
          ...(threadContext.length > 0 ? [threadContext] : [])
        );
      } finally {
        releaseCommentQuota(commentQuotaReservation);
      }

      trackPromotionalCommentEvent({
        event: 'comment_promotional_classified',
        workspaceId,
        platform: 'instagram',
        mediaId,
        commentId,
        promotionalLink: classified.promotionalLink,
      });

      if (classified.stoppedByQualityGate) {
        void recordAiReplyFeedback({
          workspaceId,
          channel: 'comment',
          inboundText: commentText,
          aiDraft: classified.suggestedReply,
          action: 'quality_stopped',
          qualityScore: classified.qualityScore ?? null,
          stopReason: classified.stopReason || 'Quality gate stopped weak reply',
        });
      }

      if (!classified.shouldAutoReply || !classified.suggestedReply || classified.suggestedReply === 'SKIP') {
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
        // Quarantine spam comments via Graph API when flagSpam is ON and workspace has auto-hide enabled/entitled
        if (
          classified.classification === 'spam' &&
          cfg?.flag_spam !== false &&
          (cfg?.auto_hide_spam === true || canAutoHideSpamOnPlan) &&
          commentId &&
          !commentId.startsWith('test_')
        ) {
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

      // Humanize & Anti-duplication check
      let finalReply = classified.suggestedReply;
      try {
        const humanized = ContentHumanizer.humanize(finalReply, 'instagram');
        finalReply = humanized.humanized || finalReply;
      } catch {
        // use raw
      }

      // B-05: Sanitize AI output before posting to Meta
      finalReply = ContentGuard.sanitizeOutput(finalReply);

      const isExplicitLinkRequest =
        classified.classification === 'link_request' || Boolean(classified.shouldSendDM);
      const shouldSendPostResourceDm = Boolean(
        deliverablePostLinkUrl &&
          classified.shouldAutoReply &&
          classified.classification !== 'spam' &&
          classified.classification !== 'negative' &&
          classified.classification !== 'harmful'
      );

      const isFactualAnswer =
        classified.classification === 'question' ||
        classified.classification === 'purchase_intent' ||
        Boolean(classified.promotionalLink?.shared);
      const allowedSharedFactsText = [
        optionalPostContext,
        cfg?.dm_knowledge_base,
        adaptiveCommentCtx?.allowedFactsText,
      ]
        .filter(Boolean)
        .join('\n');

      if (
        !(shouldSendPostResourceDm && isExplicitLinkRequest) &&
        lexicalEntropyGuard.isTooSimilar(finalReply, recentReplies, {
          allowedSharedFactsText,
          isFactualAnswer,
        })
      ) {
        const errorMsg = 'Generated reply too similar to recent replies — flagged for review';
        await flagCommentForDeadLetter(workspaceId, params, errorMsg, finalReply);
        await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
        return NextResponse.json({ success: true, flagged: true }, { status: 200 });
      }

      // Check follower status BEFORE replying to a comment when a post resource will be DM'd
      const brandHandle = connection.username ? `@${connection.username}` : 'our profile';
      const requireFollowForPost = Boolean(
        cfg?.require_follow_for_dm || attachedResource?.funnel?.require_follow
      );
      let willPostFollowGate = false;
      if (shouldSendPostResourceDm && requireFollowForPost) {
        const followCheck = await resolveCommenterFollowStatus({
          workspaceId,
          accessToken,
          commenterId,
          commenterUsername,
          automation,
        });
        willPostFollowGate = !followCheck.isFollower;
      }

      const publicReplyToPost = willPostFollowGate
        ? formatFollowGatePublicAsk(cfg?.follow_ask_message, brandHandle)
        : shouldSendPostResourceDm && isExplicitLinkRequest
          ? ensureFollowerLinkPublicReply(finalReply, recentReplies, commentText)
          : finalReply;

      // Post exactly ONE public reply (either "Follow @author & DM link" OR "Check your DM" OR unique interactive reply)
      const replyResult = await automation.postPublicReply(
        accessToken,
        mediaId || '',
        commentId,
        publicReplyToPost,
        commenterUsername
      );

      if (!replyResult) {
        throw new Error('Meta API rejected comment reply or returned null');
      }

      // CONFIRMED SUCCESS: Update all tables
      await markJobSent(workspaceId, jobType, targetId);

      let didSendDm = false;
      let sentDmText = '';
      if (shouldSendPostResourceDm && deliverablePostLinkUrl && !willPostFollowGate) {
        try {
          let dmTextToSend: string;
          const resourceForFunnel = attachedResource || { url: deliverablePostLinkUrl, funnel: null };
          if (
            (resourceForFunnel.funnel?.capture_email || resourceForFunnel.funnel?.capture_phone) &&
            typeof preparePostResourceDmDelivery === 'function'
          ) {
            const prepared = await preparePostResourceDmDelivery({
              workspaceId,
              platform: 'instagram',
              connectionId: connection.id,
              brandUsername: connection.username,
              mediaId,
              commentId,
              commenterId,
              commenterUsername,
              resource: resourceForFunnel,
              suggestedDM: classified.suggestedDM,
            });
            dmTextToSend = prepared.dmText;
          } else {
            dmTextToSend =
              typeof buildPostResourceDmMessage === 'function'
                ? buildPostResourceDmMessage({
                    url: deliverablePostLinkUrl,
                    commenterUsername,
                    suggestedDM: classified.suggestedDM,
                    seed: commentId,
                  })
                : classified.suggestedDM ||
                  `Hey ${commenterUsername ? `@${commenterUsername}` : 'there'}! Here's the link you asked for: ${deliverablePostLinkUrl}`;
          }
          const dmRes = await automation.sendDmForComment(
            accessToken,
            connection.platform_user_id,
            commentId,
            commenterId,
            dmTextToSend
          );
          if (dmRes) {
            didSendDm = true;
            sentDmText = dmTextToSend;
            logger.info('Comment-triggered private reply sent via outbound worker', { commentId, msgId: dmRes.messageId });
          }
        } catch (dmErr) {
          logger.warn('Failed to send comment-triggered private reply', { commentId, error: dmErr });
        }
      } else if (willPostFollowGate) {
        logger.info('QStash worker posted follow-gate public reply (DM slot preserved)', { commentId });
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
          auto_replied: true,
          delivery_status: 'sent',
          reply_sent_at: new Date().toISOString(),
          suggested_reply: publicReplyToPost,
          reasoning: classified.reasoning,
          lead_score: classified.leadScore ?? 0,
          thread_hook: classified.threadHook ?? null,
          dm_sent: didSendDm,
          dm_message: didSendDm ? sentDmText : null,
        },
      });

      await velocityThrottle.recordReply(workspaceId);
      lexicalEntropyGuard.recordReply(workspaceId, publicReplyToPost, mediaId);
      trackPromotionalCommentEvent({
        event: 'comment_promotional_reply_sent',
        workspaceId,
        platform: 'instagram',
        mediaId,
        commentId,
        promotionalLink: classified.promotionalLink,
      });

      // Populate Audience Vault CRM for regular QStash-replied comments (non-blocking)
      if (commenterId || commenterUsername) {
        const cmtIntent = computeContactIntentScore({
          leadScoreLegacy: classified.leadScore,
          classification: classified.classification,
          inboundText: commentText,
          totalComments: 1,
          lastInteractionAt: new Date().toISOString(),
        });
        void upsertWorkspaceContact({
          workspaceId,
          platform: 'instagram',
          platformUserId: commenterId || commenterUsername!,
          username: commenterUsername || null,
          incrementComments: true,
          intentScore: cmtIntent.score,
          vipFollowerThreshold: cfg?.vip_follower_threshold,
        });
      }

      logger.info('QStash outbound worker: comment reply confirmed sent', { commentId, replyId: replyResult?.replyId });
      return NextResponse.json({ success: true, replyId: replyResult?.replyId }, { status: 200 });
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
      // Processed BEFORE the 15-turn DM conversation limit, follow-gate, and generic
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

      // Multi-turn conversation history within a rolling 48-hour window (includes user messages and prior AI replies)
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
          if (isStoryLog) {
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

      // Count prior AI turns for ceiling check (prevents endless DM loops)
      const DM_TURN_LIMIT = 15;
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
          'Conversation turn limit reached (15 replies); escalated for human handling.',
          handoffSent ? handoffText : 'SKIP'
        );
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({
            delivery_status: 'needs_review',
            escalated: true,
            auto_replied: handoffSent,
            ai_reply: handoffSent ? handoffText : 'SKIP',
            reasoning: 'Conversation turn limit reached (15 replies); escalated for human handling.',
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

      // Intelligent Conversation Stopper (natural closing / human handoff / frustration)
      if (cfg?.auto_stop_on_low_quality ?? true) {
        const stopSig = detectConversationStopSignal(effectiveDmText, {
          channel: 'dm',
          priorAssistantTurns: priorTurnCount,
        });
        if (stopSig.shouldStop) {
          if (stopSig.escalate) {
            await flagDmForDeadLetter(workspaceId, params, stopSig.explanation || 'Escalated by AI stop gate');
          }
          await supabaseAdmin
            .from('instagram_dm_logs')
            .update({
              auto_replied: false,
              delivery_status: stopSig.escalate ? 'needs_review' : 'sent',
              escalated: stopSig.escalate,
              ai_reply: 'SKIP',
              reasoning: stopSig.explanation || 'Stopped by conversation stop gate',
            })
            .eq('message_id', messageId);
          await markJobSent(workspaceId, jobType, targetId);
          return NextResponse.json({ success: true, stopped: true, reason: stopSig.reason }, { status: 200 });
        }
      }

      let adaptiveDmCtx: { combinedPromptBlock: string; allowedFactsText: string } | null = null;
      if (cfg?.adaptive_voice_enabled) {
        adaptiveDmCtx = await loadAdaptiveAiContext(workspaceId, 'dm');
      }

      // Enforce monthly human_ai_replies_per_month plan quota before DM AI calls (FAIL-CLOSED)
      const { checkHumanAiReplyQuota: checkDmAiQuota, releaseQuotaReservation: releaseDmQuota } = await import('@/lib/services/automation/aiQuotaGuard');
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
      const dmAiQuota = await checkDmAiQuota(
        workspaceId,
        dmPlanCtx?.limits?.human_ai_replies_per_month,
        supabaseAdmin,
        { reserve: true }
      );
      if (!dmAiQuota.allowed) {
        const dmQuotaReason = dmAiQuota.reason || 'Monthly Human AI reply quota reached — preserved for human review.';
        logger.warn(dmQuotaReason, { workspaceId, messageId, used: dmAiQuota.used, limit: dmAiQuota.limit });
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
        return NextResponse.json({ error: dmQuotaReason, code: dmAiQuota.unavailable ? 'QUOTA_UNAVAILABLE' : 'PLAN_LIMIT_EXCEEDED' }, { status: 200 });
      }

      let combinedPostContext: string | undefined;
      let classified;
      try {
        try {
          const contexts = await listWorkspacePostContexts(workspaceId);
          if (Array.isArray(contexts)) {
            const enabledTexts = contexts
              .filter((c) => c?.automation_enabled === true && typeof c?.post_context === 'string' && c.post_context.trim().length > 0)
              .slice(0, 5)
              .map((c) => c.post_context.trim());
            if (enabledTexts.length > 0) {
              combinedPostContext = enabledTexts.join('\n---\n');
            }
          }
        } catch {
          // Non-fatal: continue without Post Context snippets
        }

        const recentDmReplies =
          typeof lexicalEntropyGuard?.getRecentReplies === 'function'
            ? await lexicalEntropyGuard.getRecentReplies(`ig-dm:${workspaceId}`, 15)
            : [];

        classified = await automation.classifyAndReplyDM(
          dmEventObj,
          {
            platform: 'instagram',
            enabled: cfg?.enabled ?? true,
            autoReplyPositive: cfg?.auto_reply_positive ?? true,
            autoReplyQuestions: cfg?.auto_reply_questions ?? true,
            autoReplyLinkRequests: cfg?.auto_reply_link_requests ?? true,
            autoReplyPurchaseIntent: cfg?.auto_reply_purchase_intent ?? true,
            linkUrl: resolvedLinkUrl,
            brandPersona: cfg?.brand_persona || undefined,
            customInstructions: cfg?.custom_instructions || undefined,
            flagNegative: cfg?.flag_negative ?? true,
            flagSpam: cfg?.flag_spam ?? true,
            maxRepliesPerHour: cfg?.max_replies_per_hour ?? 30,
            jitterMinSeconds: 2,
            jitterMaxSeconds: 4,
            threadChainingEnabled: true,
            dmAutoReplyEnabled: cfg?.dm_auto_reply_enabled ?? true,
            dmTemplate: cfg?.dm_template || undefined,
            dmWelcomeMessage: cfg?.dm_welcome_message || undefined,
            dmKnowledgeBase: cfg?.dm_knowledge_base || undefined,
            dmEscalationEnabled: cfg?.dm_escalation_enabled ?? true,
            dmMaxRepliesPerHour: cfg?.dm_max_replies_per_hour ?? 20,
            requireFollowForDm: cfg?.require_follow_for_dm ?? false,
            followAskMessage: cfg?.follow_ask_message || undefined,
            followVerifiedMessage: cfg?.follow_verified_message || undefined,
            aiConfidenceThreshold: cfg?.ai_confidence_threshold ?? 0,
            adaptiveVoiceEnabled: cfg?.adaptive_voice_enabled ?? false,
            autoStopOnLowQuality: cfg?.auto_stop_on_low_quality ?? true,
            responseLanguage: cfg?.response_language || 'auto',
            responseStyle: cfg?.response_style || 'natural_code_mixed',
            writingScript: cfg?.writing_script || 'match_customer',
            creatorVoiceContext: adaptiveDmCtx?.combinedPromptBlock || undefined,
            allowedFactsText: adaptiveDmCtx?.allowedFactsText || undefined,
            postContext: combinedPostContext,
            recentReplies: recentDmReplies,
          },
          conversationHistory,
          priorTurnCount + 1,
          connection.username ? `@${connection.username}` : 'our product',
          true
        );
      } finally {
        releaseDmQuota(dmAiQuota.reservationKey);
      }

      if (classified.stoppedByQualityGate) {
        void recordAiReplyFeedback({
          workspaceId,
          channel: 'dm',
          inboundText: effectiveDmText,
          aiDraft: classified.suggestedReply,
          action: 'quality_stopped',
          qualityScore: classified.qualityScore ?? null,
          stopReason: classified.stopReason || 'Quality gate stopped weak DM reply',
        });
      }

      if (!classified.shouldAutoReply || !classified.suggestedReply || classified.suggestedReply === 'SKIP') {
        logger.info('AI classified DM as not needing auto-reply', { messageId, classification: classified.classification, alreadyEscalated });

        let handoffSent = false;
        let handoffReply = classified.suggestedReply || '';
        if (
          classified.shouldEscalate &&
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
            const humanized = ContentHumanizer.humanize(handoffReply, 'instagram');
            handoffReply = humanized.humanized || handoffReply;
          } catch {
            // use raw
          }
          const handoffRes = await automation.sendPrivateMessage(
            accessToken,
            connection.platform_user_id,
            senderId,
            handoffReply
          );
          handoffSent = !!handoffRes;
          if (handoffSent) {
            await velocityThrottle.recordReply(`dm:${workspaceId}`);
          }
        }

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
            resolvedEscalationUsername
              ? { ...params, senderUsername: resolvedEscalationUsername }
              : params,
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
            auto_replied: handoffSent,
            delivery_status: classified.shouldEscalate ? 'needs_review' : 'sent',
            escalated: classified.shouldEscalate,
            ai_reply: handoffSent ? handoffReply : (classified.suggestedReply || ''),
            reasoning: classified.reasoning,
            ...(handoffSent ? { reply_sent_at: new Date().toISOString() } : {}),
          })
          .eq('message_id', messageId);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: handoffSent ? 'escalated_with_handoff' : 'skipped_by_policy' }, { status: 200 });
      }

      let finalReply = classified.suggestedReply;
      try {
        const humanized = ContentHumanizer.humanize(finalReply, 'instagram');
        finalReply = humanized.humanized || finalReply;
      } catch {
        // use raw
      }

      // B-05: Sanitize AI output before sending to Meta DM
      finalReply = ContentGuard.sanitizeOutput(finalReply);

      // Send private message via Graph API
      const sendRes = await automation.sendPrivateMessage(
        accessToken,
        connection.platform_user_id,
        senderId,
        finalReply
      );

      if (!sendRes) {
        throw new Error('Meta API rejected DM send or returned null');
      }

      // CONFIRMED SUCCESS: Update all tables
      if (classified.shouldEscalate) {
        await flagDmForDeadLetter(
          workspaceId,
          params,
          classified.reasoning,
          finalReply,
          classified.classification,
          classified.leadScore
        );
      }
      await markJobSent(workspaceId, jobType, targetId);
      if (typeof lexicalEntropyGuard?.recordReply === 'function') {
        lexicalEntropyGuard.recordReply(`ig-dm:${workspaceId}`, finalReply);
      }
      await supabaseAdmin
        .from('instagram_dm_logs')
        .update({
          classification: classified.classification,
          confidence: classified.confidence,
          auto_replied: true,
          escalated: classified.shouldEscalate,
          delivery_status: 'sent',
          reply_sent_at: new Date().toISOString(),
          ai_reply: finalReply,
          reasoning: classified.reasoning,
        })
        .eq('message_id', messageId);

      await velocityThrottle.recordReply(`dm:${workspaceId}`);

      // Best-effort resolve real @username + populate Audience Vault CRM + fire dm.replied webhook
      const resolvedProfile =
        !params.senderUsername && typeof automation.fetchMessagingUserProfile === 'function'
          ? await automation.fetchMessagingUserProfile(accessToken, senderId).catch(() => null)
          : null;
      const resolvedUsername = resolvedProfile?.username || params.senderUsername || null;
      const dmIntent = computeContactIntentScore({
        leadScoreLegacy: classified.leadScore,
        classification: classified.classification,
        inboundText: effectiveDmText,
        isFollowing: resolvedProfile?.isUserFollowBusiness ?? contactStatus.contact?.is_following_business,
        hasEmail: Boolean(contactStatus.contact?.email),
        hasPhone: Boolean(contactStatus.contact?.phone),
        totalClicks: contactStatus.contact?.total_clicks || 0,
        totalComments: contactStatus.contact?.total_comments || 0,
        totalDms: (contactStatus.contact?.total_dms || 0) + 1,
        lastInteractionAt: new Date().toISOString(),
      });
      void upsertWorkspaceContact({
        workspaceId,
        platform: 'instagram',
        platformUserId: senderId,
        username: resolvedUsername,
        profile: resolvedProfile,
        incrementDms: true,
        intentScore: dmIntent.score,
        vipFollowerThreshold: cfg?.vip_follower_threshold,
      });
      void dispatchWorkspaceWebhooks(workspaceId, 'dm.replied', {
        messageId,
        senderId,
        username: resolvedUsername,
        inboundText: effectiveDmText,
        replyText: finalReply,
        classification: classified.classification,
        intentScore: dmIntent.score,
      });

      logger.info('QStash outbound worker: DM confirmed sent', { messageId, sentMsgId: sendRes.messageId });
      return NextResponse.json({ success: true, messageId: sendRes.messageId }, { status: 200 });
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
        reasoning: lastError,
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
      reasoning,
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
      reasoning,
      status: 'pending',
    }, { onConflict: 'workspace_id,message_id', ignoreDuplicates: false });
  } catch (err) {
    logger.warn('Failed to insert dead-letter DM into flagged_dms', { error: err });
  }
}
