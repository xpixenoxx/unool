import { logger } from '@/lib/logger';
import { config } from '@/lib/config/schema';
import { Result, ok, err } from '@/lib/shared/Result';
import { decryptToken } from '@/lib/crypto/encryption';
import { SupabasePlatformRepository } from '@/lib/repositories/supabase/SupabasePlatformRepository';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import {
  getPlatformAdapter,
  MediaProcessingPendingError,
  type PendingMediaState,
  type PublishInput,
} from '@/lib/platforms';
import type { Platform } from '@/lib/repositories/interfaces/IPostRepository';
import { TokenExpiredError } from '@/lib/utils/retry';
import { getPlatformLimit } from '@/lib/config/platformLimits';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { normalizePlanId, type PlanId } from '@/lib/billing/plans';
import { getPlanContext } from '@/lib/middleware/plan-enforcement-middleware';
import { sanitizePinterestOptions } from '@/lib/platforms/pinterest/options';
import { sanitizeVideoCoverOptions } from '@/lib/platforms/videoCoverOptions';
import {
  getPlatformMaxHashtags,
  mergeHashtagsIntoContent,
  mergeHashtagsIntoYouTubeTags,
  normalizeHashtags,
} from '@/lib/platforms/hashtags';
import {
  sanitizeYouTubeOptions,
  createInitialYouTubeExecution,
  type YouTubeExecutionState,
  type YouTubePublishOptions,
} from '@/lib/platforms/youtube/options';
import { sanitizeRedditOptions } from '@/lib/platforms/reddit/options';
import { runYouTubePostUploadTasks } from '@/lib/platforms/youtube/postUploadOrchestrator';
import { trackServerFunnelEvent } from '@/lib/analytics/posthog';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';
import { sanitizeUserFacingError } from '@/lib/errors/operationalErrorGuard';

const platformRepository = new SupabasePlatformRepository();
const postRepository = new SupabasePostRepository();

/**
 * Base plans include 0 X (Twitter) posts so X API v2 pay-per-use charges
 * ($0.015 text / $0.20 link) never erode core SaaS gross margin.
 * Publishing to X requires an active Paid Metered X Pack (`features.x_addon === true`).
 */
export const X_MONTHLY_POST_CAPS: Record<PlanId, number> = {
  spark: 0,
  creator: 0,
  pro: 0,
  studio: 0,
};

export const X_ADDON_MONTHLY_CAPS = {
  pro: { linkPosts: 20, totalPosts: 150 },
  studio: { linkPosts: 45, totalPosts: 350 },
} as const;

export function estimateXPostCostUsd(content: string): { costUsd: number; hasLink: boolean } {
  const hasLink = /https?:\/\/\S+/i.test(content || '');
  return {
    costUsd: hasLink ? 0.20 : 0.015,
    hasLink,
  };
}

export interface PublishJobInput {
  postVariantId: string;
  platform: Platform;
  workspaceId: string;
  platformConnectionId?: string | null;
  deferFirstCommentToQStash?: boolean;
}

const MAX_PENDING_MEDIA_CONTINUATION_HOPS = 12;
const MAX_PENDING_MEDIA_AGE_MS = 8 * 60 * 1000;
const PENDING_MEDIA_STALE_MS = 15 * 60 * 1000;

export function extractValidPendingMedia(
  platformMetadata: Record<string, unknown> | null | undefined,
  platform: Platform
): PendingMediaState | undefined {
  const raw = platformMetadata?.pendingMedia;
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Record<string, unknown>;
  if (candidate.platform !== platform) return undefined;
  if (typeof candidate.mediaId !== 'string' || candidate.mediaId.trim().length === 0) {
    return undefined;
  }
  const createdAt = typeof candidate.createdAt === 'string' ? candidate.createdAt : '';
  const createdMs = Date.parse(createdAt);
  if (Number.isFinite(createdMs) && Date.now() - createdMs > PENDING_MEDIA_STALE_MS) {
    return undefined;
  }
  return {
    mediaId: candidate.mediaId.trim(),
    platform: candidate.platform as PendingMediaState['platform'],
    ...(typeof candidate.igAccountId === 'string' && candidate.igAccountId.trim()
      ? { igAccountId: candidate.igAccountId.trim() }
      : {}),
    ...(typeof candidate.boardId === 'string' && candidate.boardId.trim()
      ? { boardId: candidate.boardId.trim() }
      : {}),
    ...(typeof candidate.attempt === 'number' && Number.isFinite(candidate.attempt)
      ? { attempt: candidate.attempt }
      : {}),
    createdAt: createdAt || new Date().toISOString(),
  };
}

export function withoutPendingMedia(
  platformMetadata: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const next = { ...(platformMetadata || {}) };
  delete next.pendingMedia;
  return next;
}

export interface PreparedPublishContent {
  content: string;
  hashtags: string[];
  appendedHashtags: string[];
  youtubeOptions?: YouTubePublishOptions;
}

/**
 * Merges a variant's `hashtagStrategy` into the platform-ready publish payload
 * without mutating the stored variant content.
 * - YouTube merges hashtags into description + snippet.tags while keeping title clean.
 * - Dev.to / Hashnode receive native tags via `hashtags` without Markdown footer clutter.
 * - All other platforms append missing hashtags within platform character/tag limits.
 */
export function buildPublishContentAndMetadata(params: {
  platform: Platform;
  adaptedContent: string;
  hashtagStrategy: unknown;
  hasMedia?: boolean;
  autoFirstComment?: string | null;
  youtubeOptions?: YouTubePublishOptions;
}): PreparedPublishContent {
  const { platform, adaptedContent, hashtagStrategy, hasMedia, autoFirstComment, youtubeOptions } = params;
  const baseContent = adaptedContent || '';
  const normalizedHashtags = normalizeHashtags(hashtagStrategy, {
    maxCount: getPlatformMaxHashtags(platform),
    includeHash: true,
  });

  if (platform === 'youtube') {
    if (normalizedHashtags.length === 0) {
      return {
        content: baseContent,
        hashtags: [],
        appendedHashtags: [],
        ...(youtubeOptions ? { youtubeOptions } : {}),
      };
    }

    const baseDescription =
      youtubeOptions?.description !== undefined ? youtubeOptions.description : baseContent;
    const mergedDescription = mergeHashtagsIntoContent(baseDescription, normalizedHashtags, {
      platform: 'youtube',
    });
    const mergedTags = mergeHashtagsIntoYouTubeTags(youtubeOptions?.tags, normalizedHashtags);
    const hasExplicitTitle = Boolean(youtubeOptions?.title?.trim());
    const fallbackTitle = baseContent
      .split('\n')
      .map((line) => line.trim())
      .find(Boolean);

    const effectiveYoutubeOptions: YouTubePublishOptions = {
      ...(youtubeOptions || {}),
      ...(!hasExplicitTitle && fallbackTitle ? { title: fallbackTitle } : {}),
      description: mergedDescription.content,
      ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
    };

    return {
      content: baseContent,
      hashtags: normalizedHashtags,
      appendedHashtags: mergedDescription.appendedHashtags,
      youtubeOptions: effectiveYoutubeOptions,
    };
  }

  const merged = mergeHashtagsIntoContent(baseContent, normalizedHashtags, {
    platform,
    hasMedia,
    excludeTexts:
      platform === 'instagram' && autoFirstComment ? [autoFirstComment] : undefined,
  });

  return {
    content: merged.content,
    hashtags: normalizedHashtags,
    appendedHashtags: merged.appendedHashtags,
    ...(youtubeOptions ? { youtubeOptions } : {}),
  };
}

export interface PublishJobResult {
  success: boolean;
  pending?: boolean;
  platformPostId?: string;
  platformUrl?: string;
  error?: string;
  youtubeExecution?: YouTubeExecutionState;
  postVariantId?: string;
}

export interface PublishOutcomeSummary {
  overallStatus: 'published' | 'failed';
  partialFailure: boolean;
  succeededPlatforms: string[];
  failedPlatforms: string[];
}

/**
 * Computes honest parent post status compatible with DB `posts_status_check`
 * (`'draft' | 'scheduled' | 'publishing' | 'published' | 'failed'`).
 * Parent is `'published'` ONLY when every attempted destination succeeded.
 * Partial failures set parent `'failed'` while keeping successful variants `'published'`
 * so retries dispatch ONLY the failed destinations (zero duplicate posts).
 */
export function summarizePublishOutcomes(
  results: Record<string, PublishJobResult>
): PublishOutcomeSummary {
  const succeededPlatforms: string[] = [];
  const failedPlatforms: string[] = [];
  for (const [key, res] of Object.entries(results)) {
    if (res?.success) succeededPlatforms.push(key);
    else failedPlatforms.push(key);
  }
  const hasAnyFailure = failedPlatforms.length > 0;
  const hasAnySuccess = succeededPlatforms.length > 0;
  return {
    overallStatus: hasAnySuccess && !hasAnyFailure ? 'published' : 'failed',
    partialFailure: hasAnySuccess && hasAnyFailure,
    succeededPlatforms,
    failedPlatforms,
  };
}

export class PublishService {
  async publishPost(input: PublishJobInput): Promise<Result<PublishJobResult, Error>> {
    const adapter = getPlatformAdapter(input.platform);
    if (!adapter) {
      await postRepository.updateVariant(input.postVariantId, {
        status: 'failed',
        error: { code: 'UNSUPPORTED_PLATFORM', message: `Unsupported platform: ${input.platform}` },
      });
      return err(new Error(`Unsupported platform: ${input.platform}`));
    }

    // Load variant first so we can resolve its exact target platformConnectionId (if any)
    const variant = await postRepository.findVariantById(input.postVariantId);
    if (!variant) {
      return err(new Error(`Post variant not found: ${input.postVariantId}`));
    }

    // Resolve connection: honor explicit platformConnectionId (on input or variant) strictly without cross-account fallback
    const targetConnectionId = input.platformConnectionId ?? variant.platformConnectionId ?? null;
    let connection = null;
    if (targetConnectionId) {
      const candidate = await platformRepository.findById(targetConnectionId);
      if (candidate && candidate.workspaceId === input.workspaceId && candidate.platform === input.platform) {
        connection = candidate;
      }
    } else {
      connection = await platformRepository.findByWorkspaceAndPlatform(input.workspaceId, input.platform);
    }

    if (!connection || connection.status !== 'connected') {
      const errorMsg = `No active connection for ${input.platform}. Please connect this platform in settings.`;
      await postRepository.updateVariant(input.postVariantId, {
        status: 'failed',
        error: { code: 'NO_CONNECTION', message: errorMsg },
      });
      return err(new Error(errorMsg));
    }

    // If variant is marked as failed due to unresolvable media validation, do not attempt to publish
    if (variant.status === 'failed' && variant.error?.code === 'MEDIA_VALIDATION_FAILED') {
      logger.info('Variant is already marked as failed due to media validation, skipping publish', { variantId: variant.id, platform: variant.platform });
      return ok({
        success: false,
        error: variant.error?.message || 'Variant marked as failed prior to publishing',
      });
    }

    // Decrypt access token
    let accessToken: string;
    try {
      accessToken = await decryptToken(connection.accessTokenEncrypted);
    } catch (error) {
      const decryptionError = error instanceof Error ? error : new Error(String(error));
      logger.error('Token decryption failed', { error: decryptionError, connectionId: connection.id });
      void reportOperationalErrorToAdminAudit({
        action: 'system_platform_token_error',
        platform: input.platform,
        provider: input.platform,
        service: 'post_publish',
        workspaceId: input.workspaceId,
        connectionId: connection.id,
        rawError: `Failed to decrypt access token: ${decryptionError.message}`,
      });
      // Flag the connection so the UI shows "Reconnect" instead of a silently broken "Connected"
      try {
        await platformRepository.updateStatus(connection.id, 'error');
      } catch { }
      const cleanReconnectMsg = sanitizeUserFacingError('Token expired', {
        surface: 'publish',
        platform: input.platform,
      });
      await postRepository.updateVariant(input.postVariantId, {
        status: 'failed',
        error: { code: 'DECRYPTION_FAILED', message: cleanReconnectMsg },
      });
      return err(new Error(cleanReconnectMsg));
    }

    // Prepare publish input
    // Normalize mediaUrls & mediaItems — DB may contain either PostMedia objects {url,type,alt} or legacy plain strings
    const rawMediaItems: Array<{ url: string; type: 'image' | 'video'; alt?: string }> = (variant.mediaUrls || [])
      .map((m: any) => {
        if (typeof m === 'string' && m.trim().length > 0) {
          const url = m.trim();
          const isVideo = /\.(mp4|mov|m4v|webm)(\?|$)/i.test(url);
          return { url, type: (isVideo ? 'video' : 'image') as 'image' | 'video' };
        }
        if (m && typeof m === 'object' && typeof m.url === 'string' && m.url.trim().length > 0) {
          return {
            url: m.url.trim(),
            type: (m.type === 'video' ? 'video' : 'image') as 'image' | 'video',
            ...(typeof m.alt === 'string' && m.alt.trim() ? { alt: m.alt.trim() } : {}),
          };
        }
        return null;
      })
      .filter((m): m is { url: string; type: 'image' | 'video'; alt?: string } => Boolean(m));

    let mediaItems = rawMediaItems;
    if (
      ['instagram', 'mastodon', 'bluesky'].includes(input.platform) &&
      mediaItems.some(m => m.type === 'image')
    ) {
      try {
        const { optimizeMediaForPlatform } = await import('@/lib/media/ImageOptimizer');
        const optimized = await optimizeMediaForPlatform(mediaItems, input.platform);
        mediaItems = optimized.map((m, idx) => ({
          url: m.url,
          type: m.type === 'video' ? 'video' : 'image',
          ...(rawMediaItems[idx]?.alt ? { alt: rawMediaItems[idx].alt } : {}),
        }));
      } catch (optErr) {
        logger.warn(`PublishService: ${input.platform} image optimization check failed (using original media)`, {
          postVariantId: input.postVariantId,
          error: optErr,
        });
      }
    }

    const mediaUrls: string[] = mediaItems.map(m => m.url);

    const deferFirstCommentToQStash = Boolean(input.deferFirstCommentToQStash);
    const adapterHandlesFirstComment =
      input.platform === 'x' || (input.platform as string) === 'twitter' || input.platform === 'threads';

    const pinterestOptions =
      input.platform === 'pinterest'
        ? sanitizePinterestOptions((variant.platformMetadata as Record<string, unknown> | null)?.pinterest)
        : undefined;

    const videoCover =
      input.platform === 'instagram' || input.platform === 'facebook'
        ? sanitizeVideoCoverOptions((variant.platformMetadata as Record<string, unknown> | null)?.videoCover)
        : undefined;

    const youtubeOptions =
      input.platform === 'youtube'
        ? sanitizeYouTubeOptions((variant.platformMetadata as Record<string, unknown> | null)?.youtube)
        : undefined;

    const redditOptions =
      input.platform === 'reddit'
        ? sanitizeRedditOptions((variant.platformMetadata as Record<string, unknown> | null)?.reddit)
        : undefined;

    const existingYoutubeExecution =
      input.platform === 'youtube'
        ? ((variant.platformMetadata as Record<string, unknown> | null)?.youtubeExecution as
          | YouTubeExecutionState
          | undefined)
        : undefined;

    const pendingMedia = extractValidPendingMedia(
      variant.platformMetadata as Record<string, unknown> | null | undefined,
      input.platform
    );

    const preparedContent = buildPublishContentAndMetadata({
      platform: input.platform,
      adaptedContent: variant.adaptedContent,
      hashtagStrategy: variant.hashtagStrategy,
      hasMedia: mediaUrls.length > 0,
      autoFirstComment: variant.autoFirstComment,
      youtubeOptions,
    });

    const publishInput: PublishInput = {
      content: preparedContent.content,
      ...(preparedContent.hashtags.length > 0 ? { hashtags: preparedContent.hashtags } : {}),
      mediaUrls,
      mediaItems,
      // Only pass firstComment into adapters that handle it inline (X / Threads) when not deferred to QStash.
      // Instagram & LinkedIn are posted via postFirstComment() below (or via QStash when deferred) to avoid double-posting.
      firstComment:
        !deferFirstCommentToQStash && adapterHandlesFirstComment && variant.autoFirstComment
          ? variant.autoFirstComment
          : undefined,
      platformUserId: connection.platformUserId || undefined,
      username: connection.username || undefined,
      ...(pinterestOptions ? { pinterestOptions } : {}),
      ...(videoCover ? { videoCover } : {}),
      ...(preparedContent.youtubeOptions ? { youtubeOptions: preparedContent.youtubeOptions } : {}),
      ...(redditOptions ? { redditOptions } : {}),
      ...(pendingMedia ? { pendingMedia } : {}),
    };

    logger.info('PublishService: prepared publish input', {
      platform: input.platform,
      mediaCount: mediaUrls.length,
      mediaUrls: mediaUrls.map(u => u.substring(0, 80)),
      hashtagCount: preparedContent.hashtags.length,
      appendedHashtagCount: preparedContent.appendedHashtags.length,
    });

    const limit = getPlatformLimit(input.platform);
    if (limit.requiresMedia && mediaUrls.length === 0) {
      const friendlyName = input.platform.charAt(0).toUpperCase() + input.platform.slice(1);
      const errMsg = `${friendlyName} requires media (image or video) to be uploaded. Please attach media to publish to this platform.`;
      await postRepository.updateVariant(input.postVariantId, {
        status: 'failed',
        error: { code: 'MEDIA_REQUIRED', message: errMsg },
      });
      return ok({
        success: false,
        error: errMsg,
      });
    }

    // Enforce X (Twitter) Paid Add-On & workspace-scoped fail-closed monthly caps
    if (input.platform === 'x' || (input.platform as string) === 'twitter') {
      try {
        const planCtx = await getPlanContext(connection.userId || '', input.workspaceId);
        const planId = normalizePlanId(planCtx?.plan || 'spark');
        const hasXAddon = Boolean((planCtx?.features as Record<string, unknown> | undefined)?.x_addon);
        const addonTier = planId === 'studio' ? X_ADDON_MONTHLY_CAPS.studio : (planId === 'pro' ? X_ADDON_MONTHLY_CAPS.pro : null);

        if (!hasXAddon || !addonTier) {
          const addonErrMsg = 'Monthly X (Twitter) cap reached (0/0 on base plan). X publishing requires the optional Paid Metered X Pack (+₹499/mo on Growth or +₹999/mo on Agency) due to X API pay-per-use charges.';
          await postRepository.updateVariant(input.postVariantId, {
            status: 'failed',
            error: { code: 'X_ADDON_REQUIRED', message: addonErrMsg },
          });
          return ok({
            success: false,
            error: addonErrMsg,
          });
        }

        const monthStart = new Date();
        monthStart.setUTCDate(1);
        monthStart.setUTCHours(0, 0, 0, 0);
        const monthStartIso = monthStart.toISOString();

        // Count across immutable workspace-scoped ledger in api_calls AND live workspace X connections
        const [totalLedgerRes, linkLedgerRes, wsXConnsRes] = await Promise.all([
          supabaseAdmin
            .from('api_calls')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', input.workspaceId)
            .in('endpoint', ['x_publish:text', 'x_publish:link'])
            .gte('created_at', monthStartIso),
          supabaseAdmin
            .from('api_calls')
            .select('id', { count: 'exact', head: true })
            .eq('workspace_id', input.workspaceId)
            .eq('endpoint', 'x_publish:link')
            .gte('created_at', monthStartIso),
          supabaseAdmin
            .from('platform_connections')
            .select('id')
            .eq('workspace_id', input.workspaceId)
            .eq('platform', 'x'),
        ]);

        if (totalLedgerRes.error || linkLedgerRes.error) {
          throw new Error(totalLedgerRes.error?.message || linkLedgerRes.error?.message || 'Ledger query error');
        }

        let liveConnPostsCount = 0;
        const xConnIds = (wsXConnsRes.data || []).map((r: { id: string }) => r.id);
        if (xConnIds.length > 0) {
          const { count: ppCount } = await supabaseAdmin
            .from('platform_posts')
            .select('id', { count: 'exact', head: true })
            .in('platform_connection_id', xConnIds)
            .gte('published_at', monthStartIso);
          liveConnPostsCount = ppCount || 0;
        }

        const totalUsed = Math.max(totalLedgerRes.count || 0, liveConnPostsCount);
        const linkUsed = linkLedgerRes.count || 0;
        const { hasLink } = estimateXPostCostUsd(publishInput.content);

        if (totalUsed >= addonTier.totalPosts || (hasLink && linkUsed >= addonTier.linkPosts)) {
          const capErrMsg = hasLink && linkUsed >= addonTier.linkPosts
            ? `Monthly X link-post cap reached (${linkUsed}/${addonTier.linkPosts} link posts in your Metered X Pack).`
            : `Monthly X post cap reached (${totalUsed}/${addonTier.totalPosts} posts in your Metered X Pack).`;
          logger.warn('X API monthly metered pack cap triggered', {
            workspaceId: input.workspaceId,
            planId,
            totalUsed,
            linkUsed,
            hasLink,
          });
          await postRepository.updateVariant(input.postVariantId, {
            status: 'failed',
            error: { code: 'X_API_COST_CAP_EXCEEDED', message: capErrMsg },
          });
          return ok({
            success: false,
            error: capErrMsg,
          });
        }
      } catch (xCapErr) {
        // FAIL CLOSED: Never publish to paid X API if entitlement/quota verification fails
        const failClosedMsg = 'Unable to verify X (Twitter) monthly quota right now. Publish paused to protect your workspace from unbilled X API charges.';
        logger.error('Failed to verify X monthly post cap — blocking publish fail-closed', {
          workspaceId: input.workspaceId,
          error: xCapErr instanceof Error ? xCapErr : new Error(String(xCapErr)),
        });
        await postRepository.updateVariant(input.postVariantId, {
          status: 'failed',
          error: { code: 'X_CAP_VERIFICATION_FAILED', message: failClosedMsg },
        });
        return ok({
          success: false,
          error: failClosedMsg,
        });
      }
    }

    // Attempt publish with automatic token refresh on 401
    const attemptPublish = async (currentAccessToken: string, hasRetried: boolean): Promise<PublishJobResult> => {
      try {
        // Idempotency guard for YouTube: NEVER re-upload a video that already has a video ID.
        if (input.platform === 'youtube' && variant.platformPostId) {
          const videoId = variant.platformPostId;
          const videoUrl =
            youtubeOptions?.videoType === 'shorts'
              ? `https://www.youtube.com/shorts/${videoId}`
              : `https://www.youtube.com/watch?v=${videoId}`;

          const nextExec = await runYouTubePostUploadTasks({
            accessToken: currentAccessToken,
            videoId,
            youtubeOptions,
            existingExecution: existingYoutubeExecution,
          });
          await postRepository.updateVariant(input.postVariantId, {
            status: 'published',
            platformMetadata: {
              ...(variant.platformMetadata || {}),
              youtubeExecution: nextExec,
            },
          });
          return {
            success: true,
            platformPostId: videoId,
            platformUrl: videoUrl,
            youtubeExecution: nextExec,
            postVariantId: input.postVariantId,
          };
        }

        const result = await adapter.publish(currentAccessToken, publishInput);

        const engagementMeta: Record<string, unknown> = {};
        if (input.platform === 'x' || (input.platform as string) === 'twitter') {
          const xCost = estimateXPostCostUsd(publishInput.content);
          engagementMeta.estimated_x_api_cost_usd = xCost.costUsd;
          engagementMeta.has_link = xCost.hasLink;

          // Append to immutable workspace-scoped X ledger so deleting posts/connections never resets X quota
          try {
            await supabaseAdmin.from('api_calls').insert({
              workspace_id: input.workspaceId,
              endpoint: xCost.hasLink ? 'x_publish:link' : 'x_publish:text',
              created_at: new Date().toISOString(),
            });
          } catch (ledgerErr) {
            logger.warn('Failed to append X publish ledger entry', { error: ledgerErr, workspaceId: input.workspaceId });
          }
        }

        // Save platform post record
        await platformRepository.createPlatformPost({
          postVariantId: input.postVariantId,
          platformConnectionId: connection.id,
          platformPostId: result.platformPostId,
          platformUrl: result.platformUrl,
          engagement: engagementMeta,
        });

        // Update variant status immediately so videoId is durable before any post-upload tasks run.
        let youtubeExecution: YouTubeExecutionState | undefined;
        if (input.platform === 'youtube') {
          const initialExec: YouTubeExecutionState = {
            ...createInitialYouTubeExecution(youtubeOptions),
            videoId: result.platformPostId,
            videoUrl: result.platformUrl,
            upload: { status: 'completed', completedAt: new Date().toISOString() },
            updatedAt: new Date().toISOString(),
          };
          await postRepository.updateVariant(input.postVariantId, {
            status: 'published',
            platformPostId: result.platformPostId,
            platformMetadata: {
              ...(variant.platformMetadata || {}),
              youtubeExecution: initialExec,
            },
          });
          // Execute thumbnail, playlist assignments, and first comment independently.
          // Failures NEVER fail or re-upload the video.
          youtubeExecution = await runYouTubePostUploadTasks({
            accessToken: currentAccessToken,
            videoId: result.platformPostId,
            youtubeOptions,
            existingExecution: initialExec,
          });
          await postRepository.updateVariant(input.postVariantId, {
            platformMetadata: {
              ...(variant.platformMetadata || {}),
              youtubeExecution,
            },
          });
        } else {
          const hadPendingMedia = Boolean(
            (variant.platformMetadata as Record<string, unknown> | null)?.pendingMedia
          );
          await postRepository.updateVariant(input.postVariantId, {
            status: 'published',
            platformPostId: result.platformPostId,
            ...(hadPendingMedia
              ? {
                platformMetadata: withoutPendingMedia(
                  variant.platformMetadata as Record<string, unknown> | null | undefined
                ),
              }
              : {}),
          });
        }

        // Non-blocking Studio Auto-Attach: if creator attached a SignalDM keyword rule to this post, bind it live now!
        if (
          (input.platform === 'instagram' || input.platform === 'facebook') &&
          result.platformPostId &&
          variant.postId
        ) {
          try {
            const { bindStudioAutomationRuleOnPublish } = await import(
              '@/lib/services/automation/studioAutoAttach'
            );
            await bindStudioAutomationRuleOnPublish({
              workspaceId: input.workspaceId,
              postId: variant.postId,
              platformPostId: result.platformPostId,
              platform: input.platform,
            });
          } catch (attachErr) {
            logger.warn('Studio SignalDM auto-attach failed (non-blocking)', {
              platform: input.platform,
              postId: variant.postId,
              platformPostId: result.platformPostId,
              error: attachErr,
            });
          }
        }

        // Non-blocking Brand Materials Auto-Link: bind the published mediaId to the post's attached Brand Materials slug
        const attachedBrandSlug =
          typeof (variant.platformMetadata as Record<string, unknown> | null)?.brandMaterialsSlug === 'string'
            ? String((variant.platformMetadata as Record<string, unknown>).brandMaterialsSlug).trim()
            : '';
        if (
          (input.platform === 'instagram' ||
            input.platform === 'facebook' ||
            input.platform === 'threads') &&
          result.platformPostId &&
          attachedBrandSlug
        ) {
          try {
            const { linkPublishedMediaToBrandMaterialsPage } = await import(
              '@/lib/services/automation/linkResolver'
            );
            await linkPublishedMediaToBrandMaterialsPage({
              workspaceId: input.workspaceId,
              slug: attachedBrandSlug,
              mediaId: result.platformPostId,
            });
          } catch (linkErr) {
            logger.warn('Failed to link published mediaId to brand materials page (non-blocking)', {
              platform: input.platform,
              postId: variant.postId,
              platformPostId: result.platformPostId,
              brandMaterialsSlug: attachedBrandSlug,
              error: linkErr,
            });
          }
        }

        // Immediate first-comment for Instagram & LinkedIn whenever the caller is NOT deferring to QStash
        // (X and Threads handle direct publishInput.firstComment inside their adapters when not deferred)
        if (
          !deferFirstCommentToQStash &&
          variant.autoFirstComment &&
          result.platformPostId &&
          (input.platform === 'instagram' || input.platform === 'linkedin')
        ) {
          try {
            const { postFirstComment } = await import('@/lib/platforms/firstComment');
            const fcRes = await postFirstComment(
              currentAccessToken,
              result.platformPostId,
              variant.autoFirstComment,
              input.platform,
              {
                platformUserId: connection.platformUserId,
                authMethod:
                  ((connection.metadata as Record<string, unknown> | null)?.auth_method as string | undefined) ??
                  null,
              }
            );
            await postRepository.updateVariant(input.postVariantId, {
              platformMetadata: {
                ...(variant.platformMetadata || {}),
                firstCommentExecution: {
                  status: 'posted',
                  commentId: fcRes?.commentId ?? null,
                  completedAt: new Date().toISOString(),
                },
              },
            }).catch(() => { });
          } catch (fcErr) {
            const errMsg = fcErr instanceof Error ? fcErr.message : String(fcErr);
            logger.warn('Immediate fallback first-comment failed', {
              platform: input.platform,
              platformPostId: result.platformPostId,
              error: fcErr,
            });
            await postRepository.updateVariant(input.postVariantId, {
              platformMetadata: {
                ...(variant.platformMetadata || {}),
                firstCommentExecution: {
                  status: 'failed',
                  error: errMsg,
                  attemptedAt: new Date().toISOString(),
                },
              },
            }).catch(() => { });
          }
        }

        logger.info('Post published successfully', {
          platform: input.platform,
          platformPostId: result.platformPostId,
          platformUrl: result.platformUrl,
        });

        void trackServerFunnelEvent(input.workspaceId, 'post_published_confirmed', {
          platform: input.platform,
          hasMedia: mediaUrls.length > 0,
        });

        return {
          success: true,
          platformPostId: result.platformPostId,
          platformUrl: result.platformUrl,
          postVariantId: input.postVariantId,
          ...(youtubeExecution ? { youtubeExecution } : {}),
        };
      } catch (error) {
        if (error instanceof MediaProcessingPendingError) {
          const attempt = error.pendingMedia.attempt ?? 1;
          const createdMs = Date.parse(error.pendingMedia.createdAt);
          const withinBudget =
            attempt <= MAX_PENDING_MEDIA_CONTINUATION_HOPS &&
            (!Number.isFinite(createdMs) || Date.now() - createdMs < MAX_PENDING_MEDIA_AGE_MS);

          if (withinBudget && variant.postId) {
            const { queueService } = await import('@/lib/services/QueueService');
            if (queueService.isAvailable()) {
              // Persist pendingMedia FIRST so the resumed worker always sees the existing media/container ID.
              await postRepository.updateVariant(input.postVariantId, {
                status: 'publishing',
                error: null,
                platformMetadata: {
                  ...(variant.platformMetadata || {}),
                  pendingMedia: error.pendingMedia,
                },
              });

              const msgId = await queueService.enqueuePublishVariantTask(
                variant.postId,
                input.workspaceId,
                input.postVariantId,
                {
                  delaySeconds: error.retryAfterSeconds,
                  continuationAttempt: attempt,
                }
              );

              if (msgId) {
                logger.info('Scheduled async media processing continuation via QStash', {
                  postId: variant.postId,
                  postVariantId: input.postVariantId,
                  platform: input.platform,
                  mediaId: error.pendingMedia.mediaId,
                  attempt,
                  retryAfterSeconds: error.retryAfterSeconds,
                  messageId: msgId,
                });
                return {
                  success: false,
                  pending: true,
                  postVariantId: input.postVariantId,
                };
              }
            }
          }

          await postRepository.updateVariant(input.postVariantId, {
            status: 'failed',
            error: { code: 'MEDIA_PROCESSING_TIMEOUT', message: error.message },
            platformMetadata: withoutPendingMedia(
              variant.platformMetadata as Record<string, unknown> | null | undefined
            ),
          });
          logger.error('Async media processing continuation exhausted or unavailable', {
            error,
            platform: input.platform,
            postVariantId: input.postVariantId,
            mediaId: error.pendingMedia.mediaId,
            attempt,
          });
          return {
            success: false,
            error: error.message,
          };
        }

        const err = error instanceof Error ? error : new Error(String(error));

        // Check if this is a token expiry error and we haven't retried yet
        if (!hasRetried && err instanceof TokenExpiredError) {
          logger.info('Token expired, attempting refresh', { platform: input.platform, connectionId: connection.id });

          const refreshResult = await this.refreshPlatformToken(connection.id);
          if (refreshResult.ok) {
            // Retry with new token
            try {
              const newAccessToken = await decryptToken(refreshResult.value);
              return await attemptPublish(newAccessToken, true);
            } catch (decryptError) {
              const decryptErr = decryptError instanceof Error ? decryptError : new Error(String(decryptError));
              logger.error('Failed to decrypt refreshed token', { error: decryptErr });
            }
          } else {
            logger.error('Token refresh failed', { error: refreshResult.error, connectionId: connection.id });
            // Mark connection as error
            await platformRepository.updateStatus(connection.id, 'error');
          }
        }

        const rawStatusCode = (err as Error & { statusCode?: unknown }).statusCode;
        const statusCode =
          typeof rawStatusCode === 'number'
            ? rawStatusCode
            : err.name === 'RateLimitedError'
              ? 429
              : err instanceof TokenExpiredError
                ? 401
                : null;

        void reportOperationalErrorToAdminAudit({
          platform: input.platform,
          provider: input.platform,
          statusCode,
          service: 'post_publish',
          workspaceId: input.workspaceId,
          connectionId: connection.id,
          rawError: err.message,
        });

        // Sanitize error to strictly user-side actionable guidance (zero raw JSON, zero app-side provider/limit leaks)
        const friendlyErrorMessage = sanitizeUserFacingError(err.message, {
          surface: 'publish',
          platform: input.platform,
        });

        const hadPendingMedia = Boolean(
          (variant.platformMetadata as Record<string, unknown> | null)?.pendingMedia
        );

        // Update variant with error (clear stale pendingMedia so retries start fresh)
        await postRepository.updateVariant(input.postVariantId, {
          status: 'failed',
          error: { code: 'PUBLISH_FAILED', message: friendlyErrorMessage },
          ...(hadPendingMedia
            ? {
              platformMetadata: withoutPendingMedia(
                variant.platformMetadata as Record<string, unknown> | null | undefined
              ),
            }
            : {}),
        });

        logger.error('Publish failed', { error: err, platform: input.platform });

        return {
          success: false,
          error: friendlyErrorMessage,
        };
      }
    };

    return ok(await attemptPublish(accessToken, false));
  }

  async publishToAllPlatforms(
    postId: string,
    workspaceId: string,
    options?: { deferFirstCommentToQStash?: boolean }
  ): Promise<Record<string, PublishJobResult>> {
    // Lookup post to ensure guaranteed workspaceId
    const post = await postRepository.findById(postId);
    const resolvedWorkspaceId = post?.workspaceId || workspaceId;

    // Ensure parent post status is set to 'publishing' immediately
    await postRepository.updateStatus(postId, 'publishing');

    // Get all variants for this post
    const variants = await postRepository.findVariantsByPostId(postId);
    const results: Record<string, PublishJobResult> = {};

    const platformCounts = new Map<Platform, number>();
    for (const v of variants) {
      platformCounts.set(v.platform, (platformCounts.get(v.platform) || 0) + 1);
    }

    // Mark non-published variants as 'publishing' so UI reflects progress in real time
    for (const v of variants) {
      if (v.status !== 'published') {
        await postRepository.updateVariant(v.id, { status: 'publishing', error: null });
        v.status = 'publishing';
        v.error = null;
      }
    }

    // Publish variants with bounded concurrency so video uploads never exhaust Worker RAM/sockets
    const hasVideo = variants.some(
      (v) =>
        Array.isArray(v.mediaUrls) &&
        v.mediaUrls.some((m: any) =>
          typeof m === 'string'
            ? /\.(mp4|mov|webm|m4v)(\?|$)/i.test(m)
            : m?.type === 'video' ||
            /^video\//i.test(String(m?.mimeType || '')) ||
            /\.(mp4|mov|webm|m4v)(\?|$)/i.test(String(m?.url || ''))
        )
    );
    const concurrency = hasVideo ? 2 : 4;
    logger.info('PublishService: publishing to all platforms', {
      postId,
      workspaceId: resolvedWorkspaceId,
      variantCount: variants.length,
      concurrency,
      hasVideo,
      platforms: variants.map(v => v.platform),
    });

    const publishedResults = await runWithConcurrency(variants, concurrency, async (variant) => {
      const resultKey =
        (platformCounts.get(variant.platform) || 0) > 1
          ? `${variant.platform}:${variant.platformConnectionId || variant.id}`
          : variant.platform;

      if (variant.status === 'published') {
        logger.info(`PublishService: variant ${variant.platform} already published — skipping duplicate dispatch`, {
          postId,
          variantId: variant.id,
        });
        return {
          resultKey,
          result: ok({
            success: true,
            platformPostId: variant.platformPostId || undefined,
          }),
        };
      }

      // Atomic compare-and-set claim when supported by the repository (prevents duplicate concurrent publishes)
      const claimFn = postRepository.claimVariantForPublishing;
      if (typeof claimFn === 'function') {
        const claimFromStatus: 'scheduled' | 'publishing' | 'failed' =
          variant.status === 'failed'
            ? 'failed'
            : variant.status === 'publishing'
              ? 'publishing'
              : 'scheduled';
        const claimed = await claimFn.call(
          postRepository,
          variant.id,
          claimFromStatus,
          claimFromStatus === 'publishing' ? new Date(Date.now() - 5 * 60 * 1000) : undefined
        );
        if (!claimed) {
          logger.warn('PublishService: variant already claimed by another worker — skipping duplicate dispatch', {
            postId,
            variantId: variant.id,
            platform: variant.platform,
          });
          return {
            resultKey,
            result: ok({
              success: false,
              error: 'Already claimed by another publishing worker',
            }),
          };
        }
      }

      logger.info(`PublishService: starting publish for ${variant.platform}`, {
        postId,
        variantId: variant.id,
        platform: variant.platform,
        platformConnectionId: variant.platformConnectionId ?? undefined,
      });

      let result: Result<PublishJobResult, Error>;
      try {
        result = await this.publishPost({
          postVariantId: variant.id,
          platform: variant.platform,
          platformConnectionId: variant.platformConnectionId,
          workspaceId: resolvedWorkspaceId,
          deferFirstCommentToQStash: options?.deferFirstCommentToQStash,
        });
      } catch (unexpectedErr) {
        const thrown = unexpectedErr instanceof Error ? unexpectedErr : new Error(String(unexpectedErr));
        logger.error(`PublishService: unexpected error publishing ${variant.platform}`, {
          postId,
          variantId: variant.id,
          error: thrown,
        });
        await postRepository
          .updateVariant(variant.id, {
            status: 'failed',
            error: { code: 'UNEXPECTED_PUBLISH_ERROR', message: thrown.message },
          })
          .catch(() => { });
        result = err(thrown);
      }

      const jobResult = result.ok ? result.value : { success: false, error: result.error?.message };
      logger.info(`PublishService: finished publish for ${variant.platform}`, {
        postId,
        platform: variant.platform,
        platformConnectionId: variant.platformConnectionId ?? undefined,
        success: jobResult.success,
        error: jobResult.success ? undefined : jobResult.error,
      });
      return { resultKey, result };
    });

    for (const { resultKey, result } of publishedResults) {
      results[resultKey] = result.ok ? result.value : { success: false, error: result.error?.message };
    }

    // Update parent post status honestly based on ALL variant outcomes (pending keeps 'publishing')
    if (Object.keys(results).length > 0) {
      const hasAnyPending = Object.values(results).some((r: any) => Boolean(r?.pending));
      if (hasAnyPending) {
        await postRepository.updateStatus(postId, 'publishing');
      } else {
        const summary = summarizePublishOutcomes(results);
        if (summary.partialFailure) {
          logger.warn('PublishService: partial failure across destinations — marking parent failed for targeted retry', {
            postId,
            succeededPlatforms: summary.succeededPlatforms,
            failedPlatforms: summary.failedPlatforms,
          });
        }
        await postRepository.updateStatus(postId, summary.overallStatus);
      }
    }

    return results as Record<Platform, PublishJobResult>;
  }

  async refreshPlatformToken(connectionId: string): Promise<Result<string, Error>> {
    const { data: row } = await supabaseAdmin
      .from('platform_connections')
      .select('*')
      .eq('id', connectionId)
      .limit(1)
      .maybeSingle();

    if (!row || !row.refresh_token_encrypted) {
      return err(new Error('Connection not found or no refresh token'));
    }

    const { refreshPlatformConnectionToken } = await import('@/lib/services/automation/tokenRefresh');
    const outcome = await refreshPlatformConnectionToken(row, {
      failureStatus: 'error',
      sendExpiryAlert: false,
    });

    if (outcome.ok && outcome.accessTokenEncrypted) {
      return ok(outcome.accessTokenEncrypted);
    }

    return err(new Error(outcome.error || 'Token refresh failed'));
  }

  async disconnectPlatform(connectionId: string): Promise<void> {
    const connection = await platformRepository.findById(connectionId);
    if (!connection) return;

    // Try to revoke token on platform side
    const adapter = getPlatformAdapter(connection.platform);
    if (adapter) {
      try {
        await decryptToken(connection.accessTokenEncrypted);
        // Note: Not all platforms support token revocation via API
        // This would be platform-specific
      } catch {
        // Ignore errors during revocation
      }
    }

    await platformRepository.delete(connectionId);
  }
}

export const STALE_PUBLISHING_TIMEOUT_MS = 10 * 60 * 1000;

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx]);
    }
  }

  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}

/**
 * Automatically fails variants stuck in `publishing` past `staleAfterMs` (default 10m)
 * and reconciles their parent `posts.status` so no post spins forever after a crash.
 */
export async function reconcileStalePublishingVariants(params: {
  postIds: string[];
  staleAfterMs?: number;
}): Promise<{ failedVariantIds: string[]; reconciledPostIds: string[] }> {
  const uniquePostIds = Array.from(new Set((params.postIds || []).filter(Boolean)));
  if (uniquePostIds.length === 0) {
    return { failedVariantIds: [], reconciledPostIds: [] };
  }

  const nowIso = new Date().toISOString();
  const cutoffIso = new Date(
    Date.now() - (params.staleAfterMs ?? STALE_PUBLISHING_TIMEOUT_MS)
  ).toISOString();

  const { data: updatedRows, error: updateErr } = await supabaseAdmin
    .from('post_variants')
    .update({
      status: 'failed',
      error: {
        code: 'PUBLISH_TIMEOUT',
        message:
          'Publishing timed out before the platform confirmed completion. Click Retry to republish this channel.',
      },
      updated_at: nowIso,
    })
    .in('post_id', uniquePostIds)
    .eq('status', 'publishing')
    .lte('updated_at', cutoffIso)
    .select('id, post_id');

  if (updateErr || !Array.isArray(updatedRows) || updatedRows.length === 0) {
    return { failedVariantIds: [], reconciledPostIds: [] };
  }

  const failedVariantIds = updatedRows.map((r: any) => String(r.id));
  const affectedPostIds = Array.from(new Set(updatedRows.map((r: any) => String(r.post_id))));
  const reconciledPostIds: string[] = [];

  for (const postId of affectedPostIds) {
    const { data: siblings } = await supabaseAdmin
      .from('post_variants')
      .select('status')
      .eq('post_id', postId);
    if (!Array.isArray(siblings) || siblings.length === 0) continue;

    const anyPending = siblings.some(
      (s: any) => s.status === 'publishing' || s.status === 'scheduled'
    );
    if (!anyPending) {
      const anyPublished = siblings.some((s: any) => s.status === 'published');
      await supabaseAdmin
        .from('posts')
        .update({ status: anyPublished ? 'published' : 'failed', updated_at: nowIso })
        .eq('id', postId);
      reconciledPostIds.push(postId);
    }
  }

  return { failedVariantIds, reconciledPostIds };
}

export const publishService = new PublishService();
