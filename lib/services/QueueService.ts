import { Client } from '@upstash/qstash';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';

export interface EnqueuePublishParams {
  postId: string;
  workspaceId: string;
}

export interface SchedulePublishParams {
  postId: string;
  workspaceId: string;
  variantId?: string;          // If set, only publish this one variant (cascading mode)
  scheduledAt: Date;
  autoFirstComment?: string;   // Fire a first-comment 90s after publishing
}

export interface InstagramOutboundJobParams {
  jobId: string;
  jobType: 'comment_reply' | 'dm_reply' | 'campaign_nudge';
  workspaceId: string;
  connectionId: string;
  // Comment fields
  commentId?: string;
  mediaId?: string;
  commentText?: string;
  commenterUsername?: string;
  commentTimestamp?: string;
  commenterId?: string;
  parentId?: string;
  // DM fields
  messageId?: string;
  senderId?: string;
  senderUsername?: string;
  dmText?: string;
  // Trigger surface, debounce & campaign metadata
  triggerSurface?: string;
  attachmentType?: string;
  storyId?: string;
  storyUrl?: string;
  debounced?: boolean;
  campaignId?: string;
  enrollmentId?: string;
  adId?: string;
  // Optional delay in seconds (used when deferring velocity-throttled jobs, debounce, or 3h nudges)
  delaySeconds?: number;
}

export interface FacebookOutboundJobParams {
  jobId: string;
  jobType: 'comment_reply' | 'messenger_reply';
  workspaceId: string;
  connectionId: string;
  pageId: string;
  // Comment fields
  commentId?: string;
  postId?: string;
  commentText?: string;
  commenterName?: string;
  commenterId?: string;
  commentTimestamp?: string;
  // Messenger DM fields
  messageId?: string;
  senderId?: string;
  senderName?: string;
  dmText?: string;
  delaySeconds?: number;
}

export interface ThreadsOutboundJobParams {
  jobId: string;
  jobType: 'reply';
  workspaceId: string;
  connectionId: string;
  threadsUserId: string;
  replyId: string;
  postId?: string;
  rootPostId?: string;
  parentReplyId?: string;
  postContextText?: string;
  replyText?: string;
  replierId?: string;
  eventType: 'reply' | 'mention';
  delaySeconds?: number;
}

export interface DiscordAIJobParams {
  jobId: string;
  workspaceId: string;
  guildId: string;
  channelId: string;
  connectionId?: string | null;
  parentChannelId?: string | null;
  message: {
    id: string;
    channelId: string;
    guildId: string | null;
    content: string;
    timestamp: string;
    type: number;
    authorId: string;
    authorUsername: string;
    authorDisplayName: string;
    isBot: boolean;
    hasAttachments: boolean;
    hasEmbeds: boolean;
    jumpUrl: string | null;
    referencedMessageId?: string | null;
    referencedMessageAuthor?: string | null;
    referencedMessageContent?: string | null;
  };
  source: 'poll_sync' | 'webhook' | 'manual_reprocess';
}

export interface ScheduleStoryPublishParams {
  storyDraftId: string;
  workspaceId: string;
  scheduledAt: Date;
  destinationFilter?: Array<'instagram_story' | 'facebook_story'>;
}

class QueueService {
  private client: Client | null = null;

  constructor() {
    if (config.QSTASH_TOKEN) {
      this.client = new Client({ token: config.QSTASH_TOKEN });
    } else {
      logger.warn('QSTASH_TOKEN is not configured. QueueService will not work.');
    }
  }

  private get baseAppUrl(): string {
    const configured = config.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
    if (configured && configured !== 'http://localhost:3000') {
      return configured;
    }
    return configured || 'http://localhost:3000';
  }

  private get webhookUrl(): string {
    return `${this.baseAppUrl}/api/webhooks/qstash/publish`;
  }

  private get instagramOutboundWebhookUrl(): string {
    return `${this.baseAppUrl}/api/webhooks/qstash/instagram-outbound`;
  }

  private get facebookOutboundWebhookUrl(): string {
    return `${this.baseAppUrl}/api/webhooks/qstash/facebook-outbound`;
  }

  private get threadsOutboundWebhookUrl(): string {
    return `${this.baseAppUrl}/api/webhooks/qstash/threads-outbound`;
  }

  private get storyPublishWebhookUrl(): string {
    return `${this.baseAppUrl}/api/webhooks/qstash/story-publish`;
  }

  private get discordAIWebhookUrl(): string {
    return `${this.baseAppUrl}/api/webhooks/qstash/discord-ai`;
  }

  /**
   * Returns true if QStash is configured and available for background queuing.
   */
  isAvailable(): boolean {
    return !!this.client && !!this.baseAppUrl;
  }

  /**
   * Enqueues an immediate (no delay) task to publish all variants of a post.
   * Used by the direct broadcast flow and the existing publish pipeline.
   */
  async enqueuePublishTask(postId: string, workspaceId: string): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot enqueue publish task: QStash client is not initialized');
      return null;
    }

    try {
      const res = await this.client.publishJSON({
        url: this.webhookUrl,
        body: { postId, workspaceId, isScheduled: false },
        retries: 3,
        headers: {
          'Upstash-Timeout': '300s',
        },
      });

      logger.info('Enqueued immediate publish task', { messageId: res.messageId, postId });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to enqueue immediate publish task', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        postId,
      });
      return null;
    }
  }

  /**
   * Enqueues a single isolated publish job for one channel variant.
   * Each variant gets its own Cloudflare Worker invocation, memory budget, and retry cycle.
   */
  async enqueuePublishVariantTask(
    postId: string,
    workspaceId: string,
    variantId: string,
    options?: { delaySeconds?: number; continuationAttempt?: number }
  ): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot enqueue publish variant task: QStash client is not initialized');
      return null;
    }

    try {
      const delaySec =
        options?.delaySeconds && options.delaySeconds > 0
          ? Math.floor(options.delaySeconds)
          : 0;
      const isContinuation = delaySec > 0;
      const notBeforeSeconds = isContinuation
        ? Math.floor(Date.now() / 1000) + delaySec
        : undefined;

      const res = await this.client.publishJSON({
        url: this.webhookUrl,
        body: {
          postId,
          workspaceId,
          variantId,
          isScheduled: false,
          ...(isContinuation ? { isContinuation: true } : {}),
        },
        retries: 3,
        headers: {
          'Upstash-Timeout': '300s',
        },
        ...(notBeforeSeconds
          ? {
              notBefore: notBeforeSeconds,
              deduplicationId: `publish-cont-${variantId}-${options?.continuationAttempt ?? 1}-${notBeforeSeconds}`,
            }
          : {}),
      });

      logger.info('Enqueued isolated variant publish task', {
        messageId: res.messageId,
        postId,
        variantId,
        delaySeconds: delaySec,
        isContinuation,
      });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to enqueue isolated variant publish task', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        postId,
        variantId,
      });
      return null;
    }
  }

  /**
   * Fans out one isolated QStash job per variant so all selected channels publish
   * simultaneously in separate Worker isolates without exhausting RAM or connections.
   */
  async enqueuePublishVariantsBatch(
    postId: string,
    workspaceId: string,
    variantIds: string[]
  ): Promise<{ enqueuedIds: string[]; failedVariantIds: string[] }> {
    const uniqueVariantIds = Array.from(
      new Set(variantIds.map((id) => (id || '').trim()).filter(Boolean))
    );
    if (uniqueVariantIds.length === 0 || !this.client) {
      return { enqueuedIds: [], failedVariantIds: uniqueVariantIds };
    }

    if (uniqueVariantIds.length === 1) {
      const msgId = await this.enqueuePublishVariantTask(postId, workspaceId, uniqueVariantIds[0]);
      return msgId
        ? { enqueuedIds: [msgId], failedVariantIds: [] }
        : { enqueuedIds: [], failedVariantIds: [uniqueVariantIds[0]] };
    }

    const enqueuedIds: string[] = [];
    const failedVariantIds: string[] = [];

    if (typeof this.client.batchJSON === 'function') {
      try {
        const responses = await this.client.batchJSON(
          uniqueVariantIds.map((variantId) => ({
            url: this.webhookUrl,
            body: { postId, workspaceId, variantId, isScheduled: false },
            retries: 3,
            headers: {
              'Upstash-Timeout': '300s',
            },
          }))
        );

        const missingVariantIds: string[] = [];
        for (let i = 0; i < uniqueVariantIds.length; i++) {
          const item = Array.isArray(responses) ? responses[i] : undefined;
          const messageId = item && 'messageId' in item ? String(item.messageId || '') : '';
          if (messageId) {
            enqueuedIds.push(messageId);
          } else {
            missingVariantIds.push(uniqueVariantIds[i]);
          }
        }

        for (const variantId of missingVariantIds) {
          const retryId = await this.enqueuePublishVariantTask(postId, workspaceId, variantId);
          if (retryId) enqueuedIds.push(retryId);
          else failedVariantIds.push(variantId);
        }

        logger.info('Fanned out variant publish batch to QStash', {
          postId,
          total: uniqueVariantIds.length,
          enqueued: enqueuedIds.length,
          failed: failedVariantIds.length,
        });
        return { enqueuedIds, failedVariantIds };
      } catch (error) {
        logger.warn('QStash batchJSON failed — falling back to individual variant enqueue', {
          postId,
          variantCount: uniqueVariantIds.length,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    for (const variantId of uniqueVariantIds) {
      const msgId = await this.enqueuePublishVariantTask(postId, workspaceId, variantId);
      if (msgId) enqueuedIds.push(msgId);
      else failedVariantIds.push(variantId);
    }

    return { enqueuedIds, failedVariantIds };
  }

  /**
   * Enqueues a delayed task to publish a post at a future time.
   * Uses QStash notBefore to delay delivery up to 7 days.
   * Supports per-variant cascading mode and auto-first-comment dispatch.
   */
  async enqueueScheduledPublishTask(params: SchedulePublishParams): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot schedule task: QStash client not initialized');
      return null;
    }

    const nowMs = Date.now();
    if (params.scheduledAt.getTime() <= nowMs) {
      logger.warn('Scheduled time is in the past — publishing immediately', { postId: params.postId });
      return this.enqueuePublishTask(params.postId, params.workspaceId);
    }

    const maxScheduleMs = 365 * 24 * 60 * 60 * 1000; // Up to 1 year
    if (params.scheduledAt.getTime() - nowMs > maxScheduleMs) {
      logger.error('Scheduled time is more than 1 year in the future — rejected', {
        postId: params.postId,
        scheduledAt: params.scheduledAt.toISOString(),
      });
      return null;
    }

    // QStash free/standard tier limits `notBefore` delay to 7 days.
    // For posts scheduled >7 days out, return null gracefully so the post remains
    // `status = 'scheduled'` in PostgreSQL and is picked up by `/api/cron/publish-scheduled`.
    const qstashMaxDelayMs = 7 * 24 * 60 * 60 * 1000;
    if (params.scheduledAt.getTime() - nowMs > qstashMaxDelayMs) {
      logger.info('Scheduled time is >7 days in the future — stored in DB for cron pickup', {
        postId: params.postId,
        scheduledAt: params.scheduledAt.toISOString(),
      });
      return null;
    }

    try {
      // QStash API expects notBefore as a Unix timestamp in seconds
      const notBeforeSeconds = Math.floor(params.scheduledAt.getTime() / 1000);
      const dedupeKey = `schedule-${params.postId}-${params.variantId ?? 'all'}-${notBeforeSeconds}`;

      const res = await this.client.publishJSON({
        url: this.webhookUrl,
        body: {
          postId: params.postId,
          workspaceId: params.workspaceId,
          variantId: params.variantId ?? null,
          autoFirstComment: params.autoFirstComment ?? null,
          isScheduled: true,
        },
        notBefore: notBeforeSeconds,
        retries: 3,
        headers: {
          'Upstash-Timeout': '300s',
        },
        deduplicationId: dedupeKey,
      });

      logger.info('Scheduled publish task enqueued via QStash', {
        messageId: res.messageId,
        postId: params.postId,
        variantId: params.variantId,
        scheduledAt: params.scheduledAt.toISOString(),
      });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to schedule publish task via QStash', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        postId: params.postId,
      });
      return null;
    }
  }

  /**
   * Enqueues an asynchronous durable task for Instagram outbound comment reply or DM.
   * Utilizes QStash retry limit (3 retries), exponential backoff, and idempotency deduplicationId.
   * Supports `delaySeconds` for rate-limit deferral to the next hourly velocity bucket.
   */
  async enqueueInstagramOutboundTask(params: InstagramOutboundJobParams): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot enqueue Instagram outbound task: QStash client is not initialized');
      return null;
    }

    try {
      const targetId = params.commentId || params.messageId;
      const delaySec = params.delaySeconds && params.delaySeconds > 0 ? Math.floor(params.delaySeconds) : 0;
      const notBeforeSeconds = delaySec > 0 ? Math.floor(Date.now() / 1000) + delaySec : undefined;
      const bucketSuffix = notBeforeSeconds ? `-defer-${Math.floor(notBeforeSeconds / 3600)}` : '';
      const dedupeKey = `ig-outbound-${params.jobType}-${targetId}${bucketSuffix}`;

      const publishOptions: Parameters<Client['publishJSON']>[0] = {
        url: this.instagramOutboundWebhookUrl,
        body: params,
        retries: 3,
        headers: {
          'Upstash-Timeout': '60s',
        },
        deduplicationId: dedupeKey,
        ...(notBeforeSeconds ? { notBefore: notBeforeSeconds } : {}),
      };

      const res = await this.client.publishJSON(publishOptions);

      logger.info('Enqueued Instagram outbound task via QStash', {
        messageId: res.messageId,
        jobId: params.jobId,
        jobType: params.jobType,
        targetId,
        delaySeconds: delaySec,
      });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to enqueue Instagram outbound task via QStash', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        jobId: params.jobId,
      });
      return null;
    }
  }

  /**
   * Enqueues an asynchronous durable task for Facebook outbound comment reply or Messenger DM.
   */
  async enqueueFacebookOutboundTask(params: FacebookOutboundJobParams): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot enqueue Facebook outbound task: QStash client is not initialized');
      return null;
    }
    try {
      const targetId = params.commentId || params.messageId;
      const delaySec = params.delaySeconds && params.delaySeconds > 0 ? Math.floor(params.delaySeconds) : 0;
      const notBeforeSeconds = delaySec > 0 ? Math.floor(Date.now() / 1000) + delaySec : undefined;
      const bucketSuffix = notBeforeSeconds ? `-defer-${Math.floor(notBeforeSeconds / 3600)}` : '';
      const dedupeKey = `fb-outbound-${params.jobType}-${targetId}${bucketSuffix}`;

      const publishOptions: Parameters<Client['publishJSON']>[0] = {
        url: this.facebookOutboundWebhookUrl,
        body: params,
        retries: 3,
        headers: { 'Upstash-Timeout': '60s' },
        deduplicationId: dedupeKey,
        ...(notBeforeSeconds ? { notBefore: notBeforeSeconds } : {}),
      };

      const res = await this.client.publishJSON(publishOptions);
      logger.info('Enqueued Facebook outbound task via QStash', {
        messageId: res.messageId,
        jobId: params.jobId,
        jobType: params.jobType,
        targetId,
        delaySeconds: delaySec,
      });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to enqueue Facebook outbound task via QStash', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        jobId: params.jobId,
      });
      return null;
    }
  }

  /**
   * Enqueues an asynchronous durable task for Threads outbound reply.
   */
  async enqueueThreadsOutboundTask(params: ThreadsOutboundJobParams): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot enqueue Threads outbound task: QStash client is not initialized');
      return null;
    }
    try {
      const delaySec = params.delaySeconds && params.delaySeconds > 0 ? Math.floor(params.delaySeconds) : 0;
      const notBeforeSeconds = delaySec > 0 ? Math.floor(Date.now() / 1000) + delaySec : undefined;
      const bucketSuffix = notBeforeSeconds ? `-defer-${Math.floor(notBeforeSeconds / 3600)}` : '';
      const dedupeKey = `threads-outbound-${params.jobType}-${params.replyId}${bucketSuffix}`;

      const publishOptions: Parameters<Client['publishJSON']>[0] = {
        url: this.threadsOutboundWebhookUrl,
        body: params,
        retries: 3,
        headers: { 'Upstash-Timeout': '60s' },
        deduplicationId: dedupeKey,
        ...(notBeforeSeconds ? { notBefore: notBeforeSeconds } : {}),
      };

      const res = await this.client.publishJSON(publishOptions);
      logger.info('Enqueued Threads outbound task via QStash', {
        messageId: res.messageId,
        jobId: params.jobId,
        jobType: params.jobType,
        replyId: params.replyId,
        delaySeconds: delaySec,
      });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to enqueue Threads outbound task via QStash', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        jobId: params.jobId,
      });
      return null;
    }
  }

  /**
   * Enqueues a delayed task to publish a Story draft at a future time.
   * Mirrors enqueueScheduledPublishTask (7-day QStash window; >7d handled by cron).
   */
  async enqueueStoryPublishTask(params: ScheduleStoryPublishParams): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot schedule Story task: QStash client not initialized');
      return null;
    }

    const nowMs = Date.now();
    const qstashMaxDelayMs = 7 * 24 * 60 * 60 * 1000;
    if (params.scheduledAt.getTime() - nowMs > qstashMaxDelayMs) {
      logger.info('Story scheduled >7 days out — stored in DB for cron pickup', {
        storyDraftId: params.storyDraftId,
        scheduledAt: params.scheduledAt.toISOString(),
      });
      return null;
    }

    try {
      const notBeforeSeconds = Math.floor(params.scheduledAt.getTime() / 1000);
      const dedupeKey = `story-schedule-${params.storyDraftId}-${notBeforeSeconds}`;
      const res = await this.client.publishJSON({
        url: this.storyPublishWebhookUrl,
        body: {
          storyDraftId: params.storyDraftId,
          workspaceId: params.workspaceId,
          destinationFilter: params.destinationFilter ?? null,
          isScheduled: true,
        },
        ...(notBeforeSeconds > Math.floor(nowMs / 1000) ? { notBefore: notBeforeSeconds } : {}),
        retries: 3,
        headers: {
          'Upstash-Timeout': '300s',
        },
        deduplicationId: dedupeKey,
      });

      logger.info('Scheduled Story publish task enqueued via QStash', {
        messageId: res.messageId,
        storyDraftId: params.storyDraftId,
        scheduledAt: params.scheduledAt.toISOString(),
      });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to schedule Story publish task via QStash', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        storyDraftId: params.storyDraftId,
      });
      return null;
    }
  }

  /**
   * Enqueues an idempotent Discord AI message processing job via QStash.
   */
  async enqueueDiscordAITask(params: DiscordAIJobParams): Promise<string | null> {
    if (!this.client) {
      logger.error('Cannot enqueue Discord AI task: QStash client is not initialized');
      return null;
    }
    try {
      const dedupeKey = `discord-ai-${params.workspaceId}-${params.message.id}`;
      const res = await this.client.publishJSON({
        url: this.discordAIWebhookUrl,
        body: params,
        retries: 3,
        headers: {
          'Upstash-Timeout': '60s',
        },
        deduplicationId: dedupeKey,
      });
      logger.info('Enqueued Discord AI task via QStash', {
        messageId: res.messageId,
        jobId: params.jobId,
        workspaceId: params.workspaceId,
        discordMessageId: params.message.id,
      });
      return res.messageId;
    } catch (error) {
      logger.error('Failed to enqueue Discord AI task via QStash', {
        error: new Error(error instanceof Error ? error.message : String(error)),
        jobId: params.jobId,
      });
      return null;
    }
  }

  /**
   * Cancels a scheduled QStash message by its messageId.
   * Called when a user cancels or reschedules a post.
   */
  async cancelScheduledTask(messageId: string): Promise<boolean> {
    if (!this.client) {
      logger.warn('Cannot cancel task: QStash client not initialized');
      return false;
    }
    try {
      await this.client.messages.delete(messageId);
      logger.info('Cancelled scheduled QStash message', { messageId });
      return true;
    } catch (error) {
      // QStash returns 404 if the message already fired or was already cancelled.
      // That's fine — the DB status check in the webhook will catch it.
      logger.warn('Could not delete QStash message (may have already fired)', {
        messageId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }
}

export const queueService = new QueueService();
