import { NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { InstagramCommentAutomation, type ConversationMessage } from '@/lib/services/InstagramCommentAutomation';
import { velocityThrottle } from '@/lib/services/automation/velocity';
import { queueService, type FacebookOutboundJobParams } from '@/lib/services/QueueService';
import { facebookAdapter } from '@/lib/platforms/FacebookAdapter';
import { isAutomationEnabledServer } from '@/lib/feature-flags-server';
import {
  DM_LOG_WINDOW_MS,
  DM_TURN_LIMIT_REASON,
  getMetaVelocityKey,
  isInFlightProcessingJob,
  normalizeMetaAutomationConfig,
  runUnifiedMetaCommentPipeline,
  runUnifiedMetaDmPipeline,
} from '@/lib/services/automation/unifiedMetaEngine';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';
import { isPostAllowedByAutomationScope } from '@/lib/services/automation/postScope';
import { resolveEffectivePostScope } from '@/lib/services/automation/postScopeServer';
import { resolveEffectiveCustomCommentTemplates } from '@/lib/services/automation/customCommentTemplatesServer';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';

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

  if (isInFlightProcessingJob(existingJob)) {
    logger.info('Facebook outbound: job already processing (in-flight dedup skip)', {
      jobId,
      targetId,
    });
    return NextResponse.json({ success: true, message: 'Already processing' });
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
  if (jobType === 'comment_reply') {
    const fbPostScope = await resolveEffectivePostScope(cfg, workspaceId, 'facebook');
    if (!isPostAllowedByAutomationScope(fbPostScope, [params.postId])) {
      logger.info('Facebook comment skipped — post not in selected automation scope', {
        workspaceId,
        pageId,
        commentId,
        postId: params.postId,
      });
      await markJobSent(workspaceId, jobType, targetId);
      return NextResponse.json({ success: true, action: 'post_not_selected' });
    }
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
    void reportOperationalErrorToAdminAudit({
      action: 'system_platform_token_error',
      provider: 'facebook',
      platform: 'facebook',
      service: `fb_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: decErr instanceof Error ? `${errorMsg}: ${decErr.message}` : errorMsg,
    });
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
    void reportOperationalErrorToAdminAudit({
      action: 'system_platform_token_error',
      provider: 'facebook',
      platform: 'facebook',
      service: `fb_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: tokenErr instanceof Error ? `${errorMsg}: ${tokenErr.message}` : errorMsg,
    });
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
    void reportOperationalErrorToAdminAudit({
      action: 'system_ai_config_error',
      provider: 'groq',
      platform: 'facebook',
      service: `fb_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: errorMsg,
    });
    await markDeadLetter(workspaceId, jobType, targetId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  const automation = new InstagramCommentAutomation(groqApiKey, config.AI_GROQ_MODEL || 'openai/gpt-oss-120b');
  const effectiveCustomTemplates = await resolveEffectiveCustomCommentTemplates(cfg, workspaceId, 'facebook');
  const normalizedCfg = normalizeMetaAutomationConfig(cfg, 'facebook', {
    customCommentRepliesEnabled: effectiveCustomTemplates.enabled,
    customCommentReplyTemplates: effectiveCustomTemplates.templates,
  });
  const maxRepliesPerHour = normalizedCfg.maxRepliesPerHour ?? 20;
  const dmMaxRepliesPerHour = normalizedCfg.dmMaxRepliesPerHour ?? 20;

  let pendingClassified: { classification?: string; confidence?: number; reasoning?: string; suggestedReply?: string; shouldFlagForReview?: boolean } | null = null;
  let pendingFinalReply: string | null = null;

  try {
    // ════════════════════════════════════════════════════════════
    // COMMENT_REPLY flow (delegates to unifiedMetaEngine)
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
      const canReply = await velocityThrottle.canReply(
        getMetaVelocityKey('facebook', 'comment', workspaceId),
        maxRepliesPerHour
      );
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

      const pipelineRes = await runUnifiedMetaCommentPipeline({
        platform: 'facebook',
        workspaceId,
        connectionId: connection.id,
        platformAccountId: pageId,
        brandUsername: connection.username,
        brandDisplayName: connection.display_name || connection.username,
        userId: connection.user_id,
        automation,
        config: normalizedCfg,
        comment: {
          commentId,
          mediaId: params.postId,
          text: commentText,
          commenterId: params.commenterId || params.senderId,
          commenterUsername: params.commenterName,
          timestamp: commentTimeIso,
        },
        triggerSurface: 'comment',
        enableCampaignMatch: true,
        allowAutoHideSpam: normalizedCfg.autoHideSpam,
        onClassified: async (classified) => {
          pendingClassified = classified;
        },
        transport: {
          postPublicReply: async (text) => {
            pendingFinalReply = text;
            const replyResult = await facebookAdapter.postCommentReply(pageAccessToken, commentId, text);
            return { ok: true, replyId: replyResult.id };
          },
          sendCommentPrivateReply: async (text) => {
            try {
              const dmResult = await facebookAdapter.sendPrivateReplyFromComment(
                pageAccessToken,
                pageId,
                commentId,
                text
              );
              logger.info('Facebook private reply from comment sent', { commentId });
              return { ok: true, messageId: (dmResult as any)?.message_id || null };
            } catch (dmErr) {
              const errMsg = formatDbError(dmErr);
              logger.warn('Failed to send Facebook private reply from comment', {
                commentId,
                pageId,
                errorMessage: errMsg,
              });
              return { ok: false, errorMessage: errMsg };
            }
          },
          hideSpamComment: async () => {
            try {
              await facebookAdapter.hideComment(pageAccessToken, commentId, true);
              logger.info('Facebook spam comment hidden', { commentId });
            } catch (hideErr) {
              logger.warn('Failed to hide Facebook spam comment', { commentId, error: hideErr });
            }
          },
        },
      });

      if (pipelineRes.outcome === 'blocked_by_guard') {
        await upsertCommentLog(
          workspaceId,
          commentId,
          params,
          {
            classification: 'harmful',
            confidence: 1,
            suggestedReply: 'SKIP',
            reasoning: pipelineRes.reasoning,
            shouldFlagForReview: true,
          },
          null,
          false
        );
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'blocked_by_guard' });
      }

      if (pipelineRes.outcome === 'contact_paused_or_opted_out') {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'contact_paused_or_opted_out' });
      }

      if (pipelineRes.outcome === 'campaign_executed') {
        await upsertCommentLog(
          workspaceId,
          commentId,
          params,
          {
            classification: 'link_request',
            confidence: 1,
            suggestedReply: pipelineRes.campaignResult.publicReplyText || '',
            reasoning: `Matched campaign "${pipelineRes.matchedCampaign.campaign.name}" (${pipelineRes.matchedCampaign.matchType})`,
            shouldFlagForReview: false,
          },
          pipelineRes.campaignResult.publicReplyText || null,
          pipelineRes.campaignResult.publicReplySent,
          pipelineRes.campaignResult.dmSent
        );
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({
          success: true,
          action: 'campaign_executed',
          campaignId: pipelineRes.matchedCampaign.campaign.id,
        });
      }

      if (pipelineRes.outcome === 'campaign_skipped') {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({
          success: true,
          action: 'campaign_skipped',
          reason: pipelineRes.skippedReason,
        });
      }

      if (pipelineRes.outcome === 'spam_hidden') {
        await upsertCommentLog(workspaceId, commentId, params, pipelineRes.classified, null, false);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'spam_hidden' });
      }

      if (pipelineRes.outcome === 'skipped_by_policy') {
        if (pipelineRes.classified.reasoning?.startsWith('Classification failed:')) {
          logger.error('Facebook AI classification failed — logging comment for review', {
            commentId,
            reasoning: pipelineRes.classified.reasoning,
          });
        } else {
          logger.info('Facebook AI: comment does not need auto-reply', {
            commentId,
            classification: pipelineRes.classified.classification,
          });
        }
        await upsertCommentLog(workspaceId, commentId, params, pipelineRes.classified, null, false);
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'skipped_by_policy' });
      }

      if (pipelineRes.outcome === 'flagged_too_similar') {
        await upsertCommentLog(
          workspaceId,
          commentId,
          params,
          { ...pipelineRes.classified, shouldFlagForReview: true, reasoning: pipelineRes.reasoning },
          pipelineRes.finalReply,
          false
        );
        await markDeadLetter(workspaceId, jobType, targetId, pipelineRes.reasoning, params);
        return NextResponse.json({ success: true, flagged: true });
      }

      if (pipelineRes.outcome === 'empty_text') {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'empty_comment_text' });
      }

      if (pipelineRes.outcome === 'replied') {
        const logClassified = pipelineRes.dmErrorMessage
          ? {
            ...pipelineRes.classified,
            reasoning: `${pipelineRes.classified.reasoning || ''} | Private DM failed: ${pipelineRes.dmErrorMessage}`.replace(
              /^\s*\|\s*/,
              ''
            ),
          }
          : pipelineRes.classified;
        await markJobSent(workspaceId, jobType, targetId);
        await upsertCommentLog(
          workspaceId,
          commentId,
          params,
          logClassified,
          pipelineRes.finalReply,
          true,
          pipelineRes.didSendDm
        );
        logger.info('Facebook comment reply sent', { commentId, replyId: pipelineRes.replyId });
        return NextResponse.json({ success: true, replyId: pipelineRes.replyId });
      }

      throw new Error('Unexpected Facebook comment pipeline outcome');
    }

    // ════════════════════════════════════════════════════════════
    // MESSENGER_REPLY flow (delegates to unifiedMetaEngine)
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

      const { data: dmLog } = await supabaseAdmin
        .from('facebook_dm_logs')
        .select('auto_replied')
        .eq('message_id', messageId)
        .maybeSingle();

      if (dmLog?.auto_replied === true) {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, message: 'Already replied' });
      }

      const canReply = await velocityThrottle.canReply(
        getMetaVelocityKey('facebook', 'dm', workspaceId),
        dmMaxRepliesPerHour
      );
      if (!canReply) {
        const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
        if (queueService.isAvailable()) {
          await queueService.enqueueFacebookOutboundTask({ ...params, delaySeconds });
        }
        return NextResponse.json({ success: true, deferred: true, delaySeconds });
      }

      // Load multi-turn conversation history for this Messenger sender within a rolling 24-hour window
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

      const dmRes = await runUnifiedMetaDmPipeline({
        platform: 'facebook',
        workspaceId,
        connectionId: connection.id,
        platformAccountId: pageId,
        brandUsername: connection.username,
        brandDisplayName: connection.display_name || connection.username || 'our team',
        userId: connection.user_id,
        automation,
        config: normalizedCfg,
        dm: {
          messageId,
          senderId,
          senderName: resolvedSenderName,
          text: dmText,
        },
        conversationHistory,
        priorTurnCount,
        alreadyEscalated,
        triggerSurface: 'dm_keyword',
        checkLeadCapture: true,
        checkContactPause: true,
        enableCampaignMatch: true,
        transport: {
          sendDirectMessage: async (text) => {
            const sent = await facebookAdapter.sendMessengerMessage(pageAccessToken, pageId, senderId, text);
            return { ok: true, messageId: (sent as any)?.message_id || null };
          },
        },
      });

      if (dmRes.outcome === 'blocked_by_guard' || dmRes.outcome === 'empty_text') {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({
          success: true,
          action: dmRes.outcome === 'blocked_by_guard' ? 'blocked_by_guard' : 'empty_dm_text',
        });
      }

      if (dmRes.outcome === 'contact_paused_or_opted_out') {
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'contact_paused_or_opted_out' });
      }

      if (dmRes.outcome === 'lead_capture_handled') {
        const lr = dmRes.leadResult;
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName || null,
          classification:
            lr.status === 'captured' ? 'purchase_intent' : lr.status === 'declined' ? 'unrelated' : 'question',
          confidence: 1,
          aiReply: lr.replyText,
          autoReplied: true,
          deliveryStatus: 'sent',
          escalated: false,
          reasoning: `Lead capture turn (${lr.status})`,
          replySentAt: new Date().toISOString(),
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({
          success: true,
          ...(lr.status === 'captured'
            ? { leadCaptured: true }
            : lr.status === 'declined'
              ? { leadDeclined: true }
              : { leadRetry: true }),
        });
      }

      if (dmRes.outcome === 'campaign_executed') {
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName || null,
          classification: 'link_request',
          confidence: 1,
          aiReply: dmRes.campaignResult.dmText || '',
          autoReplied: true,
          deliveryStatus: 'sent',
          escalated: false,
          reasoning: `Matched campaign "${dmRes.matchedCampaign.campaign.name}" (${dmRes.matchedCampaign.matchType})`,
          replySentAt: new Date().toISOString(),
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({
          success: true,
          action: 'campaign_executed',
          campaignId: dmRes.matchedCampaign.campaign.id,
        });
      }

      if (dmRes.outcome === 'turn_limit_reached') {
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName,
          classification: 'unrelated',
          confidence: 1,
          aiReply: dmRes.handoffSent ? dmRes.handoffText : 'SKIP',
          autoReplied: dmRes.handoffSent,
          deliveryStatus: 'needs_review',
          escalated: true,
          reasoning: DM_TURN_LIMIT_REASON,
          ...(dmRes.handoffSent ? { replySentAt: new Date().toISOString() } : {}),
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({
          success: true,
          action: 'turn_limit_reached',
          priorTurnCount: dmRes.priorTurnCount,
        });
      }

      if (dmRes.outcome === 'stopped_by_signal') {
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName,
          classification: dmRes.escalate ? 'negative' : 'unrelated',
          confidence: 1,
          aiReply: 'SKIP',
          autoReplied: false,
          deliveryStatus: dmRes.escalate ? 'needs_review' : 'skipped',
          escalated: dmRes.escalate,
          reasoning: dmRes.explanation || dmRes.reason || 'Conversation stopped by safety gate',
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, stopped: true, reason: dmRes.reason });
      }

      if (dmRes.outcome === 'skipped_by_policy') {
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName,
          classification: dmRes.classified.classification,
          confidence: dmRes.classified.confidence,
          aiReply: dmRes.handoffSent ? dmRes.handoffText : dmRes.classified.suggestedReply || 'SKIP',
          autoReplied: dmRes.handoffSent,
          deliveryStatus: dmRes.classified.shouldEscalate ? 'needs_review' : 'skipped',
          escalated: dmRes.classified.shouldEscalate,
          reasoning: dmRes.classified.reviewReason || dmRes.classified.reasoning || null,
          ...(dmRes.handoffSent ? { replySentAt: new Date().toISOString() } : {}),
        });
        await markJobSent(workspaceId, jobType, targetId);
        return NextResponse.json({ success: true, action: 'skipped_by_policy' });
      }

      if (dmRes.outcome === 'replied') {
        await upsertDmLog(workspaceId, pageId, messageId, senderId, dmText, {
          senderName: resolvedSenderName,
          classification: dmRes.classified.classification,
          confidence: dmRes.classified.confidence,
          aiReply: dmRes.finalReply,
          autoReplied: true,
          deliveryStatus: 'sent',
          escalated: false,
          reasoning: dmRes.classified.reasoning || null,
          replySentAt: new Date().toISOString(),
        });
        await markJobSent(workspaceId, jobType, targetId);
        logger.info('Facebook Messenger reply sent', { messageId });
        return NextResponse.json({ success: true });
      }

      throw new Error('Unexpected Facebook Messenger pipeline outcome');
    }

    throw new Error(`Unknown jobType: ${jobType}`);
  } catch (jobErr) {
    const errorMsg = jobErr instanceof Error ? jobErr.message : String(jobErr);
    const isPermanentAuthOrPermissionError =
      (jobErr instanceof Error && (jobErr.name === 'AuthenticationError' || jobErr.name === 'ValidationError')) ||
      errorMsg.includes('OAuthException') ||
      errorMsg.includes('Permission denied (403)');

    logger.error('Facebook outbound job failed', { jobId, jobType, targetId, error: errorMsg, permanent: isPermanentAuthOrPermissionError });

    void reportOperationalErrorToAdminAudit({
      provider: 'facebook',
      platform: 'facebook',
      service: `fb_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: jobErr,
    });

    if (jobType === 'comment_reply' && commentId && pendingClassified) {
      const failedMeta = pendingClassified as {
        classification?: string;
        confidence?: number;
        reasoning?: string;
        suggestedReply?: string;
        shouldFlagForReview?: boolean;
      };
      await upsertCommentLog(
        workspaceId,
        commentId,
        params,
        {
          ...failedMeta,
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
    reasoning?: string | null;
    replySentAt?: string;
  }
) {
  const now = new Date().toISOString();
  const sanitizedReasoning = fields.reasoning
    ? sanitizeTriageRationale(fields.reasoning, {
        channel: 'dm',
        classification: fields.classification,
      })
    : null;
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

  const payloadWithName = {
    ...corePayload,
    sender_name: fields.senderName || null,
  };
  const fullPayload = sanitizedReasoning
    ? { ...payloadWithName, reasoning: sanitizedReasoning }
    : payloadWithName;

  let { error } = await supabaseAdmin.from('facebook_dm_logs').upsert(
    fullPayload,
    { onConflict: 'message_id' }
  );

  if (
    sanitizedReasoning &&
    error &&
    (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('column'))
  ) {
    const retryWithName = await supabaseAdmin
      .from('facebook_dm_logs')
      .upsert(payloadWithName, { onConflict: 'message_id' });
    error = retryWithName.error;
  }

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

