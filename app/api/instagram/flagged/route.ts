import { NextRequest, NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  COLLAB_PROMO_TAG,
  isCollabOrPromotionInquiry,
} from '@/lib/services/automation/commentIntentEngine';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';

export const dynamic = 'force-dynamic';



interface UnifiedFlaggedItem {
  id: string;
  item_type: 'comment' | 'dm' | 'story';
  story_kind?: 'reaction' | 'reply';
  is_collab_promo?: boolean;
  comment_id: string;
  media_id?: string;
  comment_text: string;
  commenter_username: string;
  classification: string;
  suggested_reply: string;
  reasoning: string;
  status: string;
  lead_score: number;
  priority: string;
  is_vip?: boolean;
  owner_reply?: string;
  created_at: string;
  window_status?: 'open' | 'expiring_soon' | 'expired';
  window_hours_left?: number;
}

function detectCollabPromoFlaggedItem(
  reasoning?: string | null,
  text?: string | null
): boolean {
  if (String(reasoning || '').includes(COLLAB_PROMO_TAG)) {
    return true;
  }
  return isCollabOrPromotionInquiry(String(text || ''));
}

function isNumericOnlyHandle(value?: string | null): boolean {
  const cleaned = String(value || '').trim().replace(/^@/, '');
  return !cleaned || /^\d+$/.test(cleaned);
}

function detectStoryFlaggedItem(
  reasoning?: string | null,
  triggerSurface?: string | null
): { isStory: boolean; storyKind?: 'reaction' | 'reply' } {
  const reasonStr = String(reasoning || '');
  if (reasonStr.includes('[Story Reaction]')) {
    return { isStory: true, storyKind: 'reaction' };
  }
  if (reasonStr.includes('[Story Reply') || triggerSurface === 'story_reply') {
    return { isStory: true, storyKind: 'reply' };
  }
  return { isStory: false };
}

// GET /api/instagram/flagged?workspaceId=xxx&status=pending&type=all|comments|dms|stories
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const params = request.nextUrl.searchParams;
    const workspaceId = params.get('workspaceId');
    const status = params.get('status') || 'pending';
    const type = params.get('type') || 'all'; // 'all' | 'collabs' | 'comments' | 'dms' | 'stories'
    const page = parseInt(params.get('page') || '1', 10);
    const limit = Math.min(parseInt(params.get('limit') || '50', 10), 100);

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const items: UnifiedFlaggedItem[] = [];
    const statusCounts = { pending: 0, approved: 0, rejected: 0, replied: 0 };
    const typeCounts = { all: 0, collabs: 0, dms: 0, stories: 0, comments: 0 };

    // Load contacts best-effort for VIP elevation and resolving real @usernames on numeric DM IDs
    const vipUserIds = new Set<string>();
    const vipUsernames = new Set<string>();
    const contactUsernameById = new Map<string, string>();
    try {
      const { data: contactRows } = await supabaseAdmin
        .from('workspace_contacts')
        .select('platform_user_id, username, is_vip')
        .eq('workspace_id', workspaceId);

      if (Array.isArray(contactRows)) {
        for (const contact of contactRows) {
          const pid =
            typeof contact?.platform_user_id === 'string'
              ? contact.platform_user_id.trim()
              : '';
          const cleanHandle =
            typeof contact?.username === 'string'
              ? contact.username.trim().replace(/^@/, '')
              : '';
          if (pid && cleanHandle && !isNumericOnlyHandle(cleanHandle)) {
            contactUsernameById.set(pid, cleanHandle);
          }
          if (contact?.is_vip) {
            if (pid) vipUserIds.add(pid);
            if (cleanHandle) vipUsernames.add(cleanHandle.toLowerCase());
          }
        }
      }
    } catch (vipErr) {
      logger.debug('Contacts lookup skipped or failed in flagged queue', { error: vipErr });
    }

    const resolveDisplayUsername = (senderId?: string | null, rawUsername?: string | null): string => {
      const cleanRaw = String(rawUsername || '').trim().replace(/^@/, '');
      if (cleanRaw && !isNumericOnlyHandle(cleanRaw)) {
        return cleanRaw;
      }
      if (senderId) {
        const mapped = contactUsernameById.get(senderId.trim());
        if (mapped) return mapped;
      }
      return cleanRaw || String(senderId || '').trim() || 'unknown';
    };

    const isVipContact = (senderId?: string | null, username?: string | null): boolean => {
      if (senderId && vipUserIds.has(senderId.trim())) return true;
      const resolved = resolveDisplayUsername(senderId, username);
      if (resolved && vipUsernames.has(resolved.toLowerCase())) return true;
      return false;
    };

    const matchesStatusFilter = (rowStatus: string | null | undefined, isDm = false) => {
      if (status === 'all') return true;
      const target = isDm && status === 'rejected' ? 'dismissed' : status;
      return rowStatus === target;
    };

    // 1. Fetch flagged comments (when type === 'all' | 'comments' | 'collabs')
    if (type === 'all' || type === 'comments' || type === 'collabs') {
      let commentQuery = supabaseAdmin
        .from('instagram_flagged_comments')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('lead_score', { ascending: false })
        .order('created_at', { ascending: false });

      if (status !== 'all') {
        commentQuery = commentQuery.eq('status', status);
      }

      const { data: comments, error: commentErr } = await commentQuery;
      if (commentErr) {
        logger.warn('Failed to fetch flagged comments', { error: commentErr, workspaceId });
      } else if (comments) {
        for (const row of comments) {
          const isCollabPromo = detectCollabPromoFlaggedItem(row.reasoning, row.comment_text);
          const shouldInclude =
            type === 'all' ||
            (type === 'collabs' && isCollabPromo) ||
            (type === 'comments' && !isCollabPromo);
          if (!shouldInclude) continue;
          const isUrgent = row.classification === 'negative' || row.classification === 'harmful';
          const isVip = isVipContact(null, row.commenter_username);
          items.push({
            id: row.id,
            item_type: 'comment',
            ...(isCollabPromo ? { is_collab_promo: true } : {}),
            comment_id: row.comment_id,
            media_id: row.media_id,
            comment_text: row.comment_text,
            commenter_username: row.commenter_username,
            classification: row.classification,
            suggested_reply: row.suggested_reply,
            reasoning: sanitizeTriageRationale(row.reasoning, {
              channel: 'comment',
              classification: row.classification,
            }),
            status: row.status,
            lead_score: row.lead_score || 0,
            priority: (isVip || row.priority === 'high' || isUrgent || (row.lead_score || 0) >= 2) ? 'high' : 'normal',
            is_vip: isVip,
            owner_reply: row.owner_reply,
            created_at: row.created_at,
          });
        }
      }

      // Reconcile: auto-heal any flagged_for_review rows from comment_logs not yet in flagged_comments
      try {
        const { data: orphanedLogs } = await supabaseAdmin
          .from('instagram_comment_logs')
          .select('*')
          .eq('workspace_id', workspaceId)
          .eq('flagged_for_review', true)
          .eq('auto_replied', false)
          .not('comment_id', 'like', 'test_%');

        if (orphanedLogs && orphanedLogs.length > 0) {
          const existingIds = new Set(items.map(i => i.comment_id));
          for (const orphan of orphanedLogs) {
            if (!existingIds.has(orphan.comment_id)) {
              const orphanIsVip = isVipContact(null, orphan.commenter_username);
              const orphanIsCollab = detectCollabPromoFlaggedItem(orphan.reasoning, orphan.comment_text);
              await supabaseAdmin.from('instagram_flagged_comments').upsert({
                workspace_id: workspaceId,
                comment_id: orphan.comment_id,
                media_id: orphan.media_id || '',
                comment_text: orphan.comment_text,
                commenter_username: orphan.commenter_username || 'instagram_user',
                classification: orphan.classification || 'question',
                suggested_reply: orphan.suggested_reply || '',
                reasoning: orphan.reasoning || 'Flagged for review',
                status: 'pending',
                priority: (orphanIsVip || (orphan.lead_score && orphan.lead_score >= 2)) ? 'high' : 'normal',
                lead_score: orphan.lead_score || 0,
              }, { onConflict: 'comment_id', ignoreDuplicates: true });

              if (status === 'all' || status === 'pending') {
                if (orphanIsCollab) {
                  typeCounts.collabs++;
                } else {
                  typeCounts.comments++;
                }
                const includeOrphan =
                  type === 'all' ||
                  (type === 'collabs' && orphanIsCollab) ||
                  (type === 'comments' && !orphanIsCollab);
                if (includeOrphan) {
                  items.push({
                    id: orphan.id,
                    item_type: 'comment',
                    ...(orphanIsCollab ? { is_collab_promo: true } : {}),
                    comment_id: orphan.comment_id,
                    media_id: orphan.media_id,
                    comment_text: orphan.comment_text,
                    commenter_username: orphan.commenter_username || 'instagram_user',
                    classification: orphan.classification || 'question',
                    suggested_reply: orphan.suggested_reply || '',
                    reasoning: sanitizeTriageRationale(orphan.reasoning, {
                      channel: 'comment',
                      classification: orphan.classification || 'question',
                    }),
                    status: 'pending',
                    lead_score: orphan.lead_score || 0,
                    priority: (orphanIsVip || (orphan.lead_score && orphan.lead_score >= 2)) ? 'high' : 'normal',
                    is_vip: orphanIsVip,
                    owner_reply: undefined,
                    created_at: orphan.created_at,
                  });
                  statusCounts.pending++;
                }
              }
            }
          }
        }
      } catch (reconcileErr) {
        logger.debug('Comment reconciliation error in flagged queue', { error: reconcileErr });
      }
    }

    // Always compute lightweight comment counts for the active status filter so channel badges stay accurate
    try {
      const { data: commentCounts } = await supabaseAdmin
        .from('instagram_flagged_comments')
        .select('status, reasoning, comment_text')
        .eq('workspace_id', workspaceId);

      for (const row of commentCounts || []) {
        const isCollabPromo = detectCollabPromoFlaggedItem(row.reasoning, row.comment_text);
        if (matchesStatusFilter(row.status, false)) {
          if (isCollabPromo) {
            typeCounts.collabs++;
          } else {
            typeCounts.comments++;
          }
        }
        const includeInStatusCounts =
          type === 'all' ||
          (type === 'collabs' && isCollabPromo) ||
          (type === 'comments' && !isCollabPromo);
        if (includeInStatusCounts) {
          if (row.status in statusCounts) {
            statusCounts[row.status as keyof typeof statusCounts]++;
          }
        }
      }
    } catch (commentCountErr) {
      logger.debug('Comment count query skipped or failed', { error: commentCountErr });
    }

    // 2. Fetch flagged DMs & Story Replies/Reactions (and always compute channel counts)
    try {
      const existingDmMessageIds = new Set<string>();
      const { data: dmCounts } = await supabaseAdmin
        .from('instagram_flagged_dms')
        .select('message_id, status, reasoning, message_text')
        .eq('workspace_id', workspaceId);

      for (const row of dmCounts || []) {
        if (row.message_id) {
          existingDmMessageIds.add(row.message_id);
        }
        const storyMeta = detectStoryFlaggedItem(row.reasoning);
        const isCollabPromo = detectCollabPromoFlaggedItem(row.reasoning, row.message_text);
        if (matchesStatusFilter(row.status, true)) {
          if (isCollabPromo) {
            typeCounts.collabs++;
          } else if (storyMeta.isStory) {
            typeCounts.stories++;
          } else {
            typeCounts.dms++;
          }
        }
        const includeInStatusCounts =
          type === 'all' ||
          (type === 'collabs' && isCollabPromo) ||
          (type === 'stories' && !isCollabPromo && storyMeta.isStory) ||
          (type === 'dms' && !isCollabPromo && !storyMeta.isStory);
        if (includeInStatusCounts) {
          const s = row.status === 'dismissed' ? 'rejected' : row.status;
          if (s in statusCounts) {
            statusCounts[s as keyof typeof statusCounts]++;
          }
        }
      }

      if (type !== 'comments') {
        let humanAgentTagApproved = false;
        try {
          const { data: wsCfg } = await supabaseAdmin
            .from('instagram_automation_config')
            .select('human_agent_tag_approved')
            .eq('workspace_id', workspaceId)
            .maybeSingle();
          humanAgentTagApproved = Boolean(wsCfg?.human_agent_tag_approved);
        } catch {
          humanAgentTagApproved = false;
        }
        const windowLimitHours = humanAgentTagApproved ? 168 : 24;

        let dmQuery = supabaseAdmin
          .from('instagram_flagged_dms')
          .select('*')
          .eq('workspace_id', workspaceId)
          .order('created_at', { ascending: false });

        if (status !== 'all') {
          // Note: for DMs, status can be 'pending', 'replied', 'dismissed' (normalize dismissed -> rejected)
          const dbStatus = status === 'rejected' ? 'dismissed' : status;
          dmQuery = dmQuery.eq('status', dbStatus);
        }

        const { data: dms, error: dmErr } = await dmQuery;
        if (!dmErr && dms) {
          for (const row of dms) {
            if (row.message_id) {
              existingDmMessageIds.add(row.message_id);
            }
            const storyMeta = detectStoryFlaggedItem(row.reasoning);
            const isCollabPromo = detectCollabPromoFlaggedItem(row.reasoning, row.message_text);
            const itemType: 'dm' | 'story' = storyMeta.isStory ? 'story' : 'dm';
            const shouldIncludeItem =
              type === 'all' ||
              (type === 'collabs' && isCollabPromo) ||
              (type === 'stories' && !isCollabPromo && itemType === 'story') ||
              (type === 'dms' && !isCollabPromo && itemType === 'dm');
            if (!shouldIncludeItem) continue;

            const normalizedStatus = row.status === 'dismissed' ? 'rejected' : row.status;
            const isUrgent = row.classification === 'negative' || row.classification === 'harmful';
            const displayUsername = resolveDisplayUsername(row.sender_id, row.sender_username);
            const isVip = isVipContact(row.sender_id, displayUsername);
            const ageHours = (Date.now() - Date.parse(row.created_at)) / (1000 * 60 * 60);
            const hoursLeft = Math.max(0, Math.round((windowLimitHours - ageHours) * 10) / 10);
            const windowStatus: 'open' | 'expiring_soon' | 'expired' =
              hoursLeft <= 0 ? 'expired' : hoursLeft <= 6 ? 'expiring_soon' : 'open';
            items.push({
              id: row.id,
              item_type: itemType,
              ...(storyMeta.storyKind ? { story_kind: storyMeta.storyKind } : {}),
              ...(isCollabPromo ? { is_collab_promo: true } : {}),
              comment_id: row.message_id,
              comment_text: row.message_text,
              commenter_username: displayUsername,
              classification: row.classification,
              suggested_reply: row.ai_suggested_reply || '',
              reasoning: sanitizeTriageRationale(row.reasoning, {
                channel: itemType,
                classification: row.classification,
              }),
              status: normalizedStatus,
              lead_score: row.lead_score || 0,
              priority: (isVip || isUrgent || (row.lead_score || 0) >= 2) ? 'high' : 'normal',
              is_vip: isVip,
              owner_reply: row.owner_reply,
              created_at: row.created_at,
              window_status: windowStatus,
              window_hours_left: hoursLeft,
            });
          }
        }

        // Reconcile: auto-heal any escalated DMs/Story events in instagram_dm_logs not yet present in instagram_flagged_dms
        try {
          const { data: orphanedDms } = await supabaseAdmin
            .from('instagram_dm_logs')
            .select('*')
            .eq('workspace_id', workspaceId)
            .eq('escalated', true)
            .eq('auto_replied', false)
            .order('created_at', { ascending: false })
            .limit(100);

          if (Array.isArray(orphanedDms) && orphanedDms.length > 0) {
            for (const orphan of orphanedDms) {
              const msgId = typeof orphan.message_id === 'string' ? orphan.message_id : '';
              if (!msgId || msgId.startsWith('test_') || existingDmMessageIds.has(msgId)) {
                continue;
              }
              const aiDraft =
                typeof orphan.ai_reply === 'string' && orphan.ai_reply !== 'SKIP' && orphan.ai_reply.trim()
                  ? orphan.ai_reply
                  : null;
              const classification = orphan.classification || 'question';
              const reasoning = orphan.reasoning || 'Escalated DM held in Triage for human review';
              const leadScore = orphan.lead_score || 0;
              const storyMeta = detectStoryFlaggedItem(reasoning, orphan.trigger_surface);
              const isCollabPromo = detectCollabPromoFlaggedItem(reasoning, orphan.message_text);
              const itemType: 'dm' | 'story' = storyMeta.isStory ? 'story' : 'dm';
              const displayUsername = resolveDisplayUsername(orphan.sender_id, orphan.sender_username);

              await supabaseAdmin.from('instagram_flagged_dms').upsert(
                {
                  workspace_id: workspaceId,
                  message_id: msgId,
                  sender_id: orphan.sender_id || '',
                  sender_username: isNumericOnlyHandle(displayUsername) ? null : displayUsername,
                  message_text: orphan.message_text || '',
                  classification,
                  ai_suggested_reply: aiDraft,
                  lead_score: leadScore,
                  reasoning,
                  status: 'pending',
                },
                { onConflict: 'workspace_id,message_id', ignoreDuplicates: true }
              );

              existingDmMessageIds.add(msgId);
              const includeInStatusCounts =
                type === 'all' ||
                (type === 'collabs' && isCollabPromo) ||
                (type === 'stories' && !isCollabPromo && itemType === 'story') ||
                (type === 'dms' && !isCollabPromo && itemType === 'dm');
              if (includeInStatusCounts) {
                statusCounts.pending++;
              }

              if (status === 'all' || status === 'pending') {
                if (isCollabPromo) {
                  typeCounts.collabs++;
                } else if (itemType === 'story') {
                  typeCounts.stories++;
                } else {
                  typeCounts.dms++;
                }
                if (includeInStatusCounts) {
                  const isUrgent = classification === 'negative' || classification === 'harmful';
                  const orphanIsVip = isVipContact(orphan.sender_id, displayUsername);
                  const ageHours = (Date.now() - Date.parse(orphan.created_at)) / (1000 * 60 * 60);
                  const hoursLeft = Math.max(0, Math.round((windowLimitHours - ageHours) * 10) / 10);
                  const windowStatus: 'open' | 'expiring_soon' | 'expired' =
                    hoursLeft <= 0 ? 'expired' : hoursLeft <= 6 ? 'expiring_soon' : 'open';
                  items.push({
                    id: orphan.id,
                    item_type: itemType,
                    ...(storyMeta.storyKind ? { story_kind: storyMeta.storyKind } : {}),
                    ...(isCollabPromo ? { is_collab_promo: true } : {}),
                    comment_id: msgId,
                    comment_text: orphan.message_text || '',
                    commenter_username: displayUsername,
                    classification,
                    suggested_reply: aiDraft || '',
                    reasoning: sanitizeTriageRationale(reasoning, {
                      channel: itemType,
                      classification,
                    }),
                    status: 'pending',
                    lead_score: leadScore,
                    priority: (orphanIsVip || isUrgent || leadScore >= 2) ? 'high' : 'normal',
                    is_vip: orphanIsVip,
                    owner_reply: undefined,
                    created_at: orphan.created_at,
                    window_status: windowStatus,
                    window_hours_left: hoursLeft,
                  });
                }
              }
            }
          }
        } catch (reconcileDmErr) {
          logger.debug('DM reconciliation error in flagged queue', { error: reconcileDmErr });
        }
      }
    } catch (dmFetchErr) {
      // Table might not exist yet if migration hasn't been applied
      logger.debug('instagram_flagged_dms table query skipped or failed', { error: dmFetchErr });
    }

    typeCounts.all = typeCounts.collabs + typeCounts.dms + typeCounts.stories + typeCounts.comments;

    // Sort unified items: VIP contacts first, then newest first so active 24h DM windows
    // are never buried behind older comments, using priority and lead_score as tie-breakers.
    items.sort((a, b) => {
      const aVip = a.is_vip ? 1 : 0;
      const bVip = b.is_vip ? 1 : 0;
      if (bVip !== aVip) {
        return bVip - aVip;
      }
      const timeDiff = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      if (timeDiff !== 0) {
        return timeDiff;
      }
      const aHigh = a.priority === 'high' ? 1 : 0;
      const bHigh = b.priority === 'high' ? 1 : 0;
      if (bHigh !== aHigh) {
        return bHigh - aHigh;
      }
      return b.lead_score - a.lead_score;
    });

    const total = items.length;
    const offset = (page - 1) * limit;
    const paginatedItems = items.slice(offset, offset + limit);

    return NextResponse.json(
      {
        flagged: paginatedItems,
        statusCounts,
        typeCounts,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      }
    );
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/instagram/flagged error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
