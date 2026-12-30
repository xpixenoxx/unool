import { NextRequest, NextResponse } from 'next/server';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import { logger } from '@/lib/logger';
import { verifyMetaSignature } from '@/lib/webhooks/verify';
import { config } from '@/lib/config/schema';
import { decryptToken } from '@/lib/crypto/encryption';
import { isAutomationEnabledServer } from '@/lib/feature-flags-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const DM_LOG_WINDOW_MS = 48 * 60 * 60 * 1000;

import {
  InstagramCommentAutomation,
  DEFAULT_AUTOMATION_CONFIG,
  type CommentEvent,
  type DmEvent,
  type AutomationConfig,
  type ClassifiedComment,
  type ConversationMessage,
} from '@/lib/services/InstagramCommentAutomation';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { ContentHumanizer } from '@/lib/ai/engines/ContentHumanizer';
import { getHumanizedDelaySeconds, humanizedSleep } from '@/lib/services/automation/jitter';
import { velocityThrottle } from '@/lib/services/automation/velocity';
import { lexicalEntropyGuard } from '@/lib/services/automation/lexical';
import { loadCommentThreadContext } from '@/lib/services/automation/commentIntentEngine';
import {
  getPostAutomationContext,
  listWorkspacePostContexts,
} from '@/lib/services/automation/postContextService';
import { handleFollowWebhookEvent } from '@/lib/follow-gate/service';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { resolveInstagramConnection } from '@/lib/platforms/instagram/identityResolver';
import { queueService } from '@/lib/services/QueueService';
import {
  classifyStoryEmojiReaction,
  processStoryReplyInbound,
} from '@/lib/stories/storyEngagement';
import {
  buildPostResourceDmMessage,
  hasCommenterReceivedPostResourceDm,
  resolveCreatorDeliveryLink,
  resolvePostAttachedResource,
  resolveWorkspaceSubdomainUrl,
} from '@/lib/services/automation/linkResolver';
import { preparePostResourceDmDelivery } from '@/lib/services/automation/postResourceFunnel';
import { trackPromotionalCommentEvent } from '@/lib/services/automation/promotionalLinkEngine';
import {
  formatFollowGatePublicAsk,
  ensureFollowerLinkPublicReply,
  resolveCommenterFollowStatus,
  checkFollowGateDmEligibility,
} from '@/lib/services/automation/followGatePolicy';
import {
  loadActiveWorkspaceCampaigns,
  matchCampaignWaterfall,
  isWithinActiveHours,
  type CampaignTriggerSurface,
} from '@/lib/services/automation/campaignMatcher';
import { executeMatchedCampaign, scheduleCampaignNudge } from '@/lib/services/automation/campaignExecutor';
import {
  upsertWorkspaceContact,
  getContactAutomationStatus,
  evaluateLeadCaptureTurn,
  sendLeadDeliveryEmail,
} from '@/lib/services/automation/leadCapture';
import {
  detectConversationStopSignal,
  isOptInResumeSignal,
} from '@/lib/services/automation/aiReplyQuality';
import {
  loadAdaptiveAiContext,
  recordAiReplyFeedback,
} from '@/lib/services/automation/voiceContextLoader';
import { appendDmToBurstBuffer } from '@/lib/services/automation/dmDebouncer';
import { transcribeInstagramVoiceNote } from '@/lib/services/automation/voiceTranscriber';
import { analyzeMessageLanguage } from '@/lib/services/automation/multilingualEngine';

const INDIC_VOICE_FALLBACK_LANGUAGES = new Set(['te', 'hi', 'ta', 'kn', 'ml', 'bn', 'mr']);

async function inferRecentIndicLanguageHint(
  workspaceId: string,
  senderId: string
): Promise<string | undefined> {
  try {
    const { data: senderRows } = await supabaseAdmin
      .from('instagram_dm_logs')
      .select('message_text')
      .eq('workspace_id', workspaceId)
      .eq('sender_id', senderId)
      .order('created_at', { ascending: false })
      .limit(10);

    for (const row of senderRows || []) {
      const lang = analyzeMessageLanguage(String(row?.message_text || '')).primaryLanguage;
      if (INDIC_VOICE_FALLBACK_LANGUAGES.has(lang)) {
        return lang;
      }
    }

    const { data: workspaceRows } = await supabaseAdmin
      .from('instagram_dm_logs')
      .select('message_text')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(10);

    for (const row of workspaceRows || []) {
      const lang = analyzeMessageLanguage(String(row?.message_text || '')).primaryLanguage;
      if (INDIC_VOICE_FALLBACK_LANGUAGES.has(lang)) {
        return lang;
      }
    }
  } catch {
    // Non-blocking — fall back to pure Whisper auto-detect
  }
  return undefined;
}
import { computeContactIntentScore } from '@/lib/services/automation/intentScore';
import { dispatchWorkspaceWebhooks } from '@/lib/services/automation/leadSync';
import { recordBudgetedNotification } from '@/lib/services/automation/notificationBudget';
import {
  isAutomatedDmEcho,
  isAutomatedOutboundMid,
} from '@/lib/services/automation/echoTracker';




// ─── GET: Meta Webhook Verification ─────────────────────────────────────────

export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get('hub.mode');
  const token = request.nextUrl.searchParams.get('hub.verify_token');
  const challenge = request.nextUrl.searchParams.get('hub.challenge');

  const verifyToken = config.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
  if (!verifyToken) {
    logger.error('INSTAGRAM_WEBHOOK_VERIFY_TOKEN not configured');
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }
  if (mode === 'subscribe' && token === verifyToken) {
    logger.info('Instagram webhook verified successfully');
    return new NextResponse(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } });
  }
  logger.warn('Instagram webhook verification failed', { mode, tokenProvided: !!token });
  return NextResponse.json({ error: 'Verification failed' }, { status: 403 });
}

// ─── POST: Receive Instagram Webhook Events ──────────────────────────────────

export async function POST(request: NextRequest) {
  try {
    const body = await request.text();

    // Verify the signature from Meta
    const signature = request.headers.get('x-hub-signature-256') || request.headers.get('x-hub-signature');

    // Try all possible webhook secrets (Instagram client secret, webhook secrets, Meta app secret)
    const secretsToTry = [
      config.INSTAGRAM_WEBHOOK_SECRET,
      config.INSTAGRAM_CLIENT_SECRET,
      config.FACEBOOK_WEBHOOK_SECRET,
      config.META_WEBHOOK_SECRET,
      process.env.INSTAGRAM_WEBHOOK_SECRET,
      process.env.INSTAGRAM_CLIENT_SECRET,
      process.env.FACEBOOK_WEBHOOK_SECRET,
      process.env.META_WEBHOOK_SECRET,
      process.env.META_APP_SECRET,
    ].filter(Boolean) as string[];

    let isValid = false;
    if (signature && secretsToTry.length > 0) {
      for (const secret of secretsToTry) {
        if (await verifyMetaSignature(body, signature, secret)) {
          isValid = true;
          break;
        }
      }
    }

    if (!isValid) {
      logger.warn('Instagram webhook: HMAC signature verification failed — rejecting', {
        hasSignature: !!signature,
        secretsTriedCount: secretsToTry.length,
      });
      return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body);
    } catch {
      logger.warn('Instagram webhook: invalid JSON');
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    if (payload.object !== 'instagram' && payload.object !== 'page') {
      logger.debug('Instagram webhook: unhandled object type', { object: payload.object });
      return NextResponse.json({ received: true });
    }

    const entries = payload.entry as Array<Record<string, unknown>> | undefined;
    if (!entries || !Array.isArray(entries)) {
      return NextResponse.json({ received: true });
    }

    const tasks: Promise<void>[] = [];

    // Process each entry
    for (const entry of entries) {
      const igUserId = entry.id as string;
      const changes = entry.changes as Array<Record<string, unknown>> | undefined;
      const messaging = entry.messaging as Array<Record<string, unknown>> | undefined;

      // Handle comment events (both 'comments' field and 'feed' comments)
      if (changes && Array.isArray(changes)) {
        for (const change of changes) {
          if (change.field === 'comments' || change.field === 'live_comments') {
            const value = change.value as Record<string, unknown>;
            if (value) {
              const surface: CampaignTriggerSurface =
                change.field === 'live_comments' ? 'live_comment' : 'comment';
              tasks.push(
                processCommentEvent(igUserId, value, surface).catch((err) => {
                  logger.error('Error processing Instagram comment event', {
                    igUserId,
                    surface,
                    error: err instanceof Error ? err : new Error(String(err)),
                  });
                })
              );
            }
          } else if (change.field === 'feed') {
            const value = change.value as Record<string, unknown>;
            if (value && (value.item === 'comment' || value.verb === 'add')) {
              tasks.push(
                processCommentEvent(igUserId, {
                  id: value.comment_id || value.id,
                  text: value.message || value.text,
                  from: { id: (value.from as any)?.id, username: (value.from as any)?.name || (value.from as any)?.username },
                  media: { id: value.post_id || value.media_id },
                  created_time: value.created_time,
                  parent_id: value.parent_id,
                }).catch((err) => {
                  logger.error('Error processing Instagram feed comment event', {
                    igUserId,
                    error: err instanceof Error ? err : new Error(String(err)),
                  });
                })
              );
            }
          } else if (change.field === 'follow' || change.field === 'follows') {
            // ── Follow-Gate: real-time follow detection ───────────────────────
            // Meta sends this when someone follows the creator's IG account.
            // field: "follow", value: { follower_id, follower_username }
            const value = change.value as Record<string, unknown>;
            if (value) {
              const followerIgUserId = (value.follower_id || value.from_id || (value.from as any)?.id) as string;
              const followerIgUsername = (value.follower_username || value.username || (value.from as any)?.username || '') as string;
              if (followerIgUserId) {
                tasks.push(
                  handleFollowWebhookEvent(igUserId, followerIgUserId, followerIgUsername).catch((err) => {
                    logger.error('Error processing Instagram follow event for FollowGate', {
                      igUserId,
                      followerIgUserId,
                      error: err instanceof Error ? err : new Error(String(err)),
                    });
                  })
                );
              }
            }
          }
        }
      }

      // Handle inbound DM events (messages field)
      if (messaging && Array.isArray(messaging)) {
        for (const msg of messaging) {
          tasks.push(
            processDmEvent(igUserId, msg).catch((err) => {
              logger.error('Error processing Instagram DM event', {
                igUserId,
                error: err instanceof Error ? err : new Error(String(err)),
              });
            })
          );
        }
      }
    }

    // Await all tasks to finish completely so Vercel never freezes before execution completes
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }

    // Return 200 to Meta
    return NextResponse.json({ received: true });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Instagram webhook processing error', { error: err });
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}

// ─── Connection & Token Helpers ──────────────────────────────────────────────



async function getOrRefreshAccessToken(connection: any): Promise<string | null> {
  let accessToken: string;
  try {
    accessToken = await decryptToken(connection.access_token_encrypted);
  } catch (error) {
    logger.error('Failed to decrypt Instagram access token', { connectionId: connection.id });
    return null;
  }

  // Proactive token refresh if token expires within 7 days
  const expiresAt = connection.expires_at ? new Date(connection.expires_at) : null;
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  if (expiresAt && expiresAt.getTime() - Date.now() < sevenDaysMs) {
    try {
      const { InstagramAdapter } = await import('@/lib/platforms/InstagramAdapter');
      const { encryptToken } = await import('@/lib/crypto/encryption');
      const adapter = new InstagramAdapter();
      const refreshed = await adapter.refreshAccessToken(accessToken);
      accessToken = refreshed.accessToken;
      const newExpiresAt = refreshed.expiresIn
        ? new Date(Date.now() + refreshed.expiresIn * 1000)
        : null;
      await supabaseAdmin
        .from('platform_connections')
        .update({
          access_token_encrypted: await encryptToken(refreshed.accessToken),
          refresh_token_encrypted: await encryptToken(refreshed.accessToken),
          expires_at: newExpiresAt?.toISOString() ?? null,
          status: 'connected',
          updated_at: new Date().toISOString(),
        })
        .eq('id', connection.id);
      logger.info('Instagram token refreshed proactively', { connectionId: connection.id });
    } catch (refreshErr) {
      const err = refreshErr instanceof Error ? refreshErr : new Error(String(refreshErr));
      logger.warn('Instagram token refresh failed — continuing with existing token', { connectionId: connection.id, error: err.message });
      if (expiresAt && expiresAt.getTime() < Date.now()) {
        await supabaseAdmin
          .from('platform_connections')
          .update({ status: 'expired', updated_at: new Date().toISOString() })
          .eq('id', connection.id);
        logger.error('Instagram token expired and refresh failed — connection marked expired', { connectionId: connection.id });
        return null;
      }
    }
  }

  return accessToken;
}

// ─── Comment Processing Logic ─────────────────────────────────────────────────

async function processCommentEvent(
  igUserId: string,
  value: Record<string, unknown>,
  triggerSurface: CampaignTriggerSurface = 'comment'
): Promise<void> {
  const commentEvent: CommentEvent = {
    commentId: (value.id || value.comment_id) as string,
    mediaId: ((value.media as any)?.id || value.media_id || value.post_id || '') as string,
    text: (value.text || value.message || '') as string,
    username: ((value.from as any)?.username || (value.from as any)?.name || value.username || '') as string,
    timestamp: (value.created_time || value.timestamp) as string || new Date().toISOString(),
    parentId: (value.parent_id || (value as any).parentId) as string || undefined,
  };

  // Note: Self-reply guard below prevents loops when the brand account replies.
  // Replies from external commenters are permitted so threaded interactions are processed.

  if (!commentEvent.text || !commentEvent.commentId) {
    logger.debug('Skipping empty comment event', { value });
    return;
  }

  // ── Deduplication guard: skip if this comment was already SUCCESSFULLY replied ──
  // We skip if auto_replied=true (success) to prevent duplicate replies.
  // We do NOT skip if auto_replied=false — that means a previous attempt failed and
  // this re-delivery is an opportunity to retry the outbound operation.
  const { data: existing } = await supabaseAdmin
    .from('instagram_comment_logs')
    .select('id, auto_replied')
    .eq('comment_id', commentEvent.commentId)
    .limit(1);
  if (existing && existing.length > 0) {
    if (existing[0].auto_replied === true) {
      logger.debug('Skipping already-replied comment (idempotency guard)', { commentId: commentEvent.commentId });
      return;
    }
    // auto_replied=false means prior attempt failed — allow processing to retry the send.
    logger.debug('Re-processing previously failed comment for retry', { commentId: commentEvent.commentId });
  }

  // Find the platform connection with multi-tenant isolation
  const connection = await resolveInstagramConnection(igUserId, {
    mediaId: commentEvent.mediaId,
    commentId: commentEvent.commentId,
  });

  if (!connection) {
    logger.warn('No active Instagram connection found for webhook — dropping event', {
      igUserId,
      commentId: commentEvent.commentId,
      mediaId: commentEvent.mediaId,
    });
    return;
  }

  // ── ContentGuard: pre-filter harmful incoming content ──────────────────
  const guardResult = ContentGuard.validateComment(commentEvent.text);
  if (!guardResult.safe && guardResult.violation.level === 'blocked') {
    logger.info('ContentGuard blocked incoming comment', {
      code: guardResult.violation.code,
      commentId: commentEvent.commentId,
    });
    const blockedReasoning = guardResult.violation.internal || guardResult.violation.message;
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'harmful',
      confidence: 1,
      suggestedReply: 'SKIP',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: blockedReasoning,
    });
    // Flag internally without engaging
    await flagCommentForReview(
      connection.workspace_id,
      commentEvent,
      { classification: 'harmful', suggestedReply: 'SKIP', reasoning: blockedReasoning },
      0
    );
    return;
  }

  // Self-reply guard: never reply to comments made by the brand's own account!
  // Guard 1: username string match (case-insensitive)
  // Guard 2: numeric IG user ID match — catches cross-workspace loops and casing mismatches
  const commenterFromId = (value.from as any)?.id as string | undefined;
  const isSelfByUsername = connection?.username && commentEvent.username &&
    commentEvent.username.toLowerCase().trim() === connection.username.toLowerCase().trim();
  const isSelfByNumericId = commenterFromId && connection?.platform_user_id &&
    commenterFromId === connection.platform_user_id;
  if (isSelfByUsername || isSelfByNumericId) {
    logger.debug('Skipping comment made by the account itself (self-reply guard)', {
      username: commentEvent.username,
      commenterFromId,
      connectionPlatformUserId: connection?.platform_user_id,
      commentId: commentEvent.commentId,
    });
    return;
  }

  // ── Per-commenter flood protection ─────────────────────────────────────────────
  // If a single user sends >5 comments in the last 60 minutes, flag without replying.
  // Protects rate limits from troll floods and prevents unintended reply storms.
  if (commentEvent.username && connection.workspace_id) {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { count: recentCommentCount } = await supabaseAdmin
      .from('instagram_comment_logs')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', connection.workspace_id)
      .eq('commenter_username', commentEvent.username)
      .gte('created_at', oneHourAgo);

    const COMMENTER_HOURLY_CAP = 5;
    if ((recentCommentCount ?? 0) >= COMMENTER_HOURLY_CAP) {
      logger.info('Per-commenter rate limit reached — flagging without replying', {
        username: commentEvent.username,
        recentCommentCount,
        workspaceId: connection.workspace_id,
      });
      const rateLimitReasoning = `Commenter @${commentEvent.username} exceeded ${COMMENTER_HOURLY_CAP} comments/hour — flagged for human review`;
      await logCommentEvent(connection.workspace_id, commentEvent, {
        classification: 'spam',
        confidence: 1,
        suggestedReply: 'SKIP',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: rateLimitReasoning,
      });
      await flagCommentForReview(
        connection.workspace_id,
        commentEvent,
        {
          classification: 'spam',
          suggestedReply: 'SKIP',
          reasoning: rateLimitReasoning,
        },
        0
      );
      return;
    }
  }

  const groqApiKey = config.GROQ_API_KEY || process.env.GROQ_API_KEY;

  if (!groqApiKey) {
    logger.warn('GROQ_API_KEY not configured, logging comment without AI reply');
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: 'GROQ_API_KEY not configured in environment variables',
    });
    return;
  }

  const accessToken = await getOrRefreshAccessToken(connection);
  if (!accessToken) {
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: 'Failed to decrypt or refresh access token',
    });
    return;
  }

  const automationConfig = await loadAutomationConfig(connection.workspace_id, {
    brandUsername: connection.username,
    mediaId: commentEvent.mediaId,
    ownerUserId: connection.user_id,
  });

  if (!automationConfig.enabled) {
    logger.debug('Instagram comment automation disabled for workspace', { workspaceId: connection.workspace_id });
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Automation disabled in SignalDM settings',
    });
    return;
  }

  // ── Per-Contact Opt-Out & 24h AI Pause Guard (Comments) ───────────────────
  if (commenterFromId) {
    const commentContactStatus = await getContactAutomationStatus(
      connection.workspace_id,
      commenterFromId,
      'instagram'
    );
    if (commentContactStatus.optedOut || commentContactStatus.aiPaused) {
      logger.info('Skipping comment auto-reply — contact opted out or AI paused', {
        workspaceId: connection.workspace_id,
        commentId: commentEvent.commentId,
        commenterFromId,
      });
      await logCommentEvent(connection.workspace_id, commentEvent, {
        classification: 'unrelated',
        confidence: 1,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: false,
        reasoning: commentContactStatus.optedOut
          ? 'Contact opted out — comment auto-reply suppressed'
          : `AI paused until ${commentContactStatus.aiPausedUntil} (Human Takeover active)`,
      });
      return;
    }
  }

  // ── Active Hours Guard (opt-in; default OFF so untouched workspaces run 24/7) ──
  if (!isWithinActiveHours(automationConfig)) {
    logger.info('Outside configured active hours — logging comment without auto-reply', {
      workspaceId: connection.workspace_id,
      commentId: commentEvent.commentId,
    });
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Outside configured active hours — logged without auto-reply',
    });
    return;
  }

  // ── Thread Continuity Chaining Guard: skip nested reply-to-reply comments when disabled ──
  if (commentEvent.parentId && automationConfig.threadChainingEnabled === false) {
    logger.info('Thread Continuity Chaining disabled — skipping nested reply comment', {
      workspaceId: connection.workspace_id,
      commentId: commentEvent.commentId,
      parentId: commentEvent.parentId,
    });
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'unrelated',
      confidence: 1,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: false,
      reasoning: 'Thread Continuity Chaining disabled — skipped nested reply comment',
    });
    return;
  }

  // ── 3-Tier Precedence: Post-Specific Campaign > Post-Attached Brand & Materials > Global Campaign ──
  const attachedResource =
    typeof resolvePostAttachedResource === 'function'
      ? await resolvePostAttachedResource(connection.workspace_id, {
          mediaId: commentEvent.mediaId,
          brandUsername: connection.username,
          userId: connection.user_id,
        }).catch(() => null)
      : null;
  const hasPostAttachedBrandMaterials = Boolean(attachedResource?.url || automationConfig.linkUrl);

  const activeCommentCampaigns = await loadActiveWorkspaceCampaigns(
    connection.workspace_id,
    triggerSurface
  );
  if (activeCommentCampaigns.length > 0) {
    const matched = matchCampaignWaterfall(activeCommentCampaigns, {
      surface: triggerSurface,
      text: commentEvent.text,
      mediaId: commentEvent.mediaId,
      parentId: commentEvent.parentId,
      hasPostAttachedBrandMaterials,
    });
    if (matched) {
      const recentCampaignReplies = await lexicalEntropyGuard.getRecentReplies(
        connection.workspace_id,
        10,
        commentEvent.mediaId
      );
      const campaignAutomation = new InstagramCommentAutomation(groqApiKey);
      const execRes = await executeMatchedCampaign({
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        igUserId: connection.platform_user_id,
        brandUsername: connection.username || 'creator',
        accessToken,
        automation: campaignAutomation,
        campaign: matched.campaign,
        surface: triggerSurface,
        triggerEventId: commentEvent.commentId,
        mediaId: commentEvent.mediaId,
        platformUserId: commenterFromId || null,
        username: commentEvent.username,
        inboundText: commentEvent.text,
        recentPublicReplies: recentCampaignReplies,
        vipFollowerThreshold: automationConfig.vipFollowerThreshold,
      });

      if (execRes.executed && (execRes.publicReplySent || execRes.dmSent)) {
        const campaignLogRow = {
          workspace_id: connection.workspace_id,
          comment_id: commentEvent.commentId,
          media_id: commentEvent.mediaId,
          comment_text: commentEvent.text,
          commenter_username: commentEvent.username,
          classification: 'link_request',
          confidence: 1.0,
          suggested_reply: execRes.publicReplyText || '',
          auto_replied: execRes.publicReplySent,
          dm_sent: execRes.dmSent,
          dm_message: execRes.dmText || null,
          flagged_for_review: false,
          lead_score: 2,
          campaign_id: matched.campaign.id,
          trigger_surface: triggerSurface,
          reasoning: `Matched campaign "${matched.campaign.name}" (${matched.matchType}${matched.matchedKeyword ? `: ${matched.matchedKeyword}` : ''})`,
        };
        const { error: campLogErr } = await supabaseAdmin
          .from('instagram_comment_logs')
          .upsert(campaignLogRow, { onConflict: 'comment_id', ignoreDuplicates: false });
        if (campLogErr) {
          logger.warn('Failed to upsert campaign comment log with extended columns — retrying base columns', {
            commentId: commentEvent.commentId,
            error: campLogErr.message,
          });
          const { campaign_id: _cid, trigger_surface: _ts, ...baseCampaignRow } = campaignLogRow;
          const { error: fallbackCampErr } = await supabaseAdmin
            .from('instagram_comment_logs')
            .upsert(baseCampaignRow, { onConflict: 'comment_id', ignoreDuplicates: false });
          if (fallbackCampErr) {
            logger.error('Failed to persist campaign comment log', {
              commentId: commentEvent.commentId,
              error: fallbackCampErr.message,
            });
          }
        }
        if (execRes.publicReplySent && execRes.publicReplyText) {
          await velocityThrottle.recordReply(connection.workspace_id);
          lexicalEntropyGuard.recordReply(
            connection.workspace_id,
            execRes.publicReplyText,
            commentEvent.mediaId
          );
        }
        return;
      }
      if (execRes.skippedReason === 'dedup_window_active' || execRes.skippedReason === 'contact_opted_out') {
        logger.debug('Campaign execution skipped cleanly', {
          reason: execRes.skippedReason,
          campaignId: matched.campaign.id,
          commentId: commentEvent.commentId,
        });
        return;
      }
    }
  }

  // ── Phase 4: Durable Outbound Queue Dispatch via QStash (with exact Poisson latency) ──
  if (queueService.isAvailable()) {
    try {
      const jitterDelaySec = getHumanizedDelaySeconds(
        automationConfig.jitterMinSeconds ?? 25,
        automationConfig.jitterMaxSeconds ?? 120
      );
      const jobId = `job_cmt_${commentEvent.commentId}`;
      await supabaseAdmin.from('instagram_outbound_jobs').upsert({
        workspace_id: connection.workspace_id,
        connection_id: connection.id,
        job_type: 'comment_reply',
        target_id: commentEvent.commentId,
        payload: { commentEvent },
        status: 'queued',
        retry_count: 0,
        max_retries: 3,
      }, { onConflict: 'workspace_id,job_type,target_id', ignoreDuplicates: true });

      // Persist comment in logs before dispatch
      const { error: preQueueLogErr } = await supabaseAdmin.from('instagram_comment_logs').upsert({
        workspace_id: connection.workspace_id,
        comment_id: commentEvent.commentId,
        media_id: commentEvent.mediaId,
        comment_text: commentEvent.text,
        commenter_username: commentEvent.username,
        classification: 'pending',
        confidence: 0,
        suggested_reply: '',
        auto_replied: false,
        delivery_status: 'queued',
        flagged_for_review: false,
        reasoning:
          jitterDelaySec > 0
            ? `Enqueued for durable background dispatch (natural delay: ${jitterDelaySec}s)`
            : 'Enqueued for durable background dispatch',
      }, { onConflict: 'comment_id', ignoreDuplicates: true });
      if (preQueueLogErr) {
        logger.warn('Failed to pre-persist queued comment log', {
          commentId: commentEvent.commentId,
          error: preQueueLogErr.message,
        });
      }

      const msgId = await queueService.enqueueInstagramOutboundTask({
        jobId,
        jobType: 'comment_reply',
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        commentId: commentEvent.commentId,
        mediaId: commentEvent.mediaId,
        commentText: commentEvent.text,
        commenterUsername: commentEvent.username,
        commenterId: commenterFromId,
        parentId: commentEvent.parentId,
        commentTimestamp: commentEvent.timestamp,
        ...(jitterDelaySec > 0 ? { delaySeconds: jitterDelaySec } : {}),
      });

      if (msgId) {
        logger.info('Dispatched Instagram comment to QStash queue with Poisson jitter', {
          commentId: commentEvent.commentId,
          msgId,
          delaySeconds: jitterDelaySec,
        });
        return; // Webhook acknowledged, processing continues asynchronously in worker
      }
    } catch (queueErr) {
      logger.warn('Failed to enqueue comment outbound task — continuing synchronously', { error: queueErr });
    }
  }

  // ── Enforce monthly ig_comments_per_month plan quota (FAIL-CLOSED, UTC month start) ────
  // `human_ai_replies_per_month` reservation is acquired AFTER velocity deferral and held across Groq + logCommentEvent in `finally`.
  let commentPlanLimit: number | undefined;
  let canAutoHideSpamOnPlan = false;
  try {
    const { getPlanContext } = await import('@/lib/middleware/plan-enforcement-middleware');
    const planCtx = await getPlanContext(connection.user_id || '', connection.workspace_id);
    if (!planCtx) {
      await logCommentEvent(connection.workspace_id, commentEvent, {
        classification: 'unrelated',
        confidence: 0,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: 'Plan quota data unavailable — enquiry preserved for human review.',
      });
      return;
    }
    canAutoHideSpamOnPlan = Boolean(planCtx?.features?.auto_hide_spam);
    commentPlanLimit = planCtx?.limits?.human_ai_replies_per_month;
    const monthlyIgLimit = planCtx?.limits?.ig_comments_per_month;
    if (typeof monthlyIgLimit === 'number' && monthlyIgLimit > 0) {
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);
      const { count: monthlyUsed, error: monthlyErr } = await supabaseAdmin
        .from('instagram_comment_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', connection.workspace_id)
        .eq('auto_replied', true)
        .gte('created_at', monthStart.toISOString());

      if (monthlyErr) {
        logger.warn('Failed to query monthly IG comment quota — failing closed', {
          workspaceId: connection.workspace_id,
          commentId: commentEvent.commentId,
          error: monthlyErr.message,
        });
        await logCommentEvent(connection.workspace_id, commentEvent, {
          classification: 'unrelated',
          confidence: 0,
          suggestedReply: '',
          suggestedDM: null,
          threadHook: null,
          leadScore: 0,
          shouldAutoReply: false,
          shouldSendDM: false,
          shouldFlagForReview: true,
          reasoning: 'Usage quota temporarily unavailable — enquiry preserved for human review.',
        });
        return;
      }

      if ((monthlyUsed || 0) >= monthlyIgLimit) {
        logger.warn('Monthly Instagram comment automation quota reached — skipping auto-reply', {
          workspaceId: connection.workspace_id,
          commentId: commentEvent.commentId,
          monthlyUsed,
          monthlyIgLimit,
          plan: planCtx?.plan,
        });
        await logCommentEvent(connection.workspace_id, commentEvent, {
          classification: 'unrelated',
          confidence: 0,
          suggestedReply: '',
          suggestedDM: null,
          threadHook: null,
          leadScore: 0,
          shouldAutoReply: false,
          shouldSendDM: false,
          shouldFlagForReview: true,
          reasoning: `Monthly Instagram comment automation quota reached (${monthlyUsed}/${monthlyIgLimit})`,
        });
        return;
      }
    }
  } catch (planErr) {
    logger.warn('Failed to check monthly IG comment quota in webhook — failing closed', { error: planErr });
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: 'Usage quota temporarily unavailable — enquiry preserved for human review.',
    });
    return;
  }

  // ── Velocity check: enforce hourly rate limits & queue for next hour ────
  const canReply = await velocityThrottle.canReply(
    connection.workspace_id,
    automationConfig.maxRepliesPerHour || 30
  );
  if (!canReply) {
    const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
    logger.info('Velocity limit reached — queuing comment for next hour window', {
      workspaceId: connection.workspace_id,
      commentId: commentEvent.commentId,
      delaySeconds,
    });
    const fallbackJobId = `ig-comment-${commentEvent.commentId}`;
    await supabaseAdmin.from('instagram_outbound_jobs').upsert({
      workspace_id: connection.workspace_id,
      job_type: 'comment_reply',
      target_id: commentEvent.commentId,
      payload: {
        jobId: fallbackJobId,
        jobType: 'comment_reply',
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        commentId: commentEvent.commentId,
        mediaId: commentEvent.mediaId,
        commentText: commentEvent.text,
        commenterUsername: commentEvent.username,
        commentTimestamp: commentEvent.timestamp,
      },
      status: 'queued',
      retry_count: 0,
      max_retries: 3,
      last_error: `Deferred to next hour window (+${delaySeconds}s) due to velocity cap`,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'workspace_id,job_type,target_id' });

    const { error: velocityLogErr } = await supabaseAdmin.from('instagram_comment_logs').upsert({
      workspace_id: connection.workspace_id,
      comment_id: commentEvent.commentId,
      media_id: commentEvent.mediaId,
      comment_text: commentEvent.text,
      commenter_username: commentEvent.username,
      classification: 'pending',
      confidence: 0,
      suggested_reply: '',
      auto_replied: false,
      delivery_status: 'queued',
      flagged_for_review: false,
      reasoning: `Deferred to next hour window (+${delaySeconds}s) due to velocity cap`,
    }, { onConflict: 'comment_id', ignoreDuplicates: true });
    if (velocityLogErr) {
      logger.warn('Failed to log velocity-deferred comment', {
        commentId: commentEvent.commentId,
        error: velocityLogErr.message,
      });
    }

    if (queueService.isAvailable()) {
      await queueService.enqueueInstagramOutboundTask({
        jobId: fallbackJobId,
        jobType: 'comment_reply',
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        commentId: commentEvent.commentId,
        mediaId: commentEvent.mediaId,
        commentText: commentEvent.text,
        commenterUsername: commentEvent.username,
        commenterId: commenterFromId,
        parentId: commentEvent.parentId,
        commentTimestamp: commentEvent.timestamp,
        delaySeconds,
      });
    }
    return;
  }

  // Get the post caption for AI context (best-effort)
  let postCaption = '';
  if (commentEvent.mediaId) {
    try {
      const mediaRes = await fetch(
        `https://graph.instagram.com/${API_VERSIONS.instagram}/${commentEvent.mediaId}?fields=caption`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (mediaRes.ok) {
        const mediaData = await mediaRes.json();
        postCaption = mediaData.caption || '';
      }
    } catch {
      logger.debug('Could not fetch post caption for comment context');
    }
  }

  // ── Fetch recent replies & prior thread turns for context awareness ─────
  const [recentReplies, threadContext] = await Promise.all([
    lexicalEntropyGuard.getRecentReplies(connection.workspace_id, 15, commentEvent.mediaId),
    loadCommentThreadContext(connection.workspace_id, commentEvent.mediaId, commentEvent.username),
  ]);

  // ── Load Adaptive Creator Voice & Brand Materials Context (opt-in) ──────
  if (automationConfig.adaptiveVoiceEnabled) {
    const adaptiveCtx = await loadAdaptiveAiContext(connection.workspace_id, 'comment');
    if (adaptiveCtx.combinedPromptBlock) {
      automationConfig.creatorVoiceContext = adaptiveCtx.combinedPromptBlock;
      automationConfig.allowedFactsText = adaptiveCtx.allowedFactsText;
    }
  }

  // ── Acquire & hold Human AI reply quota reservation across Groq + logCommentEvent ──
  const { checkHumanAiReplyQuota, releaseQuotaReservation } = await import('@/lib/services/automation/aiQuotaGuard');
  const aiReplyQuota = await checkHumanAiReplyQuota(
    connection.workspace_id,
    commentPlanLimit,
    supabaseAdmin,
    { reserve: true }
  );
  if (!aiReplyQuota.allowed) {
    logger.warn('Monthly Human AI reply quota reached — skipping Groq comment reply', {
      workspaceId: connection.workspace_id,
      commentId: commentEvent.commentId,
      used: aiReplyQuota.used,
      limit: aiReplyQuota.limit,
    });
    await logCommentEvent(connection.workspace_id, commentEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      suggestedDM: null,
      threadHook: null,
      leadScore: 0,
      shouldAutoReply: false,
      shouldSendDM: false,
      shouldFlagForReview: true,
      reasoning: aiReplyQuota.reason || 'Monthly Human AI reply quota reached',
    });
    return;
  }

  // ── Thread-continuity dedup: clear post link before AI classification if already DM'd on this post ──
  const alreadySentResourceDm = automationConfig.linkUrl
    ? typeof hasCommenterReceivedPostResourceDm === 'function'
      ? await hasCommenterReceivedPostResourceDm({
          workspaceId: connection.workspace_id,
          platform: 'instagram',
          mediaId: commentEvent.mediaId,
          commenterId: commenterFromId,
          commenterUsername: commentEvent.username,
        })
      : false
    : false;
  if (alreadySentResourceDm) {
    automationConfig.linkUrl = undefined;
    automationConfig.promotionalSubdomainUrl = null;
  }

  // ── Classify (with optional post-specific context) & persist log while holding reservation ──
  const automation = new InstagramCommentAutomation(groqApiKey);
  let result: ClassifiedComment;
  try {
    const postCtxResult = await getPostAutomationContext({
      workspaceId: connection.workspace_id,
      mediaId: commentEvent.mediaId,
    });
    automationConfig.postContext = postCtxResult.ok ? postCtxResult.postContext : undefined;
    automationConfig.requirePostContext = false;
    try {
      result = await automation.classifyAndGenerateReply(
        commentEvent,
        postCaption,
        automationConfig,
        recentReplies,
        ...(threadContext.length > 0 ? [threadContext] : [])
      );
    } catch (aiErr) {
      const err = aiErr instanceof Error ? aiErr : new Error(String(aiErr));
      logger.error('Error during AI comment classification', { error: err, commentId: commentEvent.commentId });
      result = {
        classification: 'unrelated',
        confidence: 0,
        suggestedReply: '',
        suggestedDM: null,
        threadHook: null,
        leadScore: 0,
        shouldAutoReply: false,
        shouldSendDM: false,
        shouldFlagForReview: true,
        reasoning: `AI classification exception: ${err.message}`,
      };
    }

    // Log the comment and classification immediately while slot is held so concurrent webhooks see persisted state
    await logCommentEvent(connection.workspace_id, commentEvent, result);
  } finally {
    releaseQuotaReservation(aiReplyQuota.reservationKey);
  }

  trackPromotionalCommentEvent({
    event: 'comment_promotional_classified',
    workspaceId: connection.workspace_id,
    platform: 'instagram',
    mediaId: commentEvent.mediaId,
    commentId: commentEvent.commentId,
    promotionalLink: result.promotionalLink,
  });

  // Record quality-stop telemetry into adaptive learning memory
  if (result.stoppedByQualityGate) {
    void recordAiReplyFeedback({
      workspaceId: connection.workspace_id,
      channel: 'comment',
      inboundText: commentEvent.text,
      aiDraft: result.suggestedReply,
      action: 'quality_stopped',
      qualityScore: result.qualityScore ?? null,
      stopReason: result.stopReason || 'Quality threshold not met',
    });
  }

  // Enrich Audience Vault CRM contact (non-blocking)
  if (commenterFromId || commentEvent.username) {
    const contactIntent = computeContactIntentScore({
      leadScoreLegacy: result.leadScore,
      classification: result.classification,
      inboundText: commentEvent.text,
      lastInteractionAt: new Date().toISOString(),
    });
    void upsertWorkspaceContact({
      workspaceId: connection.workspace_id,
      platform: 'instagram',
      platformUserId: commenterFromId || commentEvent.username,
      username: commentEvent.username,
      incrementComments: true,
      intentScore: contactIntent.score,
      vipFollowerThreshold: automationConfig.vipFollowerThreshold,
    });
  }

  // Act on the classification
  if (result.shouldAutoReply && result.suggestedReply && result.suggestedReply !== 'SKIP') {
    // Post-linked page URL was strictly resolved in loadAutomationConfig and cleared if already sent to this commenter on this post
    const activeLinkUrl = automationConfig.linkUrl;
    const isExplicitLinkRequest =
      result.classification === 'link_request' || Boolean(result.shouldSendDM);
    const shouldSendPostResourceDm = Boolean(
      activeLinkUrl &&
        !alreadySentResourceDm &&
        result.shouldAutoReply &&
        result.classification !== 'spam' &&
        result.classification !== 'negative' &&
        result.classification !== 'harmful'
    );
    const commenterIgScopedId = (value.from as any)?.id as string | undefined;
    const brandHandle = connection.username ? `@${connection.username}` : 'our profile';

    const requireFollowForPost = Boolean(
      automationConfig.requireFollowForDm || attachedResource?.funnel?.require_follow
    );
    let shouldAskToFollow = false;
    if (shouldSendPostResourceDm && requireFollowForPost) {
      const followCheck = await resolveCommenterFollowStatus({
        workspaceId: connection.workspace_id,
        accessToken,
        commenterId: commenterIgScopedId,
        commenterUsername: commentEvent.username,
        automation,
      });
      shouldAskToFollow = !followCheck.isFollower;
    }

    // ── Humanize the reply through ContentHumanizer ─────────────────────
    let finalReply = result.suggestedReply;
    try {
      const humanized = ContentHumanizer.humanize(finalReply, 'instagram');
      finalReply = humanized.humanized || finalReply;
    } catch {
      logger.debug('ContentHumanizer failed — using raw reply');
    }

    const publicReplyToPost = shouldAskToFollow
      ? formatFollowGatePublicAsk(automationConfig.followAskMessage, brandHandle)
      : shouldSendPostResourceDm && isExplicitLinkRequest
        ? ensureFollowerLinkPublicReply(finalReply, recentReplies, commentEvent.text)
        : finalReply;

    // ── Anti-duplication check (skip for fixed follow-gate prompt) ───────
    const isFactualAnswer =
      result.classification === 'question' ||
      result.classification === 'purchase_intent' ||
      Boolean(result.promotionalLink?.shared);
    const allowedSharedFactsText = [
      automationConfig.postContext,
      automationConfig.dmKnowledgeBase,
      automationConfig.allowedFactsText,
    ]
      .filter(Boolean)
      .join('\n');
    if (
      !shouldAskToFollow &&
      !(shouldSendPostResourceDm && isExplicitLinkRequest) &&
      lexicalEntropyGuard.isTooSimilar(publicReplyToPost, recentReplies, {
        allowedSharedFactsText,
        isFactualAnswer,
      })
    ) {
      logger.info('Reply too similar to recent replies — flagging for review', {
        commentId: commentEvent.commentId,
      });
      result.shouldFlagForReview = true;
    } else {
      // ── Safe bounded jitter delay on synchronous fallback when QStash is unavailable
      const syncMin = Math.min(Math.max(0, automationConfig.jitterMinSeconds ?? 1), 8);
      const syncMax = Math.min(Math.max(syncMin, automationConfig.jitterMaxSeconds ?? 2), 12);
      await humanizedSleep(syncMin, syncMax);

      // Post ONE public reply (either "Follow @author & DM link" OR "Check your DM" OR normal reply)
      const replyResult = await automation.postPublicReply(
        accessToken,
        commentEvent.mediaId,
        commentEvent.commentId,
        publicReplyToPost,
        commentEvent.username
      );

      if (replyResult) {
        await supabaseAdmin
          .from('instagram_comment_logs')
          .update({
            auto_replied: true,
            suggested_reply: publicReplyToPost,
          })
          .eq('comment_id', commentEvent.commentId);
        await velocityThrottle.recordReply(connection.workspace_id);
        lexicalEntropyGuard.recordReply(connection.workspace_id, publicReplyToPost, commentEvent.mediaId);
        trackPromotionalCommentEvent({
          event: 'comment_promotional_reply_sent',
          workspaceId: connection.workspace_id,
          platform: 'instagram',
          mediaId: commentEvent.mediaId,
          commentId: commentEvent.commentId,
          promotionalLink: result.promotionalLink,
        });
        logger.info(
          shouldAskToFollow
            ? 'Follow-gate public comment reply posted (DM slot preserved)'
            : 'Auto-reply posted and logged',
          { commentId: commentEvent.commentId, username: commentEvent.username }
        );
      } else {
        logger.error('Failed to post public reply via Instagram Graph API', { commentId: commentEvent.commentId });
        await supabaseAdmin
          .from('instagram_comment_logs')
          .update({
            auto_replied: false,
            flagged_for_review: true,
            reasoning: `${result.reasoning} (Failed to post reply via Graph API - check account permissions)`,
          })
          .eq('comment_id', commentEvent.commentId);

        await flagCommentForReview(
          connection.workspace_id,
          commentEvent,
          {
            classification: result.classification,
            suggestedReply: publicReplyToPost,
            reasoning: `${result.reasoning} (Failed to post reply via Graph API - check account permissions)`,
          },
          result.leadScore
        );
      }
    }

    // ── Send post-attached resource DM once per commenter per post (unless blocked by follow-gate) ──
    if (shouldSendPostResourceDm && activeLinkUrl && !shouldAskToFollow) {
      let dmText: string;
      const resourceForFunnel = attachedResource || { url: activeLinkUrl, funnel: null };
      if (
        (resourceForFunnel.funnel?.capture_email || resourceForFunnel.funnel?.capture_phone) &&
        typeof preparePostResourceDmDelivery === 'function'
      ) {
        const prepared = await preparePostResourceDmDelivery({
          workspaceId: connection.workspace_id,
          platform: 'instagram',
          connectionId: connection.id,
          brandUsername: connection.username,
          mediaId: commentEvent.mediaId,
          commentId: commentEvent.commentId,
          commenterId: commenterIgScopedId,
          commenterUsername: commentEvent.username,
          resource: resourceForFunnel,
          suggestedDM: result.suggestedDM,
        });
        dmText = prepared.dmText;
      } else {
        dmText =
          typeof buildPostResourceDmMessage === 'function'
            ? buildPostResourceDmMessage({
                url: activeLinkUrl,
                commenterUsername: commentEvent.username,
                suggestedDM: result.suggestedDM,
                seed: commentEvent.commentId,
              })
            : result.suggestedDM ||
              `Hey @${commentEvent.username}! Here's the link you asked for: ${activeLinkUrl}`;
      }
      const dmRes = await automation.sendDmForComment(
        accessToken,
        connection.platform_user_id,
        commentEvent.commentId,
        commenterIgScopedId,
        dmText
      );
      if (dmRes) {
        await supabaseAdmin
          .from('instagram_comment_logs')
          .update({ dm_sent: true })
          .eq('comment_id', commentEvent.commentId);
      }
    }
  }

  if (result.shouldFlagForReview) {
    await flagCommentForReview(connection.workspace_id, commentEvent, result, result.leadScore);
  }

  // ── autoHideSpam: quarantine spam comments via Graph API when flagSpam is ON ──
  if (
    result.classification === 'spam' &&
    automationConfig.flagSpam !== false &&
    (automationConfig.autoHideSpam || canAutoHideSpamOnPlan) &&
    commentEvent.commentId &&
    !commentEvent.commentId.startsWith('test_')
  ) {
    try {
      const hideHost = resolveInstagramApiHost(accessToken);
      const hideParams = new URLSearchParams({ hide: 'true', access_token: accessToken });
      const hideRes = await fetch(
        `${hideHost}/${API_VERSIONS.instagram}/${commentEvent.commentId}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: hideParams.toString(),
        }
      );
      if (hideRes.ok) {
        logger.info('Spam comment hidden via Graph API', { commentId: commentEvent.commentId });
      } else {
        const hideErr = await hideRes.text();
        logger.warn('Failed to hide spam comment', { commentId: commentEvent.commentId, error: hideErr });
      }
    } catch (hideErr) {
      logger.warn('Error hiding spam comment', { commentId: commentEvent.commentId, error: hideErr });
    }
  }
}

// ─── Inbound DM Processing Logic ─────────────────────────────────────────────

async function processDmEvent(igUserId: string, messaging: Record<string, unknown>): Promise<void> {
  const message = messaging.message as Record<string, unknown> | undefined;
  const postback = messaging.postback as Record<string, unknown> | undefined;
  const sender = messaging.sender as Record<string, unknown> | undefined;
  const recipient = messaging.recipient as Record<string, unknown> | undefined;
  const reaction = messaging.reaction as Record<string, unknown> | undefined;
  const messageEdit = messaging.message_edit as Record<string, unknown> | undefined;
  const referral = (messaging.referral || (postback as any)?.referral) as Record<string, unknown> | undefined;

  // Handle lightweight non-text lifecycle events (edits, unsends) cleanly.
  // For `reaction` events: ignore reactions to existing regular DM chat messages,
  // but route Story quick-reaction events through the Story reaction pipeline.
  if (messageEdit) {
    logger.debug('Instagram DM edit received', { igUserId, mid: messageEdit.mid });
    return;
  }
  if ((message as any)?.is_deleted === true) {
    logger.debug('Instagram DM unsend received', { igUserId, mid: message?.mid });
    return;
  }

  let syntheticStoryReaction: {
    messageId: string;
    senderId: string;
    emoji: string;
    storyId?: string;
    timestamp: string;
  } | null = null;

  if (reaction) {
    const reactionAction = String(reaction.action || '').toLowerCase();
    const reactionSenderId = typeof sender?.id === 'string' ? sender.id : '';
    const reactionNameMap: Record<string, string> = {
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
    const reactionName = String(reaction.reaction || '').toLowerCase();
    const reactionEmoji =
      typeof reaction.emoji === 'string' && reaction.emoji.trim()
        ? reaction.emoji.trim()
        : reactionNameMap[reactionName] || '';
    const reactionMid = typeof reaction.mid === 'string' ? reaction.mid : undefined;

    if (reactionAction !== 'react' || !reactionSenderId || reactionSenderId === igUserId || !reactionEmoji) {
      logger.debug('Ignoring non-actionable Instagram reaction event', {
        igUserId,
        reactionAction,
        reactionName,
        hasEmoji: Boolean(reactionEmoji),
      });
      return;
    }

    // If this reaction targets an existing regular DM chat message, ignore it cleanly.
    if (reactionMid) {
      try {
        const { data: dmTarget } = await supabaseAdmin
          .from('instagram_dm_logs')
          .select('id, trigger_surface')
          .eq('message_id', reactionMid)
          .limit(1)
          .maybeSingle();
        if (dmTarget && dmTarget.trigger_surface !== 'story_reply') {
          logger.debug('Ignored reaction on regular DM chat message', { igUserId, reactionMid });
          return;
        }
      } catch {
        // Non-blocking lookup
      }
    }

    const ts = String(messaging.timestamp || Date.now());
    syntheticStoryReaction = {
      messageId: `react_${reactionMid || ts}_${reactionSenderId}`,
      senderId: reactionSenderId,
      emoji: reactionEmoji,
      storyId: reactionMid,
      timestamp: ts,
    };
  }

  if (!syntheticStoryReaction && ((!message && !postback) || !sender)) return;

  // Human Takeover + Phone-Reply Voice Learning on manual outbound replies from the creator's phone
  if (!syntheticStoryReaction && ((message as any)?.is_echo === true || sender?.id === igUserId)) {
    const recipientId = recipient?.id as string | undefined;
    const echoText = typeof message?.text === 'string' ? message.text.trim() : '';
    const echoMid = (message?.mid as string | undefined) || (messaging.mid as string | undefined);
    const echoAppId = (message as any)?.app_id;

    if (
      (echoAppId !== undefined && echoAppId !== null && String(echoAppId).trim().length > 0) ||
      (await isAutomatedOutboundMid(echoMid))
    ) {
      logger.debug('Ignored API-originated outbound DM echo (no Human Takeover pause)', {
        senderId: sender?.id,
        igUserId,
        messageId: echoMid,
        hasAppId: Boolean(echoAppId),
      });
      return;
    }

    if (recipientId && recipientId !== igUserId) {
      try {
        const echoConn = await resolveInstagramConnection(igUserId);
        if (echoConn?.workspace_id) {
          const isAutomated = await isAutomatedDmEcho({
            workspaceId: echoConn.workspace_id,
            recipientId,
            messageId: echoMid,
            appId: echoAppId,
            echoText,
          });
          if (isAutomated) {
            logger.debug('Ignored automated outbound DM echo (no Human Takeover pause)', {
              workspaceId: echoConn.workspace_id,
              recipientId,
              messageId: echoMid,
            });
            return;
          }

          const echoConfig = await loadAutomationConfig(echoConn.workspace_id);
          const takeoverHours = Math.max(0, Number(echoConfig.humanTakeoverHours ?? 24) || 0);
          if (takeoverHours > 0) {
            const pauseUntil = new Date(Date.now() + takeoverHours * 60 * 60 * 1000).toISOString();
            let echoProfile = null;
            try {
              const existingEchoStatus = await getContactAutomationStatus(
                echoConn.workspace_id,
                recipientId,
                'instagram'
              );
              if (!existingEchoStatus.contact?.username) {
                const echoToken = await getOrRefreshAccessToken(echoConn);
                if (echoToken) {
                  const echoAuto = new InstagramCommentAutomation(config.GROQ_API_KEY || '');
                  if (typeof echoAuto.fetchMessagingUserProfile === 'function') {
                    echoProfile = await echoAuto
                      .fetchMessagingUserProfile(echoToken, recipientId)
                      .catch(() => null);
                  }
                }
              }
            } catch {
              // Non-blocking profile resolution
            }
            await upsertWorkspaceContact({
              workspaceId: echoConn.workspace_id,
              platform: 'instagram',
              platformUserId: recipientId,
              username: echoProfile?.username || null,
              profile: echoProfile,
              aiPausedUntil: pauseUntil,
            });
          }
          if (echoText.length >= 8) {
            await recordAiReplyFeedback({
              workspaceId: echoConn.workspace_id,
              channel: 'dm',
              inboundText: '(creator manual phone reply)',
              creatorFinalReply: echoText,
              action: 'phone_echo',
            });
          }
        }
      } catch {
        // Non-blocking
      }
    }
    logger.debug('Handled manual creator phone echo DM (Human Takeover updated)', {
      senderId: sender?.id,
      igUserId,
      isEcho: (message as any)?.is_echo,
    });
    return;
  }

  const quickReply = (message as any)?.quick_reply as Record<string, unknown> | undefined;
  const attachments = Array.isArray((message as any)?.attachments)
    ? ((message as any).attachments as Array<Record<string, any>>)
    : [];
  const firstAttachment = attachments[0];
  const attachmentType = typeof firstAttachment?.type === 'string' ? firstAttachment.type : undefined;
  const replyToStory = (message as any)?.reply_to?.story as Record<string, unknown> | undefined;
  const attachmentStoryId =
    typeof firstAttachment?.payload?.story_id === 'string'
      ? firstAttachment.payload.story_id
      : undefined;
  const storyId =
    syntheticStoryReaction?.storyId ||
    (typeof replyToStory?.id === 'string' ? replyToStory.id : undefined) ||
    attachmentStoryId;
  const storyUrl = typeof replyToStory?.url === 'string' ? replyToStory.url : undefined;
  const adId = typeof referral?.ad_id === 'string' ? referral.ad_id : undefined;

  const isReelShareAttachment =
    attachmentType === 'ig_reel' ||
    attachmentType === 'reel' ||
    (attachmentType === 'share' &&
      (Boolean(firstAttachment?.payload?.reel_video_id) ||
        String(firstAttachment?.payload?.url || '').includes('/reel')));
  const isPostShareAttachment =
    !isReelShareAttachment &&
    (attachmentType === 'share' ||
      attachmentType === 'ig_post' ||
      attachmentType === 'media_share');

  let triggerSurface: CampaignTriggerSurface = 'dm_keyword';
  if (
    syntheticStoryReaction ||
    replyToStory ||
    attachmentType === 'story_reaction' ||
    Boolean(attachmentStoryId)
  ) {
    triggerSurface = 'story_reply';
  } else if (adId) triggerSurface = 'ad_referral';
  else if (attachmentType === 'story_mention') triggerSurface = 'story_mention';
  else if (isReelShareAttachment) triggerSurface = 'reel_share';
  else if (isPostShareAttachment) triggerSurface = 'post_share';

  const postbackPayload =
    (postback?.payload as string | undefined) ||
    (quickReply?.payload as string | undefined) ||
    '';
  const isCampaignPostback =
    postbackPayload.startsWith('OPEN_CAMPAIGN:') ||
    postbackPayload.startsWith('CONFIRM_CAMPAIGN_FOLLOW:');

  let resolvedText =
    syntheticStoryReaction?.emoji ||
    (message?.text as string | undefined) ||
    (quickReply?.payload as string | undefined) ||
    (postback?.payload as string | undefined) ||
    (postback?.title as string | undefined) ||
    '';

  if (!resolvedText && triggerSurface === 'story_reply') {
    const attachmentTitle =
      (typeof firstAttachment?.payload?.title === 'string' && firstAttachment.payload.title.trim()) ||
      (typeof firstAttachment?.title === 'string' && firstAttachment.title.trim()) ||
      '';
    if (attachmentTitle) {
      resolvedText = attachmentTitle;
    } else {
      resolvedText = '❤️';
    }
  } else if (!resolvedText && attachmentType === 'like_heart') {
    resolvedText = '❤️';
  } else if (!resolvedText && attachmentType === 'story_mention') {
    resolvedText = '[Story Mention]';
  } else if (!resolvedText && triggerSurface === 'reel_share') {
    resolvedText = '[Shared Reel]';
  } else if (!resolvedText && triggerSurface === 'post_share') {
    resolvedText = '[Shared Post]';
  }

  const dmEvent: DmEvent = {
    messageId:
      syntheticStoryReaction?.messageId ||
      (messaging.mid as string) ||
      (message?.mid as string) ||
      (postback?.mid as string) ||
      `dm_${sender?.id}_${messaging.timestamp || Date.now()}`,
    senderId: syntheticStoryReaction?.senderId || (sender?.id as string),
    senderUsername: (sender as any)?.username,
    text: resolvedText,
    timestamp: syntheticStoryReaction?.timestamp || (messaging.timestamp as string) || new Date().toISOString(),
    ...(storyId ? { storyId } : {}),
    ...(storyUrl ? { storyUrl } : {}),
  };

  const isEmojiOnlyReaction = classifyStoryEmojiReaction(dmEvent.text).isEmojiOnly;
  const isStoryEmojiReaction = triggerSurface === 'story_reply' && isEmojiOnlyReaction;

  const audioAttachment = attachments.find(
    (a) => a?.type === 'audio' && typeof a?.payload?.url === 'string' && a.payload.url.trim().length > 0
  );
  const hasAudioAttachment = Boolean(audioAttachment);
  const audioAttachmentUrl = hasAudioAttachment ? (audioAttachment!.payload.url as string) : undefined;
  const hasImageAttachment = attachments.some((a) => a?.type === 'image') || attachmentType === 'image';

  if ((!dmEvent.text && !hasAudioAttachment && !hasImageAttachment) || !dmEvent.senderId) {
    logger.debug('Skipping empty DM event');
    return;
  }

  // ── Idempotency guard: skip entirely if this message_id was already processed ──
  const { data: existingDm } = await supabaseAdmin
    .from('instagram_dm_logs')
    .select('id, auto_replied')
    .eq('message_id', dmEvent.messageId)
    .limit(1);
  if (existingDm && existingDm.length > 0) {
    logger.debug('Skipping already-processed DM (idempotency guard)', { messageId: dmEvent.messageId });
    return;
  }

  // ContentGuard check on DM text (skip when empty so audio/image attachments reach multimodal handlers)
  if (dmEvent.text) {
    const guardResult = ContentGuard.validateComment(dmEvent.text);
    if (!guardResult.safe && guardResult.violation.level === 'blocked') {
      logger.info('ContentGuard blocked incoming DM', { code: guardResult.violation.code });
      return;
    }
  }

  // Find the platform connection with multi-tenant isolation
  const connection = await resolveInstagramConnection(igUserId, {
    senderId: dmEvent.senderId,
    mediaId: dmEvent.storyId,
    storyMediaId: dmEvent.storyId,
    recipientId: typeof recipient?.id === 'string' ? recipient.id : undefined,
  });

  if (!connection) {
    logger.warn('No active Instagram connection for DM webhook', { igUserId });
    return;
  }

  const automationConfig = await loadAutomationConfig(connection.workspace_id, {
    brandUsername: connection.username,
  });

  // ── ALWAYS record the inbound DM regardless of auto-reply setting ──────────
  // dmAutoReplyEnabled controls ONLY whether we send an automated reply,
  // NOT whether we record the message in the inbox for human review.
  const groqApiKey = config.GROQ_API_KEY || process.env.GROQ_API_KEY;

  // Load contact status once so active campaign lead-capture replies bypass global follow-gate
  const contactStatus = await getContactAutomationStatus(
    connection.workspace_id,
    dmEvent.senderId,
    'instagram'
  );
  const hasActiveLeadCapture = Boolean(contactStatus.contact?.lead_capture_state);

  // ── Follow-to-Unlock Gate: runs BEFORE dmAutoReplyEnabled bail-out ──────────
  // When require_follow_for_dm is enabled, every inbound DM must be intercepted
  // to check follow status — even if DM auto-reply is disabled. This ensures the
  // "please follow" prompt is always sent, independent of the AI reply setting.
  // Active campaign postbacks and email/phone capture replies bypass the global gate.
  if (
    automationConfig.enabled &&
    automationConfig.requireFollowForDm &&
    !isEmojiOnlyReaction &&
    !isCampaignPostback &&
    !hasActiveLeadCapture
  ) {
    const eligibility = await checkFollowGateDmEligibility(connection.workspace_id, connection.user_id);
    if (!eligibility.allowed) {
      logger.info('DM follow-gate skipped due to policy/quota', {
        workspaceId: connection.workspace_id,
        messageId: dmEvent.messageId,
        reason: eligibility.reason,
      });
      await supabaseAdmin.from('instagram_dm_logs').upsert(
        {
          workspace_id: connection.workspace_id,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'question',
          confidence: 1.0,
          ai_reply: 'SKIP',
          auto_replied: false,
          escalated: true,
          lead_score: 1,
          reasoning: eligibility.reason || 'Follow-gate skipped by automation policy/quota',
          created_at: new Date().toISOString(),
        },
        { onConflict: 'message_id', ignoreDuplicates: false }
      );
      return;
    }

    const followGateAccessToken = await getOrRefreshAccessToken(connection);
    if (!followGateAccessToken) {
      logger.warn('Could not obtain valid access token for DM follow gate', {
        connectionId: connection.id,
        messageId: dmEvent.messageId,
      });
    } else {
      const canReplyGate = await velocityThrottle.canReply(
        `dm:${connection.workspace_id}`,
        automationConfig.dmMaxRepliesPerHour || 20
      );

      const dmLogWindowCutoff = new Date(Date.now() - DM_LOG_WINDOW_MS).toISOString();
      const { data: followGateLogs } = await supabaseAdmin
        .from('instagram_dm_logs')
        .select('message_text, ai_reply, escalated, follow_verified, follow_status, reasoning, created_at')
        .eq('workspace_id', connection.workspace_id)
        .eq('sender_id', dmEvent.senderId)
        .gte('created_at', dmLogWindowCutoff)
        .order('created_at', { ascending: true })
        .limit(30);

      const priorGateTurns = (followGateLogs || []).filter(
        (l: any) => l?.ai_reply && l.ai_reply !== 'SKIP'
      ).length;

      if (canReplyGate && priorGateTurns < 15) {
        const followGateAutomation = new InstagramCommentAutomation(groqApiKey || '');
        const followGateResult = await followGateAutomation.processDmFollowGate({
          dmEvent,
          config: automationConfig,
          accessToken: followGateAccessToken,
          igUserId,
          brandUsername: connection.username || 'creator',
          previousLogs: followGateLogs || [],
        });

        if (followGateResult.handled) {
          const gateSendSucceeded = !!followGateResult.messageId;
          const resolvedSenderUsername = dmEvent.senderUsername || followGateResult.resolvedUsername;
          await supabaseAdmin.from('instagram_dm_logs').upsert(
            {
              workspace_id: connection.workspace_id,
              message_id: dmEvent.messageId,
              sender_id: dmEvent.senderId,
              sender_username: resolvedSenderUsername,
              message_text: dmEvent.text,
              classification: followGateResult.action === 'follow_confirmed' ? 'positive' : 'question',
              confidence: 1.0,
              ai_reply: followGateResult.replyText,
              auto_replied: gateSendSucceeded,
              escalated: !gateSendSucceeded,
              lead_score: followGateResult.isFollowing ? 2 : 1,
              reasoning: gateSendSucceeded
                ? `Follow gate ${followGateResult.action}: isFollowing=${followGateResult.isFollowing}`
                : `Follow gate ${followGateResult.action} DM send failed: isFollowing=${followGateResult.isFollowing}`,
              follow_verified: followGateResult.isFollowing,
              follow_status: followGateResult.isFollowing ? 'following' : 'not_following',
              ...(gateSendSucceeded ? { reply_sent_at: new Date().toISOString() } : {}),
              created_at: new Date().toISOString(),
            },
            { onConflict: 'message_id', ignoreDuplicates: false }
          );

          if (gateSendSucceeded) {
            await velocityThrottle.recordReply(`dm:${connection.workspace_id}`);
          } else {
            try {
              await supabaseAdmin.from('instagram_flagged_dms').upsert(
                {
                  workspace_id: connection.workspace_id,
                  message_id: dmEvent.messageId,
                  sender_id: dmEvent.senderId,
                  sender_username: resolvedSenderUsername,
                  message_text: dmEvent.text,
                  classification: 'question',
                  ai_suggested_reply: followGateResult.replyText,
                  lead_score: followGateResult.isFollowing ? 2 : 1,
                  reasoning: `Follow gate ${followGateResult.action} failed to deliver via Meta API — queued for retry`,
                  status: 'pending',
                },
                { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
              );
            } catch (flagErr) {
              logger.warn('Failed to flag failed follow-gate DM for review', { error: flagErr });
            }
          }

          logger.info('Instagram DM follow gate handled message (pre-filter path)', {
            messageId: dmEvent.messageId,
            action: followGateResult.action,
            isFollowing: followGateResult.isFollowing,
            gateSendSucceeded,
          });
          return;
        }
      }
    }
  }

  const allowStoryEngagementWithoutDmAutoReply =
    triggerSurface === 'story_reply' &&
    (await isAutomationEnabledServer()) &&
    (isStoryEmojiReaction || Boolean(groqApiKey));

  // Pre-check whether a deterministic DM campaign matches when AI DM auto-reply is OFF
  // so keyword campaigns, story mentions, ad referrals, reel shares, postbacks, and
  // lead capture replies still run independently of AI DM auto-reply.
  let preloadedDmCampaignMatch: ReturnType<typeof matchCampaignWaterfall> | undefined;
  if (
    automationConfig.enabled &&
    !allowStoryEngagementWithoutDmAutoReply &&
    (!automationConfig.dmAutoReplyEnabled || !groqApiKey) &&
    !isCampaignPostback &&
    !hasActiveLeadCapture
  ) {
    const activeDmCampaigns = await loadActiveWorkspaceCampaigns(
      connection.workspace_id,
      triggerSurface
    );
    preloadedDmCampaignMatch = matchCampaignWaterfall(activeDmCampaigns, {
      surface: triggerSurface,
      text: dmEvent.text,
      adId,
    });
  }

  const hasDeterministicCampaignHandler =
    automationConfig.enabled &&
    (isCampaignPostback || hasActiveLeadCapture || Boolean(preloadedDmCampaignMatch));

  if (
    !allowStoryEngagementWithoutDmAutoReply &&
    !hasDeterministicCampaignHandler &&
    (!automationConfig.enabled || !automationConfig.dmAutoReplyEnabled || !groqApiKey)
  ) {
    // Record the DM for human review without attempting to auto-reply.
    logger.debug('DM auto-reply disabled — recording for inbox only', {
      workspaceId: connection.workspace_id,
      enabled: automationConfig.enabled,
      dmAutoReplyEnabled: automationConfig.dmAutoReplyEnabled,
      hasGroqKey: !!groqApiKey,
      triggerSurface,
    });

    await logDmEvent(connection.workspace_id, dmEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      leadScore: 0,
      shouldAutoReply: false,
      shouldEscalate: false,
      reasoning: !groqApiKey
        ? 'GROQ_API_KEY not configured'
        : !automationConfig.enabled
          ? 'Automation disabled in settings'
          : 'DM auto-reply disabled — recorded for human review',
    }, triggerSurface);

    // Insert into flagged DMs for human inbox review when auto-reply is off
    if (automationConfig.enabled && !automationConfig.dmAutoReplyEnabled) {
      try {
        await supabaseAdmin.from('instagram_flagged_dms').upsert(
          {
            workspace_id: connection.workspace_id,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: dmEvent.senderUsername,
            message_text: dmEvent.text,
            classification: 'unrelated',
            ai_suggested_reply: null,
            lead_score: 0,
            reasoning: 'DM auto-reply disabled — queued for human review',
            status: 'pending',
          },
          { onConflict: 'message_id', ignoreDuplicates: true }
        );
      } catch (flagErr) {
        logger.warn('Failed to flag incoming DM for inbox', { error: flagErr });
      }
    }
    return;
  }

  // ── Multimodal DM Handling: Voice Notes (Groq Whisper / Cloudflare Workers AI) & Image Screenshots ──
  if (hasAudioAttachment && audioAttachmentUrl) {
    let voiceQuotaReason: string | undefined;
    let transcriptionError: string | undefined;
    if (automationConfig.voiceNoteTranscriptionEnabled) {
      try {
        const { getPlanContext } = await import('@/lib/middleware/plan-enforcement-middleware');
        const { checkVoiceNoteQuota, releaseQuotaReservation } = await import('@/lib/services/automation/aiQuotaGuard');
        const planCtx = await getPlanContext(connection.user_id || '', connection.workspace_id);
        const voiceQuota = await checkVoiceNoteQuota(
          connection.workspace_id,
          planCtx?.limits?.voice_notes_per_month,
          supabaseAdmin,
          { reserve: true }
        );
        if (!voiceQuota.allowed) {
          voiceQuotaReason = voiceQuota.reason || 'Monthly voice-note quota reached';
          logger.warn('Monthly voice-note quota reached — skipping Whisper transcription', {
            workspaceId: connection.workspace_id,
            messageId: dmEvent.messageId,
            used: voiceQuota.used,
            limit: voiceQuota.limit,
          });
        } else {
          try {
            const voiceAccessToken = await getOrRefreshAccessToken(connection);
            const isAutoLang =
              !automationConfig.responseLanguage || automationConfig.responseLanguage === 'auto';
            const fallbackLanguageHint = isAutoLang
              ? await inferRecentIndicLanguageHint(connection.workspace_id, dmEvent.senderId)
              : undefined;
            const transcribed = await transcribeInstagramVoiceNote(audioAttachmentUrl, groqApiKey, {
              metaAccessToken: voiceAccessToken || undefined,
              languageHint: automationConfig.responseLanguage,
              ...(fallbackLanguageHint ? { fallbackLanguageHint } : {}),
            });
            if (transcribed.ok && transcribed.transcript) {
              dmEvent.text = `[Voice Note]: ${transcribed.transcript}`;
            } else {
              transcriptionError = transcribed.error || 'empty transcript';
            }
          } finally {
            releaseQuotaReservation(voiceQuota.reservationKey);
          }
        }
      } catch (voiceQuotaErr) {
        voiceQuotaReason = 'Voice-note quota temporarily unavailable — routed to Triage Queue for review';
        logger.warn('Failed to check voice-note quota in webhook — failing closed', { error: voiceQuotaErr });
      }
    }
    if (!dmEvent.text) {
      dmEvent.text = '[Voice Note attached]';
      const voiceNoteReason =
        voiceQuotaReason ||
        (automationConfig.voiceNoteTranscriptionEnabled
          ? `Inbound Voice Note transcription failed (${transcriptionError || 'empty transcript'}) — routed to Triage for manual review`
          : 'Inbound Voice Note received — enable Voice Note Transcription in settings or reply manually');
      await logDmEvent(connection.workspace_id, dmEvent, {
        classification: 'question',
        confidence: 1,
        suggestedReply: '',
        leadScore: 1,
        shouldAutoReply: false,
        shouldEscalate: true,
        reasoning: voiceNoteReason,
      });
      await supabaseAdmin.from('instagram_flagged_dms').upsert(
        {
          workspace_id: connection.workspace_id,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'question',
          ai_suggested_reply: null,
          lead_score: 1,
          reasoning: voiceNoteReason,
          status: 'pending',
        },
        { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
      );
      return;
    }
  } else if (hasImageAttachment && !dmEvent.text) {
    dmEvent.text = '[Image / Screenshot attached]';
    await logDmEvent(connection.workspace_id, dmEvent, {
      classification: 'support',
      confidence: 1,
      suggestedReply: '',
      leadScore: 2,
      shouldAutoReply: false,
      shouldEscalate: true,
      reasoning: 'Inbound image/screenshot attachment — routed to Triage Queue for human inspection',
    });
    await supabaseAdmin.from('instagram_flagged_dms').upsert(
      {
        workspace_id: connection.workspace_id,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'support',
        ai_suggested_reply: null,
        lead_score: 2,
        reasoning: 'Image/screenshot received — routed to creator Triage Queue',
        status: 'pending',
      },
      { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
    );
    return;
  }

  // ── Contact Opt-Out ("STOP"/"START") & 24h Human Takeover Pause Guard ────
  if (isOptInResumeSignal(dmEvent.text)) {
    await upsertWorkspaceContact({
      workspaceId: connection.workspace_id,
      platform: 'instagram',
      platformUserId: dmEvent.senderId,
      username: dmEvent.senderUsername,
      optedOut: false,
    });
  } else {
    const earlyStop = detectConversationStopSignal(dmEvent.text, { channel: 'dm', priorAssistantTurns: 0 });
    if (earlyStop.shouldStop && earlyStop.optOut) {
      await upsertWorkspaceContact({
        workspaceId: connection.workspace_id,
        platform: 'instagram',
        platformUserId: dmEvent.senderId,
        username: dmEvent.senderUsername,
        optedOut: true,
      });
      await logDmEvent(connection.workspace_id, dmEvent, {
        classification: 'unrelated',
        confidence: 1,
        suggestedReply: 'SKIP',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: false,
        reasoning: earlyStop.explanation || 'User opted out ("STOP")',
      });
      return;
    }
    if (contactStatus.optedOut || (contactStatus.aiPaused && !isEmojiOnlyReaction)) {
      await logDmEvent(connection.workspace_id, dmEvent, {
        classification: 'unrelated',
        confidence: 1,
        suggestedReply: 'SKIP',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: false,
        reasoning: contactStatus.optedOut
          ? 'Contact previously opted out — automation suppressed'
          : `AI paused until ${contactStatus.aiPausedUntil} (Human Takeover active)`,
      });
      return;
    }
  }

  // ── Active Conversational Lead Capture Turn (Email / Phone Extraction) ────
  if (contactStatus.contact?.lead_capture_state) {
    const captureState = contactStatus.contact.lead_capture_state;
    const captureAccessToken = await getOrRefreshAccessToken(connection);
    if (captureAccessToken) {
      const captureEval = evaluateLeadCaptureTurn(dmEvent.text, captureState);
      const captureAutomation = new InstagramCommentAutomation(groqApiKey || '');
      if (captureEval.status === 'captured') {
        const capturedAt = new Date().toISOString();
        const nextIntent = computeContactIntentScore({
          leadScoreLegacy: 3,
          classification: 'purchase_intent',
          hasEmail: Boolean(captureEval.email || contactStatus.contact.email),
          hasPhone: Boolean(captureEval.phone || contactStatus.contact.phone),
          isFollowing: contactStatus.contact.is_following_business,
          isVip: contactStatus.contact.is_vip,
          totalClicks: contactStatus.contact.total_clicks || 0,
          totalComments: contactStatus.contact.total_comments || 0,
          totalDms: (contactStatus.contact.total_dms || 0) + 1,
          lastInteractionAt: capturedAt,
        });
        await upsertWorkspaceContact({
          workspaceId: connection.workspace_id,
          platform: 'instagram',
          platformUserId: dmEvent.senderId,
          username: dmEvent.senderUsername,
          email: captureEval.email,
          phone: captureEval.phone,
          consentSource: 'instagram_dm_opt_in',
          clearLeadCaptureState: true,
          incrementDms: true,
          intentScore: nextIntent.score,
        });
        await captureAutomation.sendPrivateMessage(
          captureAccessToken,
          igUserId,
          dmEvent.senderId,
          captureEval.replyText
        );

        // Update campaign enrollment lead_captured & stage so funnel metrics stay accurate
        // Skip campaign_enrollments UUID queries when capture originated from a Brand & Materials page.
        const isBrandMaterialsCapture =
          typeof captureState.campaignId === 'string' &&
          captureState.campaignId.startsWith('brand_materials:');
        let resolvedEnrollmentId = captureState.enrollmentId || null;
        if (!isBrandMaterialsCapture) {
          try {
            if (!resolvedEnrollmentId && captureState.campaignId) {
              const { data: latestEnroll } = await supabaseAdmin
                .from('campaign_enrollments')
                .select('id')
                .eq('workspace_id', connection.workspace_id)
                .eq('campaign_id', captureState.campaignId)
                .eq('platform_user_id', dmEvent.senderId)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
              resolvedEnrollmentId = latestEnroll?.id || null;
            }
            if (resolvedEnrollmentId) {
              await supabaseAdmin
                .from('campaign_enrollments')
                .update({
                  lead_captured: true,
                  stage: 'delivered',
                  dm_sent_at: capturedAt,
                  updated_at: capturedAt,
                })
                .eq('id', resolvedEnrollmentId);
            }
          } catch {
            // Non-fatal
          }
        }

        // Schedule delayed unclicked nudge after post-capture link delivery
        if (captureState.nudgeEnabled && captureState.nudgeText && resolvedEnrollmentId) {
          void scheduleCampaignNudge({
            workspaceId: connection.workspace_id,
            connectionId: captureState.connectionId || connection.id,
            platformUserId: dmEvent.senderId,
            username: dmEvent.senderUsername || contactStatus.contact.username,
            brandUsername: captureState.brandUsername || connection.username || 'creator',
            campaignId: captureState.campaignId,
            enrollmentId: resolvedEnrollmentId,
            nudgeDelayMinutes: captureState.nudgeDelayMinutes,
            nudgeText: captureState.nudgeText,
            linkUrl: captureState.ctaUrl,
          });
        }

        if (captureEval.email && captureState.sendEmailDelivery) {
          void sendLeadDeliveryEmail({
            toEmail: captureEval.email,
            recipientName: contactStatus.contact.full_name || dmEvent.senderUsername,
            brandName: connection.username ? `@${connection.username}` : 'Unool Creator',
            subject: captureState.emailSubject,
            body: captureState.emailBody,
            resourceUrl: captureState.ctaUrl,
          });
        }
        void dispatchWorkspaceWebhooks(connection.workspace_id, 'lead.captured', {
          contactId: contactStatus.contact.id,
          username: dmEvent.senderUsername || contactStatus.contact.username,
          email: captureEval.email,
          phone: captureEval.phone,
          campaignId: captureState.campaignId,
          intentScore: nextIntent.score,
        });
        void recordBudgetedNotification({
          workspaceId: connection.workspace_id,
          type: 'hot_lead',
          title: `New lead captured: ${captureEval.email || captureEval.phone}`,
          body: `From @${dmEvent.senderUsername || contactStatus.contact.username || dmEvent.senderId}`,
          dedupKey: `lead:${contactStatus.contact.id}:${captureEval.email || captureEval.phone}`,
        });
        await logDmEvent(connection.workspace_id, dmEvent, {
          classification: 'purchase_intent',
          confidence: 1,
          suggestedReply: captureEval.replyText,
          leadScore: 3,
          shouldAutoReply: true,
          shouldEscalate: false,
          reasoning: `Captured consented lead (${captureEval.email || captureEval.phone})`,
        });
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({ auto_replied: true, reply_sent_at: capturedAt })
          .eq('workspace_id', connection.workspace_id)
          .eq('message_id', dmEvent.messageId);
        return;
      } else if (captureEval.status === 'declined') {
        await upsertWorkspaceContact({
          workspaceId: connection.workspace_id,
          platform: 'instagram',
          platformUserId: dmEvent.senderId,
          clearLeadCaptureState: true,
          incrementDms: true,
        });
        if (captureState.enrollmentId) {
          try {
            await supabaseAdmin
              .from('campaign_enrollments')
              .update({
                stage: 'declined',
                updated_at: new Date().toISOString(),
              })
              .eq('id', captureState.enrollmentId);
          } catch {
            // Non-fatal
          }
        }
        await captureAutomation.sendPrivateMessage(
          captureAccessToken,
          igUserId,
          dmEvent.senderId,
          captureEval.replyText
        );
        return;
      } else if (captureEval.status === 'reprompt') {
        await upsertWorkspaceContact({
          workspaceId: connection.workspace_id,
          platform: 'instagram',
          platformUserId: dmEvent.senderId,
          leadCaptureState: captureEval.nextState,
          incrementDms: true,
        });
        await captureAutomation.sendPrivateMessage(
          captureAccessToken,
          igUserId,
          dmEvent.senderId,
          captureEval.replyText
        );
        return;
      } else {
        await upsertWorkspaceContact({
          workspaceId: connection.workspace_id,
          platform: 'instagram',
          platformUserId: dmEvent.senderId,
          clearLeadCaptureState: true,
        });
      }
    }
  }

  // ── Opening DM Postback Button / Campaign Follow Confirmation ─────────────
  if (isCampaignPostback) {
    const [, targetCampaignId, targetEnrollmentId] = postbackPayload.split(':');
    if (targetCampaignId) {
      const { data: targetCamp } = await supabaseAdmin
        .from('instagram_campaigns')
        .select('*')
        .eq('id', targetCampaignId)
        .eq('workspace_id', connection.workspace_id)
        .maybeSingle();
      const postbackToken = await getOrRefreshAccessToken(connection);
      if (targetCamp && postbackToken) {
        const pbAutomation = new InstagramCommentAutomation(groqApiKey || '');
        const execRes = await executeMatchedCampaign({
          workspaceId: connection.workspace_id,
          connectionId: connection.id,
          igUserId: connection.platform_user_id,
          brandUsername: connection.username || 'creator',
          accessToken: postbackToken,
          automation: pbAutomation,
          campaign: { ...targetCamp, dedup_user_post_hours: 0 },
          surface: 'dm_keyword',
          triggerEventId: dmEvent.messageId,
          platformUserId: dmEvent.senderId,
          username: dmEvent.senderUsername,
          inboundText: dmEvent.text,
          vipFollowerThreshold: automationConfig.vipFollowerThreshold,
          existingEnrollmentId: targetEnrollmentId || null,
        });
        if (execRes.executed && execRes.dmSent) {
          await velocityThrottle.recordReply(`dm:${connection.workspace_id}`);
          return;
        }
      }
    }
  }

  // ── Hybrid Deterministic DM / Story / Mention / Ad / Reel-Share Campaigns ──
  const matchedDmCamp =
    preloadedDmCampaignMatch !== undefined
      ? preloadedDmCampaignMatch
      : matchCampaignWaterfall(
          await loadActiveWorkspaceCampaigns(connection.workspace_id, triggerSurface),
          {
            surface: triggerSurface,
            text: dmEvent.text,
            adId,
          }
        );
  if (matchedDmCamp) {
      const dmCampToken = await getOrRefreshAccessToken(connection);
      if (dmCampToken) {
        const dmCampAutomation = new InstagramCommentAutomation(groqApiKey || '');
        const execRes = await executeMatchedCampaign({
          workspaceId: connection.workspace_id,
          connectionId: connection.id,
          igUserId: connection.platform_user_id,
          brandUsername: connection.username || 'creator',
          accessToken: dmCampToken,
          automation: dmCampAutomation,
          campaign: matchedDmCamp.campaign,
          surface: triggerSurface,
          triggerEventId: dmEvent.messageId,
          platformUserId: dmEvent.senderId,
          username: dmEvent.senderUsername,
          inboundText: dmEvent.text,
          vipFollowerThreshold: automationConfig.vipFollowerThreshold,
        });
        if (execRes.executed && execRes.dmSent) {
          await supabaseAdmin.from('instagram_dm_logs').upsert(
            {
              workspace_id: connection.workspace_id,
              message_id: dmEvent.messageId,
              sender_id: dmEvent.senderId,
              sender_username: dmEvent.senderUsername,
              message_text: dmEvent.text,
              classification: 'link_request',
              confidence: 1.0,
              ai_reply: execRes.dmText || '',
              auto_replied: true,
              escalated: false,
              lead_score: 2,
              campaign_id: matchedDmCamp.campaign.id,
              trigger_surface: triggerSurface,
              attachment_type: attachmentType || null,
              reply_sent_at: new Date().toISOString(),
              reasoning: `Matched ${triggerSurface} campaign "${matchedDmCamp.campaign.name}"`,
            },
            { onConflict: 'message_id', ignoreDuplicates: false }
          );
          await velocityThrottle.recordReply(`dm:${connection.workspace_id}`);
          return;
        }
      }
  }

  // Post-campaign guard: if we bypassed the early bail-out for a deterministic campaign
  // or postback that did not execute/send, do NOT fall through into AI DM auto-reply.
  if (
    !allowStoryEngagementWithoutDmAutoReply &&
    (!automationConfig.enabled || !automationConfig.dmAutoReplyEnabled || !groqApiKey)
  ) {
    await logDmEvent(connection.workspace_id, dmEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      leadScore: 0,
      shouldAutoReply: false,
      shouldEscalate: false,
      reasoning: !groqApiKey
        ? 'GROQ_API_KEY not configured'
        : !automationConfig.enabled
          ? 'Automation disabled in settings'
          : 'DM auto-reply disabled — recorded for human review',
    }, triggerSurface);
    return;
  }

  // ── Active Hours Guard for AI DM Replies (opt-in; default OFF) ────────────
  if (!isWithinActiveHours(automationConfig)) {
    logger.info('Outside active hours — logging DM without auto-reply', {
      workspaceId: connection.workspace_id,
      messageId: dmEvent.messageId,
    });
    return;
  }

  // ── Phase 4: Durable Outbound Queue Dispatch via QStash (with optional Burst Debounce) ──
  if (queueService.isAvailable()) {
    try {
      const debounceSec =
        triggerSurface === 'story_reply' || isEmojiOnlyReaction
          ? 0
          : Math.max(0, Math.min(15, automationConfig.dmDebounceSeconds || 0));
      let isDebounced = false;
      if (debounceSec > 0) {
        const buf = await appendDmToBurstBuffer(
          connection.workspace_id,
          dmEvent.senderId,
          dmEvent.messageId,
          dmEvent.text
        );
        isDebounced = buf.buffered;
      }

      const jobId = `job_dm_${dmEvent.messageId}`;
      await supabaseAdmin.from('instagram_outbound_jobs').upsert({
        workspace_id: connection.workspace_id,
        connection_id: connection.id,
        job_type: 'dm_reply',
        target_id: dmEvent.messageId,
        payload: { dmEvent },
        status: 'queued',
        retry_count: 0,
        max_retries: 3,
      }, { onConflict: 'workspace_id,job_type,target_id', ignoreDuplicates: true });

      // Persist DM in logs before dispatch (preserving trigger_surface for Story feed visibility)
      await supabaseAdmin.from('instagram_dm_logs').upsert({
        workspace_id: connection.workspace_id,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'pending',
        confidence: 0,
        ai_reply: '',
        auto_replied: false,
        delivery_status: 'queued',
        escalated: false,
        trigger_surface: triggerSurface,
        reasoning: isDebounced
          ? `Buffered for ${debounceSec}s burst coalescing`
          : triggerSurface === 'story_reply'
            ? 'Story interaction enqueued for durable background dispatch'
            : 'Enqueued for durable background dispatch',
      }, { onConflict: 'message_id', ignoreDuplicates: true });

      const msgId = await queueService.enqueueInstagramOutboundTask({
        jobId,
        jobType: 'dm_reply',
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        messageId: dmEvent.messageId,
        senderId: dmEvent.senderId,
        senderUsername: dmEvent.senderUsername,
        dmText: dmEvent.text,
        triggerSurface,
        attachmentType,
        storyId: dmEvent.storyId,
        storyUrl: dmEvent.storyUrl,
        debounced: isDebounced || undefined,
        delaySeconds: isDebounced ? debounceSec : undefined,
      });

      if (msgId) {
        logger.info('Dispatched Instagram DM to QStash queue', { messageId: dmEvent.messageId, msgId, isDebounced });
        return; // Webhook acknowledged, processing continues asynchronously in worker
      }
    } catch (queueErr) {
      logger.warn('Failed to enqueue DM outbound task — continuing synchronously', { error: queueErr });
    }
  }

  // Velocity check for DMs — queue for next hour window instead of dropping
  const canReply = await velocityThrottle.canReply(
    `dm:${connection.workspace_id}`,
    automationConfig.dmMaxRepliesPerHour || 20
  );
  if (!canReply) {
    const delaySeconds = velocityThrottle.getSecondsUntilNextHourBucket(30, 180);
    logger.info('DM velocity limit reached — queuing DM for next hour window', {
      workspaceId: connection.workspace_id,
      messageId: dmEvent.messageId,
      delaySeconds,
    });
    const fallbackDmJobId = `ig-dm-${dmEvent.messageId}`;
    await supabaseAdmin.from('instagram_outbound_jobs').upsert({
      workspace_id: connection.workspace_id,
      job_type: 'dm_reply',
      target_id: dmEvent.messageId,
      payload: {
        jobId: fallbackDmJobId,
        jobType: 'dm_reply',
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        messageId: dmEvent.messageId,
        senderId: dmEvent.senderId,
        senderUsername: dmEvent.senderUsername,
        dmText: dmEvent.text,
      },
      status: 'queued',
      retry_count: 0,
      max_retries: 3,
      last_error: `Deferred to next hour window (+${delaySeconds}s) due to velocity cap`,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'workspace_id,job_type,target_id' });

    if (queueService.isAvailable()) {
      await queueService.enqueueInstagramOutboundTask({
        jobId: fallbackDmJobId,
        jobType: 'dm_reply',
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        messageId: dmEvent.messageId,
        senderId: dmEvent.senderId,
        senderUsername: dmEvent.senderUsername,
        dmText: dmEvent.text,
        triggerSurface,
        storyId: dmEvent.storyId,
        storyUrl: dmEvent.storyUrl,
        delaySeconds,
      });
    }
    return;
  }

  const accessToken = await getOrRefreshAccessToken(connection);
  if (!accessToken) {
    logger.error('Failed to obtain valid access token for DM automation', { connectionId: connection.id });
    await logDmEvent(connection.workspace_id, dmEvent, {
      classification: 'unrelated',
      confidence: 0,
      suggestedReply: '',
      leadScore: 0,
      shouldAutoReply: false,
      shouldEscalate: false,
      reasoning: 'Failed to decrypt or refresh access token',
    });
    return;
  }

  // ── Load plan quota before DM AI calls (FAIL-CLOSED; reservation held across AI + logDmEvent) ──
  const { checkHumanAiReplyQuota: checkDmAiQuota, releaseQuotaReservation: releaseDmQuota } = await import('@/lib/services/automation/aiQuotaGuard');
  let dmPlanLimit: number | undefined;
  try {
    const { getPlanContext } = await import('@/lib/middleware/plan-enforcement-middleware');
    const planCtx = await getPlanContext(connection.user_id || '', connection.workspace_id);
    if (!planCtx) {
      const missingReason = 'Plan quota data unavailable — enquiry preserved for human review.';
      await logDmEvent(connection.workspace_id, dmEvent, {
        classification: 'question',
        confidence: 0,
        suggestedReply: '',
        leadScore: 0,
        shouldAutoReply: false,
        shouldEscalate: true,
        reasoning: missingReason,
      }, triggerSurface);
      await supabaseAdmin.from('instagram_flagged_dms').upsert(
        {
          workspace_id: connection.workspace_id,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'question',
          ai_suggested_reply: null,
          lead_score: 0,
          reasoning: missingReason,
          status: 'pending',
        },
        { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
      );
      return;
    }
    dmPlanLimit = planCtx?.limits?.human_ai_replies_per_month;
  } catch (dmQuotaErr) {
    const unavailableReason = 'Usage quota temporarily unavailable — enquiry preserved for human review.';
    logger.warn('Failed to load DM plan context in webhook — failing closed', { error: dmQuotaErr });
    await logDmEvent(connection.workspace_id, dmEvent, {
      classification: 'question',
      confidence: 0,
      suggestedReply: '',
      leadScore: 0,
      shouldAutoReply: false,
      shouldEscalate: true,
      reasoning: unavailableReason,
    }, triggerSurface);
    await supabaseAdmin.from('instagram_flagged_dms').upsert(
      {
        workspace_id: connection.workspace_id,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'question',
        ai_suggested_reply: null,
        lead_score: 0,
        reasoning: unavailableReason,
        status: 'pending',
      },
      { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
    );
    return;
  }

  const automation = new InstagramCommentAutomation(groqApiKey || '');

  // ── Story Reactions & Context-Aware Story Reply AI (plus standalone emoji reactions) ──
  // Standalone emoji-only reactions attach a native reaction only (never a text DM reply).
  if (triggerSurface === 'story_reply' || isEmojiOnlyReaction) {
    let adaptiveStoryCtx: string | undefined;
    if (automationConfig.adaptiveVoiceEnabled && !isEmojiOnlyReaction) {
      const ctx = await loadAdaptiveAiContext(connection.workspace_id, 'dm');
      adaptiveStoryCtx = ctx.combinedPromptBlock || undefined;
    }

    let storyQuotaKey: string | undefined;
    if (!isEmojiOnlyReaction) {
      const storyQuota = await checkDmAiQuota(
        connection.workspace_id,
        dmPlanLimit,
        supabaseAdmin,
        { reserve: true }
      );
      if (!storyQuota.allowed) {
        const storyReason = storyQuota.reason || 'Monthly Human AI reply quota reached';
        await logDmEvent(connection.workspace_id, dmEvent, {
          classification: 'question',
          confidence: 0,
          suggestedReply: '',
          leadScore: 0,
          shouldAutoReply: false,
          shouldEscalate: true,
          reasoning: storyReason,
        }, triggerSurface);
        await supabaseAdmin.from('instagram_flagged_dms').upsert(
          {
            workspace_id: connection.workspace_id,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: dmEvent.senderUsername,
            message_text: dmEvent.text,
            classification: 'question',
            ai_suggested_reply: null,
            lead_score: 0,
            reasoning: storyReason,
            status: 'pending',
          },
          { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
        );
        return;
      }
      storyQuotaKey = storyQuota.reservationKey;
    }

    let storyRes;
    try {
      storyRes = await processStoryReplyInbound({
      supabaseClient: supabaseAdmin,
      workspaceId: connection.workspace_id,
      igUserId: connection.platform_user_id || igUserId,
      accessToken,
      automation,
      dmEvent,
      groqApiKey: groqApiKey || '',
      brandUsername: connection.username || undefined,
      brandPersona: automationConfig.brandPersona,
      customInstructions: automationConfig.customInstructions,
      dmKnowledgeBase: automationConfig.dmKnowledgeBase,
      creatorVoiceContext: adaptiveStoryCtx,
      responseLanguage: automationConfig.responseLanguage,
      responseStyle: automationConfig.responseStyle,
      writingScript: automationConfig.writingScript,
      triggerSurface: triggerSurface === 'story_reply' ? 'story_reply' : 'dm_keyword',
      reactionOnlyNoDmFallback: triggerSurface !== 'story_reply',
      onReplySent: async () => {
        await velocityThrottle.recordReply(`dm:${connection.workspace_id}`);
      },
    });
    } finally {
      releaseDmQuota(storyQuotaKey);
    }

    logger.info('Instagram Story reply processed (sync path)', {
      messageId: dmEvent.messageId,
      storyId: dmEvent.storyId,
      outcome: storyRes.outcome,
      reactionMode: storyRes.reactionMode,
    });
    return;
  }

  // ── Multi-Turn Conversation Memory Engine (10 to 15 turns, rolling 48-hour window) ──────────
  // Fetch chronological conversation history for this sender in this workspace
  const dmLogWindowCutoff = new Date(Date.now() - DM_LOG_WINDOW_MS).toISOString();
  const { data: previousLogs } = await supabaseAdmin
    .from('instagram_dm_logs')
    .select('message_text, ai_reply, escalated, follow_verified, follow_status, reasoning, created_at')
    .eq('workspace_id', connection.workspace_id)
    .eq('sender_id', dmEvent.senderId)
    .gte('created_at', dmLogWindowCutoff)
    .order('created_at', { ascending: true })
    .limit(30);

  const conversationHistory: ConversationMessage[] = [];
  let conversationTurnCount = 0;
  let alreadyEscalated = false;

  if (previousLogs && previousLogs.length > 0) {
    for (const log of previousLogs) {
      const reasoningStr = String((log as any).reasoning || '');
      const isStoryLog =
        reasoningStr.startsWith('[Story Reaction]') ||
        reasoningStr.startsWith('[Story Reply');
      if (isStoryLog) {
        continue;
      }
      if ((log as any).escalated === true) {
        alreadyEscalated = true;
      }
      if (log.message_text) {
        conversationHistory.push({ role: 'user', text: log.message_text });
      }
      if (log.ai_reply && log.ai_reply !== 'SKIP') {
        conversationHistory.push({ role: 'assistant', text: log.ai_reply });
        conversationTurnCount++;
      }
    }
  }

  // If conversation has already reached the 15-reply ceiling, stop auto-replying to prevent endless loops.
  // Send a single warm handoff notice on first breach (if not already escalated) so the user isn't ghosted.
  if (conversationTurnCount >= 15) {
    logger.info('DM conversation reached turn limit (15+ replies)', {
      workspaceId: connection.workspace_id,
      senderId: dmEvent.senderId,
      conversationTurnCount,
      alreadyEscalated,
    });

    const handoffText = !alreadyEscalated && (automationConfig.dmEscalationEnabled ?? true)
      ? "Hey! I'm passing your conversation directly over to our team so someone can give you a proper hand from here — they'll reply shortly 😊"
      : 'SKIP';

    let handoffSent = false;
    if (handoffText !== 'SKIP') {
      const sendRes = await automation.sendPrivateMessage(accessToken, igUserId, dmEvent.senderId, handoffText);
      handoffSent = !!sendRes;
    }

    await logDmEvent(connection.workspace_id, dmEvent, {
      classification: 'unrelated',
      confidence: 1.0,
      suggestedReply: handoffSent ? handoffText : 'SKIP',
      leadScore: 1,
      shouldAutoReply: false,
      shouldEscalate: true,
      reasoning: 'Conversation turn limit reached (15 replies); escalated for human handling.',
    });

    if (handoffSent || alreadyEscalated) {
      await supabaseAdmin
        .from('instagram_dm_logs')
        .update({ auto_replied: handoffSent, escalated: true })
        .eq('workspace_id', connection.workspace_id)
        .eq('message_id', dmEvent.messageId);
    }

    try {
      await supabaseAdmin.from('instagram_flagged_dms').upsert(
        {
          workspace_id: connection.workspace_id,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: dmEvent.senderUsername,
          message_text: dmEvent.text,
          classification: 'unrelated',
          ai_suggested_reply: handoffSent ? handoffText : null,
          lead_score: 1,
          reasoning: 'Conversation turn limit reached (15 replies); escalated for human handling.',
          status: 'pending',
        },
        { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
      );
    } catch (flagErr) {
      logger.warn('Failed to upsert turn-limit DM into flagged inbox', { error: flagErr });
    }
    return;
  }

  const currentTurn = conversationTurnCount + 1;
  const brandName = connection.username ? `@${connection.username}` : 'our product';

  // Intelligent Conversation Stopper on synchronous DM path (when enabled)
  if (automationConfig.autoStopOnLowQuality) {
    const syncStop = detectConversationStopSignal(dmEvent.text, {
      channel: 'dm',
      priorAssistantTurns: conversationTurnCount,
    });
    if (syncStop.shouldStop) {
      await logDmEvent(connection.workspace_id, dmEvent, {
        classification: syncStop.escalate ? 'negative' : 'unrelated',
        confidence: 1,
        suggestedReply: 'SKIP',
        leadScore: syncStop.escalate ? 2 : 0,
        shouldAutoReply: false,
        shouldEscalate: syncStop.escalate,
        reasoning: syncStop.explanation || 'Stopped by intelligent conversation stopper',
      });
      if (syncStop.escalate) {
        await supabaseAdmin.from('instagram_flagged_dms').upsert(
          {
            workspace_id: connection.workspace_id,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: dmEvent.senderUsername,
            message_text: dmEvent.text,
            classification: 'negative',
            ai_suggested_reply: null,
            lead_score: 2,
            reasoning: syncStop.explanation || 'Escalated for human handling',
            status: 'pending',
          },
          { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
        );
      }
      return;
    }
  }

  // Load Adaptive Creator Voice + Learned Exemplars + Brand Materials context (opt-in)
  if (automationConfig.adaptiveVoiceEnabled) {
    const adaptiveDmCtx = await loadAdaptiveAiContext(connection.workspace_id, 'dm');
    if (adaptiveDmCtx.combinedPromptBlock) {
      automationConfig.creatorVoiceContext = adaptiveDmCtx.combinedPromptBlock;
      automationConfig.allowedFactsText = adaptiveDmCtx.allowedFactsText;
    }
  }

  // Acquire & hold Human AI reply quota reservation across Groq DM call + logDmEvent
  const dmAiQuota = await checkDmAiQuota(
    connection.workspace_id,
    dmPlanLimit,
    supabaseAdmin,
    { reserve: true }
  );
  if (!dmAiQuota.allowed) {
    logger.warn('Monthly Human AI reply quota reached — skipping Groq DM reply', {
      workspaceId: connection.workspace_id,
      messageId: dmEvent.messageId,
      used: dmAiQuota.used,
      limit: dmAiQuota.limit,
    });
    await logDmEvent(connection.workspace_id, dmEvent, {
      classification: 'question',
      confidence: 0,
      suggestedReply: '',
      leadScore: 0,
      shouldAutoReply: false,
      shouldEscalate: true,
      reasoning: dmAiQuota.reason || 'Monthly Human AI reply quota reached',
    }, triggerSurface);
    await supabaseAdmin.from('instagram_flagged_dms').upsert(
      {
        workspace_id: connection.workspace_id,
        message_id: dmEvent.messageId,
        sender_id: dmEvent.senderId,
        sender_username: dmEvent.senderUsername,
        message_text: dmEvent.text,
        classification: 'question',
        ai_suggested_reply: null,
        lead_score: 0,
        reasoning: dmAiQuota.reason || 'Monthly Human AI reply quota reached',
        status: 'pending',
      },
      { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
    );
    return;
  }

  let result;
  try {
    try {
      const contexts = await listWorkspacePostContexts(connection.workspace_id);
      if (Array.isArray(contexts)) {
        const enabledTexts = contexts
          .filter((c) => c?.automation_enabled === true && typeof c?.post_context === 'string' && c.post_context.trim().length > 0)
          .slice(0, 5)
          .map((c) => c.post_context.trim());
        if (enabledTexts.length > 0) {
          automationConfig.postContext = enabledTexts.join('\n---\n');
        }
      }
    } catch {
      // Non-fatal: continue without Post Context snippets
    }

    const recentDmReplies =
      typeof lexicalEntropyGuard?.getRecentReplies === 'function'
        ? await lexicalEntropyGuard.getRecentReplies(`ig-dm:${connection.workspace_id}`, 15)
        : [];
    automationConfig.platform = 'instagram';
    automationConfig.recentReplies = recentDmReplies;

    result = await automation.classifyAndReplyDM(
      dmEvent,
      automationConfig,
      conversationHistory,
      currentTurn,
      brandName,
      true
    );

    // Record quality-stop telemetry into adaptive learning memory
    if (result.stoppedByQualityGate) {
      void recordAiReplyFeedback({
        workspaceId: connection.workspace_id,
        channel: 'dm',
        inboundText: dmEvent.text,
        aiDraft: result.suggestedReply,
        action: 'quality_stopped',
        qualityScore: result.qualityScore ?? null,
        stopReason: result.stopReason || 'Quality threshold not met',
      });
    }

    // Log the DM (auto_replied starts as false, updated to true only after confirmed send)
    await logDmEvent(connection.workspace_id, dmEvent, result);
  } finally {
    releaseDmQuota(dmAiQuota.reservationKey);
  }

  // Best-effort resolve real @username + upsert Audience Vault contact for DM sender
  const syncProfile =
    !dmEvent.senderUsername && typeof automation.fetchMessagingUserProfile === 'function'
      ? await automation.fetchMessagingUserProfile(accessToken, dmEvent.senderId).catch(() => null)
      : null;
  const resolvedSyncUsername = syncProfile?.username || dmEvent.senderUsername;
  const dmContactIntent = computeContactIntentScore({
    leadScoreLegacy: result.leadScore,
    classification: result.classification,
    inboundText: dmEvent.text,
    isFollowing: syncProfile?.isUserFollowBusiness ?? contactStatus.contact?.is_following_business,
    hasEmail: Boolean(contactStatus.contact?.email),
    hasPhone: Boolean(contactStatus.contact?.phone),
    totalClicks: contactStatus.contact?.total_clicks || 0,
    totalComments: contactStatus.contact?.total_comments || 0,
    totalDms: conversationTurnCount + 1,
    lastInteractionAt: new Date().toISOString(),
  });
  void upsertWorkspaceContact({
    workspaceId: connection.workspace_id,
    platform: 'instagram',
    platformUserId: dmEvent.senderId,
    username: resolvedSyncUsername,
    profile: syncProfile,
    incrementDms: true,
    intentScore: dmContactIntent.score,
    vipFollowerThreshold: automationConfig.vipFollowerThreshold,
  });

  if (result.shouldAutoReply && result.suggestedReply && result.suggestedReply !== 'SKIP') {
    // Humanize the reply
    let finalReply = result.suggestedReply;
    try {
      const humanized = ContentHumanizer.humanize(finalReply, 'instagram');
      finalReply = humanized.humanized || finalReply;
    } catch {
      logger.debug('ContentHumanizer failed for DM — using raw reply');
    }

    // Jitter delay for DMs (2–4s for natural and fast response)
    await humanizedSleep(2, 4);

    // Send the DM reply
    const sendRes = await automation.sendPrivateMessage(accessToken, igUserId, dmEvent.senderId, finalReply);
    if (sendRes) {
      await supabaseAdmin
        .from('instagram_dm_logs')
        .update({ auto_replied: true, reply_sent_at: new Date().toISOString() })
        .eq('workspace_id', connection.workspace_id)
        .eq('message_id', dmEvent.messageId);
      await velocityThrottle.recordReply(`dm:${connection.workspace_id}`);
      if (typeof lexicalEntropyGuard?.recordReply === 'function') {
        lexicalEntropyGuard.recordReply(`ig-dm:${connection.workspace_id}`, finalReply);
      }
      void dispatchWorkspaceWebhooks(connection.workspace_id, 'dm.replied', {
        messageId: dmEvent.messageId,
        senderId: dmEvent.senderId,
        username: resolvedSyncUsername || null,
        inboundText: dmEvent.text,
        replyText: finalReply,
        classification: result.classification,
        intentScore: dmContactIntent.score,
      });
      logger.info('Auto DM reply sent and logged', { messageId: dmEvent.messageId });
    } else {
      // Mark as failed — do not mark auto_replied=true
      await supabaseAdmin
        .from('instagram_dm_logs')
        .update({
          auto_replied: false,
          reasoning: `${result.reasoning} (Send failed — check account permissions and messaging window)`,
        })
        .eq('workspace_id', connection.workspace_id)
        .eq('message_id', dmEvent.messageId);
      logger.error('Failed to send DM reply via Instagram Graph API', { messageId: dmEvent.messageId });

      // Ensure failed DMs appear in the human review queue
      try {
        await supabaseAdmin.from('instagram_flagged_dms').upsert(
          {
            workspace_id: connection.workspace_id,
            message_id: dmEvent.messageId,
            sender_id: dmEvent.senderId,
            sender_username: resolvedSyncUsername || dmEvent.senderUsername || null,
            message_text: dmEvent.text,
            classification: result.classification,
            ai_suggested_reply: finalReply,
            lead_score: result.leadScore,
            reasoning: `${result.reasoning} (Send failed — check account permissions and messaging window)`,
            status: 'pending',
          },
          { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
        );
      } catch (flagErr) {
        logger.warn('Failed to insert failed DM into flagged inbox', { error: flagErr });
      }
    }
  }

  if (result.shouldEscalate) {
    logger.info('DM escalated for human review', {
      workspaceId: connection.workspace_id,
      senderId: dmEvent.senderId,
      classification: result.classification,
      alreadyEscalated,
    });

    // If AI turned off auto-reply for this escalation (e.g., deflection cap reached)
    // and provided a warm wind-down reply, send it ONCE so the follower isn't ghosted.
    if (
      !result.shouldAutoReply &&
      !alreadyEscalated &&
      !result.stoppedByQualityGate &&
      !result.requiresHumanReview &&
      result.suggestedReply &&
      result.suggestedReply !== 'SKIP' &&
      result.classification !== 'harmful' &&
      result.classification !== 'spam' &&
      result.classification !== 'negative'
    ) {
      let handoffReply = result.suggestedReply;
      try {
        const humanized = ContentHumanizer.humanize(handoffReply, 'instagram');
        handoffReply = humanized.humanized || handoffReply;
      } catch {
        // use raw
      }
      const handoffRes = await automation.sendPrivateMessage(accessToken, igUserId, dmEvent.senderId, handoffReply);
      if (handoffRes) {
        await supabaseAdmin
          .from('instagram_dm_logs')
          .update({ auto_replied: true, escalated: true, reply_sent_at: new Date().toISOString() })
          .eq('workspace_id', connection.workspace_id)
          .eq('message_id', dmEvent.messageId);
        await velocityThrottle.recordReply(`dm:${connection.workspace_id}`);
      }
    }

    // Upsert into flagged DMs inbox for human review
    try {
      await supabaseAdmin.from('instagram_flagged_dms').upsert(
        {
          workspace_id: connection.workspace_id,
          message_id: dmEvent.messageId,
          sender_id: dmEvent.senderId,
          sender_username: resolvedSyncUsername || dmEvent.senderUsername || null,
          message_text: dmEvent.text,
          classification: result.classification,
          ai_suggested_reply: result.suggestedReply !== 'SKIP' ? result.suggestedReply : null,
          lead_score: result.leadScore,
          reasoning: result.reasoning,
          status: 'pending',
        },
        { onConflict: 'workspace_id,message_id', ignoreDuplicates: false }
      );
    } catch (escalateErr) {
      logger.warn('Failed to upsert escalated DM into flagged inbox', { error: escalateErr });
    }
  }
}

// ─── Helper: Load automation config ──────────────────────────────────────────

async function loadAutomationConfig(
  workspaceId: string,
  options?: { brandUsername?: string | null; mediaId?: string | null; ownerUserId?: string | null }
): Promise<AutomationConfig> {
  const globalAutomationEnabled = await isAutomationEnabledServer();
  if (!globalAutomationEnabled) {
    return {
      enabled: false,
      autoReplyPositive: false,
      autoReplyQuestions: false,
      autoReplyLinkRequests: false,
      autoReplyPurchaseIntent: false,
      flagNegative: false,
      flagSpam: false,
      maxRepliesPerHour: 0,
      jitterMinSeconds: 0,
      jitterMaxSeconds: 0,
      threadChainingEnabled: false,
      autoHideSpam: false,
      dmAutoReplyEnabled: false,
      dmEscalationEnabled: false,
      dmMaxRepliesPerHour: 0,
    };
  }
  try {
    const { data } = await supabaseAdmin
      .from('instagram_automation_config')
      .select('*')
      .eq('workspace_id', workspaceId)
      .single();

    if (data) {
      const isPostCommentLookup = Boolean(options?.mediaId);
      const [resolvedLinkUrl, promotionalSubdomainUrl] = await Promise.all([
        resolveCreatorDeliveryLink(workspaceId, {
          configuredLinkUrl: data.link_url || undefined,
          brandUsername: options?.brandUsername,
          mediaId: options?.mediaId,
          userId: options?.ownerUserId,
          strictPostAttached: isPostCommentLookup,
        }),
        resolveWorkspaceSubdomainUrl(workspaceId, {
          ownerUserId: options?.ownerUserId,
        }),
      ]);

      return {
        enabled: data.enabled ?? false,
        autoReplyPositive: data.auto_reply_positive ?? true,
        autoReplyQuestions: data.auto_reply_questions ?? true,
        autoReplyLinkRequests: data.auto_reply_link_requests ?? true,
        autoReplyPurchaseIntent: data.auto_reply_purchase_intent ?? true,
        linkUrl: resolvedLinkUrl,
        promotionalSubdomainUrl: isPostCommentLookup
          ? resolvedLinkUrl
            ? promotionalSubdomainUrl || null
            : null
          : promotionalSubdomainUrl || null,
        brandName: options?.brandUsername || null,
        customInstructions: data.custom_instructions || undefined,
        brandPersona: data.brand_persona || undefined,
        flagNegative: data.flag_negative ?? true,
        flagSpam: data.flag_spam ?? true,
        autoHideSpam: data.auto_hide_spam ?? false,
        maxRepliesPerHour: data.max_replies_per_hour ?? 30,
        jitterMinSeconds: data.jitter_min_seconds ?? 25,
        jitterMaxSeconds: data.jitter_max_seconds ?? 120,
        threadChainingEnabled: data.thread_chaining_enabled ?? true,
        dmTemplate: data.dm_template || undefined,
        dmAutoReplyEnabled: data.dm_auto_reply_enabled ?? false,
        dmWelcomeMessage: data.dm_welcome_message || undefined,
        dmKnowledgeBase: data.dm_knowledge_base || undefined,
        dmEscalationEnabled: data.dm_escalation_enabled ?? true,
        dmMaxRepliesPerHour: data.dm_max_replies_per_hour ?? 20,
        requireFollowForDm: data.require_follow_for_dm ?? false,
        followAskMessage: data.follow_ask_message || undefined,
        followVerifiedMessage: data.follow_verified_message || undefined,
        aiConfidenceThreshold: data.ai_confidence_threshold ?? 0,
        adaptiveVoiceEnabled: data.adaptive_voice_enabled ?? false,
        autoStopOnLowQuality: data.auto_stop_on_low_quality ?? true,
        responseLanguage: data.response_language || 'auto',
        responseStyle: data.response_style || 'natural_code_mixed',
        writingScript: data.writing_script || 'match_customer',
        activeHoursEnabled: data.active_hours_enabled ?? false,
        activeHoursStart: data.active_hours_start || '09:00',
        activeHoursEnd: data.active_hours_end || '22:00',
        activeHoursTimezone: data.active_hours_timezone || 'UTC',
        humanTakeoverHours: data.human_takeover_hours ?? 24,
        humanAgentTagApproved: data.human_agent_tag_approved ?? false,
        dmDebounceSeconds: data.dm_debounce_seconds ?? 0,
        voiceNoteTranscriptionEnabled: data.voice_note_transcription_enabled ?? false,
        vipFollowerThreshold: data.vip_follower_threshold ?? 10000,
      };
    }
  } catch {
    // Table may not exist yet — fall back to defaults
  }

  return DEFAULT_AUTOMATION_CONFIG;
}

async function getWorkspaceIdForIgUser(igUserId: string): Promise<string> {
  const conn = await resolveInstagramConnection(igUserId);
  return conn?.workspace_id || '';
}

// ─── Helper: Log comment event ────────────────────────────────────────────────

async function logCommentEvent(
  workspaceId: string,
  comment: CommentEvent,
  classification: ClassifiedComment
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from('instagram_comment_logs').upsert(
      {
        workspace_id: workspaceId,
        comment_id: comment.commentId,
        media_id: comment.mediaId,
        comment_text: comment.text,
        commenter_username: comment.username,
        classification: classification.classification,
        confidence: classification.confidence,
        suggested_reply: classification.suggestedReply,
        // Always insert false — updated to true only after confirmed API success
        auto_replied: false,
        flagged_for_review: classification.shouldFlagForReview,
        reasoning: classification.reasoning,
        lead_score: classification.leadScore,
        dm_sent: false,
        dm_message: classification.suggestedDM,
        thread_hook: classification.threadHook,
      },
      { onConflict: 'comment_id', ignoreDuplicates: true }
    );
    if (error) {
      logger.error('Failed to log Instagram comment event to DB', {
        commentId: comment.commentId,
        workspaceId,
        error: error.message,
      });
    }
  } catch (error) {
    logger.warn('Failed to log Instagram comment event', { error });
  }
}

// ─── Helper: Log DM event ─────────────────────────────────────────────────────

async function logDmEvent(
  workspaceId: string,
  dm: DmEvent,
  classification: { classification: string; confidence: number; suggestedReply: string; leadScore: number; shouldAutoReply: boolean; shouldEscalate: boolean; reasoning: string },
  triggerSurface?: string
): Promise<void> {
  try {
    // Use upsert with ignoreDuplicates to prevent duplicate rows from webhook re-delivery.
    // auto_replied is always inserted as false here; it is updated to true only after a
    // confirmed successful send.  This prevents counting a generated reply as a sent reply.
    const { error } = await supabaseAdmin.from('instagram_dm_logs').upsert(
      {
        workspace_id: workspaceId,
        message_id: dm.messageId,
        sender_id: dm.senderId,
        sender_username: dm.senderUsername,
        message_text: dm.text,
        classification: classification.classification,
        confidence: classification.confidence,
        ai_reply: classification.suggestedReply,
        auto_replied: false,
        escalated: classification.shouldEscalate,
        lead_score: classification.leadScore,
        reasoning: classification.reasoning,
        ...(triggerSurface ? { trigger_surface: triggerSurface } : {}),
      },
      { onConflict: 'message_id', ignoreDuplicates: true }
    );
    if (error) {
      logger.error('Failed to log Instagram DM event to DB', {
        messageId: dm.messageId,
        workspaceId,
        error: error.message,
      });
    }
  } catch (error) {
    logger.warn('Failed to log Instagram DM event', { error });
  }
}

// ─── Helper: Flag comment for review ─────────────────────────────────────────

async function flagCommentForReview(
  workspaceId: string,
  comment: CommentEvent,
  classification: { classification: string; suggestedReply: string; reasoning: string },
  leadScore = 0
): Promise<void> {
  if (!workspaceId) return;
  try {
    // Use upsert to avoid duplicate flagged rows from repeated webhook deliveries.
    await supabaseAdmin.from('instagram_flagged_comments').upsert(
      {
        workspace_id: workspaceId,
        comment_id: comment.commentId,
        media_id: comment.mediaId,
        comment_text: comment.text,
        commenter_username: comment.username,
        classification: classification.classification,
        suggested_reply: classification.suggestedReply,
        reasoning: classification.reasoning,
        status: 'pending',
        lead_score: leadScore,
        priority: (leadScore >= 2 || classification.classification === 'negative' || classification.classification === 'harmful') ? 'high' : 'normal',
      },
      { onConflict: 'comment_id', ignoreDuplicates: true }
    );
  } catch (error) {
    logger.warn('Failed to flag Instagram comment for review', { error });
  }
}
