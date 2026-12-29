import { supabaseAdmin } from '@/lib/supabase/admin';
import { discordAdapter, type DiscordStreamMessage } from '@/lib/platforms/DiscordAdapter';
import { queueService, type DiscordAIJobParams } from '@/lib/services/QueueService';
import { logger } from '@/lib/logger';
import {
  getOrDefaultServerConfig,
  listChannelConfigs,
  retrieveCommunityContext,
} from './communityContextEngine';
import { runDeterministicFilter, classifyDiscordMessage } from './messageClassifier';
import { generateGroundedDiscordResponse } from './responseGenerator';
import { analyzeAndRecordModeration } from './moderationEngine';
import { handleMemberJoinOnboarding } from './onboardingEngine';
import { reconcileUnansweredQuestions } from './intelligenceEngine';
import { detectMissingMessageContentIntent } from './safetyLayer';
import {
  isFeatureEnabledForChannel,
  resolveEffectiveMode,
  type NormalizedDiscordEventMessage,
} from './types';

function toNormalizedEventMessage(m: DiscordStreamMessage): NormalizedDiscordEventMessage {
  return {
    id: m.id,
    channelId: m.channelId,
    guildId: m.guildId,
    content: m.content,
    timestamp: m.timestamp,
    type: m.type,
    authorId: m.author.id,
    authorUsername: m.author.username,
    authorDisplayName: m.author.displayName,
    isBot: m.author.isBot,
    hasAttachments: m.attachments.length > 0,
    hasEmbeds: m.embeds.length > 0,
    jumpUrl: m.jumpUrl,
    referencedMessageId: m.referencedMessage?.id || null,
    referencedMessageAuthor: m.referencedMessage?.authorName || null,
    referencedMessageContent: m.referencedMessage?.content || null,
  };
}

export interface ProcessEventResult {
  status: 'processed' | 'skipped' | 'duplicate' | 'failed';
  action: string;
  skipReason?: string;
  responseId?: string;
  moderationEventId?: string;
  published?: boolean;
  error?: string;
}

export async function processDiscordMessageEvent(
  params: DiscordAIJobParams & {
    recentMessages?: DiscordStreamMessage[];
    botUserId?: string | null;
    dryRun?: boolean;
  }
): Promise<ProcessEventResult> {
  const startedAt = Date.now();
  const { workspaceId, guildId, channelId, message, connectionId, dryRun } = params;
  const parentChannelId = params.parentChannelId || null;

  // 1. Idempotency claim in discord_ai_processing_logs (skip if not dryRun and already claimed)
  if (!dryRun) {
    const { data: existing } = await supabaseAdmin
      .from('discord_ai_processing_logs')
      .select('id, processing_status')
      .eq('workspace_id', workspaceId)
      .eq('discord_message_id', message.id)
      .maybeSingle();
    if (existing) {
      return { status: 'duplicate', action: 'already_processed' };
    }
  }

  // 2. Load tenant-isolated server config & channel config
  const [serverConfig, allChannelConfigs] = await Promise.all([
    getOrDefaultServerConfig(workspaceId, guildId),
    listChannelConfigs(workspaceId, guildId),
  ]);

  const channelConfig =
    allChannelConfigs.find((c) => c.channel_id === channelId) ||
    (parentChannelId ? allChannelConfigs.find((c) => c.channel_id === parentChannelId) : null) ||
    null;

  const authorizedChannelIds = new Set(
    allChannelConfigs.filter((c) => c.context_authorized).map((c) => c.channel_id)
  );

  const recordLog = async (patch: Record<string, unknown>) => {
    if (dryRun) return;
    await supabaseAdmin.from('discord_ai_processing_logs').upsert(
      {
        workspace_id: workspaceId,
        guild_id: guildId,
        channel_id: channelId,
        discord_message_id: message.id,
        author_id: message.authorId,
        author_username: message.authorUsername,
        message_excerpt: (message.content || '').slice(0, 280),
        latency_ms: Date.now() - startedAt,
        updated_at: new Date().toISOString(),
        ...patch,
      },
      { onConflict: 'workspace_id,discord_message_id' }
    );
  };

  if (!dryRun && (!serverConfig.enabled || !channelConfig?.ai_enabled)) {
    await recordLog({ processing_status: 'skipped', skip_reason: 'ai_disabled_for_server_or_channel' });
    return { status: 'skipped', action: 'none', skipReason: 'ai_disabled_for_server_or_channel' };
  }

  // 3. Fast deterministic filter (bots, self-bot, empty, greetings, opt-out cmds, member joins)
  let botUserId: string | null = params.botUserId ?? null;
  if (params.botUserId === undefined) {
    const botInfo = await discordAdapter.fetchBotUser().catch(() => null);
    botUserId = botInfo && botInfo.ok ? botInfo.user.id : null;
  }

  const filter = runDeterministicFilter(message, botUserId);

  if (filter.isMemberJoin) {
    const ob = await handleMemberJoinOnboarding({
      workspaceId,
      guildId,
      channelId,
      connectionId,
      message,
      serverConfig,
      channelConfig,
    });
    await recordLog({
      processing_status: 'processed',
      detected_intent: 'member_join',
      selected_action: ob.action,
    });
    return { status: 'processed', action: ob.action, responseId: ob.responseId, published: ob.published };
  }

  if (filter.isOptOutCommand) {
    if (!dryRun) {
      await supabaseAdmin.from('discord_member_opt_outs').upsert(
        {
          workspace_id: workspaceId,
          guild_id: guildId,
          discord_user_id: message.authorId,
          discord_username: message.authorUsername,
          reason: 'member_command',
          opted_out_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id,guild_id,discord_user_id' }
      );
    }
    await recordLog({
      processing_status: 'processed',
      detected_intent: 'command',
      selected_action: 'member_opted_out',
    });
    return { status: 'processed', action: 'member_opted_out' };
  }

  if (filter.isOptInCommand) {
    if (!dryRun) {
      await supabaseAdmin
        .from('discord_member_opt_outs')
        .delete()
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .eq('discord_user_id', message.authorId);
    }
    await recordLog({
      processing_status: 'processed',
      detected_intent: 'command',
      selected_action: 'member_opted_in',
    });
    return { status: 'processed', action: 'member_opted_in' };
  }

  if (!filter.eligibleForProcessing) {
    await recordLog({
      processing_status: 'skipped',
      skip_reason: filter.skipReason || 'ineligible',
      detected_intent: filter.heuristicClassification?.intent || 'unrelated',
    });
    return { status: 'skipped', action: 'none', skipReason: filter.skipReason };
  }

  // 4. Intent classification (structured LLM only when warranted)
  const { classification, modelUsed } = await classifyDiscordMessage(message, serverConfig, filter);

  // 5. Fetch recent channel history once if needed for moderation repeat check or context
  let recentMessages = params.recentMessages;
  if (!recentMessages && (classification.requiresContextRetrieval || filter.heuristicModerationSuspect)) {
    const histRes = await discordAdapter.fetchChannelMessages(channelId, {
      guildId,
      limit: Math.max(15, serverConfig.context_window_messages || 12),
    });
    recentMessages = histRes.ok ? histRes.messages : [];
  }
  const recentList = recentMessages || [];
  const recentAuthorMessages = recentList
    .filter((m) => m.id !== message.id && m.author.id === message.authorId)
    .map((m) => ({ content: m.content, timestamp: m.timestamp }));

  // 6. AI Moderation (runs even if member opted out of AI replies!)
  let moderationEventId: string | undefined;
  if (isFeatureEnabledForChannel('moderation_enabled', serverConfig, channelConfig) && !dryRun) {
    const modRes = await analyzeAndRecordModeration({
      workspaceId,
      guildId,
      channelId,
      connectionId,
      message,
      serverConfig,
      recentAuthorMessages,
      forceLlmCheck:
        filter.heuristicModerationSuspect ||
        classification.isModerationRelevant ||
        classification.isSpamSuspected,
    });
    if (modRes.flagged) {
      moderationEventId = modRes.eventId;
      await recordLog({
        processing_status: 'processed',
        detected_intent: classification.intent,
        classification,
        selected_action: modRes.autoDeleted ? 'moderation_auto_deleted' : 'moderation_flagged',
        model_used: modelUsed,
      });
      return {
        status: 'processed',
        action: modRes.autoDeleted ? 'moderation_auto_deleted' : 'moderation_flagged',
        moderationEventId,
      };
    }
  }

  // 7. Member opt-out stops AI-directed replies while keeping moderation active
  const { data: optOutRow } = await supabaseAdmin
    .from('discord_member_opt_outs')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('guild_id', guildId)
    .eq('discord_user_id', message.authorId)
    .maybeSingle();

  if (optOutRow) {
    await recordLog({
      processing_status: 'skipped',
      skip_reason: 'member_opted_out',
      detected_intent: classification.intent,
      classification,
      model_used: modelUsed,
    });
    return { status: 'skipped', action: 'none', skipReason: 'member_opted_out' };
  }

  // 8. Check if message deserves a response
  const isQuestionOrHelp =
    classification.isQuestion ||
    classification.intent === 'question' ||
    classification.intent === 'help_request' ||
    classification.intent === 'assistant_query';

  if (!isQuestionOrHelp || !classification.isAutomationEligible) {
    await recordLog({
      processing_status: 'skipped',
      skip_reason: 'not_a_question_or_automation_eligible',
      detected_intent: classification.intent,
      classification,
      model_used: modelUsed,
    });
    return { status: 'skipped', action: 'none', skipReason: 'not_a_question_or_automation_eligible' };
  }

  // 9. Human takeover check (skip auto-reply while human moderator is active)
  if (!dryRun && channelConfig?.human_takeover_until) {
    if (new Date(channelConfig.human_takeover_until).getTime() > Date.now()) {
      await recordLog({
        processing_status: 'skipped',
        skip_reason: 'human_takeover_active',
        detected_intent: classification.intent,
        classification,
      });
      return { status: 'skipped', action: 'none', skipReason: 'human_takeover_active' };
    }
  }

  // 10. Per-server & per-channel hourly rate limits
  const effectiveMode = resolveEffectiveMode(serverConfig, channelConfig);
  if (!dryRun && effectiveMode === 'auto') {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const [srvCount, chCount] = await Promise.all([
      supabaseAdmin
        .from('discord_ai_processing_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .eq('selected_action', 'auto_published')
        .gte('created_at', oneHourAgo),
      supabaseAdmin
        .from('discord_ai_processing_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .eq('channel_id', channelId)
        .eq('selected_action', 'auto_published')
        .gte('created_at', oneHourAgo),
    ]);
    if (
      (srvCount.count || 0) >= serverConfig.max_replies_per_hour_server ||
      (chCount.count || 0) >= serverConfig.max_replies_per_hour_channel
    ) {
      await recordLog({
        processing_status: 'skipped',
        skip_reason: 'rate_limit_exceeded',
        detected_intent: classification.intent,
        classification,
      });
      return { status: 'skipped', action: 'none', skipReason: 'rate_limit_exceeded' };
    }
  }

  // 11. Tenant-isolated RAG context retrieval
  const context = await retrieveCommunityContext({
    workspaceId,
    guildId,
    channelId,
    query: message.content,
    serverConfig,
    channelConfig,
    recentMessages: recentList,
    authorizedChannelIds,
  });

  // 12. Generate grounded, safety-validated response
  const generated = await generateGroundedDiscordResponse({
    message,
    classification,
    serverConfig,
    channelConfig,
    context,
    forbiddenSecrets: [
      process.env.DISCORD_BOT_TOKEN || '',
      process.env.GROQ_API_KEY || '',
      process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    ].filter(Boolean),
  });

  if (!generated.shouldAct) {
    // Track as unanswered question if AI couldn't answer and detection is enabled
    if (
      !dryRun &&
      generated.skipReason !== 'already_answered_by_human' &&
      isFeatureEnabledForChannel('unanswered_detection_enabled', serverConfig, channelConfig)
    ) {
      await supabaseAdmin.from('discord_unanswered_questions').upsert(
        {
          workspace_id: workspaceId,
          guild_id: guildId,
          channel_id: channelId,
          connection_id: connectionId || null,
          discord_message_id: message.id,
          author_id: message.authorId,
          author_username: message.authorUsername,
          question_text: message.content.slice(0, 1500),
          question_summary: classification.topic || message.content.slice(0, 120),
          message_jump_url: message.jumpUrl,
          asked_at: message.timestamp,
          status: 'awaiting_response',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id,discord_message_id' }
      );
    }

    await recordLog({
      processing_status: 'skipped',
      skip_reason: generated.skipReason || 'no_response_needed',
      detected_intent: classification.intent,
      classification,
      confidence: generated.confidence,
      model_used: generated.modelUsed,
    });
    return { status: 'skipped', action: 'none', skipReason: generated.skipReason };
  }

  // 13. Apply operating mode + confidence gate
  const meetsConfidence = generated.confidence >= serverConfig.confidence_threshold;
  let approvalStatus: 'auto_published' | 'pending' | 'monitoring_only' | 'failed';
  let publishedMessageId: string | null = null;
  let errorMessage: string | null = null;

  if (dryRun) {
    return {
      status: 'processed',
      action: effectiveMode === 'auto' && meetsConfidence ? 'would_auto_publish' : 'would_suggest',
      skipReason: generated.responseText,
      published: false,
    };
  }

  if (effectiveMode === 'monitoring') {
    approvalStatus = 'monitoring_only';
  } else if (effectiveMode === 'auto' && meetsConfidence) {
    const sendRes = await discordAdapter.sendChannelMessage(channelId, {
      content: generated.responseText,
      replyToMessageId: message.id,
      guildId,
    });
    if (sendRes.ok) {
      approvalStatus = 'auto_published';
      publishedMessageId = sendRes.message.id;
    } else {
      approvalStatus = 'failed';
      errorMessage = sendRes.error;
    }
  } else {
    // Suggestion mode OR below confidence threshold -> queue for human approval
    approvalStatus = 'pending';
  }

  const { data: respRow, error: respErr } = await supabaseAdmin
    .from('discord_ai_responses')
    .upsert(
      {
        workspace_id: workspaceId,
        guild_id: guildId,
        channel_id: channelId,
        connection_id: connectionId || null,
        discord_message_id: message.id,
        author_id: message.authorId,
        author_username: message.authorUsername,
        original_message: message.content.slice(0, 2000),
        message_jump_url: message.jumpUrl,
        response_type: generated.responseType,
        generated_response: generated.responseText,
        citations: context.citations,
        confidence: generated.confidence,
        grounding_score: generated.groundingScore,
        safety_flags: generated.safetyFlags,
        approval_status: approvalStatus,
        published_message_id: publishedMessageId,
        model_used: generated.modelUsed,
        error_message: errorMessage,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,discord_message_id' }
    )
    .select('id')
    .single();

  if (respErr) {
    logger.error('Failed to persist discord_ai_responses row', {
      workspaceId,
      guildId,
      messageId: message.id,
      error: respErr.message,
    });
  }

  // Increment FAQ usage count if answered via FAQ
  if (approvalStatus === 'auto_published' && generated.responseType === 'faq_answer') {
    const faqCitation = context.citations.find((c) => c.sourceType === 'faq');
    if (faqCitation) {
      try {
        const { data: curFaq } = await supabaseAdmin
          .from('discord_faqs')
          .select('usage_count')
          .eq('id', faqCitation.id)
          .eq('workspace_id', workspaceId)
          .maybeSingle();
        await supabaseAdmin
          .from('discord_faqs')
          .update({
            usage_count: (curFaq?.usage_count || 0) + 1,
            last_used_at: new Date().toISOString(),
          })
          .eq('id', faqCitation.id)
          .eq('workspace_id', workspaceId);
      } catch {
        // Non-fatal counter update
      }
    }
  }

  // Update unanswered questions tracker
  if (isFeatureEnabledForChannel('unanswered_detection_enabled', serverConfig, channelConfig)) {
    const unansStatus =
      approvalStatus === 'auto_published'
        ? 'answered_by_ai'
        : approvalStatus === 'pending'
          ? 'suggested_available'
          : 'awaiting_response';
    await supabaseAdmin.from('discord_unanswered_questions').upsert(
      {
        workspace_id: workspaceId,
        guild_id: guildId,
        channel_id: channelId,
        connection_id: connectionId || null,
        discord_message_id: message.id,
        author_id: message.authorId,
        author_username: message.authorUsername,
        question_text: message.content.slice(0, 1500),
        question_summary: classification.topic || message.content.slice(0, 120),
        message_jump_url: message.jumpUrl,
        asked_at: message.timestamp,
        status: unansStatus,
        suggested_answer: generated.responseText,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,discord_message_id' }
    );
  }

  await recordLog({
    processing_status: approvalStatus === 'failed' ? 'failed' : 'processed',
    detected_intent: classification.intent,
    classification,
    selected_action: approvalStatus,
    confidence: generated.confidence,
    model_used: generated.modelUsed,
    error_message: errorMessage,
  });

  return {
    status: approvalStatus === 'failed' ? 'failed' : 'processed',
    action: approvalStatus,
    responseId: respRow?.id ? String(respRow.id) : undefined,
    published: approvalStatus === 'auto_published',
    error: errorMessage || undefined,
  };
}

/**
 * Polls AI-enabled Discord channels (and active threads) for a workspace/guild,
 * tracks cursors, checks privileged MESSAGE_CONTENT intent health, and dispatches
 * events via QStash (or bounded inline processing if QStash is unavailable).
 */
export async function syncWorkspaceDiscordAI(params: {
  workspaceId: string;
  guildId: string;
  preferInline?: boolean;
}): Promise<{
  ok: boolean;
  channelsScanned: number;
  messagesDiscovered: number;
  enqueued: number;
  processedInline: number;
  suggestionsCreated: number;
  autoPublished: number;
  missingMessageContentIntent: boolean;
  unansweredResolved: number;
  errors: string[];
}> {
  const { workspaceId, guildId, preferInline } = params;
  const serverConfig = await getOrDefaultServerConfig(workspaceId, guildId);
  if (!serverConfig.enabled) {
    return {
      ok: true,
      channelsScanned: 0,
      messagesDiscovered: 0,
      enqueued: 0,
      processedInline: 0,
      suggestionsCreated: 0,
      autoPublished: 0,
      missingMessageContentIntent: false,
      unansweredResolved: 0,
      errors: [],
    };
  }

  const allChannels = await listChannelConfigs(workspaceId, guildId);
  const enabledChannels = allChannels.filter((c) => c.ai_enabled);
  const botRes = await discordAdapter.fetchBotUser();
  const botUserId = botRes.ok ? botRes.user.id : null;

  let messagesDiscovered = 0;
  let enqueued = 0;
  let processedInline = 0;
  let suggestionsCreated = 0;
  let autoPublished = 0;
  let unansweredResolved = 0;
  let missingMessageContentIntent = false;
  const errors: string[] = [];

  const useQueue = !preferInline && queueService.isAvailable();

  for (const ch of enabledChannels) {
    const fetchRes = await discordAdapter.fetchChannelMessages(ch.channel_id, {
      guildId,
      limit: 25,
      ...(ch.last_processed_message_id ? { after: ch.last_processed_message_id } : {}),
    });

    if (!fetchRes.ok) {
      errors.push(`#${ch.channel_name || ch.channel_id}: ${fetchRes.error}`);
      continue;
    }

    if (detectMissingMessageContentIntent(fetchRes.messages)) {
      missingMessageContentIntent = true;
    }

    // Sort oldest -> newest so cursor advances deterministically
    const ordered = [...fetchRes.messages].sort((a, b) => {
      try {
        return BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0;
      } catch {
        return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
      }
    });

    // Reconcile unanswered questions whenever we have channel messages
    const rec = await reconcileUnansweredQuestions({
      workspaceId,
      guildId,
      channelId: ch.channel_id,
      messages: ordered,
      botUserId,
      serverConfig,
    });
    unansweredResolved += rec.resolvedCount;

    messagesDiscovered += ordered.length;
    const highestId = ordered.length > 0 ? ordered[ordered.length - 1].id : ch.last_processed_message_id;

    // When processing inline (manual sync or no queue), always process the 8 newest messages
    // so newer questions are never skipped while advancing the cursor past them.
    const messagesToProcess = useQueue ? ordered : ordered.slice(-8);

    for (const msg of messagesToProcess) {
      const jobPayload: DiscordAIJobParams = {
        jobId: `discord-ai-${workspaceId}-${msg.id}`,
        workspaceId,
        guildId,
        channelId: ch.channel_id,
        connectionId: ch.connection_id || null,
        message: toNormalizedEventMessage(msg),
        source: 'poll_sync',
      };

      if (useQueue) {
        const msgId = await queueService.enqueueDiscordAITask(jobPayload);
        if (msgId) {
          enqueued += 1;
          continue;
        }
      }

      const res = await processDiscordMessageEvent({
        ...jobPayload,
        recentMessages: ordered,
        botUserId,
      });
      processedInline += 1;
      if (res.action === 'pending') suggestionsCreated += 1;
      else if (res.action === 'auto_published') autoPublished += 1;
    }

    await supabaseAdmin
      .from('discord_channel_ai_configs')
      .update({
        last_processed_message_id: highestId,
        last_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('workspace_id', workspaceId)
      .eq('guild_id', guildId)
      .eq('channel_id', ch.channel_id);
  }

  logger.info('Completed Discord AI sync tick', {
    workspaceId,
    guildId,
    channelsScanned: enabledChannels.length,
    messagesDiscovered,
    enqueued,
    processedInline,
    suggestionsCreated,
    autoPublished,
    missingMessageContentIntent,
  });

  return {
    ok: errors.length === 0 || enabledChannels.length > errors.length,
    channelsScanned: enabledChannels.length,
    messagesDiscovered,
    enqueued,
    processedInline,
    suggestionsCreated,
    autoPublished,
    missingMessageContentIntent,
    unansweredResolved,
    errors,
  };
}
