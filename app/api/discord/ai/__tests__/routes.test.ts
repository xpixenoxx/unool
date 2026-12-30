import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetUser,
  mockVerifyWorkspaceAccess,
  mockRequireWorkspaceRole,
  mockVerifyGuildBelongsToWorkspace,
  mockReviewModerationEvent,
  mockDraftModerationReply,
  mockSupabaseFrom,
  mockSendChannelMessage,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockVerifyWorkspaceAccess: vi.fn(),
  mockRequireWorkspaceRole: vi.fn(),
  mockVerifyGuildBelongsToWorkspace: vi.fn(),
  mockReviewModerationEvent: vi.fn(),
  mockDraftModerationReply: vi.fn(),
  mockSupabaseFrom: vi.fn(),
  mockSendChannelMessage: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mockGetUser } }),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
  verifyWorkspaceAccess: mockVerifyWorkspaceAccess,
  requireWorkspaceRole: mockRequireWorkspaceRole,
}));

vi.mock('@/lib/services/discord-ai/guildAccess', () => ({
  verifyGuildBelongsToWorkspace: mockVerifyGuildBelongsToWorkspace,
}));

vi.mock('@/lib/services/discord-ai/moderationEngine', () => ({
  reviewModerationEvent: mockReviewModerationEvent,
  draftModerationReply: mockDraftModerationReply,
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { from: mockSupabaseFrom },
}));

vi.mock('@/lib/platforms/DiscordAdapter', () => ({
  discordAdapter: {
    sendChannelMessage: mockSendChannelMessage,
    fetchGuildChannels: vi.fn().mockResolvedValue({ ok: true, channels: [] }),
  },
}));

import { GET as getModeration, POST as postModeration } from '../moderation/route';
import { PUT as putConfig } from '../config/route';
import { POST as postResponse } from '../responses/route';
import { verifyDiscordInteractionSignature } from '@/lib/discord/verifyInteractionSignature';
import { DiscordAIConfigUpdateSchema } from '@/lib/services/discord-ai/types';

describe('Discord AI API Routes & Webhook Signature Verification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user-1', email: 'admin@unool.co' } } });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockRequireWorkspaceRole.mockResolvedValue({ allowed: true });
    mockVerifyGuildBelongsToWorkspace.mockResolvedValue({ allowed: false, connections: [], guildName: null });
  });

  it('rejects unauthenticated requests with 401', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    const req = new NextRequest('http://localhost/api/discord/ai/moderation?workspaceId=ws-1&guildId=g-1');
    const res = await getModeration(req);
    expect(res.status).toBe(401);
  });

  it('blocks cross-tenant / unconnected guild access with 403', async () => {
    const req = new NextRequest('http://localhost/api/discord/ai/moderation?workspaceId=ws-1&guildId=g-other-tenant');
    const res = await getModeration(req);
    expect(res.status).toBe(403);
  });

  it('executes approved deletion via reviewModerationEvent when authorized', async () => {
    mockVerifyGuildBelongsToWorkspace.mockResolvedValueOnce({ allowed: true, connections: [], guildName: 'My Guild' });
    mockReviewModerationEvent.mockResolvedValueOnce({ ok: true, deleted: true });

    const req = new NextRequest('http://localhost/api/discord/ai/moderation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        guildId: 'g-1',
        eventId: 'ev-1',
        action: 'approve_delete',
      }),
    });
    const res = await postModeration(req);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json).toEqual({ ok: true, deleted: true });
    expect(mockReviewModerationEvent).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      guildId: 'g-1',
      eventId: 'ev-1',
      action: 'approve_delete',
      reviewerUserId: 'user-1',
      note: undefined,
    });
  });

  it('verifies valid Ed25519 Discord Interaction signatures and rejects tampered payloads', async () => {
    const keyPair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
    const pubHex = Array.from(rawPub).map((b) => b.toString(16).padStart(2, '0')).join('');

    const timestamp = '1700000000';
    const body = JSON.stringify({ type: 1 });
    const sigBuf = new Uint8Array(
      await crypto.subtle.sign({ name: 'Ed25519' }, keyPair.privateKey, new TextEncoder().encode(timestamp + body))
    );
    const sigHex = Array.from(sigBuf).map((b) => b.toString(16).padStart(2, '0')).join('');

    expect(await verifyDiscordInteractionSignature(body, sigHex, timestamp, pubHex)).toBe(true);
    expect(await verifyDiscordInteractionSignature('{"type":2}', sigHex, timestamp, pubHex)).toBe(false);
    expect(await verifyDiscordInteractionSignature(body, null, timestamp, pubHex)).toBe(false);
  });

  it('accepts multi-paragraph community_purpose and moderation_instructions in DiscordAIConfigUpdateSchema', () => {
    const parsed = DiscordAIConfigUpdateSchema.safeParse({
      community_purpose: 'A'.repeat(1200),
      moderation_instructions: 'B'.repeat(3000),
    });
    expect(parsed.success).toBe(true);
  });

  it('returns 400 with specific field name when community_purpose exceeds 4000 characters', async () => {
    mockVerifyGuildBelongsToWorkspace.mockResolvedValueOnce({
      allowed: true,
      connections: [],
      guildName: "Usha's server",
      otherGuildNames: [],
    });

    const req = new NextRequest('http://localhost/api/discord/ai/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws-1',
        guildId: 'g-1',
        serverConfig: {
          community_purpose: 'A'.repeat(4001),
        },
      }),
    });
    const res = await putConfig(req);
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.error).toContain('Invalid server configuration');
    expect(json.error).toContain('community_purpose');
    expect(json.details?.fieldErrors?.community_purpose?.length).toBeGreaterThan(0);
  });

  it('updates discord_ai_processing_logs.selected_action on reject and approve', async () => {
    const logUpdates: Array<{ table: string; payload: Record<string, unknown> }> = [];
    const makeBuilder = (table: string) => {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        update: (payload: Record<string, unknown>) => {
          logUpdates.push({ table, payload });
          return builder;
        },
        maybeSingle: async () => ({
          data: {
            id: 'resp-1',
            workspace_id: 'ws-1',
            guild_id: 'g-1',
            channel_id: '123456789012345678',
            discord_message_id: 'msg-1',
            response_type: 'auto_reply',
            generated_response: 'Be respectful and avoid spam.',
          },
          error: null,
        }),
        then: (resolve: (val: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve),
      };
      return builder;
    };

    mockSupabaseFrom.mockImplementation((table: string) => makeBuilder(table));
    mockSendChannelMessage.mockResolvedValue({ ok: true, message: { id: 'sent-1' } });

    // Reject
    mockVerifyGuildBelongsToWorkspace.mockResolvedValueOnce({
      allowed: true,
      connections: [],
      guildName: "Usha's server",
      otherGuildNames: [],
    });
    const rejRes = await postResponse(
      new NextRequest('http://localhost/api/discord/ai/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          guildId: 'g-1',
          responseId: 'resp-1',
          action: 'reject',
        }),
      })
    );
    expect(rejRes.status).toBe(200);
    expect(logUpdates).toContainEqual(
      expect.objectContaining({
        table: 'discord_ai_processing_logs',
        payload: expect.objectContaining({ selected_action: 'rejected' }),
      })
    );

    // Approve
    logUpdates.length = 0;
    mockVerifyGuildBelongsToWorkspace.mockResolvedValueOnce({
      allowed: true,
      connections: [],
      guildName: "Usha's server",
      otherGuildNames: [],
    });
    const appRes = await postResponse(
      new NextRequest('http://localhost/api/discord/ai/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          guildId: 'g-1',
          responseId: 'resp-1',
          action: 'approve',
        }),
      })
    );
    expect(appRes.status).toBe(200);
    expect(logUpdates).toContainEqual(
      expect.objectContaining({
        table: 'discord_ai_processing_logs',
        payload: expect.objectContaining({ selected_action: 'approved_published' }),
      })
    );
  });

  it('supports unblock_and_reply, unblock, and draft_reply actions on POST /api/discord/ai/moderation', async () => {
    mockVerifyGuildBelongsToWorkspace.mockResolvedValue({
      allowed: true,
      connections: [],
      guildName: "Usha's server",
    });

    mockDraftModerationReply.mockResolvedValueOnce({
      ok: true,
      draft: 'Thanks for sharing! Here is the info you asked for.',
    });
    const draftRes = await postModeration(
      new NextRequest('http://localhost/api/discord/ai/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          guildId: 'g-1',
          eventId: 'ev-flag-1',
          action: 'draft_reply',
        }),
      })
    );
    expect(draftRes.status).toBe(200);
    expect(await draftRes.json()).toEqual({
      ok: true,
      draft: 'Thanks for sharing! Here is the info you asked for.',
    });

    mockReviewModerationEvent.mockResolvedValueOnce({
      ok: true,
      deleted: false,
      replied: true,
      publishedMessageId: 'discord-reply-1',
      reviewStatus: 'resolved',
    });
    const replyRes = await postModeration(
      new NextRequest('http://localhost/api/discord/ai/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          guildId: 'g-1',
          eventId: 'ev-flag-1',
          action: 'unblock_and_reply',
          replyText: 'Looks safe — welcome to the community!',
        }),
      })
    );
    expect(replyRes.status).toBe(200);
    expect(await replyRes.json()).toEqual({
      ok: true,
      deleted: false,
      replied: true,
      publishedMessageId: 'discord-reply-1',
    });
    expect(mockReviewModerationEvent).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      guildId: 'g-1',
      eventId: 'ev-flag-1',
      action: 'unblock_and_reply',
      reviewerUserId: 'user-1',
      note: undefined,
      replyText: 'Looks safe — welcome to the community!',
    });

    mockReviewModerationEvent.mockResolvedValueOnce({
      ok: true,
      deleted: false,
      reviewStatus: 'rejected',
    });
    const unblockRes = await postModeration(
      new NextRequest('http://localhost/api/discord/ai/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId: 'ws-1',
          guildId: 'g-1',
          eventId: 'ev-flag-2',
          action: 'unblock',
        }),
      })
    );
    expect(unblockRes.status).toBe(200);
    expect(await unblockRes.json()).toEqual({ ok: true, deleted: false });
  });
});
