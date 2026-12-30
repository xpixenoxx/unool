import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import { logger } from '@/lib/logger';
import { classifyStoryEmojiReaction, isStoryLikeReaction } from '@/lib/stories/storyEngagement';

export const dynamic = 'force-dynamic';

/**
 * GET /api/instagram/stories/activity?workspaceId=...&filter=all|reactions|replies|flagged&checkWebhooks=true
 * Returns all Story reactions & replies captured via webhooks or active sync,
 * per-account webhook subscription diagnostics, and recent Stories with automation config.
 */
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get('workspaceId');
    const filter = (sp.get('filter') || 'all').toLowerCase();
    const limit = Math.min(Math.max(parseInt(sp.get('limit') || '50', 10) || 50, 1), 100);
    const checkWebhooks = sp.get('checkWebhooks') === 'true';

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const [logsRes, connsRes, draftsRes] = await Promise.all([
      supabaseAdmin
        .from('instagram_dm_logs')
        .select('*')
        .eq('workspace_id', workspaceId)
        .or('trigger_surface.eq.story_reply,reasoning.ilike.%[Story Reaction]%,reasoning.ilike.%[Story Reply%')
        .order('created_at', { ascending: false })
        .limit(Math.max(limit, 100)),
      supabaseAdmin
        .from('platform_connections')
        .select('id, username, display_name, platform_user_id, status, access_token_encrypted')
        .eq('workspace_id', workspaceId)
        .eq('platform', 'instagram')
        .eq('status', 'connected'),
      supabaseAdmin
        .from('story_drafts')
        .select('id, title, status, engagement_config, updated_at')
        .eq('workspace_id', workspaceId)
        .eq('is_template', false)
        .order('updated_at', { ascending: false })
        .limit(12),
    ]);

    if (logsRes.error) {
      logger.error('Failed to query Story activity logs', {
        workspaceId,
        error: logsRes.error.message,
      });
    }

    const rawLogs = Array.isArray(logsRes.data) ? logsRes.data : [];

    const stats = {
      total: rawLogs.length,
      reactions: 0,
      likes: 0,
      replies: 0,
      autoReplied: 0,
      flagged: 0,
      failed: 0,
    };

    const enriched = rawLogs.map((row: any) => {
      const msgText = String(row.message_text || '');
      const emojiClass = classifyStoryEmojiReaction(msgText);
      const isReaction =
        emojiClass.isEmojiOnly || String(row.reasoning || '').includes('[Story Reaction]');
      const isLike = isReaction && isStoryLikeReaction(msgText);
      const deliveryStatus = String(row.delivery_status || '');
      const isFailed =
        deliveryStatus === 'failed' ||
        String(row.reasoning || '').toLowerCase().includes('failed to deliver') ||
        String(row.reasoning || '').toLowerCase().includes('send failed');
      const isFlagged = Boolean(row.escalated) || deliveryStatus === 'needs_review';

      if (isReaction) {
        stats.reactions++;
        if (isLike) stats.likes++;
      } else {
        stats.replies++;
      }
      if (row.auto_replied) stats.autoReplied++;
      if (isFlagged) stats.flagged++;
      if (isFailed) stats.failed++;

      return {
        id: String(row.id),
        messageId: String(row.message_id || ''),
        senderId: String(row.sender_id || ''),
        senderUsername: row.sender_username || null,
        messageText: msgText,
        eventType: isLike ? 'like' : isReaction ? 'reaction' : 'reply',
        classification: row.classification || 'unrelated',
        aiReply: row.ai_reply && row.ai_reply !== 'SKIP' ? String(row.ai_reply) : null,
        autoReplied: Boolean(row.auto_replied),
        escalated: Boolean(row.escalated),
        failed: isFailed,
        deliveryStatus: deliveryStatus || (row.auto_replied ? 'sent' : isFlagged ? 'needs_review' : 'logged'),
        reasoning: row.reasoning || null,
        createdAt: String(row.created_at),
      };
    });

    const filteredEvents = enriched.filter((ev) => {
      if (filter === 'reactions') return ev.eventType === 'reaction' || ev.eventType === 'like';
      if (filter === 'replies') return ev.eventType === 'reply';
      if (filter === 'flagged') return ev.escalated || ev.failed;
      return true;
    });

    // Build per-account webhook diagnostics (optionally live-queried against Meta)
    const accounts = await Promise.all(
      ((connsRes.data || []) as any[]).map(async (c) => {
        let subscribedFields: string[] | null = null;
        if (checkWebhooks && c.access_token_encrypted) {
          try {
            const token = await decryptToken(String(c.access_token_encrypted));
            const host = resolveInstagramApiHost(token);
            const res = await fetch(
              `${host}/${API_VERSIONS.instagram}/me/subscribed_apps?access_token=${encodeURIComponent(token)}`
            );
            if (res.ok) {
              const json = await res.json().catch(() => ({}));
              const f = json?.data?.[0]?.subscribed_fields;
              subscribedFields = Array.isArray(f) ? f.map(String) : [];
            }
          } catch {
            subscribedFields = null;
          }
        }
        return {
          connectionId: String(c.id),
          username: c.username ? String(c.username) : null,
          displayName: c.display_name ? String(c.display_name) : null,
          platformUserId: String(c.platform_user_id || ''),
          subscribedFields,
          hasMessages: subscribedFields ? subscribedFields.includes('messages') : null,
          hasReactions: subscribedFields
            ? subscribedFields.includes('message_reactions') ||
              subscribedFields.includes('messaging_reactions')
            : null,
        };
      })
    );

    const activeStories = ((draftsRes.data || []) as any[]).map((d) => {
      const cfg =
        d.engagement_config && typeof d.engagement_config === 'object'
          ? (d.engagement_config as Record<string, any>)
          : {};
      return {
        id: String(d.id),
        title: String(d.title || 'Untitled Story'),
        status: String(d.status || 'draft'),
        reactionsEnabled: cfg.enabled !== false,
        positiveReactionEmoji: String(cfg.positiveReactionEmoji || '❤️'),
        autoReplyStoryMessages: cfg.autoReplyStoryMessages !== false,
        updatedAt: String(d.updated_at),
      };
    });

    return NextResponse.json({
      events: filteredEvents.slice(0, limit),
      stats,
      accounts,
      activeStories,
    });
  } catch (err) {
    logger.error('GET /api/instagram/stories/activity failed', {
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
