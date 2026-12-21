import { supabaseAdmin } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/crypto/encryption';
import { API_VERSIONS, resolveInstagramApiHost } from '@/lib/platforms/apiVersions';
import { fetchWithRetry } from '@/lib/utils/retry';
import { logger } from '@/lib/logger';
import type { StoryDestination, StoryDraftStatus, StoryJobStatus, StoryLayer } from './schemas';
import { listStoryDrafts, type StoryDraftRecord, type StoryPublishJobRecord } from './storyService';
import {
  classifyStoryEmojiReaction,
  isStoryLikeReaction,
  type StoredStoryWebhookEngagement,
  type StoredStoryWebhookEvent,
} from './storyEngagement';

export interface SignalStoryEvent {
  id: string;
  type: 'like' | 'reaction' | 'reply';
  senderUsername: string | null;
  text: string;
  sentiment: string | null;
  outcome: string | null;
  aiReply: string | null;
  timestamp: string;
}

export interface SignalStoryJob {
  id: string;
  slideId: string;
  destination: StoryDestination;
  platformConnectionId: string | null;
  accountUsername: string | null;
  accountDisplayName: string | null;
  status: StoryJobStatus;
  platformMediaId: string | null;
  platformPermalink: string | null;
  scheduledAt: string | null;
  publishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  insightsSyncedAt: string | null;
  isExpiredMetaWindow: boolean;
  metaInsightsSupported: boolean;
}

export interface SignalStoryMetrics {
  replies: number;
  reactions: number;
  likes: number;
  positiveReactions: number;
  negativeReactions: number;
  views: number | null;
  reach: number | null;
  shares: number | null;
  totalInteractions: number;
  aiRepliesSent: number;
  flaggedCount: number;
  hasMetaInsights: boolean;
  hasWebhookData: boolean;
  lastSyncedAt: string | null;
}

export interface SignalStoryItem {
  id: string;
  title: string;
  status: StoryDraftStatus;
  isTemplate: boolean;
  slideCount: number;
  thumbnailUrl: string | null;
  thumbnailMediaType: 'image' | 'video' | 'none';
  firstSlideHeadline: string | null;
  destinations: StoryDestination[];
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  jobs: SignalStoryJob[];
  metrics: SignalStoryMetrics;
  recentEvents: SignalStoryEvent[];
  canResume: boolean;
  resumeUrl: string;
}

export interface SignalStoriesPayload {
  stories: SignalStoryItem[];
  operational: {
    total: number;
    published: number;
    draft: number;
    scheduled: number;
    failed: number;
    publishing: number;
  };
  totals: {
    replies: number;
    reactions: number;
    likes: number;
    views: number;
    reach: number;
    shares: number;
    aiRepliesSent: number;
    flaggedCount: number;
  };
  syncHealth: {
    lastSyncedAt: string | null;
    syncedJobs: number;
    expiredWindowJobs: number;
    unsupportedJobs: number;
  };
  range: string;
}

export interface SignalStoriesFilters {
  range?: string;
  status?: string;
  destination?: string;
  search?: string;
  sort?: string;
}

interface StoredMetaStoryInsights {
  views?: number;
  reach?: number;
  replies?: number;
  shares?: number;
  likes?: number;
  totalInteractions?: number;
  syncedAt?: string;
}

const META_STORY_WINDOW_MS = 26 * 60 * 60 * 1000; // 24h Meta TTL + 2h grace

function parseRangeCutoffMs(range?: string): number | null {
  const now = Date.now();
  switch (range) {
    case '7d':
      return now - 7 * 24 * 60 * 60 * 1000;
    case '14d':
      return now - 14 * 24 * 60 * 60 * 1000;
    case '30d':
      return now - 30 * 24 * 60 * 60 * 1000;
    case '90d':
      return now - 90 * 24 * 60 * 60 * 1000;
    case '365d':
      return now - 365 * 24 * 60 * 60 * 1000;
    case 'all':
    default:
      return null;
  }
}

function parseInsightNumber(rawValue: unknown): number {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue > 0 ? Math.round(rawValue) : 0;
  }
  if (rawValue && typeof rawValue === 'object') {
    return Object.values(rawValue as Record<string, unknown>).reduce<number>((sum, v) => {
      return sum + (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
    }, 0);
  }
  const num = Number(rawValue ?? 0);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

function readMetaInsights(job: StoryPublishJobRecord): StoredMetaStoryInsights | null {
  const meta = job.responseMetadata as Record<string, unknown> | undefined;
  const raw = meta?.insights;
  if (!raw || typeof raw !== 'object') return null;
  return raw as StoredMetaStoryInsights;
}

function readWebhookEngagement(job: StoryPublishJobRecord): Partial<StoredStoryWebhookEngagement> | null {
  const meta = job.responseMetadata as Record<string, unknown> | undefined;
  const raw = meta?.webhookEngagement;
  if (!raw || typeof raw !== 'object') return null;
  return raw as Partial<StoredStoryWebhookEngagement>;
}

/**
 * Syncs live Instagram Story Insights (views, reach, replies, shares, total_interactions, like_count)
 * for recently published Instagram Stories within Meta's 24h TTL window.
 * Preserves prior snapshots monotonically so metrics are never wiped after expiration.
 */
export async function syncWorkspaceStoryInsights(
  workspaceId: string,
  options?: { forceRefresh?: boolean; maxJobs?: number; staleMs?: number }
): Promise<{ syncedJobs: number; failedJobs: number; expiredSkipped: number; unsupportedSkipped: number }> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const maxJobs = options?.maxJobs ?? 12;
  const staleMs = options?.staleMs ?? 5 * 60 * 1000;

  let syncedJobs = 0;
  let failedJobs = 0;
  let expiredSkipped = 0;
  let unsupportedSkipped = 0;

  try {
    const { data: jobs, error } = await supabaseAdmin
      .from('story_publish_jobs')
      .select('id, platform_connection_id, platform_media_id, published_at, response_metadata, destination')
      .eq('workspace_id', workspaceId)
      .eq('status', 'published')
      .not('platform_media_id', 'is', null)
      .order('published_at', { ascending: false })
      .limit(Math.max(maxJobs * 2, 24));

    if (error || !jobs || jobs.length === 0) {
      return { syncedJobs, failedJobs, expiredSkipped, unsupportedSkipped };
    }

    const connIds = Array.from(
      new Set(
        jobs
          .map((j: any) => j.platform_connection_id)
          .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
      )
    );

    const tokenByConnId = new Map<string, string>();
    if (connIds.length > 0) {
      const { data: conns } = await supabaseAdmin
        .from('platform_connections')
        .select('id, access_token_encrypted, status')
        .eq('workspace_id', workspaceId)
        .in('id', connIds);

      for (const conn of (conns || []) as any[]) {
        if (conn.status !== 'connected' || !conn.access_token_encrypted) continue;
        try {
          tokenByConnId.set(String(conn.id), await decryptToken(String(conn.access_token_encrypted)));
        } catch {
          // Skip undecryptable connection
        }
      }
    }

    const nowMs = Date.now();
    let attempted = 0;

    for (const job of jobs as any[]) {
      if (attempted >= maxJobs) break;

      if (job.destination !== 'instagram_story') {
        unsupportedSkipped++;
        continue;
      }

      const publishedMs = job.published_at ? Date.parse(String(job.published_at)) : NaN;
      if (Number.isFinite(publishedMs) && nowMs - publishedMs > META_STORY_WINDOW_MS) {
        expiredSkipped++;
        continue;
      }

      const existingMeta =
        job.response_metadata && typeof job.response_metadata === 'object'
          ? (job.response_metadata as Record<string, unknown>)
          : {};
      const prevInsights =
        existingMeta.insights && typeof existingMeta.insights === 'object'
          ? (existingMeta.insights as StoredMetaStoryInsights)
          : {};

      const lastSyncedMs = prevInsights.syncedAt ? Date.parse(prevInsights.syncedAt) : 0;
      if (!forceRefresh && lastSyncedMs > 0 && nowMs - lastSyncedMs < staleMs) {
        continue;
      }

      const accessToken = job.platform_connection_id
        ? tokenByConnId.get(String(job.platform_connection_id))
        : undefined;
      if (!accessToken || !job.platform_media_id) {
        failedJobs++;
        continue;
      }

      attempted++;
      const mediaId = String(job.platform_media_id);
      const apiHost = resolveInstagramApiHost(accessToken);
      const authHeaders = { Authorization: `Bearer ${accessToken}` };

      let freshLikes = 0;
      let freshViews = 0;
      let freshReach = 0;
      let freshReplies = 0;
      let freshShares = 0;
      let freshTotalInteractions = 0;
      let gotAnyResponse = false;

      try {
        const baseRes = await fetchWithRetry(
          `${apiHost}/${API_VERSIONS.instagram}/${mediaId}?fields=like_count,comments_count`,
          { headers: authHeaders },
          { maxRetries: 1 }
        );
        if (baseRes.ok) {
          const baseData = await baseRes.json().catch(() => ({}));
          freshLikes = Math.max(0, Number(baseData.like_count ?? 0) || 0);
          gotAnyResponse = true;
        }
      } catch {
        // Non-fatal: continue trying /insights
      }

      const candidateMetrics = ['views', 'reach', 'replies', 'shares', 'total_interactions'] as const;
      await Promise.allSettled(
        candidateMetrics.map(async (metric) => {
          try {
            const res = await fetchWithRetry(
              `${apiHost}/${API_VERSIONS.instagram}/${mediaId}/insights?metric=${metric}&access_token=${encodeURIComponent(accessToken)}`,
              { headers: authHeaders },
              { maxRetries: 1 }
            );
            if (!res.ok) return;
            const json = await res.json().catch(() => ({}));
            const entries: Array<{ values?: Array<{ value?: unknown }>; total_value?: { value?: unknown } }> =
              Array.isArray(json.data) ? json.data : [];
            const entry = entries[0];
            if (!entry) return;
            const rawVal = entry.values?.[0]?.value ?? entry.total_value?.value;
            const parsed = parseInsightNumber(rawVal);
            gotAnyResponse = true;
            if (metric === 'views') freshViews = parsed;
            if (metric === 'reach') freshReach = parsed;
            if (metric === 'replies') freshReplies = parsed;
            if (metric === 'shares') freshShares = parsed;
            if (metric === 'total_interactions') freshTotalInteractions = parsed;
          } catch {
            // Metric may not be available for this Story type — skip cleanly
          }
        })
      );

      if (!gotAnyResponse) {
        failedJobs++;
        continue;
      }

      const mergedInsights: StoredMetaStoryInsights = {
        views: Math.max(Number(prevInsights.views ?? 0), freshViews),
        reach: Math.max(Number(prevInsights.reach ?? 0), freshReach),
        replies: Math.max(Number(prevInsights.replies ?? 0), freshReplies),
        shares: Math.max(Number(prevInsights.shares ?? 0), freshShares),
        likes: Math.max(Number(prevInsights.likes ?? 0), freshLikes),
        totalInteractions: Math.max(
          Number(prevInsights.totalInteractions ?? 0),
          freshTotalInteractions
        ),
        syncedAt: new Date().toISOString(),
      };

      await supabaseAdmin
        .from('story_publish_jobs')
        .update({
          response_metadata: {
            ...existingMeta,
            insights: mergedInsights,
          },
        })
        .eq('id', job.id);

      syncedJobs++;
    }
  } catch (err) {
    logger.warn('syncWorkspaceStoryInsights failed cleanly', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return { syncedJobs, failedJobs, expiredSkipped, unsupportedSkipped };
}

function extractHeadlineFromSlides(draft: StoryDraftRecord): string | null {
  const first = draft.slides?.[0];
  if (!first || !Array.isArray(first.layers)) return null;
  const textLayer = (first.layers as StoryLayer[]).find(
    (l) => l.type === 'text' && l.text && l.text.trim()
  );
  if (textLayer && textLayer.type === 'text') {
    return textLayer.text.trim().slice(0, 120);
  }
  return null;
}

function extractTitleHintFromReasoning(reasoning: string | null | undefined): string | null {
  if (!reasoning) return null;
  const matchA = reasoning.match(/on\s+Story\s+"([^"]+)"/i);
  if (matchA?.[1]) return matchA[1].trim();
  const matchB = reasoning.match(/\[Story\s+Reply\s+[—-]\s+"([^"]+)"\]/i);
  if (matchB?.[1]) return matchB[1].trim();
  return null;
}

/**
 * Loads Story history (published, drafts, scheduled, failed), resumable URLs,
 * and aggregated engagement metrics (Meta Insights + webhook events + historical DM logs backfill).
 */
export async function loadWorkspaceSignalStories(
  workspaceId: string,
  filters: SignalStoriesFilters = {}
): Promise<SignalStoriesPayload> {
  const [allDrafts, connRes, logsRes] = await Promise.all([
    listStoryDrafts(workspaceId),
    supabaseAdmin
      .from('platform_connections')
      .select('id, platform, username, display_name')
      .eq('workspace_id', workspaceId),
    supabaseAdmin
      .from('instagram_dm_logs')
      .select(
        'message_id, sender_username, message_text, classification, ai_reply, auto_replied, escalated, reasoning, created_at'
      )
      .eq('workspace_id', workspaceId)
      .eq('trigger_surface', 'story_reply')
      .order('created_at', { ascending: false })
      .limit(300),
  ]);

  const nonTemplateDrafts = allDrafts.filter((d) => !d.isTemplate);

  const connMap = new Map<string, { username: string | null; displayName: string | null }>();
  for (const c of (connRes.data || []) as any[]) {
    connMap.set(String(c.id), {
      username: c.username ?? null,
      displayName: c.display_name ?? null,
    });
  }

  // Track which message_ids are already persisted on any story_publish_job
  const seenWebhookMessageIds = new Set<string>();
  const draftByNormalizedTitle = new Map<string, StoryDraftRecord>();
  const igPublishedJobs: Array<{ draftId: string; publishedMs: number }> = [];

  for (const d of nonTemplateDrafts) {
    const normTitle = (d.title || '').trim().toLowerCase();
    if (normTitle && normTitle !== 'untitled story' && !draftByNormalizedTitle.has(normTitle)) {
      draftByNormalizedTitle.set(normTitle, d);
    }
    for (const j of d.publishJobs || []) {
      const we = readWebhookEngagement(j);
      if (we?.seenMessageIds) {
        for (const id of we.seenMessageIds) seenWebhookMessageIds.add(id);
      }
      if (we?.recentEvents) {
        for (const ev of we.recentEvents) {
          if (ev?.id) seenWebhookMessageIds.add(ev.id);
        }
      }
      if (j.destination === 'instagram_story' && j.status === 'published' && j.publishedAt) {
        const ms = Date.parse(j.publishedAt);
        if (Number.isFinite(ms)) {
          igPublishedJobs.push({ draftId: d.id, publishedMs: ms });
        }
      }
    }
  }

  // Backfill any unrecorded historical instagram_dm_logs rows onto the matching Story draft
  const backfilledByDraft = new Map<
    string,
    {
      likes: number;
      reactions: number;
      positiveReactions: number;
      negativeReactions: number;
      replies: number;
      aiRepliesSent: number;
      flaggedCount: number;
      events: SignalStoryEvent[];
    }
  >();

  for (const log of (logsRes.data || []) as any[]) {
    const msgId = String(log.message_id || '');
    if (!msgId || seenWebhookMessageIds.has(msgId)) continue;

    let targetDraftId: string | null = null;
    const titleHint = extractTitleHintFromReasoning(log.reasoning);
    if (titleHint) {
      const matched = draftByNormalizedTitle.get(titleHint.toLowerCase());
      if (matched) targetDraftId = matched.id;
    }

    if (!targetDraftId && log.created_at && igPublishedJobs.length > 0) {
      const logMs = Date.parse(String(log.created_at));
      if (Number.isFinite(logMs)) {
        let bestDelta = Infinity;
        for (const cand of igPublishedJobs) {
          const delta = logMs - cand.publishedMs;
          if (delta >= -5 * 60 * 1000 && delta <= 28 * 60 * 60 * 1000 && Math.abs(delta) < bestDelta) {
            bestDelta = Math.abs(delta);
            targetDraftId = cand.draftId;
          }
        }
      }
    }

    if (!targetDraftId) continue;

    const bucket = backfilledByDraft.get(targetDraftId) || {
      likes: 0,
      reactions: 0,
      positiveReactions: 0,
      negativeReactions: 0,
      replies: 0,
      aiRepliesSent: 0,
      flaggedCount: 0,
      events: [],
    };

    const msgText = String(log.message_text || '');
    const emojiClass = classifyStoryEmojiReaction(msgText);
    const isReaction = emojiClass.isEmojiOnly;
    const isLike = isReaction && isStoryLikeReaction(msgText);
    const isSpam = log.classification === 'spam';

    if (isReaction) {
      bucket.reactions += 1;
      if (isLike) bucket.likes += 1;
      if (emojiClass.sentiment === 'positive') bucket.positiveReactions += 1;
      if (emojiClass.sentiment === 'negative') bucket.negativeReactions += 1;
    } else if (!isSpam) {
      bucket.replies += 1;
    }

    if (log.auto_replied) bucket.aiRepliesSent += 1;
    if (log.escalated) bucket.flaggedCount += 1;

    bucket.events.push({
      id: msgId,
      type: isLike ? 'like' : isReaction ? 'reaction' : 'reply',
      senderUsername: log.sender_username ?? null,
      text: msgText.slice(0, 240),
      sentiment: isReaction ? emojiClass.sentiment : (log.classification ?? null),
      outcome: log.escalated ? 'flagged' : log.auto_replied ? 'replied' : null,
      aiReply: log.ai_reply && log.ai_reply !== 'SKIP' ? String(log.ai_reply).slice(0, 240) : null,
      timestamp: String(log.created_at || new Date().toISOString()),
    });

    backfilledByDraft.set(targetDraftId, bucket);
  }

  const nowMs = Date.now();
  const rangeCutoffMs = parseRangeCutoffMs(filters.range);

  let latestGlobalSyncMs = 0;
  let syncedJobs = 0;
  let expiredWindowJobs = 0;
  let unsupportedJobs = 0;

  const builtItems: SignalStoryItem[] = [];

  for (const draft of nonTemplateDrafts) {
    const publishedDates = (draft.publishJobs || [])
      .map((j) => j.publishedAt)
      .filter((x): x is string => Boolean(x))
      .sort();
    const publishedAt = publishedDates.length > 0 ? publishedDates[publishedDates.length - 1] : null;
    const referenceDateStr = publishedAt || draft.scheduledAt || draft.updatedAt || draft.createdAt;
    const referenceMs = Date.parse(referenceDateStr);

    if (rangeCutoffMs !== null && Number.isFinite(referenceMs) && referenceMs < rangeCutoffMs) {
      continue;
    }

    let metaViews = 0;
    let metaReach = 0;
    let metaReplies = 0;
    let metaShares = 0;
    let metaLikes = 0;
    let metaTotalInteractions = 0;
    let hasMetaInsights = false;
    let storyLastSyncMs = 0;

    let webhookLikes = 0;
    let webhookReactions = 0;
    let webhookPositive = 0;
    let webhookNegative = 0;
    let webhookReplies = 0;
    let webhookAiSent = 0;
    let webhookFlagged = 0;
    let hasWebhookData = false;
    const mergedEvents: SignalStoryEvent[] = [];

    const mappedJobs: SignalStoryJob[] = (draft.publishJobs || []).map((j) => {
      const conn = j.platformConnectionId ? connMap.get(j.platformConnectionId) : undefined;
      const metaSupported = j.destination === 'instagram_story';
      const pubMs = j.publishedAt ? Date.parse(j.publishedAt) : NaN;
      const isExpired =
        metaSupported &&
        j.status === 'published' &&
        Number.isFinite(pubMs) &&
        nowMs - pubMs > META_STORY_WINDOW_MS;

      if (!metaSupported && j.status === 'published') unsupportedJobs++;
      if (isExpired) expiredWindowJobs++;

      const ins = readMetaInsights(j);
      if (ins) {
        hasMetaInsights = true;
        metaViews += Number(ins.views ?? 0);
        metaReach += Number(ins.reach ?? 0);
        metaReplies += Number(ins.replies ?? 0);
        metaShares += Number(ins.shares ?? 0);
        metaLikes += Number(ins.likes ?? 0);
        metaTotalInteractions += Number(ins.totalInteractions ?? 0);
        if (ins.syncedAt) {
          const sMs = Date.parse(ins.syncedAt);
          if (Number.isFinite(sMs)) {
            syncedJobs++;
            if (sMs > storyLastSyncMs) storyLastSyncMs = sMs;
            if (sMs > latestGlobalSyncMs) latestGlobalSyncMs = sMs;
          }
        }
      }

      const we = readWebhookEngagement(j);
      if (we) {
        hasWebhookData = true;
        webhookLikes += Number(we.likes ?? 0);
        webhookReactions += Number(we.reactions ?? 0);
        webhookPositive += Number(we.positiveReactions ?? 0);
        webhookNegative += Number(we.negativeReactions ?? 0);
        webhookReplies += Number(we.replies ?? 0);
        webhookAiSent += Number(we.aiRepliesSent ?? 0);
        webhookFlagged += Number(we.flaggedCount ?? 0);
        if (Array.isArray(we.recentEvents)) {
          for (const ev of we.recentEvents as StoredStoryWebhookEvent[]) {
            mergedEvents.push({
              id: ev.id,
              type: ev.type,
              senderUsername: ev.senderUsername ?? null,
              text: ev.text || '',
              sentiment: ev.sentiment ?? null,
              outcome: ev.outcome ?? null,
              aiReply: ev.aiReply ?? null,
              timestamp: ev.timestamp,
            });
          }
        }
      }

      return {
        id: j.id,
        slideId: j.storySlideId,
        destination: j.destination,
        platformConnectionId: j.platformConnectionId,
        accountUsername: conn?.username ?? null,
        accountDisplayName: conn?.displayName ?? null,
        status: j.status,
        platformMediaId: j.platformMediaId,
        platformPermalink: j.platformPermalink,
        scheduledAt: j.scheduledAt,
        publishedAt: j.publishedAt,
        errorCode: j.errorCode,
        errorMessage: j.errorMessage,
        insightsSyncedAt: ins?.syncedAt ?? null,
        isExpiredMetaWindow: isExpired,
        metaInsightsSupported: metaSupported,
      };
    });

    const backfilled = backfilledByDraft.get(draft.id);
    if (backfilled) {
      hasWebhookData = true;
      webhookLikes += backfilled.likes;
      webhookReactions += backfilled.reactions;
      webhookPositive += backfilled.positiveReactions;
      webhookNegative += backfilled.negativeReactions;
      webhookReplies += backfilled.replies;
      webhookAiSent += backfilled.aiRepliesSent;
      webhookFlagged += backfilled.flaggedCount;
      mergedEvents.push(...backfilled.events);
    }

    mergedEvents.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

    const firstSlide = draft.slides?.[0];
    const thumbUrl = firstSlide?.renderedUrl || firstSlide?.sourceMediaUrl || null;
    const thumbType: 'image' | 'video' | 'none' = firstSlide?.renderedMimeType?.startsWith('video/')
      ? 'video'
      : firstSlide?.renderedUrl
        ? 'image'
        : firstSlide?.sourceMediaType === 'video'
          ? 'video'
          : firstSlide?.sourceMediaType === 'image'
            ? 'image'
            : 'none';

    const destinations = Array.from(
      new Set<StoryDestination>([
        ...(draft.selectedDestinations || []).map((d) => d.destination),
        ...mappedJobs.map((j) => j.destination),
      ])
    );

    const replies = Math.max(metaReplies, webhookReplies);
    const reactions = webhookReactions;
    const likes = Math.max(metaLikes, webhookLikes);
    const shares = hasMetaInsights ? metaShares : null;
    const totalInteractions = Math.max(
      metaTotalInteractions,
      replies + reactions + (shares ?? 0)
    );

    builtItems.push({
      id: draft.id,
      title: (draft.title || '').trim() || 'Untitled Story',
      status: draft.status,
      isTemplate: draft.isTemplate,
      slideCount: draft.slides?.length || 0,
      thumbnailUrl: thumbUrl,
      thumbnailMediaType: thumbType,
      firstSlideHeadline: extractHeadlineFromSlides(draft),
      destinations,
      scheduledAt: draft.scheduledAt,
      publishedAt,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      jobs: mappedJobs,
      metrics: {
        replies,
        reactions,
        likes,
        positiveReactions: webhookPositive,
        negativeReactions: webhookNegative,
        views: hasMetaInsights ? metaViews : null,
        reach: hasMetaInsights ? metaReach : null,
        shares,
        totalInteractions,
        aiRepliesSent: webhookAiSent,
        flaggedCount: webhookFlagged,
        hasMetaInsights,
        hasWebhookData,
        lastSyncedAt: storyLastSyncMs > 0 ? new Date(storyLastSyncMs).toISOString() : null,
      },
      recentEvents: mergedEvents.slice(0, 25),
      canResume: true,
      resumeUrl: `/dashboard/stories?storyId=${encodeURIComponent(draft.id)}`,
    });
  }

  // Operational counts & KPI totals computed across range-scoped stories BEFORE status/search filters
  const operational = {
    total: builtItems.length,
    published: 0,
    draft: 0,
    scheduled: 0,
    failed: 0,
    publishing: 0,
  };
  const totals = {
    replies: 0,
    reactions: 0,
    likes: 0,
    views: 0,
    reach: 0,
    shares: 0,
    aiRepliesSent: 0,
    flaggedCount: 0,
  };

  for (const s of builtItems) {
    if (s.status === 'published' || s.status === 'partially_published') operational.published++;
    else if (s.status === 'draft' || s.status === 'ready') operational.draft++;
    else if (s.status === 'scheduled') operational.scheduled++;
    else if (s.status === 'failed' || s.status === 'manual_required') operational.failed++;
    else if (s.status === 'publishing' || s.status === 'rendering') operational.publishing++;

    totals.replies += s.metrics.replies;
    totals.reactions += s.metrics.reactions;
    totals.likes += s.metrics.likes;
    totals.views += s.metrics.views ?? 0;
    totals.reach += s.metrics.reach ?? 0;
    totals.shares += s.metrics.shares ?? 0;
    totals.aiRepliesSent += s.metrics.aiRepliesSent;
    totals.flaggedCount += s.metrics.flaggedCount;
  }

  // Apply user-selected view filters
  let filtered = builtItems;
  const statusFilter = (filters.status || 'all').toLowerCase();
  if (statusFilter === 'published') {
    filtered = filtered.filter((s) => s.status === 'published' || s.status === 'partially_published');
  } else if (statusFilter === 'draft') {
    filtered = filtered.filter((s) => s.status === 'draft' || s.status === 'ready');
  } else if (statusFilter === 'scheduled') {
    filtered = filtered.filter((s) => s.status === 'scheduled');
  } else if (statusFilter === 'failed') {
    filtered = filtered.filter((s) => s.status === 'failed' || s.status === 'manual_required');
  } else if (statusFilter === 'publishing') {
    filtered = filtered.filter((s) => s.status === 'publishing' || s.status === 'rendering');
  }

  const destFilter = (filters.destination || 'all').toLowerCase();
  if (destFilter === 'instagram_story' || destFilter === 'facebook_story') {
    filtered = filtered.filter((s) => s.destinations.includes(destFilter as StoryDestination));
  }

  const search = (filters.search || '').trim().toLowerCase();
  if (search) {
    filtered = filtered.filter(
      (s) =>
        s.title.toLowerCase().includes(search) ||
        (s.firstSlideHeadline || '').toLowerCase().includes(search)
    );
  }

  const sort = (filters.sort || 'newest').toLowerCase();
  filtered = [...filtered].sort((a, b) => {
    if (sort === 'most_replies') return b.metrics.replies - a.metrics.replies;
    if (sort === 'most_reactions') return b.metrics.reactions - a.metrics.reactions;
    if (sort === 'most_likes') return b.metrics.likes - a.metrics.likes;
    if (sort === 'most_views') return (b.metrics.views ?? 0) - (a.metrics.views ?? 0);
    const aMs = Date.parse(a.publishedAt || a.updatedAt || a.createdAt);
    const bMs = Date.parse(b.publishedAt || b.updatedAt || b.createdAt);
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });

  return {
    stories: filtered,
    operational,
    totals,
    syncHealth: {
      lastSyncedAt: latestGlobalSyncMs > 0 ? new Date(latestGlobalSyncMs).toISOString() : null,
      syncedJobs,
      expiredWindowJobs,
      unsupportedJobs,
    },
    range: filters.range || 'all',
  };
}
