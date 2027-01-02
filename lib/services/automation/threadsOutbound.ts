import { NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { velocityThrottle } from '@/lib/services/automation/velocity';
import { lexicalEntropyGuard } from '@/lib/services/automation/lexical';
import { resolveCommentReviewFlag } from '@/lib/services/automation/reviewPolicy';
import { queueService, type ThreadsOutboundJobParams } from '@/lib/services/QueueService';
import { threadsAdapter, clampThreadsText } from '@/lib/platforms/ThreadsAdapter';
import {
  resolveCreatorDeliveryLink,
  resolveWorkspaceSubdomainUrl,
  rewriteWorkspaceUnoolSubdomainUrl,
} from '@/lib/services/automation/linkResolver';
import { trackPromotionalCommentEvent } from '@/lib/services/automation/promotionalLinkEngine';
import { isPostAllowedByAutomationScope } from '@/lib/services/automation/postScope';
import { resolveEffectivePostScope } from '@/lib/services/automation/postScopeServer';
import {
  pickRandomCustomCommentTemplate,
  shouldUseCustomCommentTemplate,
} from '@/lib/services/automation/customCommentTemplates';
import { resolveEffectiveCustomCommentTemplates } from '@/lib/services/automation/customCommentTemplatesServer';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';

export async function processThreadsOutboundJob(params: ThreadsOutboundJobParams) {
  const { jobId, jobType, workspaceId, connectionId, threadsUserId, replyId, replyText, eventType } = params;

  if (!workspaceId || !replyId || !threadsUserId) {
    logger.error('Invalid Threads outbound payload: missing required fields', { params });
    return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
  }

  // ── Idempotency check ──
  const { data: existingJob } = await supabaseAdmin
    .from('threads_outbound_jobs')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('job_type', jobType)
    .eq('target_id', replyId)
    .maybeSingle();

  if (existingJob?.status === 'sent') {
    logger.info('Threads outbound: job already sent (idempotent skip)', { jobId, replyId });
    return NextResponse.json({ success: true, message: 'Already sent' });
  }

  const currentRetry = (existingJob?.retry_count || 0) + 1;

  await supabaseAdmin.from('threads_outbound_jobs').upsert({
    workspace_id: workspaceId,
    job_type: jobType,
    target_id: replyId,
    status: 'processing',
    retry_count: currentRetry,
    max_retries: existingJob?.max_retries || 3,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,job_type,target_id' });

  // ── Load automation config ──
  const { data: cfg } = await supabaseAdmin
    .from('threads_automation_config')
    .select('*')
    .eq('workspace_id', workspaceId)
    .limit(1)
    .maybeSingle();

  if (cfg?.enabled === false) {
    logger.info('Threads automation disabled — skipping job', { workspaceId, threadsUserId });
    await markJobSent(workspaceId, jobType, replyId);
    return NextResponse.json({ success: true, action: 'automation_disabled' });
  }

  // ── Respect per-type toggle flags ──
  if (eventType === 'reply' && cfg?.auto_reply_replies === false) {
    logger.info('Threads auto_reply_replies disabled — skipping reply job', { workspaceId, threadsUserId });
    await markJobSent(workspaceId, jobType, replyId);
    return NextResponse.json({ success: true, action: 'auto_reply_replies_disabled' });
  }
  if (eventType === 'mention' && cfg?.auto_reply_mentions === false) {
    logger.info('Threads auto_reply_mentions disabled — skipping mention job', { workspaceId, threadsUserId });
    await markJobSent(workspaceId, jobType, replyId);
    return NextResponse.json({ success: true, action: 'auto_reply_mentions_disabled' });
  }

  // ── Dedup check in reply logs ──
  const { data: existingLog } = await supabaseAdmin
    .from('threads_reply_logs')
    .select('id, auto_replied')
    .eq('reply_id', replyId)
    .maybeSingle();

  if (existingLog?.auto_replied === true) {
    logger.info('Threads reply already processed (dedup skip)', { replyId });
    await markJobSent(workspaceId, jobType, replyId);
    return NextResponse.json({ success: true, message: 'Already replied' });
  }

  // ── Self-reply guard ──
  if (params.replierId && params.replierId === threadsUserId) {
    logger.info('Threads outbound: skipping self-authored reply (infinite loop prevention)', { replyId, threadsUserId });
    await markJobSent(workspaceId, jobType, replyId);
    return NextResponse.json({ success: true, action: 'self_reply_skipped' });
  }

  // ── Load platform connection & decrypt token ──
  let connQuery = supabaseAdmin
    .from('platform_connections')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('platform', 'threads')
    .eq('status', 'connected');

  if (connectionId) connQuery = connQuery.eq('id', connectionId);

  const { data: connections } = await connQuery.limit(1);
  const connection = connections?.[0];

  if (!connection) {
    const errorMsg = 'No active Threads connection found for workspace';
    await markDeadLetter(workspaceId, jobType, replyId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  // ── Username-based self-reply guard (when webhook passes replier username as replierId) ──
  const normalizedReplier = typeof params.replierId === 'string' ? params.replierId.trim().replace(/^@/, '').toLowerCase() : '';
  const normalizedConnUsername = typeof connection.username === 'string' ? connection.username.trim().replace(/^@/, '').toLowerCase() : '';
  if (normalizedReplier && normalizedConnUsername && normalizedReplier === normalizedConnUsername) {
    logger.info('Threads outbound: skipping self-authored reply (matches connected username)', {
      replyId,
      username: normalizedConnUsername,
    });
    await markJobSent(workspaceId, jobType, replyId);
    return NextResponse.json({ success: true, action: 'self_reply_skipped' });
  }

  let accessToken: string;
  try {
    accessToken = await decryptToken(connection.access_token_encrypted);
  } catch (decErr) {
    const errorMsg = 'Failed to decrypt Threads access token';
    logger.error(errorMsg, { connectionId: connection.id, error: decErr });
    void reportOperationalErrorToAdminAudit({
      action: 'system_platform_token_error',
      provider: 'threads',
      platform: 'threads',
      service: `threads_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: decErr instanceof Error ? `${errorMsg}: ${decErr.message}` : errorMsg,
    });
    await markDeadLetter(workspaceId, jobType, replyId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  // ── Per-post automation scope guard (applies to replies on creator's own posts) ──
  if (eventType === 'reply') {
    const threadsPostScope = await resolveEffectivePostScope(cfg, workspaceId, 'threads');
    if (threadsPostScope.postScope === 'selected') {
      const candidatePostIds: Array<string | undefined> = [params.rootPostId, params.postId];
      let allowed = isPostAllowedByAutomationScope(threadsPostScope, candidatePostIds);
      if (!allowed && !params.rootPostId && replyId) {
        try {
          const replyCtx = await threadsAdapter.getMediaContext(accessToken, replyId);
          allowed = isPostAllowedByAutomationScope(threadsPostScope, [
            replyCtx?.rootPostId,
            replyCtx?.repliedToId,
            ...candidatePostIds,
          ]);
        } catch {
          allowed = false;
        }
      }
      if (!allowed) {
        logger.info('Threads reply skipped — post not in selected automation scope', {
          workspaceId,
          replyId,
          postId: params.postId,
          rootPostId: params.rootPostId,
        });
        await markJobSent(workspaceId, jobType, replyId);
        return NextResponse.json({ success: true, action: 'post_not_selected' });
      }
    }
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
      platform: 'threads',
      service: `threads_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: errorMsg,
    });
    await markDeadLetter(workspaceId, jobType, replyId, errorMsg, params);
    return NextResponse.json({ error: errorMsg, deadLetter: true });
  }

  const automation = new InstagramCommentAutomation(groqApiKey, config.AI_GROQ_MODEL || 'openai/gpt-oss-120b');

  let pendingClassified: { classification?: string; confidence?: number; reasoning?: string; suggestedReply?: string; shouldFlagForReview?: boolean } | null = null;
  let pendingFinalReply: string | null = null;

  try {
    if (!replyText) {
      logger.info('Threads reply event has no text — skipping', { replyId });
      await markJobSent(workspaceId, jobType, replyId);
      return NextResponse.json({ success: true, action: 'no_text' });
    }

    // Velocity throttle
    const canReply = await velocityThrottle.canReply(`threads:${workspaceId}`, cfg?.max_replies_per_hour || 30);
    if (!canReply) {
      const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
      logger.info('Threads velocity limit reached — deferring', { workspaceId, replyId, delaySeconds });
      await supabaseAdmin.from('threads_outbound_jobs')
        .update({ status: 'queued', last_error: `deferred +${delaySeconds}s`, updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId).eq('job_type', jobType).eq('target_id', replyId);
      if (queueService.isAvailable()) {
        await queueService.enqueueThreadsOutboundTask({ ...params, delaySeconds });
      }
      return NextResponse.json({ success: true, deferred: true, delaySeconds });
    }

    // Resolve parent / root Threads post context, candidate media IDs, custom templates & workspace promotional subdomain
    const [{ postContext, candidateMediaIds }, promotionalSubdomainUrl, effectiveCustomTemplates] =
      await Promise.all([
        resolveThreadsPostContext(accessToken, params),
        resolveWorkspaceSubdomainUrl(workspaceId, {
          ownerUserId: connection.user_id,
        }),
        resolveEffectiveCustomCommentTemplates(cfg, workspaceId, 'threads'),
      ]);

    // Strictly resolve post-attached Brand & Materials link (never falls back to unrelated global pages)
    let postAttachedLinkUrl: string | undefined;
    if (typeof resolveCreatorDeliveryLink === 'function') {
      for (const candidateMediaId of candidateMediaIds) {
        const resolvedUrl = await resolveCreatorDeliveryLink(workspaceId, {
          brandUsername: connection.username || undefined,
          mediaId: candidateMediaId,
          userId: connection.user_id || undefined,
          strictPostAttached: true,
        }).catch(() => undefined);
        if (resolvedUrl) {
          postAttachedLinkUrl = resolvedUrl;
          break;
        }
      }
    }

    const effectiveLinkUrl =
      postAttachedLinkUrl ||
      (cfg?.link_url
        ? await rewriteWorkspaceUnoolSubdomainUrl(workspaceId, cfg.link_url)
        : undefined);

    // AI classification
    const recentReplies = await lexicalEntropyGuard.getRecentReplies(`threads:${workspaceId}`, 15);
    const classified = await automation.classifyAndGenerateReply(
      {
        commentId: replyId,
        mediaId: params.postId || '',
        text: replyText,
        username: params.replierId || '',
        timestamp: new Date().toISOString(),
      },
      postContext,
      {
        platform: 'threads',
        eventType: params.eventType,
        enabled: cfg?.enabled ?? true,
        autoReplyPositive: true,
        autoReplyQuestions: true,
        autoReplyLinkRequests: true,
        autoReplyPurchaseIntent: true,
        linkUrl: effectiveLinkUrl,
        promotionalSubdomainUrl: promotionalSubdomainUrl || null,
        brandName: connection.username || null,
        customInstructions: cfg?.custom_instructions || undefined,
        brandPersona: cfg?.brand_persona || undefined,
        dmKnowledgeBase: cfg?.dm_knowledge_base || undefined,
        flagNegative: cfg?.flag_negative ?? true,
        flagSpam: cfg?.flag_spam ?? true,
        maxRepliesPerHour: cfg?.max_replies_per_hour ?? 30,
        jitterMinSeconds: 25,
        jitterMaxSeconds: 120,
        threadChainingEnabled: cfg?.thread_chaining_enabled ?? cfg?.threadChainingEnabled ?? true,
        aiConfidenceThreshold: cfg?.ai_confidence_threshold ?? 0,
        autoStopOnLowQuality: cfg?.auto_stop_on_low_quality ?? true,
        responseLanguage: cfg?.response_language || undefined,
        responseStyle: cfg?.response_style || undefined,
        writingScript: cfg?.writing_script || undefined,
        requireFollowForDm: false,
      },
      recentReplies
    );

    const autoHideSpam = cfg?.auto_hide_spam ?? cfg?.autoHideSpam ?? true;
    const flagNegative = cfg?.flag_negative ?? cfg?.flagNegative ?? true;
    const flagSpam = cfg?.flag_spam ?? cfg?.flagSpam ?? true;

    classified.shouldFlagForReview = resolveCommentReviewFlag(classified, {
      flagNegative,
      flagSpam,
    });
    trackPromotionalCommentEvent({
      event: 'comment_promotional_classified',
      workspaceId,
      platform: 'threads',
      mediaId: params.postId,
      commentId: replyId,
      promotionalLink: classified.promotionalLink,
    });

    // Spam → hide and skip (must run BEFORE !shouldAutoReply early return because spam always has shouldAutoReply=false)
    if (classified.classification === 'spam' && autoHideSpam) {
      try {
        await threadsAdapter.hideReply(accessToken, replyId, true);
        logger.info('Threads spam reply hidden', { replyId });
      } catch (hideErr) {
        logger.warn('Failed to hide Threads spam reply', { replyId, error: hideErr });
      }
      await upsertReplyLog(workspaceId, params, classified, null, false);
      await markJobSent(workspaceId, jobType, replyId);
      return NextResponse.json({ success: true, action: 'spam_hidden' });
    }

    // User-configured Custom Comment Reply Templates (positive & link_request)
    const eligibleForCustomTemplate = shouldUseCustomCommentTemplate({
      classification: classified.classification,
      customCommentRepliesEnabled: effectiveCustomTemplates.enabled,
      customCommentReplyTemplates: effectiveCustomTemplates.templates,
      autoReplyPositive: true,
      autoReplyLinkRequests: true,
    });
    const pickedCustomTemplate = eligibleForCustomTemplate
      ? pickRandomCustomCommentTemplate(effectiveCustomTemplates.templates, recentReplies)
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

    if (!classified.shouldAutoReply || !classified.suggestedReply || classified.suggestedReply === 'SKIP') {
      logger.info('Threads AI: reply does not need auto-reply', { replyId, classification: classified.classification });
      await upsertReplyLog(workspaceId, params, classified, null, false);
      await markJobSent(workspaceId, jobType, replyId);
      return NextResponse.json({ success: true, action: 'skipped_by_policy' });
    }

    // Clamp to 500 chars (Threads hard limit) then sanitize
    let finalReply = clampThreadsText(classified.suggestedReply);
    finalReply = ContentGuard.sanitizeOutput(finalReply);
    finalReply = clampThreadsText(finalReply);
    pendingClassified = classified;
    pendingFinalReply = finalReply;

    const isFactualAnswer =
      classified.classification === 'question' ||
      classified.classification === 'purchase_intent' ||
      Boolean(classified.promotionalLink?.shared);
    if (
      !usingCustomTemplate &&
      lexicalEntropyGuard.isTooSimilar(finalReply, recentReplies, {
        allowedSharedFactsText: postContext || undefined,
        isFactualAnswer,
      })
    ) {
      const errorMsg = 'Generated reply too similar to recent replies — flagged for review';
      await markDeadLetter(workspaceId, jobType, replyId, errorMsg, params);
      return NextResponse.json({ success: true, flagged: true });
    }

    // Post reply — reply to the inbound replyId (the comment/mention targeting us)
    await threadsAdapter.postReply(accessToken, replyId, finalReply);

    await markJobSent(workspaceId, jobType, replyId);
    await upsertReplyLog(workspaceId, params, classified, finalReply, true);
    await velocityThrottle.recordReply(`threads:${workspaceId}`);
    lexicalEntropyGuard.recordReply(`threads:${workspaceId}`, finalReply);
    trackPromotionalCommentEvent({
      event: 'comment_promotional_reply_sent',
      workspaceId,
      platform: 'threads',
      mediaId: params.postId,
      commentId: replyId,
      promotionalLink: classified.promotionalLink,
    });

    // Non-blocking Audience Vault CRM ingestion for Threads participants
    if (params.replierId) {
      void import('@/lib/services/automation/leadCapture')
        .then(({ upsertWorkspaceContact }) =>
          upsertWorkspaceContact({
            workspaceId,
            platform: 'threads',
            platformUserId: params.replierId!,
            incrementComments: true,
            intentScore: classified.leadScore >= 2 ? 65 : 25,
          })
        )
        .catch(() => {});
    }

    logger.info('Threads reply sent', { replyId, eventType });
    return NextResponse.json({ success: true });
  } catch (jobErr) {
    const errorMsg = jobErr instanceof Error ? jobErr.message : String(jobErr);
    logger.error('Threads outbound job failed', { jobId, jobType, replyId, error: errorMsg });
    void reportOperationalErrorToAdminAudit({
      provider: 'threads',
      platform: 'threads',
      service: `threads_outbound_${jobType}`,
      workspaceId,
      connectionId: connection.id,
      rawError: jobErr,
    });
    if (pendingClassified) {
      await upsertReplyLog(
        workspaceId,
        params,
        {
          ...pendingClassified,
          shouldFlagForReview: true,
          reasoning: `Reply delivery failed: ${errorMsg}`,
        },
        pendingFinalReply,
        false,
        'failed'
      );
    }
    if (currentRetry >= (existingJob?.max_retries || 3)) {
      await markDeadLetter(workspaceId, jobType, replyId, errorMsg, params);
    } else {
      await supabaseAdmin.from('threads_outbound_jobs')
        .update({ status: 'queued', last_error: errorMsg, updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId).eq('job_type', jobType).eq('target_id', replyId);
    }
    return NextResponse.json({ error: errorMsg }, { status: 500 });
  }
}

async function resolveThreadsPostContext(
  accessToken: string,
  params: ThreadsOutboundJobParams
): Promise<{ postContext: string; candidateMediaIds: string[] }> {
  const inlineContext = params.postContextText?.trim() || '';
  let rootPostId = params.rootPostId || (params.eventType === 'reply' ? params.postId : undefined);
  let parentReplyId = params.parentReplyId;

  const triedIds = new Set<string>();
  const contextParts: string[] = [];

  if (typeof threadsAdapter.getMediaContext === 'function') {
    // Discover parent/root IDs from the inbound reply/mention if webhook payload omitted them
    if (!rootPostId && !parentReplyId) {
      triedIds.add(params.replyId);
      const inboundCtx = await threadsAdapter.getMediaContext(accessToken, params.replyId);
      if (inboundCtx?.rootPostId) rootPostId = inboundCtx.rootPostId;
      if (inboundCtx?.repliedToId) parentReplyId = inboundCtx.repliedToId;
    }

    const idsToFetch: Array<{ kind: 'root' | 'parent'; id: string }> = [];
    if (rootPostId && rootPostId !== params.replyId && !triedIds.has(rootPostId)) {
      idsToFetch.push({ kind: 'root', id: rootPostId });
      triedIds.add(rootPostId);
    }
    if (
      parentReplyId &&
      parentReplyId !== params.replyId &&
      parentReplyId !== rootPostId &&
      !triedIds.has(parentReplyId)
    ) {
      idsToFetch.push({ kind: 'parent', id: parentReplyId });
      triedIds.add(parentReplyId);
    }

    if (idsToFetch.length > 0) {
      const fetched = await Promise.all(
        idsToFetch.map(async (entry) => ({
          kind: entry.kind,
          ctx: await threadsAdapter.getMediaContext(accessToken, entry.id),
        }))
      );
      for (const item of fetched) {
        const text = item.ctx?.text?.trim();
        if (!text) continue;
        const author = item.ctx?.username?.trim() ? ` by @${item.ctx.username.trim()}` : '';
        if (item.kind === 'root') {
          contextParts.push(`Original Threads post${author}: "${text}"`);
        } else {
          contextParts.push(`Parent comment${author}: "${text}"`);
        }
      }
    }

    // Fallback to params.postId when neither rootPostId nor parentReplyId yielded text
    if (
      contextParts.length === 0 &&
      params.postId &&
      params.postId !== params.replyId &&
      !triedIds.has(params.postId)
    ) {
      const postCtx = await threadsAdapter.getMediaContext(accessToken, params.postId);
      const text = postCtx?.text?.trim();
      if (text) {
        const author = postCtx?.username?.trim() ? ` by @${postCtx.username.trim()}` : '';
        contextParts.push(`Original Threads post${author}: "${text}"`);
      }
    }
  }

  let resolved = contextParts.length > 0 ? contextParts.join('\n') : inlineContext;

  // DB fallback for creator's own Threads posts if API lookup returned nothing
  const lookupPostId = rootPostId || params.postId;
  if (!resolved && lookupPostId) {
    try {
      const { data: platformPost } = await supabaseAdmin
        .from('platform_posts')
        .select('post_variant_id')
        .eq('platform_post_id', lookupPostId)
        .limit(1)
        .maybeSingle();

      if (platformPost?.post_variant_id) {
        const { data: variant } = await supabaseAdmin
          .from('post_variants')
          .select('adapted_content')
          .eq('id', platformPost.post_variant_id)
          .maybeSingle();
        if (typeof variant?.adapted_content === 'string' && variant.adapted_content.trim()) {
          resolved = `Original Threads post: "${variant.adapted_content.trim()}"`;
        }
      }
    } catch (dbErr) {
      logger.debug('Threads DB post context fallback failed', {
        lookupPostId,
        error: dbErr instanceof Error ? dbErr.message : String(dbErr),
      });
    }
  }

  const candidateMediaIds = Array.from(
    new Set(
      [rootPostId, params.postId, parentReplyId]
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter(Boolean)
    )
  );

  return { postContext: resolved.slice(0, 1200), candidateMediaIds };
}

async function markJobSent(workspaceId: string, jobType: string, targetId: string) {
  await supabaseAdmin.from('threads_outbound_jobs')
    .update({ status: 'sent', completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('job_type', jobType).eq('target_id', targetId);
}

async function markDeadLetter(
  workspaceId: string,
  jobType: string,
  targetId: string,
  reason: string,
  params: ThreadsOutboundJobParams
) {
  await supabaseAdmin.from('threads_outbound_jobs').upsert({
    workspace_id: workspaceId,
    job_type: jobType,
    target_id: targetId,
    status: 'needs_review',
    last_error: reason,
    payload: params as unknown as Record<string, unknown>,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'workspace_id,job_type,target_id' });
  logger.error('Threads outbound job dead-lettered', { workspaceId, jobType, targetId, reason });
}

async function upsertReplyLog(
  workspaceId: string,
  params: ThreadsOutboundJobParams,
  classified: { classification?: string; confidence?: number; reasoning?: string; suggestedReply?: string; shouldFlagForReview?: boolean },
  finalReply: string | null,
  autoReplied: boolean,
  deliveryStatusOverride?: 'sent' | 'skipped' | 'failed'
) {
  const now = new Date().toISOString();
  const corePayload = {
    workspace_id: workspaceId,
    threads_user_id: params.threadsUserId,
    reply_id: params.replyId,
    post_id: params.postId || null,
    replier_id: params.replierId || null,
    reply_text: params.replyText || null,
    event_type: params.eventType,
    classification: classified.classification || null,
    confidence: classified.confidence || null,
    suggested_reply: finalReply || classified.suggestedReply || null,
    reasoning: classified.reasoning || null,
    auto_replied: autoReplied,
    delivery_status: deliveryStatusOverride || (autoReplied ? 'sent' : 'skipped'),
    reply_sent_at: autoReplied ? now : null,
    created_at: now,
  };

  let { error } = await supabaseAdmin.from('threads_reply_logs').upsert(
    {
      ...corePayload,
      flagged_for_review: classified.shouldFlagForReview ?? false,
      updated_at: now,
    },
    { onConflict: 'reply_id' }
  );

  if (error && (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('column'))) {
    const retry = await supabaseAdmin
      .from('threads_reply_logs')
      .upsert(corePayload, { onConflict: 'reply_id' });
    error = retry.error;
  }

  if (error) {
    logger.error('Failed to upsert threads_reply_logs', {
      replyId: params.replyId,
      errorMessage: error.message || String(error),
    });
  }
}
