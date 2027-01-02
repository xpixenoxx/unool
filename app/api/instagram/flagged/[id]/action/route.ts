import { NextRequest, NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { decryptToken } from '@/lib/crypto/encryption';
import { InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { recordAiReplyFeedback } from '@/lib/services/automation/voiceContextLoader';
import { resolveCreatorDeliveryLink } from '@/lib/services/automation/linkResolver';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';

const APPROVED_LINK_DM_TEMPLATES = [
  (u: string, link: string) => `Hey @${u}! Here's the link you asked for: ${link}`,
  (u: string, link: string) => `Thanks for asking, @${u}! Everything's right here: ${link}`,
  (u: string, link: string) => `@${u} here you go, enjoy! ${link}`,
  (u: string, link: string) => `Got you, @${u}! Grab it here 👉 ${link}`,
  (u: string, link: string) => `Hi @${u}, as promised: ${link}`,
];

/**
 * After a creator approves / edits a flagged LINK REQUEST comment, the public reply alone
 * ("Check your DM!") is not enough — the commenter must actually receive the resource link by DM,
 * exactly like the automatic flow does.
 */
async function sendLinkDmForApprovedComment(params: {
  automation: InstagramCommentAutomation;
  accessToken: string;
  connection: { platform_user_id: string; username?: string | null; user_id?: string | null };
  workspaceId: string;
  item: { comment_id: string; media_id?: string | null; commenter_username?: string | null };
}): Promise<{ dmSent: boolean; skipped?: string; link?: string }> {
  const { automation, accessToken, connection, workspaceId, item } = params;
  const { data: cfg } = await supabaseAdmin
    .from('instagram_automation_config')
    .select('link_url')
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  const link = await resolveCreatorDeliveryLink(workspaceId, {
    configuredLinkUrl: cfg?.link_url || undefined,
    brandUsername: connection.username,
    mediaId: item.media_id,
    userId: connection.user_id,
  });
  if (!link) return { dmSent: false, skipped: 'no_resource_link_configured' };

  const username = (item.commenter_username || 'there').replace(/^@/, '');
  const text = APPROVED_LINK_DM_TEMPLATES[Math.floor(Math.random() * APPROVED_LINK_DM_TEMPLATES.length)](
    username,
    link
  );
  const res = await automation.sendDmForComment(
    accessToken,
    connection.platform_user_id,
    item.comment_id,
    undefined,
    text
  );
  if (!res) return { dmSent: false, skipped: 'meta_rejected_private_reply', link };
  await supabaseAdmin
    .from('instagram_comment_logs')
    .update({ dm_sent: true, dm_message: text })
    .eq('workspace_id', workspaceId)
    .eq('comment_id', item.comment_id);
  return { dmSent: true, link };
}

export const dynamic = 'force-dynamic';



// POST /api/instagram/flagged/[id]/action
// Body: { action: 'approve' | 'reject' | 'reply', ownerReply?: string, workspaceId: string }
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { id } = await params;
    const body = await request.json();
    const { action, ownerReply, workspaceId } = body as {
      action: 'approve' | 'reject' | 'reply';
      ownerReply?: string;
      workspaceId: string;
    };

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });
    if (!action) return NextResponse.json({ error: 'action required' }, { status: 400 });
    if (!['approve', 'reject', 'reply'].includes(action)) {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    // Verify user has access to this workspace
    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    // Fetch from flagged comments first
    const { data: flaggedComment } = await supabaseAdmin
      .from('instagram_flagged_comments')
      .select('*')
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .single();

    let flaggedDm: any = null;
    if (!flaggedComment) {
      // Check flagged DMs table
      try {
        const { data: dmRow } = await supabaseAdmin
          .from('instagram_flagged_dms')
          .select('*')
          .eq('id', id)
          .eq('workspace_id', workspaceId)
          .single();
        flaggedDm = dmRow;
      } catch (dmErr) {
        logger.debug('instagram_flagged_dms query failed', { error: dmErr });
      }
    }

    if (!flaggedComment && !flaggedDm) {
      return NextResponse.json({ error: 'Flagged item not found' }, { status: 404 });
    }

    const item = flaggedComment || flaggedDm;
    const isDm = !!flaggedDm;

    if (item.status !== 'pending') {
      return NextResponse.json({ error: `Item already ${item.status}` }, { status: 409 });
    }

    if (action === 'reject') {
      if (isDm) {
        await supabaseAdmin
          .from('instagram_flagged_dms')
          .update({ status: 'dismissed', resolved_at: new Date().toISOString() })
          .eq('id', id);
      } else {
        await supabaseAdmin
          .from('instagram_flagged_comments')
          .update({ status: 'rejected', resolved_at: new Date().toISOString() })
          .eq('id', id);
      }
      void recordAiReplyFeedback({
        workspaceId,
        channel: isDm ? 'dm' : 'comment',
        inboundText: isDm ? item.message_text : item.comment_text,
        aiDraft: isDm ? item.ai_suggested_reply : item.suggested_reply,
        action: 'rejected',
      });
      return NextResponse.json({ success: true, status: isDm ? 'dismissed' : 'rejected' });
    }

    // For approve or reply — need to post to Instagram
    const replyText = action === 'reply' ? ownerReply : (isDm ? item.ai_suggested_reply : item.suggested_reply);

    if (!replyText || replyText === 'SKIP') {
      return NextResponse.json({ error: 'No reply text provided' }, { status: 400 });
    }

    // Get platform connection
    const { data: connections } = await supabaseAdmin
      .from('platform_connections')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('platform', 'instagram')
      .eq('status', 'connected')
      .limit(1);

    if (!connections || connections.length === 0) {
      return NextResponse.json({ error: 'No active Instagram connection' }, { status: 400 });
    }

    const connection = connections[0];
    let accessToken: string;
    try {
      accessToken = await decryptToken(connection.access_token_encrypted);
    } catch (decErr) {
      void reportOperationalErrorToAdminAudit({
        action: 'system_platform_token_error',
        provider: 'instagram',
        platform: 'instagram',
        service: 'instagram_flagged_action',
        workspaceId,
        connectionId: connection.id,
        rawError: decErr instanceof Error ? `Failed to decrypt access token: ${decErr.message}` : 'Failed to decrypt access token',
      });
      return NextResponse.json(
        { error: 'Your Instagram connection needs to be refreshed — please reconnect it in Channels.' },
        { status: 500 }
      );
    }

    const groqApiKey = config.GROQ_API_KEY || process.env.GROQ_API_KEY;
    const automation = new InstagramCommentAutomation(groqApiKey || '');

    if (isDm) {
      // Check optional HUMAN_AGENT approval flag before sending outside 24h window
      let humanAgentApproved = false;
      try {
        const { data: wsCfg } = await supabaseAdmin
          .from('instagram_automation_config')
          .select('human_agent_tag_approved')
          .eq('workspace_id', workspaceId)
          .maybeSingle();

        humanAgentApproved = Boolean(wsCfg?.human_agent_tag_approved);
      } catch {
        humanAgentApproved = false;
      }

      const dmAgeHours = (Date.now() - Date.parse(item.created_at)) / (1000 * 60 * 60);
      if (Number.isFinite(dmAgeHours) && dmAgeHours > 168) {
        return NextResponse.json(
          { error: 'Meta 7-day HUMAN_AGENT messaging window has expired for this DM.' },
          { status: 400 }
        );
      }
      if (Number.isFinite(dmAgeHours) && dmAgeHours >= 24 && !humanAgentApproved) {
        return NextResponse.json(
          { error: 'Meta 24-hour DM reply window has expired. Enable HUMAN_AGENT only if approved by Meta App Review.' },
          { status: 400 }
        );
      }

      const useHumanAgentTag = Boolean(humanAgentApproved && Number.isFinite(dmAgeHours) && dmAgeHours >= 23);

      // Send DM reply (use HUMAN_AGENT tag ONLY when explicitly approved & >=23h old)
      const dmResult =
        useHumanAgentTag && typeof automation.sendPrivateMessageWithTag === 'function'
          ? await automation.sendPrivateMessageWithTag(
            accessToken,
            connection.platform_user_id,
            item.sender_id,
            replyText,
            { useHumanAgentTag: true, allowStandardFallback: dmAgeHours < 24 }
          )
          : await automation.sendPrivateMessage(
            accessToken,
            connection.platform_user_id,
            item.sender_id,
            replyText
          );

      if (!dmResult) {
        await supabaseAdmin
          .from('instagram_flagged_dms')
          .update({
            reasoning: `${item.reasoning} (Outbound DM failed — check permissions and 24h messaging window)`,
          })
          .eq('id', id);
        return NextResponse.json({ error: 'Failed to send DM reply to Instagram: check permissions and 24h window' }, { status: 500 });
      }

      await supabaseAdmin
        .from('instagram_flagged_dms')
        .update({
          status: 'replied',
          owner_reply: action === 'reply' ? ownerReply : null,
          resolved_at: new Date().toISOString(),
        })
        .eq('id', id);

      // Keep instagram_dm_logs synchronized with human resolution
      await supabaseAdmin
        .from('instagram_dm_logs')
        .update({
          auto_replied: true,
          ai_reply: replyText,
          escalated: false,
          reply_sent_at: new Date().toISOString(),
        })
        .eq('workspace_id', workspaceId)
        .eq('message_id', item.message_id || item.comment_id);

      // Teach Adaptive AI from creator's real edit/approval
      void recordAiReplyFeedback({
        workspaceId,
        channel: 'dm',
        inboundText: item.message_text || '',
        aiDraft: item.ai_suggested_reply || null,
        creatorFinalReply: replyText,
        action: action === 'reply' ? 'edited' : 'approved',
      });

      logger.info('Flagged DM resolved', { id, action, workspaceId });
      return NextResponse.json({ success: true, status: 'replied', messageId: dmResult.messageId });
    } else {
      // Post comment reply (threaded with user tagging)
      const result = await automation.postPublicReply(
        accessToken,
        item.media_id || '',
        item.comment_id,
        replyText,
        item.commenter_username
      );

      if (!result) {
        await supabaseAdmin
          .from('instagram_flagged_comments')
          .update({
            reasoning: `${item.reasoning} (Outbound public reply failed via Graph API — check permissions)`,
          })
          .eq('id', id);
        return NextResponse.json({ error: 'Failed to post reply to Instagram: check permissions' }, { status: 500 });
      }

      // Update the flagged comment status
      await supabaseAdmin
        .from('instagram_flagged_comments')
        .update({
          status: 'replied',
          owner_reply: action === 'reply' ? ownerReply : null,
          resolved_at: new Date().toISOString(),
        })
        .eq('id', id);

      // Keep instagram_comment_logs synchronized with human resolution
      await supabaseAdmin
        .from('instagram_comment_logs')
        .update({
          auto_replied: true,
          suggested_reply: replyText,
          flagged_for_review: false,
        })
        .eq('workspace_id', workspaceId)
        .eq('comment_id', item.comment_id);

      // Teach Adaptive AI from creator's real edit/approval
      void recordAiReplyFeedback({
        workspaceId,
        channel: 'comment',
        inboundText: item.comment_text || '',
        aiDraft: item.suggested_reply || null,
        creatorFinalReply: replyText,
        action: action === 'reply' ? 'edited' : 'approved',
      });

      logger.info('Flagged comment resolved', { id, action, workspaceId });

      // Link / resource asks (or replies that promise a DM): also deliver the link by DM
      let linkDm: { dmSent: boolean; skipped?: string; link?: string } | undefined;
      const isFollowAskReply = /\b(?:follow\s+@|dm\s+us\s+["']?link|message\s+us\s+["']?link)/i.test(replyText);
      const promisesDmDelivery = /\b(?:check\s+(?:your\s+)?dms?|sent\s+(?:it|the\s+link)\s+.*dm|dropped\s+.*dm|landed\s+in\s+your\s+dm|in\s+your\s+(?:dms?|inbox|messages))\b/i.test(replyText);
      const shouldSendLinkDm =
        !isFollowAskReply && (item.classification === 'link_request' || promisesDmDelivery);
      if (shouldSendLinkDm) {
        try {
          linkDm = await sendLinkDmForApprovedComment({
            automation,
            accessToken,
            connection,
            workspaceId,
            item,
          });
          if (!linkDm.dmSent) {
            logger.warn('Approved link-request comment: DM not sent', {
              id,
              commentId: item.comment_id,
              reason: linkDm.skipped,
            });
          }
        } catch (dmErr) {
          logger.warn('Approved link-request comment: DM delivery threw', {
            id,
            error: dmErr instanceof Error ? dmErr.message : String(dmErr),
          });
          linkDm = { dmSent: false, skipped: 'dm_delivery_error' };
        }
      }
      return NextResponse.json({
        success: true,
        status: 'replied',
        replyId: result.replyId,
        ...(linkDm ? { dmSent: linkDm.dmSent, dmSkippedReason: linkDm.skipped ?? null } : {}),
      });
    }
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('POST /api/instagram/flagged/[id]/action error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
