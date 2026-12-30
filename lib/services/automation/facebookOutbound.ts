import { NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { InstagramCommentAutomation, type ConversationMessage } from '@/lib/services/InstagramCommentAutomation';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { velocityThrottle } from '@/lib/services/automation/velocity';
import { lexicalEntropyGuard } from '@/lib/services/automation/lexical';
import { resolveCommentReviewFlag } from '@/lib/services/automation/reviewPolicy';
import {
  buildPostResourceDmMessage,
  hasCommenterReceivedPostResourceDm,
  resolveCreatorDeliveryLink,
  resolvePostAttachedResource,
  resolveWorkspaceSubdomainUrl,
} from '@/lib/services/automation/linkResolver';
import { preparePostResourceDmDelivery } from '@/lib/services/automation/postResourceFunnel';
import { trackPromotionalCommentEvent } from '@/lib/services/automation/promotionalLinkEngine';
import { queueService, type FacebookOutboundJobParams } from '@/lib/services/QueueService';
import { facebookAdapter } from '@/lib/platforms/FacebookAdapter';
import { isAutomationEnabledServer } from '@/lib/feature-flags-server';
import {
  evaluateLeadCaptureTurn,
  getContactAutomationStatus,
  sendLeadDeliveryEmail,
  upsertWorkspaceContact,
} from '@/lib/services/automation/leadCapture';
import { dispatchWorkspaceWebhooks } from '@/lib/services/automation/leadSync';
import { recordBudgetedNotification } from '@/lib/services/automation/notificationBudget';

const DM_LOG_WINDOW_MS = 48 * 60 * 60 * 1000;

async function loadFacebookConfig(workspaceId: string): Promise<Record<string, any> | null> {
  const { data: tableCfg, error: tableErr } = await supabaseAdmin
    .from('facebook_automation_config')
    .select('*')
    .eq('workspace_id', workspaceId)
    .limit(1)
    .maybeSingle();

  if (!tableErr && tableCfg) {
    return tableCfg;
  }

  try {
    const { data: ws } = await supabaseAdmin
      .from('workspaces')
      .select('settings')
      .eq('id', workspaceId)
      .maybeSingle();
    const wsSettings = (ws?.settings as Record<string, any>) || {};
    if (wsSettings.facebook_automation) {
      return wsSettings.facebook_automation as Record<string, any>;
    }
  } catch {
    // Non-fatal fallback lookup
  }

  return null;
}

export async function processFacebookOutboundJob(params: FacebookOutboundJobParams) {
  const { jobId, jobType, workspaceId, connectionId, pageId, commentId, messageId, commentText, dmText, senderId } = params;
  const targetId = commentId || messageId;

  if (!workspaceId || !jobType || !targetId || !pageId) {
    logger.error('Invalid Facebook outbound payload: missing required fields', { params });
    return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
  }

  const globalAutomationEnabled = await isAutomationEnabledServer();
  if (!globalAutomationEnabled) {
    logger.info('Facebook automation disabled globally by admin — skipping job', { workspaceId, pageId, targetId });
    await markJobSent(workspaceId, jobType, targetId);
    return NextResponse.json({ success: true, action: 'automation_disabled_by_admin' });
  }

  // ── Idempotency check ──
  const { data: existingJob } = await supabaseAdmin
    .from('facebook_outbound_jobs')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('job_type', jobType)
    .eq('target_id', targetId)
    .maybeSingle();

  if (existingJob?.status === 'sent') {
    logger.info('Facebook outbound: job already sent (idempotent skip)', { jobId, targetId });
    return NextResponse.json({ success: true, message: 'Already sent' });
  }

  if (existingJob?.status === 'processing' && existingJob.updated_at) {
    const processingAgeMs = Date.now() - Date.parse(existingJob.updated_at);
    if (Number.isFinite(processingAgeMs) && processingAgeMs >= 0 && processingAgeMs < 45_000) {
      logger.info('Facebook outbound: job already processing (in-flight dedup skip)', {
        jobId,
        targetId,
        processingAgeMs,
      });
      return NextResponse.json({ success: true, message: 'Already processing' });
    }
  }

  const currentRetry = (existingJob?.retry_count || 0) + 1;

  await supabaseAdmin.from('facebook_outbound_jobs').upsert({
    workspace_id: workspaceId,
    job_type: jobType,
    target_id: targetId,
    status: 'processing',
    retry_count: currentRetry,
    max_retries: existingJob?.max_retries || 3,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,job_type,target_id' });

  // ── Load automation config (fail closed if missing or disabled) ──
  const cfg = await loadFacebookConfig(workspaceId);

  if (!cfg || cfg.enabled === false) {
    logger.info('Facebook automation disabled — skipping job', { workspaceId, pageId });
    await markJobSent(workspaceId, jobType, targetId);
    return NextResponse.json({ success: true, action: 'automation_disabled' });
  }

  // ── Respect per-type toggle flags ──
  const autoReplyComments = cfg.auto_reply_comments ?? cfg.autoReplyComments ?? true;
  const autoReplyDm = cfg.auto_reply_dm ?? cfg.autoReplyDm ?? true;
  if (jobType === 'comment_reply' && autoReplyComments === false) {
    logger.info('Facebook auto_reply_comments disabled — skipping comment_reply job', { workspaceId, pageId });
    await markJobSent(workspaceId, jobType, targetId);
    return NextResponse.json({ success: true, action: 'auto_reply_comments_disabled' });
  }
  if (jobType === 'messenger_reply' && autoReplyDm === false) {
    logger.info('Facebook auto_reply_dm disabled — skipping messenger_reply job', { workspaceId, pageId });
    await markJobSent(workspaceId, jobType, targetId);
    return NextResponse.json({ success: true, action: 'auto_reply_dm_disabled' });
  }

  // ── Resolve platform connection & decrypt token ──
  let connQuery = supabaseAdmin
    .from('platform_connections')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('platform', 'facebook')
    .eq('status', 'connected');

  if (connectionId) connQuery = connQuery.eq('id', connectionId);

  const { data: connections } = await connQuery.limit(1);
  const connection = connections?.[0];

  if (!connection) {
    const errorMsg = 'No active Facebook connection found for workspace';
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  let userAccessToken: string;
  try {
    userAccessToken = await decryptToken(connection.access_token_encrypted);
  } catch (decErr) {
    const errorMsg = 'Failed to decrypt Facebook access token';
    logger.error(errorMsg, { connectionId: connection.id, error: decErr });
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  // ── Exchange user token → page token ──
  let pageAccessToken: string;
  try {
    pageAccessToken = await facebookAdapter.getPageAccessToken(userAccessToken, pageId);
  } catch (tokenErr) {
    const errorMsg = 'Failed to get Facebook page access token';
    logger.error(errorMsg, { pageId, error: tokenErr });
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  const groqApiKey =
    config.GROQ_API_KEY ||
    process.env.GROQ_API_KEY ||
    config.OPENAI_API_KEY ||
    process.env.OPENAI_API_KEY;
  if (!groqApiKey) {
    const errorMsg = 'GROQ_API_KEY not configured';
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  const automation = new InstagramCommentAutomation(groqApiKey, config.AI_GROQ_MODEL || 'openai/gpt-oss-120b');
  const configuredLink = cfg.link_url ?? cfg.linkUrl ?? undefined;
  const maxRepliesPerHour = cfg.max_replies_per_hour ?? cfg.maxRepliesPerHour ?? 20;
  const dmMaxRepliesPerHour = cfg.dm_max_replies_per_hour ?? cfg.dmMaxRepliesPerHour ?? 20;
  const jitterMinSeconds = cfg.jitter_min_seconds ?? cfg.jitterMinSeconds ?? 20;
  const jitterMaxSeconds = cfg.jitter_max_seconds ?? cfg.jitterMaxSeconds ?? 90;
  const autoHideSpam = cfg.auto_hide_spam ?? cfg.autoHideSpam ?? true;
  const flagNegative = cfg.flag_negative ?? cfg.flagNegative ?? true;
  const flagSpam = cfg.flag_spam ?? cfg.flagSpam ?? true;

  let pendingClassified: { classification?: string; confidence?: number; reasoning?: string; suggestedReply?: string; shouldFlagForReview?: boolean } | null = null;
  let pendingFinalReply: string | null = null;

  try {
    // ════════════════════════════════════════════════════════════
    // COMMENT_REPLY flow
    // ════════════════════════════════════════════════════════════
    if (jobType === 'comment_reply') {
      if (!commentId) {
        throw new Error('Missing commentId for comment_reply');
      }

      if (!commentText || !commentText.trim()) {
        logger.info('Facebook comment event has no text (sticker/GIF/photo attachment) — skipping reply', { commentId });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'empty_comment_text' });
      }

      // ContentGuard pre-filter for harmful incoming comments
      const guardResult = ContentGuard.validateComment(commentText);
      if (!guardResult.safe && guardResult.violation.level === 'blocked') {
        logger.info('ContentGuard blocked incoming Facebook comment', {
          code: guardResult.violation.code,
          commentId,
        });
        await upsertCommentLog(
          workspaceId,
          commentId,
          params,
          {
            classification: 'harmful',
            confidence: 1,
            suggestedReply: 'SKIP',
            reasoning: guardResult.violation.internal || guardResult.violation.message,
            shouldFlagForReview: true,
          },
          null,
          false
        );
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'blocked_by_guard' });
      }

      // Dedup against comment logs
      const { data: logRow } = await supabaseAdmin
        .from('facebook_comment_logs')
        .select('auto_replied')
        .eq('comment_id', commentId)
        .maybeSingle();

      if (logRow?.auto_replied === true) {
        logger.info('Facebook comment already replied (dedup skip)', { commentId });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, message: 'Already replied' });
      }

      // 7-day Meta window check
      const META_WINDOW_MS = (6 * 24 + 23) * 60 * 60 * 1000;
      const commentTimeIso = params.commentTimestamp || existingJob?.created_at;
      if (commentTimeIso) {
        const ageMs = Date.now() - new Date(commentTimeIso).getTime();
        if (Number.isFinite(ageMs) && ageMs > META_WINDOW_MS) {
          const expiredMsg = 'Meta 7-day comment reply window expired';
          logger.warn(expiredMsg, { workspaceId, commentId });
          await markDeadLetter(workspaceId, jobType, targetId, expiredMsg, params);
          return NextResponse.json({ error: expiredMsg, expired: true });
        }
      }

      // Velocity throttle
      const canReply = await velocityThrottle.canReply(`fb:${workspaceId}`, maxRepliesPerHour);
      if (!canReply) {
        const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
        logger.info('Facebook velocity limit reached — deferring', { workspaceId, commentId, delaySeconds });
        await supabaseAdmin.from('facebook_outbound_jobs')
          .update({ status: 'queued', last_error: `deferred +${delaySeconds}s`, updated_at: new Date().toISOString() })
          .eq('workspace_id', workspaceId).eq('job_type', jobType).eq('target_id', targetId);
        if (queueService.isAvailable()) {
          await queueService.enqueueFacebookOutboundTask({ ...params, delaySeconds });
        }
        return NextResponse.json({ success: true, deferred: true, delaySeconds });
      }

      // Resolve STRICTLY post-attached resource URL (never fall back to global link_url or unrelated pages)
      const [activeLinkUrl, attachedResource, promotionalSubdomainUrl] = await Promise.all([
        resolveCreatorDeliveryLink(workspaceId, {
          configuredLinkUrl: configuredLink,
          brandUsername: connection.username,
          mediaId: params.postId,
          userId: connection.user_id,
          strictPostAttached: true,
        }),
        typeof resolvePostAttachedResource === 'function'
          ? resolvePostAttachedResource(workspaceId, {
              brandUsername: connection.username,
              mediaId: params.postId,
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
              platform: 'facebook',
              mediaId: params.postId,
              commenterId: params.commenterId,
              commenterUsername: params.commenterName,
            })
          : false
        : false;
      const deliverablePostLinkUrl = activeLinkUrl && !alreadySentResourceDm ? activeLinkUrl : undefined;

      // AI classification
      const recentReplies = await lexicalEntropyGuard.getRecentReplies(`fb:${workspaceId}`, 15, params.postId);
      const classified = await automation.classifyAndGenerateReply(
        {
          commentId,
          mediaId: params.postId || '',
          text: commentText,
          username: params.commenterName || '',
          timestamp: new Date().toISOString(),
        },
        '',
        {
          platform: 'facebook',
          enabled: cfg.enabled ?? true,
          autoReplyPositive: cfg.auto_reply_positive ?? cfg.autoReplyPositive ?? true,
          autoReplyQuestions: cfg.auto_reply_questions ?? cfg.autoReplyQuestions ?? true,
          autoReplyLinkRequests: cfg.auto_reply_link_requests ?? cfg.autoReplyLinkRequests ?? true,
          autoReplyPurchaseIntent: cfg.auto_reply_purchase_intent ?? cfg.autoReplyPurchaseIntent ?? true,
          linkUrl: deliverablePostLinkUrl,
          promotionalSubdomainUrl: deliverablePostLinkUrl ? promotionalSubdomainUrl || null : null,
          brandName: connection.username || null,
          customInstructions: cfg.custom_instructions ?? cfg.customInstructions ?? undefined,
          brandPersona: cfg.brand_persona ?? cfg.brandPersona ?? undefined,
          flagNegative,
          flagSpam,
          maxRepliesPerHour,
          jitterMinSeconds,
          jitterMaxSeconds,
          threadChainingEnabled: cfg.thread_chaining_enabled ?? cfg.threadChainingEnabled ?? true,
          requireFollowForDm: false,
        },
        recentReplies
      );

      // Respect flag_negative and flag_spam toggles deterministically
      classified.shouldFlagForReview = resolveCommentReviewFlag(classified, {
        flagNegative,
        flagSpam,
      });
      trackPromotionalCommentEvent({
        event: 'comment_promotional_classified',
        workspaceId,
        platform: 'facebook',
        mediaId: params.postId,
        commentId,
        promotionalLink: classified.promotionalLink,
      });

      // Spam → hide and skip (must run BEFORE !shouldAutoReply early return because spam always has shouldAutoReply=false)
      if (classified.classification === 'spam' && autoHideSpam) {
        try {
          await facebookAdapter.hideComment(pageAccessToken, commentId, true);
          logger.info('Facebook spam comment hidden', { commentId });
        } catch (hideErr) {
          logger.warn('Failed to hide Facebook spam comment', { commentId, error: hideErr });
        }
        await upsertCommentLog(workspaceId, commentId, params, classified, null, false);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'spam_hidden' });
      }

      if (!classified.shouldAutoReply || !classified.suggestedReply || classified.suggestedReply === 'SKIP') {
        if (classified.reasoning?.startsWith('Classification failed:')) {
          logger.error('Facebook AI classification failed — logging comment for review', {
            commentId,
            reasoning: classified.reasoning,
          });
        } else {
          logger.info('Facebook AI: comment does not need auto-reply', { commentId, classification: classified.classification });
        }
        await upsertCommentLog(workspaceId, commentId, params, classified, null, false);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'skipped_by_policy' });
      }

      // Sanitize & entropy check
      const finalReply = ContentGuard.sanitizeOutput(classified.suggestedReply);
      pendingClassified = classified;
      pendingFinalReply = finalReply;

      const isFactualAnswer =
        classified.classification === 'question' ||
        classified.classification === 'purchase_intent' ||
        Boolean(classified.promotionalLink?.shared);
      if (
        lexicalEntropyGuard.isTooSimilar(finalReply, recentReplies, {
          allowedSharedFactsText: cfg.dm_knowledge_base ?? cfg.dmKnowledgeBase ?? undefined,
          isFactualAnswer,
        })
      ) {
        const errorMsg = 'Generated reply too similar to recent replies — flagged for review';
        await upsertCommentLog(
          workspaceId,
          commentId,
          params,
          { ...classified, shouldFlagForReview: true, reasoning: errorMsg },
          finalReply,
          false
        );
        await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
        return NextResponse.json({ success: true, flagged: true });
      }

      // Post public comment reply
      const replyResult = await facebookAdapter.postCommentReply(pageAccessToken, commentId, finalReply);

      // Auto-DM the post-attached resource on every eligible AI-replied comment (positive, general, question, link_request, purchase_intent)
      // — skipped when no resource is attached to this post OR this commenter already received it on this post.
      let didSendDm = false;
      let dmErrorMessage: string | null = null;
      const shouldSendResourceDm =
        autoReplyDm !== false &&
        Boolean(deliverablePostLinkUrl) &&
        classified.shouldAutoReply &&
        classified.classification !== 'spam' &&
        classified.classification !== 'negative' &&
        classified.classification !== 'harmful';
      if (shouldSendResourceDm && deliverablePostLinkUrl) {
        try {
          let dmMsg: string;
          const resourceForFunnel = attachedResource || { url: deliverablePostLinkUrl, funnel: null };
          if (
            (resourceForFunnel.funnel?.capture_email || resourceForFunnel.funnel?.capture_phone) &&
            typeof preparePostResourceDmDelivery === 'function'
          ) {
            const prepared = await preparePostResourceDmDelivery({
              workspaceId,
              platform: 'facebook',
              connectionId: connection.id,
              brandUsername: connection.display_name || connection.username,
              mediaId: params.postId,
              commentId,
              commenterId: params.commenterId,
              commenterUsername: params.commenterName,
              resource: resourceForFunnel,
              suggestedDM: classified.suggestedDM,
            });
            dmMsg = prepared.dmText;
          } else {
            dmMsg =
              typeof buildPostResourceDmMessage === 'function'
                ? buildPostResourceDmMessage({
                    url: deliverablePostLinkUrl,
                    commenterUsername: params.commenterName,
                    suggestedDM: classified.suggestedDM,
                    seed: commentId,
                  })
                : classified.suggestedDM ||
                  `Hey ${params.commenterName ? `@${params.commenterName}` : 'there'}! Here's the link: ${deliverablePostLinkUrl}`;
          }
          await facebookAdapter.sendPrivateReplyFromComment(
            pageAccessToken,
            pageId,
            commentId,
            ContentGuard.sanitizeOutput(dmMsg)
          );
          didSendDm = true;
          logger.info('Facebook private reply from comment sent', { commentId });
        } catch (dmErr) {
          dmErrorMessage = formatDbError(dmErr);
          logger.warn('Failed to send Facebook private reply from comment', {
            commentId,
            pageId,
            errorMessage: dmErrorMessage,
          });
        }
      }

      const logClassified = dmErrorMessage
        ? {
            ...classified,
            reasoning: `${classified.reasoning || ''} | Private DM failed: ${dmErrorMessage}`.replace(/^\s*\|\s*/, ''),
          }
        : classified;

      await markJobSent(workspaceId, jobType, targetId);
      await upsertCommentLog(workspaceId, commentId, params, logClassified, finalReply, true, didSendDm);
      await velocityThrottle.recordReply(`fb:${workspaceId}`);
      lexicalEntropyGuard.recordReply(`fb:${workspaceId}`, finalReply, params.postId);
      trackPromotionalCommentEvent({
        event: 'comment_promotional_reply_sent',
        workspaceId,
        platform: 'facebook',
        mediaId: params.postId,
        commentId,
        promotionalLink: classified.promotionalLink,
      });

      // Non-blocking Audience Vault CRM ingestion for Facebook commenters
      if (params.senderId || params.senderName) {
        try {
          await upsertWorkspaceContact({
            workspaceId,
            platform: 'facebook',
            platformUserId: params.senderId || `fb-commenter:${params.senderName || commentId}`,
            fullName: params.senderName || null,
            incrementComments: true,
            intentScore: classified.leadScore >= 2 ? 65 : 25,
          });
        } catch {
          // Non-fatal CRM ingestion
        }
      }

      logger.info('Facebook comment reply sent', { commentId, replyId: replyResult.id });
      return NextResponse.json({ success: true, replyId: replyResult.id });
    }

    // ════════════════════════════════════════════════════════════
    // MESSENGER_REPLY flow
    // ════════════════════════════════════════════════════════════
    if (jobType === 'messenger_reply') {
      if (!messageId || !senderId) {
        throw new Error('Missing messageId or senderId for messenger_reply');
      }

      if (!dmText || !dmText.trim()) {
        logger.info('Facebook Messenger DM event has no text (attachment/sticker/audio) — skipping reply', { messageId });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'empty_dm_text' });
      }

      const guardResult = ContentGuard.validateComment(dmText);
      if (!guardResult.safe && guardResult.violation.level === 'blocked') {
        logger.info('ContentGuard blocked incoming Facebook Messenger DM', { code: guardResult.violation.code, messageId });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'blocked_by_guard' });
      }

      const { data: dmLog } = await supabaseAdmin
        .from('facebook_dm_logs')
        .select('auto_replied')
        .eq('message_id', messageId)
        .maybeSingle();

      if (dmLog?.auto_replied === true) {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, message: 'Already replied' });
      }

      // ── Active Brand & Materials Lead Capture Turn (Email / Phone Extraction) ──
      if (typeof getContactAutomationStatus === 'function') {
        try {
          const contactStatus = await getContactAutomationStatus(workspaceId, senderId, 'facebook');
          const captureState = contactStatus?.contact?.lead_capture_state;
          if (captureState) {
            const captureEval = evaluateLeadCaptureTurn(dmText, captureState);
            if (captureEval.status === 'captured') {
              const capturedAt = new Date().toISOString();
              await upsertWorkspaceContact({
                workspaceId,
                platform: 'facebook',
                platformUserId: senderId,
                fullName: params.senderName || contactStatus.contact?.full_name || null,
                email: captureEval.email,
                phone: captureEval.phone,
                consentSource: 'facebook_dm_opt_in',
                clearLeadCaptureState: true,
                incrementDms: true,
                intentScore: 85,
              });
              await facebookAdapter.sendMessengerMessage(
                pageAccessToken,
                pageId,
                senderId,
                ContentGuard.sanitizeOutput(captureEval.replyText)
              );
              if (captureEval.email && captureState.sendEmailDelivery) {
                void sendLeadDeliveryEmail({
                  toEmail: captureEval.email,
                  recipientName: contactStatus.contact?.full_name || params.senderName,
                  brandName: connection.display_name || connection.username || 'Unool Creator',
                  subject: captureState.emailSubject,
                  body: captureState.emailBody,
                  resourceUrl: captureState.ctaUrl,
                });
              }
              void dispatchWorkspaceWebhooks(workspaceId, 'lead.captured', {
                contactId: contactStatus.contact?.id,
                fullName: params.senderName || contactStatus.contact?.full_name,
                email: captureEval.email,
                phone: captureEval.phone,
                campaignId: captureState.campaignId,
                platform: 'facebook',
              });
              void recordBudgetedNotification({
                workspaceId,
                type: 'hot_lead',
                title: `New lead captured: ${captureEval.email || captureEval.phone}`,
                body: `From Facebook Messenger (${params.senderName || senderId})`,
                dedupKey: `lead:${contactStatus.contact?.id || senderId}:${captureEval.email || captureEval.phone}`,
              });
              await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
                senderName: params.senderName || contactStatus.contact?.full_name || null,
                classification: 'purchase_intent',
                confidence: 1,
                aiReply: captureEval.replyText,
                autoReplied: true,
                deliveryStatus: 'sent',
                escalated: false,
                replySentAt: capturedAt,
              });
              await markJobSent(workspaceId, jobType, targetId);
              return NextResponse.json({ success: true, leadCaptured: true });
            }
            if (captureEval.status === 'declined') {
              await upsertWorkspaceContact({
                workspaceId,
                platform: 'facebook',
                platformUserId: senderId,
                clearLeadCaptureState: true,
                incrementDms: true,
              });
              await facebookAdapter.sendMessengerMessage(
                pageAccessToken,
                pageId,
                senderId,
                ContentGuard.sanitizeOutput(captureEval.replyText)
              );
              await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
                senderName: params.senderName || contactStatus.contact?.full_name || null,
                classification: 'unrelated',
                confidence: 1,
                aiReply: captureEval.replyText,
                autoReplied: true,
                deliveryStatus: 'sent',
                escalated: false,
                replySentAt: new Date().toISOString(),
              });
              await markJobSent(workspaceId, jobType, targetId);
              return NextResponse.json({ success: true, leadDeclined: true });
            }
            if (captureEval.status === 'reprompt') {
              await upsertWorkspaceContact({
                workspaceId,
                platform: 'facebook',
                platformUserId: senderId,
                leadCaptureState: captureEval.nextState,
                incrementDms: true,
              });
              await facebookAdapter.sendMessengerMessage(
                pageAccessToken,
                pageId,
                senderId,
                ContentGuard.sanitizeOutput(captureEval.replyText)
              );
              await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
                senderName: params.senderName || contactStatus.contact?.full_name || null,
                classification: 'question',
                confidence: 1,
                aiReply: captureEval.replyText,
                autoReplied: true,
                deliveryStatus: 'sent',
                escalated: false,
                replySentAt: new Date().toISOString(),
              });
              await markJobSent(workspaceId, jobType, targetId);
              return NextResponse.json({ success: true, leadRetry: true });
            }
          }
        } catch (leadErr) {
          logger.debug('Facebook Messenger lead capture check skipped (non-fatal)', {
            workspaceId,
            senderId,
            error: leadErr instanceof Error ? leadErr.message : String(leadErr),
          });
        }
      }

      const canReply = await velocityThrottle.canReply(`fb-dm:${workspaceId}`, dmMaxRepliesPerHour);
      if (!canReply) {
        const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
        if (queueService.isAvailable()) {
          await queueService.enqueueFacebookOutboundTask({ ...params, delaySeconds });
        }
        return NextResponse.json({ success: true, deferred: true, delaySeconds });
      }

      // Load multi-turn conversation history for this Messenger sender within a rolling 48-hour window
      const dmLogWindowCutoff = new Date(Date.now() - DM_LOG_WINDOW_MS).toISOString();
      const { data: previousLogs } = await supabaseAdmin
        .from('facebook_dm_logs')
        .select('message_text, ai_reply, escalated, sender_name, created_at')
        .eq('workspace_id', workspaceId)
        .eq('sender_id', senderId)
        .gte('created_at', dmLogWindowCutoff)
        .order('created_at', { ascending: true })
        .limit(30);

      const conversationHistory: ConversationMessage[] = [];
      let priorTurnCount = 0;
      let alreadyEscalated = false;
      let cachedSenderName: string | null = null;

      if (Array.isArray(previousLogs)) {
        for (const l of previousLogs) {
          if (l.escalated === true) alreadyEscalated = true;
          if (!cachedSenderName && typeof l.sender_name === 'string' && l.sender_name.trim()) {
            cachedSenderName = l.sender_name.trim();
          }
          if (l.message_text) conversationHistory.push({ role: 'user', text: l.message_text });
          if (l.ai_reply && l.ai_reply !== 'SKIP') {
            conversationHistory.push({ role: 'assistant', text: l.ai_reply });
            priorTurnCount++;
          }
        }
      }

      let resolvedSenderName: string | null =
        (typeof params.senderName === 'string' && params.senderName.trim()) ||
        cachedSenderName ||
        null;
      if (!resolvedSenderName && typeof facebookAdapter.getMessengerSenderName === 'function') {
        resolvedSenderName = await facebookAdapter.getMessengerSenderName(pageAccessToken, pageId, senderId);
      }

      const DM_TURN_LIMIT = 15;
      if (priorTurnCount >= DM_TURN_LIMIT) {
        logger.info('Facebook Messenger DM reached 15-turn ceiling — skipping auto-reply', {
          workspaceId,
          senderId,
          priorTurnCount,
          alreadyEscalated,
        });
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName,
          classification: 'unrelated',
          confidence: 1,
          aiReply: 'SKIP',
          autoReplied: false,
          deliveryStatus: 'needs_review',
          escalated: true,
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'turn_limit_reached', priorTurnCount });
      }

      const activeLinkUrl = await resolveCreatorDeliveryLink(workspaceId, {
        configuredLinkUrl: configuredLink,
        brandUsername: connection.username,
        userId: connection.user_id,
      });

      const recentDmReplies = await lexicalEntropyGuard.getRecentReplies(`fb-dm:${workspaceId}`, 15);

      // AI classify DM using the multi-turn DM classifier
      const classified = await automation.classifyAndReplyDM(
        {
          messageId,
          senderId,
          senderUsername: resolvedSenderName || undefined,
          text: dmText,
          timestamp: new Date().toISOString(),
        },
        {
          platform: 'facebook',
          enabled: cfg.enabled ?? true,
          autoReplyPositive: autoReplyDm,
          autoReplyQuestions: true,
          autoReplyLinkRequests: true,
          autoReplyPurchaseIntent: true,
          linkUrl: activeLinkUrl,
          customInstructions: cfg.custom_instructions ?? cfg.customInstructions ?? undefined,
          brandPersona: cfg.brand_persona ?? cfg.brandPersona ?? undefined,
          flagNegative: false,
          flagSpam: true,
          dmAutoReplyEnabled: autoReplyDm,
          dmWelcomeMessage: cfg.dm_welcome_message ?? cfg.dmWelcomeMessage ?? undefined,
          dmTemplate: cfg.dm_template ?? cfg.dmTemplate ?? undefined,
          dmKnowledgeBase: cfg.dm_knowledge_base ?? cfg.dmKnowledgeBase ?? undefined,
          dmEscalationEnabled: true,
          dmMaxRepliesPerHour,
          jitterMinSeconds: 10,
          jitterMaxSeconds: 60,
          threadChainingEnabled: cfg.thread_chaining_enabled ?? cfg.threadChainingEnabled ?? true,
          requireFollowForDm: false,
          responseLanguage: cfg.response_language ?? undefined,
          responseStyle: cfg.response_style ?? undefined,
          writingScript: cfg.writing_script ?? undefined,
          recentReplies: recentDmReplies,
        },
        conversationHistory,
        priorTurnCount + 1,
        connection.display_name || connection.username || 'our team',
        true
      );

      if (!classified.shouldAutoReply || !classified.suggestedReply || classified.suggestedReply === 'SKIP') {
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName,
          classification: classified.classification,
          confidence: classified.confidence,
          aiReply: classified.suggestedReply || 'SKIP',
          autoReplied: false,
          deliveryStatus: classified.shouldEscalate ? 'needs_review' : 'skipped',
          escalated: classified.shouldEscalate,
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'skipped_by_policy' });
      }

      const finalReply = ContentGuard.sanitizeOutput(classified.suggestedReply);
      await facebookAdapter.sendMessengerMessage(pageAccessToken, pageId, senderId, finalReply);

      await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
        senderName: resolvedSenderName,
        classification: classified.classification,
        confidence: classified.confidence,
        aiReply: finalReply,
        autoReplied: true,
        deliveryStatus: 'sent',
        escalated: false,
        replySentAt: new Date().toISOString(),
      });

      await markJobSent(workspaceId, jobType, targetId);
      await velocityThrottle.recordReply(`fb-dm:${workspaceId}`);
      lexicalEntropyGuard.recordReply(`fb-dm:${workspaceId}`, finalReply);

      // Non-blocking Audience Vault CRM ingestion for Facebook Messenger senders
      try {
        await upsertWorkspaceContact({
          workspaceId,
          platform: 'facebook',
          platformUserId: senderId,
          fullName: resolvedSenderName || null,
          incrementDms: true,
          intentScore: classified.leadScore >= 2 ? 70 : 30,
        });
      } catch {
        // Non-fatal CRM ingestion
      }

      logger.info('Facebook Messenger reply sent', { messageId });
      return NextResponse.json({ success: true });
    }

    throw new Error(`Unknown jobType: ${jobType}`);
  } catch (jobErr) {
    const errorMsg = jobErr instanceof Error ? jobErr.message : String(jobErr);
    const isPermanentAuthOrPermissionError =
      (jobErr instanceof Error && (jobErr.name === 'AuthenticationError' || jobErr.name === 'ValidationError')) ||
      errorMsg.includes('OAuthException') ||
      errorMsg.includes('Permission denied (403)');

    logger.error('Facebook outbound job failed', { jobId, jobType, targetId, error: errorMsg, permanent: isPermanentAuthOrPermissionError });

    if (jobType === 'comment_reply' && commentId && pendingClassified) {
      await upsertCommentLog(
        workspaceId,
        commentId,
        params,
        {
          ...pendingClassified,
          shouldFlagForReview: true,
          reasoning: `Reply delivery failed: ${errorMsg}`,
        },
        pendingFinalReply,
        false,
        false,
        'failed'
      );
    }

    if (isPermanentAuthOrPermissionError || currentRetry >= (existingJob?.max_retries || 3)) {
      await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
      if (isPermanentAuthOrPermissionError) {
        return NextResponse.json({ error: errorMsg, deadLetter: true });
      }
    } else {
      await supabaseAdmin.from('facebook_outbound_jobs')
        .update({ status: 'queued', last_error: errorMsg, updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId).eq('job_type', jobType).eq('target_id', targetId);
    }
    return NextResponse.json({ error: errorMsg }, { status: 500 });
  }
}

async function markJobSent(workspaceId: string, jobType: string, targetId: string) {
  await supabaseAdmin.from('facebook_outbound_jobs')
    .update({ status: 'sent', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('job_type', jobType).eq('target_id', targetId);
}

async function markDeadLetter(
  workspaceId: string,
  jobType: string,
  targetId: string,
  reason: string,
  params: FacebookOutboundJobParams
) {
  await supabaseAdmin.from('facebook_outbound_jobs').upsert({
    workspace_id: workspaceId,
    job_type: jobType,
    target_id: targetId,
    status: 'needs_review',
    last_error: reason,
    payload: params as unknown as Record<string, unknown>,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,job_type,target_id' });
  logger.error('Facebook outbound job dead-lettered', { workspaceId, jobType, targetId, reason });
}

function formatDbError(error: unknown): string {
  if (!error) return 'Unknown error';
  if (error instanceof Error) return error.message;
  if (typeof error === 'object') {
    const e = error as { message?: string; details?: string; code?: string };
    return [e.code, e.message, e.details].filter(Boolean).join(': ') || JSON.stringify(error);
  }
  return String(error);
}

async function upsertDmLog(
  workspaceId: string,
  pageId: string,
  messageId: string,
  senderId: string,
  dmText: string,
  fields: {
    senderName?: string | null;
    classification: string;
    confidence: number;
    aiReply: string;
    autoReplied: boolean;
    deliveryStatus: string;
    escalated: boolean;
    replySentAt?: string;
  }
) {
  const now = new Date().toISOString();
  const corePayload = {
    workspace_id: workspaceId,
    page_id: pageId,
    message_id: messageId,
    sender_id: senderId,
    message_text: dmText,
    classification: fields.classification,
    confidence: fields.confidence,
    ai_reply: fields.aiReply,
    auto_replied: fields.autoReplied,
    delivery_status: fields.deliveryStatus,
    escalated: fields.escalated,
    reply_sent_at: fields.replySentAt || null,
    created_at: now,
  };

  let { error } = await supabaseAdmin.from('facebook_dm_logs').upsert(
    {
      ...corePayload,
      sender_name: fields.senderName || null,
    },
    { onConflict: 'message_id' }
  );

  if (error && (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('column'))) {
    const retry = await supabaseAdmin
      .from('facebook_dm_logs')
      .upsert(corePayload, { onConflict: 'message_id' });
    error = retry.error;
  }

  if (error) {
    logger.warn('Failed to upsert facebook_dm_logs', { messageId, errorMessage: formatDbError(error) });
  }
}

async function upsertCommentLog(
  workspaceId: string,
  commentId: string,
  params: FacebookOutboundJobParams,
  classified: { classification?: string; confidence?: number; reasoning?: string; suggestedReply?: string; shouldFlagForReview?: boolean },
  finalReply: string | null,
  autoReplied: boolean,
  dmSent: boolean = false,
  deliveryStatusOverride?: 'sent' | 'skipped' | 'failed'
) {
  const now = new Date().toISOString();
  const corePayload = {
    workspace_id: workspaceId,
    page_id: params.pageId,
    comment_id: commentId,
    post_id: params.postId || '',
    commenter_id: params.commenterId || null,
    commenter_name: params.commenterName || null,
    comment_text: params.commentText || null,
    classification: classified.classification || null,
    confidence: classified.confidence || null,
    suggested_reply: finalReply || classified.suggestedReply || null,
    reasoning: classified.reasoning || null,
    auto_replied: autoReplied,
    delivery_status: deliveryStatusOverride || (autoReplied ? 'sent' : 'skipped'),
    flagged_for_review: classified.shouldFlagForReview ?? false,
    reply_sent_at: autoReplied ? now : null,
    created_at: now,
  };

  let { error } = await supabaseAdmin.from('facebook_comment_logs').upsert(
    {
      ...corePayload,
      dm_sent: dmSent,
      updated_at: now,
    },
    { onConflict: 'comment_id' }
  );

  // Resilient fallback if 20261113000003_fb_threads_schema_fixes.sql columns (dm_sent, updated_at) aren't applied yet
  if (error && (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('column'))) {
    logger.warn('facebook_comment_logs column mismatch, retrying upsert with core columns', {
      commentId,
      errorMessage: formatDbError(error),
    });
    const retry = await supabaseAdmin
      .from('facebook_comment_logs')
      .upsert(corePayload, { onConflict: 'comment_id' });
    error = retry.error;
  }

  if (error) {
    logger.error('Failed to upsert facebook_comment_logs', {
      commentId,
      errorMessage: formatDbError(error),
    });
  }
}

