import { NextRequest, NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  getOrDefaultServerConfig,
  listChannelConfigs,
  retrieveCommunityContext,
} from '@/lib/services/discord-ai/communityContextEngine';
import { generateGroundedDiscordResponse } from '@/lib/services/discord-ai/responseGenerator';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Verifies Discord Ed25519 HTTP Interaction signature using Web Crypto API
 * (Cloudflare Workers compatible — no native Node modules needed).
 */
export async function verifyDiscordInteractionSignature(
  rawBody: string,
  signatureHex: string | null,
  timestamp: string | null,
  publicKeyHex: string
): Promise<boolean> {
  if (!signatureHex || !timestamp || !publicKeyHex) return false;
  const sigBytes = hexToBytes(signatureHex);
  const keyBytes = hexToBytes(publicKeyHex);
  if (!sigBytes || !keyBytes || keyBytes.length !== 32) return false;

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyBytes.buffer as ArrayBuffer,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    const data = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify(
      { name: 'Ed25519' },
      cryptoKey,
      sigBytes.buffer as ArrayBuffer,
      data
    );
  } catch (err) {
    logger.warn('Discord Ed25519 signature verification failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

// POST /api/webhooks/discord — Discord HTTP Interactions endpoint
// Supports PING (type 1), /ask (Community Assistant), and /ai-optout (member opt-out)
export async function POST(request: NextRequest) {
  const publicKey = (config.DISCORD_PUBLIC_KEY || process.env.DISCORD_PUBLIC_KEY || '').trim();
  if (!publicKey) {
    return NextResponse.json(
      { error: 'DISCORD_PUBLIC_KEY is not configured' },
      { status: 503 }
    );
  }

  const rawBody = await request.text();
  const signature = request.headers.get('x-signature-ed25519');
  const timestamp = request.headers.get('x-signature-timestamp');

  const isValid = await verifyDiscordInteractionSignature(rawBody, signature, timestamp, publicKey);
  if (!isValid) {
    return NextResponse.json({ error: 'Invalid request signature' }, { status: 401 });
  }

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  // Discord PING verification handshake
  if (payload.type === 1) {
    return NextResponse.json({ type: 1 }, { status: 200 });
  }

  // Slash commands (APPLICATION_COMMAND = type 2)
  if (payload.type === 2) {
    const commandName = String(payload.data?.name || '').toLowerCase();
    const guildId = typeof payload.guild_id === 'string' ? payload.guild_id : '';
    const channelId = typeof payload.channel_id === 'string' ? payload.channel_id : '';
    const user = payload.member?.user || payload.user || {};
    const userId = String(user.id || '');
    const username = String(user.username || 'member');

    // Look up workspace owning this guild
    const { data: cfgRow } = await supabaseAdmin
      .from('discord_ai_configs')
      .select('workspace_id')
      .eq('guild_id', guildId)
      .eq('enabled', true)
      .limit(1)
      .maybeSingle();

    if (!cfgRow?.workspace_id) {
      return NextResponse.json({
        type: 4,
        data: {
          content: 'Discord AI is not currently enabled for this server.',
          flags: 64, // Ephemeral
        },
      });
    }

    const workspaceId = String(cfgRow.workspace_id);

    if (commandName === 'ai-optout' || commandName === 'optout') {
      await supabaseAdmin.from('discord_member_opt_outs').upsert(
        {
          workspace_id: workspaceId,
          guild_id: guildId,
          discord_user_id: userId,
          discord_username: username,
          reason: 'slash_command',
          opted_out_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id,guild_id,discord_user_id' }
      );
      return NextResponse.json({
        type: 4,
        data: {
          content: 'You have been opted out of AI-directed replies in this server. Standard community moderation still applies.',
          flags: 64,
        },
      });
    }

    if (commandName === 'ask') {
      const options = Array.isArray(payload.data?.options) ? payload.data.options : [];
      const questionOpt = options.find((o: any) => o.name === 'question');
      const questionText = String(questionOpt?.value || '').trim();
      if (!questionText) {
        return NextResponse.json({
          type: 4,
          data: { content: 'Please provide a question to ask the Community Assistant.', flags: 64 },
        });
      }

      const [serverConfig, chConfigs] = await Promise.all([
        getOrDefaultServerConfig(workspaceId, guildId),
        listChannelConfigs(workspaceId, guildId),
      ]);
      const channelConfig = chConfigs.find((c) => c.channel_id === channelId) || null;
      const authorizedChannelIds = new Set(
        chConfigs.filter((c) => c.context_authorized).map((c) => c.channel_id)
      );

      if (!serverConfig.community_assistant_enabled) {
        return NextResponse.json({
          type: 4,
          data: { content: 'The Community Assistant feature is currently disabled for this server.', flags: 64 },
        });
      }

      const context = await retrieveCommunityContext({
        workspaceId,
        guildId,
        channelId,
        query: questionText,
        serverConfig,
        channelConfig,
        authorizedChannelIds,
      });

      const gen = await generateGroundedDiscordResponse({
        message: {
          id: String(payload.id || Date.now()),
          channelId,
          guildId,
          content: questionText,
          timestamp: new Date().toISOString(),
          type: 0,
          authorId: userId,
          authorUsername: username,
          authorDisplayName: username,
          isBot: false,
          hasAttachments: false,
          hasEmbeds: false,
          jumpUrl: null,
        },
        classification: {
          intent: 'assistant_query',
          isQuestion: true,
          isAutomationEligible: true,
          isModerationRelevant: false,
          isSpamSuspected: false,
          requiresContextRetrieval: true,
          requiresHumanReview: false,
          topic: questionText.slice(0, 60),
          classificationConfidence: 0.9,
        },
        serverConfig,
        channelConfig,
        context,
      });

      return NextResponse.json({
        type: 4,
        data: {
          content:
            gen.shouldAct && gen.responseText
              ? gen.responseText
              : 'I could not find verified information for that question in the authorized community sources.',
        },
      });
    }
  }

  return NextResponse.json({
    type: 4,
    data: { content: 'Unsupported Discord interaction.', flags: 64 },
  });
}
