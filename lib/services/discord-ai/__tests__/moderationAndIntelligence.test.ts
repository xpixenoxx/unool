import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockDbState, mockFetchChannelMessages } = vi.hoisted(() => ({
  mockDbState: { tables: new Map<string, any[]>() },
  mockFetchChannelMessages: vi.fn(),
}));

function makeQuery(table: string) {
  const filters: Array<(r: any) => boolean> = [];
  let mode: 'select' | 'update' | 'insert' = 'select';
  let payload: any = null;
  const exec = () => {
    const rows = mockDbState.tables.get(table) || [];
    const matched = rows.filter((r) => filters.every((fn) => fn(r)));
    if (mode === 'update') {
      mockDbState.tables.set(
        table,
        rows.map((r) => (filters.every((fn) => fn(r)) ? { ...r, ...payload } : r))
      );
      return { data: matched, error: null };
    }
    if (mode === 'insert') {
      const row = { id: `${table}-${rows.length + 1}`, ...payload };
      mockDbState.tables.set(table, [...rows, row]);
      return { data: row, error: null };
    }
    return { data: matched, error: null };
  };
  const b: any = {
    select: () => b,
    update: (d: any) => { mode = 'update'; payload = d; return b; },
    insert: (d: any) => { mode = 'insert'; payload = d; return b; },
    eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return b; },
    in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(r[c])); return b; },
    gte: () => b,
    limit: () => b,
    order: () => b,
    maybeSingle: async () => ({ data: exec().data[0] || null, error: null }),
    single: async () => ({ data: exec().data[0] || exec().data || null, error: null }),
    then: (resolve: any) => Promise.resolve(exec()).then(resolve),
  };
  return b;
}

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { from: (t: string) => makeQuery(t) },
}));

vi.mock('@/lib/platforms/DiscordAdapter', () => ({
  discordAdapter: {
    fetchChannelMessages: mockFetchChannelMessages,
    deleteChannelMessage: vi.fn().mockResolvedValue({ ok: true }),
  },
}));

import { runDeterministicModerationChecks } from '../moderationEngine';
import {
  computeTrendingTopics,
  generateChannelSummary,
  generateModeratorReport,
  reconcileUnansweredQuestions,
} from '../intelligenceEngine';
import type { DiscordStreamMessage } from '@/lib/platforms/DiscordAdapter';

const makeMsg = (overrides: Partial<DiscordStreamMessage>): DiscordStreamMessage => ({
  id: 'm1',
  channelId: 'ch-1',
  guildId: 'g-1',
  content: 'hello',
  timestamp: new Date().toISOString(),
  editedTimestamp: null,
  pinned: false,
  type: 0,
  author: { id: 'u1', username: 'alice', displayName: 'Alice', avatarUrl: '', isBot: false },
  attachments: [],
  embeds: [],
  reactions: [],
  referencedMessage: null,
  jumpUrl: 'https://discord.com/channels/g-1/ch-1/m1',
  ...overrides,
});

describe('Discord AI Moderation & Intelligence Engines', () => {
  beforeEach(() => {
    mockDbState.tables = new Map();
    mockFetchChannelMessages.mockResolvedValue({ ok: true, messages: [] });
  });

  it('flags repeated spam and phishing links, but does NOT flag legitimate links', () => {
    const scam = runDeterministicModerationChecks(
      {
        id: '1',
        channelId: 'c1',
        guildId: 'g1',
        content: 'Get free discord nitro here https://discord-gift.fake/abc',
        timestamp: new Date().toISOString(),
        type: 0,
        authorId: 'u1',
        authorUsername: 'spammer',
        authorDisplayName: 'Spammer',
        isBot: false,
        hasAttachments: false,
        hasEmbeds: false,
        jumpUrl: null,
      },
      []
    );
    expect(scam?.category).toBe('scam_attempt');
    expect(scam?.severity).toBe('critical');

    const repeated = runDeterministicModerationChecks(
      {
        id: '2',
        channelId: 'c1',
        guildId: 'g1',
        content: 'Check out my server invite right now!',
        timestamp: new Date().toISOString(),
        type: 0,
        authorId: 'u1',
        authorUsername: 'spammer',
        authorDisplayName: 'Spammer',
        isBot: false,
        hasAttachments: false,
        hasEmbeds: false,
        jumpUrl: null,
      },
      [
        { content: 'Check out my server invite right now!', timestamp: new Date().toISOString() },
        { content: 'Check out my server invite right now!', timestamp: new Date().toISOString() },
      ]
    );
    expect(repeated?.category).toBe('repeated_messages');

    const legitLink = runDeterministicModerationChecks(
      {
        id: '3',
        channelId: 'c1',
        guildId: 'g1',
        content: 'Here is the official docs guide: https://github.com/vercel/next.js',
        timestamp: new Date().toISOString(),
        type: 0,
        authorId: 'u2',
        authorUsername: 'dev',
        authorDisplayName: 'Dev',
        isBot: false,
        hasAttachments: false,
        hasEmbeds: false,
        jumpUrl: null,
      },
      []
    );
    expect(legitLink).toBeNull();
  });

  it('requires >= 2 distinct human authors for trending topics (ignores single user repetition)', () => {
    const messages = [
      makeMsg({ id: '1', content: 'deployment issue today', author: { id: 'u1', username: 'a', displayName: 'A', avatarUrl: '', isBot: false } }),
      makeMsg({ id: '2', content: 'deployment issue again', author: { id: 'u1', username: 'a', displayName: 'A', avatarUrl: '', isBot: false } }),
      makeMsg({ id: '3', content: 'deployment issue still broken', author: { id: 'u1', username: 'a', displayName: 'A', avatarUrl: '', isBot: false } }),
      makeMsg({ id: '4', content: 'auth webhook setup question', author: { id: 'u2', username: 'b', displayName: 'B', avatarUrl: '', isBot: false } }),
      makeMsg({ id: '5', content: 'auth webhook guide works great', author: { id: 'u3', username: 'c', displayName: 'C', avatarUrl: '', isBot: false } }),
    ];

    const trending = computeTrendingTopics(messages);
    const topicNames = trending.map((t) => t.topic);
    expect(topicNames).not.toContain('deployment');
    expect(topicNames).toContain('webhook');
    expect(topicNames).toContain('auth');
  });

  it('refuses to invent summaries for empty or unauthorized channels', async () => {
    const unauth = await generateChannelSummary({
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-secret',
      period: '24h',
    });
    expect(unauth.ok).toBe(false);

    mockDbState.tables.set('discord_channel_ai_configs', [
      { workspace_id: 'ws-1', guild_id: 'g-1', channel_id: 'ch-empty', context_authorized: true, channel_name: 'empty' },
    ]);
    const empty = await generateChannelSummary({
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-empty',
      period: '24h',
    });
    expect(empty.ok).toBe(true);
    expect(empty.insight?.message_count).toBe(0);
    expect(empty.insight?.summary).toContain('No new authorized member messages');
  });

  it('automatically updates unanswered questions to answered_by_community when a human replies', async () => {
    const askedAt = new Date(Date.now() - 10 * 60_000).toISOString();
    mockDbState.tables.set('discord_unanswered_questions', [
      {
        id: 'uq-1',
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        channel_id: 'ch-1',
        discord_message_id: 'msg-q',
        author_id: 'u1',
        question_text: 'How do I fix the webhook timeout error?',
        asked_at: askedAt,
        status: 'awaiting_response',
      },
    ]);

    const res = await reconcileUnansweredQuestions({
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      botUserId: 'bot-1',
      serverConfig: {} as any,
      messages: [
        makeMsg({
          id: 'msg-a',
          timestamp: new Date().toISOString(),
          author: { id: 'u2', username: 'mod', displayName: 'Mod Sam', avatarUrl: '', isBot: false },
          content: 'You can fix the webhook timeout by increasing retry delay in settings.',
          referencedMessage: { id: 'msg-q', authorName: 'Alice', content: 'How do I fix...' },
        }),
      ],
    });

    expect(res.resolvedCount).toBe(1);
    const updated = mockDbState.tables.get('discord_unanswered_questions')![0];
    expect(updated.status).toBe('answered_by_community');
    expect(updated.resolved_by_username).toBe('Mod Sam');
  });

  it('produces a detailed deterministic Moderator Report fallback with categories, recurringIssues, urgentDiscussions, and faqRecommendations', async () => {
    const providerMod = await import('@/lib/ai/provider');
    vi.spyOn(providerMod, 'generateWithFallback').mockResolvedValueOnce({
      ok: false,
      error: new Error('schema mismatch'),
    } as any);

    mockDbState.tables.set('discord_channel_ai_configs', [
      { workspace_id: 'ws-1', guild_id: 'g-1', channel_id: 'ch-1', context_authorized: true },
    ]);
    mockDbState.tables.set('discord_moderation_events', [
      {
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        author_username: 'chetna0606',
        original_message: 'Claim your free Discord Nitro here!',
        violation_category: 'scam_attempt',
        severity: 'critical',
        review_status: 'pending',
        ai_explanation: 'Known phishing language detected.',
        message_jump_url: 'https://discord.com/channels/g-1/ch-1/m-scam',
      },
      {
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        author_username: 'chetna0606',
        original_message: 'Join my server: example.com',
        violation_category: 'unwanted_self_promotion',
        severity: 'medium',
        review_status: 'resolved',
        ai_explanation: 'Unsolicited server invitation.',
        message_jump_url: 'https://discord.com/channels/g-1/ch-1/m-promo',
      },
    ]);
    mockFetchChannelMessages.mockResolvedValueOnce({
      ok: true,
      messages: [
        makeMsg({ id: 'q1', content: 'What are the rules for this server?' }),
      ],
    });

    const res = await generateModeratorReport({
      workspaceId: 'ws-1',
      guildId: 'g-1',
      period: '24h',
    });

    expect(res.ok).toBe(true);
    expect(res.insight.summary).toContain('Scam Attempt (1)');
    expect(res.insight.summary).toContain('Unwanted Self Promotion (1)');
    expect(res.insight.summary).not.toBe('Analyzed 1 messages and 2 moderation flag(s).');
    expect(res.insight.structured_data.moderationHighlights).toEqual({
      totalFlags: 2,
      pendingFlags: 1,
      byCategory: { scam_attempt: 1, unwanted_self_promotion: 1 },
      bySeverity: { critical: 1, medium: 1 },
    });
    expect(res.insight.structured_data.recurringIssues).toHaveLength(2);
    expect(res.insight.structured_data.urgentDiscussions).toHaveLength(1);
    expect(res.insight.structured_data.urgentDiscussions[0]).toContain('CRITICAL');
    expect(res.insight.structured_data.faqRecommendations).toEqual([
      'What are the rules for this server?',
    ]);
  });
});
