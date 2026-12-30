import { supabaseAdmin } from '@/lib/supabase/admin';
import { discordAdapter } from '@/lib/platforms/DiscordAdapter';
import {
  resolveEffectiveMode,
  type DiscordAIConfig,
  type DiscordChannelAIConfig,
  type NormalizedDiscordEventMessage,
} from './types';
import { validateResponseSafety } from './safetyLayer';

export async function handleMemberJoinOnboarding(params: {
  workspaceId: string;
  guildId: string;
  channelId: string;
  connectionId?: string | null;
  message: NormalizedDiscordEventMessage;
  serverConfig: DiscordAIConfig;
  channelConfig?: DiscordChannelAIConfig | null;
}): Promise<{ action: string; responseId?: string; published?: boolean }> {
  const { workspaceId, guildId, channelId, connectionId, message, serverConfig, channelConfig } =
    params;

  if (!serverConfig.enabled || !serverConfig.onboarding_enabled) {
    return { action: 'onboarding_disabled' };
  }

  const targetChannelId = serverConfig.welcome_channel_id || channelId;
  const communityName = serverConfig.community_name || serverConfig.guild_name || 'our community';

  let welcomeBody = (serverConfig.welcome_message_template || '').trim();
  if (!welcomeBody) {
    const channelHints = (serverConfig.recommended_channels || [])
      .map((c) => `• <#${c.channelId}> — ${c.purpose || c.label}`)
      .join('\n');
    const linkHints = (serverConfig.onboarding_links || [])
      .map((l) => `• ${l.label}: ${l.url}`)
      .join('\n');
    welcomeBody = [
      `Welcome to **${communityName}**, <@${message.authorId}>!`,
      serverConfig.community_purpose ? serverConfig.community_purpose : '',
      channelHints ? `\nRecommended channels:\n${channelHints}` : '',
      linkHints ? `\nUseful links:\n${linkHints}` : '',
      serverConfig.allowed_content || serverConfig.restricted_content
        ? '\nPlease review our community rules before posting. Reply `!ai-optout` anytime to pause AI responses directed at you.'
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  } else {
    welcomeBody = welcomeBody
      .replace(/\{username\}/gi, message.authorDisplayName)
      .replace(/\{mention\}/gi, `<@${message.authorId}>`)
      .replace(/\{community\}/gi, communityName);
  }

  const safety = validateResponseSafety(welcomeBody);
  if (!safety.safe) {
    return { action: 'onboarding_safety_blocked' };
  }

  const mode = resolveEffectiveMode(serverConfig, channelConfig);
  let approvalStatus: 'auto_published' | 'pending' | 'monitoring_only' | 'failed' = 'pending';
  let publishedMessageId: string | null = null;
  let errorMessage: string | null = null;

  if (mode === 'monitoring') {
    approvalStatus = 'monitoring_only';
  } else if (mode === 'auto') {
    const sendRes = await discordAdapter.sendChannelMessage(targetChannelId, {
      content: safety.sanitizedText,
      guildId,
    });
    if (sendRes.ok) {
      approvalStatus = 'auto_published';
      publishedMessageId = sendRes.message.id;
    } else {
      approvalStatus = 'failed';
      errorMessage = sendRes.error;
    }
  }

  const { data } = await supabaseAdmin
    .from('discord_ai_responses')
    .upsert(
      {
        workspace_id: workspaceId,
        guild_id: guildId,
        channel_id: targetChannelId,
        connection_id: connectionId || null,
        discord_message_id: message.id,
        author_id: message.authorId,
        author_username: message.authorUsername,
        original_message: `Member joined: ${message.authorDisplayName}`,
        message_jump_url: message.jumpUrl,
        response_type: 'onboarding_welcome',
        generated_response: safety.sanitizedText,
        citations: [],
        confidence: 1.0,
        grounding_score: 1.0,
        safety_flags: safety.flags,
        approval_status: approvalStatus,
        published_message_id: publishedMessageId,
        model_used: 'onboarding_template',
        error_message: errorMessage,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id,discord_message_id' }
    )
    .select('id')
    .single();

  return {
    action: approvalStatus,
    responseId: data?.id ? String(data.id) : undefined,
    published: approvalStatus === 'auto_published',
  };
}
