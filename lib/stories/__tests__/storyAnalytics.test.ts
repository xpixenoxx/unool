import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isStoryLikeReaction,
  recordStoryWebhookEngagement,
} from '../storyEngagement';

const mockListStoryDrafts = vi.fn();
const mockConnectionsData: any[] = [];
const mockLogsData: any[] = [];

vi.mock('../storyService', () => ({
  listStoryDrafts: (...args: unknown[]) => mockListStoryDrafts(...args),
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'platform_connections') {
        return {
          select: () => ({
            eq: async () => ({ data: mockConnectionsData, error: null }),
          }),
        };
      }
      if (table === 'instagram_dm_logs') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({ data: mockLogsData, error: null }),
                }),
              }),
            }),
          }),
        };
      }
      return {};
    },
  },
}));

describe('Story analytics & webhook engagement', () => {
  beforeEach(() => {
    mockListStoryDrafts.mockReset();
    mockConnectionsData.length = 0;
    mockLogsData.length = 0;
  });

  it('classifies heart/like reactions accurately', () => {
    expect(isStoryLikeReaction('❤️')).toBe(true);
    expect(isStoryLikeReaction('🫶')).toBe(true);
    expect(isStoryLikeReaction('👍')).toBe(true);
    expect(isStoryLikeReaction('Liked your story')).toBe(true);
    expect(isStoryLikeReaction('🔥')).toBe(false);
    expect(isStoryLikeReaction('Love this product launch!')).toBe(false);
  });

  it('records and deduplicates per-Story webhook engagement on story_publish_jobs.response_metadata', async () => {
    let storedMeta: Record<string, unknown> = { verified: true };
    const updateSpy = vi.fn(async (payload: { response_metadata: Record<string, unknown> }) => {
      storedMeta = payload.response_metadata;
      return { error: null };
    });

    const mockSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { response_metadata: storedMeta }, error: null }),
          }),
        }),
        update: (payload: { response_metadata: Record<string, unknown> }) => ({
          eq: () => updateSpy(payload),
        }),
      }),
    };

    // Heart reaction (counts as reaction + like + positive)
    await recordStoryWebhookEngagement({
      supabaseClient: mockSupabase,
      storyPublishJobId: 'job-1',
      messageId: 'mid-1',
      eventType: 'reaction',
      senderUsername: 'alice',
      text: '❤️',
      sentiment: 'positive',
      outcome: 'positive_reaction_sent',
      aiReply: '❤️',
      aiReplied: true,
    });

    // Duplicate messageId must NOT double count
    await recordStoryWebhookEngagement({
      supabaseClient: mockSupabase,
      storyPublishJobId: 'job-1',
      messageId: 'mid-1',
      eventType: 'reaction',
      senderUsername: 'alice',
      text: '❤️',
      sentiment: 'positive',
      outcome: 'positive_reaction_sent',
      aiReply: '❤️',
      aiReplied: true,
    });

    // Negative emoji reaction
    await recordStoryWebhookEngagement({
      supabaseClient: mockSupabase,
      storyPublishJobId: 'job-1',
      messageId: 'mid-2',
      eventType: 'reaction',
      senderUsername: 'bob',
      text: '😡',
      sentiment: 'negative',
      outcome: 'negative_reaction_flagged',
      flagged: true,
    });

    // Story text reply
    await recordStoryWebhookEngagement({
      supabaseClient: mockSupabase,
      storyPublishJobId: 'job-1',
      messageId: 'mid-3',
      eventType: 'reply',
      senderUsername: 'carol',
      text: 'Where can I buy?',
      sentiment: 'question',
      outcome: 'story_reply_sent',
      aiReply: 'You can grab it from our link in bio!',
      aiReplied: true,
    });

    expect(updateSpy).toHaveBeenCalledTimes(3);
    const we = storedMeta.webhookEngagement as Record<string, any>;
    expect(we.reactions).toBe(2);
    expect(we.likes).toBe(1);
    expect(we.positiveReactions).toBe(1);
    expect(we.negativeReactions).toBe(1);
    expect(we.replies).toBe(1);
    expect(we.aiRepliesSent).toBe(2);
    expect(we.flaggedCount).toBe(1);
    expect(we.recentEvents).toHaveLength(3);
    expect(storedMeta.verified).toBe(true);
  });

  it('merges Meta insights, webhook events, and historical DM logs backfill with accurate filters', async () => {
    mockConnectionsData.push({
      id: 'conn-ig-1',
      platform: 'instagram',
      username: 'brand_ig',
      display_name: 'Brand IG',
    });

    mockListStoryDrafts.mockResolvedValue([
      {
        id: 'story-pub-1',
        title: 'Product Launch Teaser',
        status: 'published',
        isTemplate: false,
        selectedDestinations: [{ destination: 'instagram_story', platformConnectionId: 'conn-ig-1' }],
        scheduledAt: null,
        createdAt: '2026-12-20T09:00:00Z',
        updatedAt: '2026-12-20T10:00:00Z',
        slides: [
          {
            id: 'sl-1',
            sourceMediaUrl: 'https://cdn.example.com/s1.jpg',
            sourceMediaType: 'image',
            layers: [{ id: 'l1', type: 'text', text: 'Big Drop Tomorrow!' }],
          },
        ],
        publishJobs: [
          {
            id: 'job-pub-1',
            storySlideId: 'sl-1',
            destination: 'instagram_story',
            platformConnectionId: 'conn-ig-1',
            status: 'published',
            platformMediaId: 'ig-media-1',
            platformPermalink: 'https://instagram.com/stories/brand_ig/1',
            scheduledAt: null,
            publishedAt: '2026-12-20T10:00:00Z',
            errorCode: null,
            errorMessage: null,
            responseMetadata: {
              insights: {
                views: 420,
                reach: 380,
                replies: 2,
                shares: 15,
                likes: 12,
                totalInteractions: 29,
                syncedAt: '2026-12-20T12:00:00Z',
              },
              webhookEngagement: {
                likes: 1,
                reactions: 3,
                positiveReactions: 3,
                negativeReactions: 0,
                replies: 1,
                aiRepliesSent: 4,
                flaggedCount: 0,
                seenMessageIds: ['m-already'],
                recentEvents: [
                  {
                    id: 'm-already',
                    type: 'like',
                    senderUsername: 'eve',
                    text: '❤️',
                    sentiment: 'positive',
                    outcome: 'positive_reaction_sent',
                    aiReply: '❤️',
                    timestamp: '2026-12-20T11:00:00Z',
                  },
                ],
              },
            },
          },
        ],
      },
      {
        id: 'story-draft-2',
        title: 'Behind the Scenes',
        status: 'draft',
        isTemplate: false,
        selectedDestinations: [{ destination: 'facebook_story', platformConnectionId: null }],
        scheduledAt: null,
        createdAt: '2026-12-21T08:00:00Z',
        updatedAt: '2026-12-21T08:30:00Z',
        slides: [{ id: 'sl-2', sourceMediaType: 'none', layers: [] }],
        publishJobs: [],
      },
    ]);

    mockLogsData.push({
      message_id: 'm-backfill-1',
      sender_username: 'frank',
      message_text: '😍',
      classification: 'positive',
      ai_reply: '❤️',
      auto_replied: true,
      escalated: false,
      reasoning: '[Story Reaction] Positive on Story "Product Launch Teaser"',
      created_at: '2026-12-20T11:30:00Z',
    });

    const { loadWorkspaceSignalStories } = await import('../storyAnalytics');
    const allRes = await loadWorkspaceSignalStories('ws-1', { range: 'all', status: 'all' });

    expect(allRes.operational.total).toBe(2);
    expect(allRes.operational.published).toBe(1);
    expect(allRes.operational.draft).toBe(1);
    expect(allRes.totals.views).toBe(420);
    expect(allRes.totals.reactions).toBe(4); // 3 webhook + 1 backfilled
    expect(allRes.totals.likes).toBe(12); // max(meta 12, webhook 1)
    expect(allRes.totals.replies).toBe(2); // max(meta 2, webhook 1)

    const draftsOnly = await loadWorkspaceSignalStories('ws-1', { range: 'all', status: 'draft' });
    expect(draftsOnly.stories).toHaveLength(1);
    expect(draftsOnly.stories[0].id).toBe('story-draft-2');
    expect(draftsOnly.stories[0].resumeUrl).toBe('/dashboard/stories?storyId=story-draft-2');
  });
});
