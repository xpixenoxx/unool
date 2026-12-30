import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockGenerateWithFallback, mockSendChannelMessage, mockDeleteChannelMessage, mockFetchBotUser, mockFetchChannelMessages, mockDbState } =
  vi.hoisted(() => ({
    mockGenerateWithFallback: vi.fn(),
    mockSendChannelMessage: vi.fn(),
    mockDeleteChannelMessage: vi.fn(),
    mockFetchBotUser: vi.fn(),
    mockFetchChannelMessages: vi.fn(),
    mockDbState: {
      tables: new Map<string, any[]>(),
    },
  }));

function makeQuery(table: string) {
  let filters: Array<(row: any) => boolean> = [];
  let mode: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  let payload: any = null;
  let countHead = false;

  const exec = () => {
    const rows = mockDbState.tables.get(table) || [];
    const matched = rows.filter((r) => filters.every((fn) => fn(r)));

    if (mode === 'insert') {
      const toInsert = Array.isArray(payload) ? payload : [payload];
      const inserted = toInsert.map((item, idx) => ({ id: item.id || `${table}-${rows.length + idx + 1}`, ...item }));
      mockDbState.tables.set(table, [...rows, ...inserted]);
      return { data: Array.isArray(payload) ? inserted : inserted[0], error: null };
    }
    if (mode === 'upsert') {
      const item = { id: payload.id || `${table}-${rows.length + 1}`, ...payload };
      const existingIdx = rows.findIndex(
        (r) =>
          (item.discord_message_id && r.workspace_id === item.workspace_id && r.discord_message_id === item.discord_message_id) ||
          (item.discord_user_id && r.workspace_id === item.workspace_id && r.guild_id === item.guild_id && r.discord_user_id === item.discord_user_id)
      );
      if (existingIdx >= 0) {
        const next = [...rows];
        next[existingIdx] = { ...rows[existingIdx], ...item };
        mockDbState.tables.set(table, next);
        return { data: next[existingIdx], error: null };
      }
      mockDbState.tables.set(table, [...rows, item]);
      return { data: item, error: null };
    }
    if (mode === 'update') {
      const next = rows.map((r) => (filters.every((fn) => fn(r)) ? { ...r, ...payload } : r));
      mockDbState.tables.set(table, next);
      return { data: matched.map((r) => ({ ...r, ...payload })), error: null };
    }
    if (mode === 'delete') {
      mockDbState.tables.set(table, rows.filter((r) => !filters.every((fn) => fn(r))));
      return { data: matched, error: null };
    }
    if (countHead) {
      return { data: null, count: matched.length, error: null };
    }
    return { data: matched, error: null };
  };

  const builder: any = {
    select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) countHead = true;
      return builder;
    },
    insert: (data: any) => { mode = 'insert'; payload = data; return builder; },
    upsert: (data: any) => { mode = 'upsert'; payload = data; return builder; },
    update: (data: any) => { mode = 'update'; payload = data; return builder; },
    delete: () => { mode = 'delete'; return builder; },
    eq: (col: string, val: any) => { filters.push((r) => r[col] === val); return builder; },
    in: (col: string, vals: any[]) => { filters.push((r) => vals.includes(r[col])); return builder; },
    gte: (col: string, val: any) => { filters.push((r) => String(r[col] || '') >= String(val)); return builder; },
    order: () => builder,
    limit: () => builder,
    textSearch: () => builder,
    single: async () => {
      const res = exec();
      return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
    },
    maybeSingle: async () => {
      const res = exec();
      return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
    },
    then: (resolve: any) => Promise.resolve(exec()).then(resolve),
  };
  return builder;
}

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { from: (table: string) => makeQuery(table) },
}));

vi.mock('@/lib/ai/provider', () => ({
  generateWithFallback: mockGenerateWithFallback,
}));

vi.mock('@/lib/platforms/DiscordAdapter', () => ({
  discordAdapter: {
    sendChannelMessage: mockSendChannelMessage,
    deleteChannelMessage: mockDeleteChannelMessage,
    fetchBotUser: mockFetchBotUser,
    fetchChannelMessages: mockFetchChannelMessages,
  },
}));

vi.mock('@/lib/services/QueueService', () => ({
  queueService: { isAvailable: () => false, enqueueDiscordAITask: vi.fn() },
}));

import { processDiscordMessageEvent, syncWorkspaceDiscordAI } from '../eventProcessor';

describe('DiscordEventProcessor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbState.tables = new Map();
    mockFetchBotUser.mockResolvedValue({ ok: true, user: { id: 'bot-999' } });
    mockFetchChannelMessages.mockResolvedValue({ ok: true, messages: [] });
    mockSendChannelMessage.mockResolvedValue({
      ok: true,
      message: { id: 'discord-reply-1' },
    });
    mockDbState.tables.set('discord_ai_configs', [
      {
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        enabled: true,
        operating_mode: 'auto',
        confidence_threshold: 0.6,
        community_name: 'Unool Devs',
        community_category: 'Developer',
        auto_reply_enabled: true,
        contextual_replies_enabled: true,
        faq_automation_enabled: true,
        moderation_enabled: true,
        unanswered_detection_enabled: true,
        onboarding_enabled: true,
        low_confidence_behavior: 'clarify',
        max_replies_per_hour_server: 30,
        max_replies_per_hour_channel: 12,
        context_window_messages: 12,
        welcome_message_template: 'Welcome {mention} to {community}!',
      },
    ]);
    mockDbState.tables.set('discord_channel_ai_configs', [
      {
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        channel_id: 'ch-1',
        ai_enabled: true,
        context_authorized: true,
        operating_mode: null,
        authorized_context_sources: ['messages', 'pins', 'faqs', 'knowledge'],
      },
    ]);
    mockDbState.tables.set('discord_faqs', [
      {
        id: 'faq-1',
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        question: 'How do I connect my Discord server?',
        answer: 'Open Automation -> Discord and click Connect Server.',
        keywords: ['connect', 'discord', 'server'],
        source_url: 'https://unool.co/docs/discord',
        enabled: true,
        usage_count: 0,
      },
    ]);
  });

  const baseMsg = (overrides: Record<string, any> = {}) => ({
    id: '100000000000000001',
    channelId: 'ch-1',
    guildId: 'g-1',
    content: 'How do I connect my Discord server?',
    timestamp: new Date().toISOString(),
    type: 0,
    authorId: 'u-1',
    authorUsername: 'alice',
    authorDisplayName: 'Alice',
    isBot: false,
    hasAttachments: false,
    hasEmbeds: false,
    jumpUrl: 'https://discord.com/channels/g-1/ch-1/100000000000000001',
    ...overrides,
  });

  it('auto-replies to a clear FAQ question and prevents duplicate replies on replay', async () => {
    mockGenerateWithFallback
      .mockResolvedValueOnce({
        ok: true,
        value: {
          intent: 'question',
          isQuestion: true,
          isAutomationEligible: true,
          isModerationRelevant: false,
          isSpamSuspected: false,
          requiresContextRetrieval: true,
          requiresHumanReview: false,
          topic: 'connect discord',
          classificationConfidence: 0.92,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          canAnswer: true,
          alreadyAnsweredByHuman: false,
          reply: 'Open Automation → Discord and click Connect Server! Docs: https://unool.co/docs/discord',
          groundingScore: 0.95,
          responseType: 'faq_answer',
          reason: 'Matched FAQ',
          usedCitationIds: ['faq-1'],
        },
      });

    const first = await processDiscordMessageEvent({
      jobId: 'j1',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg(),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });

    expect(first.status).toBe('processed');
    expect(first.action).toBe('auto_published');
    expect(first.published).toBe(true);
    expect(mockSendChannelMessage).toHaveBeenCalledTimes(1);

    // Duplicate replay must be ignored
    const second = await processDiscordMessageEvent({
      jobId: 'j1',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg(),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });
    expect(second.status).toBe('duplicate');
    expect(mockSendChannelMessage).toHaveBeenCalledTimes(1);
  });

  it('skips pure greetings without calling LLM', async () => {
    const res = await processDiscordMessageEvent({
      jobId: 'j-greet',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({ id: '100000000000000002', content: 'Hello!' }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });
    expect(res.status).toBe('skipped');
    expect(mockGenerateWithFallback).not.toHaveBeenCalled();
  });

  it('respects human takeover cooldown and avoids sending competing replies', async () => {
    mockDbState.tables.set('discord_channel_ai_configs', [
      {
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        channel_id: 'ch-1',
        ai_enabled: true,
        context_authorized: true,
        human_takeover_until: new Date(Date.now() + 20 * 60_000).toISOString(),
      },
    ]);
    mockGenerateWithFallback.mockResolvedValueOnce({
      ok: true,
      value: {
        intent: 'question',
        isQuestion: true,
        isAutomationEligible: true,
        isModerationRelevant: false,
        isSpamSuspected: false,
        requiresContextRetrieval: true,
        requiresHumanReview: false,
        topic: 'setup',
        classificationConfidence: 0.9,
      },
    });

    const res = await processDiscordMessageEvent({
      jobId: 'j-ht',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({ id: '100000000000000003' }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });
    expect(res.status).toBe('skipped');
    expect(res.skipReason).toBe('human_takeover_active');
    expect(mockSendChannelMessage).not.toHaveBeenCalled();
  });

  it('stops AI replies for opted-out members while preserving moderation checks', async () => {
    mockDbState.tables.set('discord_member_opt_outs', [
      { workspace_id: 'ws-1', guild_id: 'g-1', discord_user_id: 'u-optout' },
    ]);

    // 1. Normal question -> skipped due to opt-out
    mockGenerateWithFallback.mockResolvedValueOnce({
      ok: true,
      value: {
        intent: 'question',
        isQuestion: true,
        isAutomationEligible: true,
        isModerationRelevant: false,
        isSpamSuspected: false,
        requiresContextRetrieval: true,
        requiresHumanReview: false,
        topic: 'connect',
        classificationConfidence: 0.9,
      },
    });

    const qRes = await processDiscordMessageEvent({
      jobId: 'j-opt1',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({ id: '100000000000000004', authorId: 'u-optout' }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });
    expect(qRes.status).toBe('skipped');
    expect(qRes.skipReason).toBe('member_opted_out');

    // 2. Scam message from opted-out user -> STILL flagged by moderation
    mockGenerateWithFallback.mockResolvedValueOnce({
      ok: true,
      value: {
        intent: 'spam',
        isQuestion: false,
        isAutomationEligible: false,
        isModerationRelevant: true,
        isSpamSuspected: true,
        requiresContextRetrieval: false,
        requiresHumanReview: true,
        topic: 'scam',
        classificationConfidence: 0.99,
      },
    });
    const scamRes = await processDiscordMessageEvent({
      jobId: 'j-opt2',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({
        id: '100000000000000005',
        authorId: 'u-optout',
        content: 'Claim free discord nitro now at https://discord-gift.scam/claim',
      }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });
    expect(scamRes.status).toBe('processed');
    expect(scamRes.action).toBe('moderation_flagged');
  });

  it('queues suggestion instead of auto-publishing when operating_mode is suggestion', async () => {
    mockDbState.tables.set('discord_ai_configs', [
      {
        ...mockDbState.tables.get('discord_ai_configs')![0],
        operating_mode: 'suggestion',
      },
    ]);
    mockGenerateWithFallback
      .mockResolvedValueOnce({
        ok: true,
        value: {
          intent: 'question',
          isQuestion: true,
          isAutomationEligible: true,
          isModerationRelevant: false,
          isSpamSuspected: false,
          requiresContextRetrieval: true,
          requiresHumanReview: false,
          topic: 'connect',
          classificationConfidence: 0.9,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          canAnswer: true,
          alreadyAnsweredByHuman: false,
          reply: 'Go to Automation -> Discord -> Connect Server.',
          groundingScore: 0.92,
          responseType: 'faq_answer',
          reason: 'Matched FAQ',
          usedCitationIds: ['faq-1'],
        },
      });

    const res = await processDiscordMessageEvent({
      jobId: 'j-sug',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({ id: '100000000000000006' }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });
    expect(res.action).toBe('pending');
    expect(res.published).toBe(false);
    expect(mockSendChannelMessage).not.toHaveBeenCalled();
  });

  it('handles member join onboarding events (MESSAGE_TYPE 7)', async () => {
    const res = await processDiscordMessageEvent({
      jobId: 'j-join',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({ id: '100000000000000007', type: 7, content: '' }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });
    expect(res.status).toBe('processed');
    expect(res.action).toBe('auto_published');
    expect(mockSendChannelMessage).toHaveBeenCalledWith(
      'ch-1',
      expect.objectContaining({
        content: expect.stringContaining('Welcome <@u-1> to Unool Devs!'),
      })
    );
  });

  it('processes the 8 newest messages inline on manual sync and counts pending suggestions', async () => {
    mockDbState.tables.set('discord_ai_configs', [
      {
        ...mockDbState.tables.get('discord_ai_configs')![0],
        operating_mode: 'suggestion',
      },
    ]);
    mockDbState.tables.set('discord_faqs', []);

    const makeStreamMsg = (idx: number, content: string) => ({
      id: String(100000000000000100n + BigInt(idx)),
      channelId: 'ch-1',
      guildId: 'g-1',
      content,
      timestamp: new Date(Date.now() - (20 - idx) * 1000).toISOString(),
      type: 0,
      author: {
        id: `u-${idx}`,
        username: `user${idx}`,
        displayName: `User ${idx}`,
        isBot: false,
      },
      attachments: [],
      embeds: [],
      jumpUrl: `https://discord.com/channels/g-1/ch-1/${100000000000000100n + BigInt(idx)}`,
    });

    // 10 messages total: 9 old greetings + 1 newest question (must NOT be skipped by slice)
    const messages = [
      ...Array.from({ length: 9 }, (_, i) => makeStreamMsg(i + 1, 'Hello!')),
      makeStreamMsg(10, 'What are the community rules here?'),
    ];
    mockFetchChannelMessages.mockResolvedValueOnce({ ok: true, messages });

    mockGenerateWithFallback
      .mockResolvedValueOnce({
        ok: true,
        value: {
          intent: 'question',
          isQuestion: true,
          isAutomationEligible: true,
          isModerationRelevant: false,
          isSpamSuspected: false,
          requiresContextRetrieval: false,
          requiresHumanReview: false,
          topic: 'rules',
          classificationConfidence: 0.9,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          canAnswer: true,
          alreadyAnsweredByHuman: false,
          reply: 'Be respectful and avoid spam or phishing links.',
          groundingScore: 0.85,
          responseType: 'auto_reply',
          reason: 'Grounded in rules',
          usedCitationIds: [],
        },
      });

    const syncRes = await syncWorkspaceDiscordAI({
      workspaceId: 'ws-1',
      guildId: 'g-1',
      preferInline: true,
    });

    expect(syncRes.ok).toBe(true);
    expect(syncRes.messagesDiscovered).toBe(10);
    expect(syncRes.processedInline).toBe(8);
    expect(syncRes.suggestionsCreated).toBe(1);
    expect(syncRes.autoPublished).toBe(0);
  });

  it('uses community_purpose and moderation_instructions as grounded context when no FAQs exist', async () => {
    mockDbState.tables.set('discord_ai_configs', [
      {
        ...mockDbState.tables.get('discord_ai_configs')![0],
        operating_mode: 'suggestion',
        community_purpose: 'A friendly creator community for sharing tips and getting feedback.',
        moderation_instructions: 'No phishing links or unsolicited self-promo.',
      },
    ]);
    mockDbState.tables.set('discord_faqs', []);

    mockGenerateWithFallback
      .mockResolvedValueOnce({
        ok: true,
        value: {
          intent: 'question',
          isQuestion: true,
          isAutomationEligible: true,
          isModerationRelevant: false,
          isSpamSuspected: false,
          requiresContextRetrieval: false,
          requiresHumanReview: false,
          topic: 'rules',
          classificationConfidence: 0.9,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          canAnswer: true,
          alreadyAnsweredByHuman: false,
          reply: 'No phishing links or unsolicited self-promo are allowed.',
          groundingScore: 0.88,
          responseType: 'auto_reply',
          reason: 'Answered from moderation instructions',
          usedCitationIds: [],
        },
      });

    const res = await processDiscordMessageEvent({
      jobId: 'j-rules',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({ id: '100000000000000201', content: 'Are promo links allowed here?' }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });

    expect(res.status).toBe('processed');
    expect(res.action).toBe('pending');
    expect(mockGenerateWithFallback).toHaveBeenCalledTimes(2);
    const secondCallOpts = mockGenerateWithFallback.mock.calls[1]?.[1] as { systemPrompt?: string };
    expect(secondCallOpts?.systemPrompt).toContain('No phishing links or unsolicited self-promo.');
  });

  it('retrieves admin-indexed knowledge chunks, wraps them as VERIFIED_KNOWLEDGE_AND_CONTEXT, and auto-publishes grounded replies', async () => {
    mockDbState.tables.set('discord_ai_configs', [
      {
        ...mockDbState.tables.get('discord_ai_configs')![0],
        community_name: "Usha's server",
        operating_mode: 'auto',
        confidence_threshold: 0.72,
      },
    ]);
    mockDbState.tables.set('discord_faqs', []);
    mockDbState.tables.set('discord_knowledge_chunks', [
      {
        id: 'chunk-pixenox-0',
        source_id: 'src-pixenox',
        workspace_id: 'ws-1',
        guild_id: 'g-1',
        channel_id: null,
        chunk_index: 0,
        content:
          'Pixenox — Engineering Services: 01 AI Systems Engineering, 02 Enterprise Intelligence Engineering, 03 AI Visibility Engineering. Makers of Engenox and Unool.',
        metadata: {
          title: 'company website',
          source_type: 'url',
          source_url: 'https://pixenox.com',
        },
      },
    ]);

    mockGenerateWithFallback
      .mockResolvedValueOnce({
        ok: true,
        value: {
          intent: 'question',
          isQuestion: true,
          isAutomationEligible: true,
          isModerationRelevant: false,
          isSpamSuspected: false,
          requiresContextRetrieval: true,
          requiresHumanReview: false,
          topic: 'services',
          classificationConfidence: 0.95,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          canAnswer: true,
          alreadyAnsweredByHuman: false,
          reply:
            'Pixenox offers AI Systems Engineering, Enterprise Intelligence Engineering, and AI Visibility Engineering (and builds Engenox and Unool).',
          groundingScore: 0.92,
          responseType: 'assistant_answer',
          reason: 'Answered from indexed Pixenox company website',
          usedCitationIds: ['chunk-pixenox-0'],
        },
      });

    const res = await processDiscordMessageEvent({
      jobId: 'j-services',
      workspaceId: 'ws-1',
      guildId: 'g-1',
      channelId: 'ch-1',
      message: baseMsg({ id: '100000000000000299', content: 'what services we are offering' }),
      source: 'poll_sync',
      recentMessages: [],
      botUserId: 'bot-999',
    });

    expect(res.status).toBe('processed');
    expect(res.action).toBe('auto_published');
    expect(res.published).toBe(true);
    expect(mockSendChannelMessage).toHaveBeenCalledTimes(1);

    const secondCallPrompt = mockGenerateWithFallback.mock.calls[1]?.[0] as string;
    const secondCallOpts = mockGenerateWithFallback.mock.calls[1]?.[1] as { systemPrompt?: string };
    expect(secondCallPrompt).toContain('<VERIFIED_KNOWLEDGE_AND_CONTEXT>');
    expect(secondCallPrompt).not.toContain('<UNTRUSTED_KNOWLEDGE_CONTEXT>');
    expect(secondCallPrompt).toContain('chunk-pixenox-0');
    expect(secondCallOpts?.systemPrompt).toContain('even if the Discord server name differs');
  });
});
