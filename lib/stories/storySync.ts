import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import { InstagramCommentAutomation, type DmEvent } from '@/lib/services/InstagramCommentAutomation';
import { velocityThrottle } from '@/lib/services/automation/velocity';
import { processStoryReplyInbound } from './storyEngagement';

export interface StorySyncAccountSummary {
  connectionId: string;
  username: string | null;
  conversationsScanned: number;
  storyEventsFound: number;
  newEventsProcessed: number;
  repliesSent: number;
  flaggedCount: number;
  failedCount: number;
  subscribedFields: string[];
  hasMessagesWebhook: boolean;
  hasReactionsWebhook: boolean;
  apiError: string | null;
}

export interface StorySyncResult {
  ok: boolean;
  accountsChecked: number;
  conversationsScanned: number;
  storyEventsFound: number;
  newEventsProcessed: number;
  repliesSent: number;
  flaggedCount: number;
  failedCount: number;
  accounts: StorySyncAccountSummary[];
}

function sanitizeMetaApiError(raw: string): string {
  return (raw || 'Meta API error')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/access_token=[^&\s]+/gi, 'access_token=[REDACTED]')
    .slice(0, 260);
}

const META_REACTION_EMOJI_MAP: Record<string, string> = {
  love: '❤️',
  like: '👍',
  laugh: '😂',
  haha: '😂',
  smile: '😊',
  wow: '😮',
  sad: '😢',
  angry: '😡',
  other: '❤️',
};

function extractEmojiFromLocalizedStoryText(text: string): string | null {
  const trimmed = text.trim();
  const reactedMatch = trimmed.match(/reacted\s+(.+?)\s+to\s+your\s+story/i);
  if (reactedMatch?.[1]) return reactedMatch[1].trim();
  if (/\bliked\s+your\s+story\b/i.test(trimmed)) return '❤️';
  return null;
}

async function fetchConversationsWithFallback(params: {
  apiHost: string;
  apiVersion: string;
  accessToken: string;
  maxConversations: number;
}): Promise<{ conversations: any[]; error: string | null }> {
  const { apiHost, apiVersion, accessToken, maxConversations } = params;
  const fieldSets = [
    'id,updated_time,participants,messages.limit(12){id,message,from,created_time,story,attachments,reactions}',
    'id,updated_time,participants,messages.limit(12){id,message,from,created_time,story,attachments}',
    'id,updated_time,participants,messages.limit(12){id,message,from,created_time}',
  ];

  let lastError = 'Failed to fetch Instagram conversations';
  for (const fields of fieldSets) {
    const url = `${apiHost}/${apiVersion}/me/conversations?platform=instagram&limit=${maxConversations}&fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(accessToken)}`;
    try {
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        return {
          conversations: Array.isArray(json.data) ? json.data : [],
          error: null,
        };
      }
      const errText = await res.text().catch(() => '');
      lastError = `HTTP ${res.status}: ${sanitizeMetaApiError(errText)}`;
      // Only fall back to narrower fields on HTTP 400 invalid field errors
      if (res.status !== 400) {
        return { conversations: [], error: lastError };
      }
    } catch (err) {
      lastError = sanitizeMetaApiError(err instanceof Error ? err.message : String(err));
      return { conversations: [], error: lastError };
    }
  }

  return { conversations: [], error: lastError };
}

/**
 * Actively scans recent Instagram DM conversations across ALL connected accounts in the workspace
 * to detect Story reactions (emoji/hearts/native reactions) and Story replies that Meta webhooks
 * may have dropped or withheld, dispatches configured reactions/AI replies, logs them to
 * `instagram_dm_logs` (`trigger_surface = 'story_reply'`), and updates Story analytics.
 */
export async function syncWorkspaceStoryInteractions(
  workspaceId: string,
  options?: { maxConversationsPerAccount?: number; lookbackHours?: number }
): Promise<StorySyncResult> {
  const maxConversations = Math.min(Math.max(options?.maxConversationsPerAccount ?? 20, 1), 40);
  const lookbackHours = Math.min(Math.max(options?.lookbackHours ?? 48, 1), 168);
  const cutoffMs = Date.now() - lookbackHours * 60 * 60 * 1000;

  const { data: connections, error: connErr } = await supabaseAdmin
    .from('platform_connections')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('platform', 'instagram')
    .eq('status', 'connected');

  if (connErr || !connections || connections.length === 0) {
    return {
      ok: false,
      accountsChecked: 0,
      conversationsScanned: 0,
      storyEventsFound: 0,
      newEventsProcessed: 0,
      repliesSent: 0,
      flaggedCount: 0,
      failedCount: 0,
      accounts: [],
    };
  }

  const { data: cfg } = await supabaseAdmin
    .from('instagram_automation_config')
    .select('*')
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  const groqApiKey =
    config.GROQ_API_KEY ||
    process.env.GROQ_API_KEY ||
    config.OPENAI_API_KEY ||
    process.env.OPENAI_API_KEY ||
    '';

  const automation = new InstagramCommentAutomation(groqApiKey);
  const apiVersion = API_VERSIONS.instagram;

  const accounts: StorySyncAccountSummary[] = [];

  for (const connection of connections as any[]) {
    const summary: StorySyncAccountSummary = {
      connectionId: String(connection.id),
      username: connection.username ? String(connection.username) : null,
      conversationsScanned: 0,
      storyEventsFound: 0,
      newEventsProcessed: 0,
      repliesSent: 0,
      flaggedCount: 0,
      failedCount: 0,
      subscribedFields: [],
      hasMessagesWebhook: false,
      hasReactionsWebhook: false,
      apiError: null,
    };

    let accessToken = '';
    try {
      accessToken = await decryptToken(String(connection.access_token_encrypted));
    } catch {
      summary.apiError = 'Failed to decrypt access token';
      accounts.push(summary);
      continue;
    }

    const apiHost = resolveInstagramApiHost(accessToken);

    // 1. Resolve creator's own IDs/username so we never reply to our own outbound messages
    const ownIds = new Set<string>();
    if (connection.platform_user_id) ownIds.add(String(connection.platform_user_id));
    const ownUsername = String(connection.username || '').replace(/^@/, '').toLowerCase().trim();

    try {
      const meRes = await fetch(`${apiHost}/${apiVersion}/me?fields=id,user_id,username`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (meRes.ok) {
        const me = await meRes.json().catch(() => ({}));
        if (me.id) ownIds.add(String(me.id));
        if (me.user_id) ownIds.add(String(me.user_id));
      }
    } catch {
      // Non-fatal
    }

    // 2. Check live webhook subscription fields (best-effort diagnostic)
    try {
      const subRes = await fetch(
        `${apiHost}/${apiVersion}/me/subscribed_apps?access_token=${encodeURIComponent(accessToken)}`
      );
      if (subRes.ok) {
        const subJson = await subRes.json().catch(() => ({}));
        const fields = subJson?.data?.[0]?.subscribed_fields;
        if (Array.isArray(fields)) {
          summary.subscribedFields = fields.map(String);
          summary.hasMessagesWebhook = summary.subscribedFields.includes('messages');
          summary.hasReactionsWebhook =
            summary.subscribedFields.includes('message_reactions') ||
            summary.subscribedFields.includes('messaging_reactions');
        }
      }
    } catch {
      // Non-fatal
    }

    // 3. Query recent Instagram DM conversations
    const { conversations, error: convErr } = await fetchConversationsWithFallback({
      apiHost,
      apiVersion,
      accessToken,
      maxConversations,
    });

    if (convErr) {
      summary.apiError = convErr;
      accounts.push(summary);
      continue;
    }

    summary.conversationsScanned = conversations.length;

    // 4. Collect candidate inbound Story reactions & replies
    const candidates: Array<{ event: DmEvent; isReaction: boolean }> = [];

    for (const conv of conversations) {
      const messages = Array.isArray(conv?.messages?.data) ? conv.messages.data : [];
      for (const msg of messages) {
        const createdMs = msg?.created_time ? Date.parse(String(msg.created_time)) : NaN;
        if (Number.isFinite(createdMs) && createdMs < cutoffMs) continue;

        const fromId = msg?.from?.id ? String(msg.from.id) : '';
        const fromUsername = msg?.from?.username
          ? String(msg.from.username).replace(/^@/, '').trim()
          : '';
        const isFromSelf =
          (fromId && ownIds.has(fromId)) ||
          (ownUsername && fromUsername.toLowerCase() === ownUsername);

        const storyObj = msg?.story && typeof msg.story === 'object' ? msg.story : null;
        const storyId =
          typeof storyObj?.id === 'string'
            ? storyObj.id
            : typeof storyObj?.reply_to?.id === 'string'
              ? storyObj.reply_to.id
              : undefined;
        const storyUrl =
          typeof storyObj?.link === 'string'
            ? storyObj.link
            : typeof storyObj?.url === 'string'
              ? storyObj.url
              : undefined;

        const attachments = Array.isArray(msg?.attachments?.data)
          ? msg.attachments.data
          : Array.isArray(msg?.attachments)
            ? msg.attachments
            : [];
        const hasStoryAttachment = attachments.some((a: any) => {
          const t = String(a?.type || a?.mime_type || '').toLowerCase();
          return (
            t.includes('story') ||
            t.includes('like_heart') ||
            t.includes('reaction') ||
            Boolean(a?.payload?.story_id)
          );
        });
        const attStoryId = attachments.find((a: any) => typeof a?.payload?.story_id === 'string')
          ?.payload?.story_id;

        const rawText = typeof msg?.message === 'string' ? msg.message.trim() : '';
        const localizedEmoji = rawText ? extractEmojiFromLocalizedStoryText(rawText) : null;

        const isStoryMessage = Boolean(storyObj || hasStoryAttachment || localizedEmoji);

        // Case A: Direct Story reaction or Story reply message from another user
        if (isStoryMessage && !isFromSelf && fromId && msg?.id) {
          const resolvedText = localizedEmoji || rawText || '❤️';
          candidates.push({
            event: {
              messageId: String(msg.id),
              senderId: fromId,
              senderUsername: fromUsername || undefined,
              text: resolvedText,
              timestamp: String(msg.created_time || new Date().toISOString()),
              ...(storyId || attStoryId ? { storyId: storyId || attStoryId } : {}),
              ...(storyUrl ? { storyUrl } : {}),
            },
            isReaction: Boolean(localizedEmoji || (!rawText && hasStoryAttachment)),
          });
        }

        // Case B: Nested reactions array on a Story message
        const msgReactions = Array.isArray(msg?.reactions?.data)
          ? msg.reactions.data
          : Array.isArray(msg?.reactions)
            ? msg.reactions
            : [];
        if (isStoryMessage && msgReactions.length > 0 && msg?.id) {
          for (const r of msgReactions) {
            const reactorId = r?.from?.id ? String(r.from.id) : r?.sender_id ? String(r.sender_id) : '';
            const reactorName = r?.from?.username
              ? String(r.from.username).replace(/^@/, '').trim()
              : undefined;
            if (!reactorId || ownIds.has(reactorId)) continue;
            const rEmoji =
              typeof r?.emoji === 'string' && r.emoji.trim()
                ? r.emoji.trim()
                : META_REACTION_EMOJI_MAP[String(r?.reaction || '').toLowerCase()] || '❤️';
            candidates.push({
              event: {
                messageId: `sync_react_${msg.id}_${reactorId}`,
                senderId: reactorId,
                senderUsername: reactorName,
                text: rEmoji,
                timestamp: String(msg.created_time || new Date().toISOString()),
                ...(storyId || attStoryId ? { storyId: storyId || attStoryId } : {}),
                ...(storyUrl ? { storyUrl } : {}),
              },
              isReaction: true,
            });
          }
        }
      }
    }

    summary.storyEventsFound = candidates.length;
    if (candidates.length === 0) {
      accounts.push(summary);
      continue;
    }

    // 5. Deduplicate against existing instagram_dm_logs
    const candidateIds = Array.from(new Set(candidates.map((c) => c.event.messageId)));
    const { data: existingLogs } = await supabaseAdmin
      .from('instagram_dm_logs')
      .select('message_id')
      .eq('workspace_id', workspaceId)
      .in('message_id', candidateIds);

    const seenIds = new Set<string>(
      (existingLogs || []).map((row: any) => String(row.message_id))
    );

    for (const cand of candidates) {
      if (seenIds.has(cand.event.messageId)) continue;
      seenIds.add(cand.event.messageId);
      summary.newEventsProcessed++;

      try {
        const res = await processStoryReplyInbound({
          supabaseClient: supabaseAdmin,
          workspaceId,
          igUserId: String(connection.platform_user_id || 'me'),
          accessToken,
          automation,
          dmEvent: cand.event,
          groqApiKey,
          brandUsername: summary.username || undefined,
          brandPersona: cfg?.brand_persona || undefined,
          customInstructions: cfg?.custom_instructions || undefined,
          onReplySent: async () => {
            await velocityThrottle.recordReply(`dm:${workspaceId}`);
          },
        });

        if (res.outcome === 'positive_reaction_sent' || res.outcome === 'story_reply_sent') {
          summary.repliesSent++;
        } else if (
          res.outcome === 'negative_reaction_flagged' ||
          res.outcome === 'negative_message_flagged' ||
          res.outcome === 'story_reply_flagged'
        ) {
          summary.flaggedCount++;
        } else if (
          res.outcome === 'reaction_failed' ||
          res.outcome === 'story_reply_send_failed'
        ) {
          summary.failedCount++;
        }
      } catch (err) {
        summary.failedCount++;
        logger.warn('Failed processing synced Story interaction', {
          workspaceId,
          messageId: cand.event.messageId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    accounts.push(summary);
  }

  return {
    ok: true,
    accountsChecked: accounts.length,
    conversationsScanned: accounts.reduce((s, a) => s + a.conversationsScanned, 0),
    storyEventsFound: accounts.reduce((s, a) => s + a.storyEventsFound, 0),
    newEventsProcessed: accounts.reduce((s, a) => s + a.newEventsProcessed, 0),
    repliesSent: accounts.reduce((s, a) => s + a.repliesSent, 0),
    flaggedCount: accounts.reduce((s, a) => s + a.flaggedCount, 0),
    failedCount: accounts.reduce((s, a) => s + a.failedCount, 0),
    accounts,
  };
}
