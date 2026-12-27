import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetUser,
  mockVerifyWorkspaceAccess,
  mockRequireWorkspaceRole,
  mockMaybeSingle,
  mockDecryptToken,
  mockFetchChannelMessages,
  mockSendChannelMessage,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockVerifyWorkspaceAccess: vi.fn(),
  mockRequireWorkspaceRole: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockFetchChannelMessages: vi.fn(),
  mockSendChannelMessage: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: mockGetUser,
    },
  }),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
  verifyWorkspaceAccess: mockVerifyWorkspaceAccess,
  requireWorkspaceRole: mockRequireWorkspaceRole,
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: mockMaybeSingle,
            }),
          }),
        }),
      }),
    }),
  },
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: mockDecryptToken,
}));

vi.mock('@/lib/platforms/DiscordAdapter', () => ({
  discordAdapter: {
    fetchChannelMessages: mockFetchChannelMessages,
    sendChannelMessage: mockSendChannelMessage,
  },
}));

import { GET, POST } from '../route';

function makeReq(query: string): NextRequest {
  return new NextRequest(`https://unool.co/api/discord/messages${query}`);
}

describe('GET /api/discord/messages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user_1' } } });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockRequireWorkspaceRole.mockResolvedValue({ allowed: true, role: 'owner' });
    mockMaybeSingle.mockResolvedValue({
      data: {
        id: 'conn_1',
        platform_user_id: '500000000000000004:300000000000000002',
        username: '#general · My Server',
        display_name: 'My Server · #general',
        metadata: {
          guild_id: '500000000000000004',
          channel_id: '300000000000000002',
          guild_name: 'My Server',
          channel_name: 'general',
        },
        access_token_encrypted: null,
      },
      error: null,
    });
  });

  it('returns 401 when unauthenticated', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    const res = await GET(makeReq('?workspaceId=ws_1&connectionId=conn_1'));
    expect(res.status).toBe(401);
  });

  it('returns 400 when workspaceId or connectionId is missing', async () => {
    const res = await GET(makeReq('?workspaceId=ws_1'));
    expect(res.status).toBe(400);
  });

  it('returns 403 when user lacks workspace access', async () => {
    mockVerifyWorkspaceAccess.mockResolvedValueOnce(false);
    const res = await GET(makeReq('?workspaceId=ws_1&connectionId=conn_1'));
    expect(res.status).toBe(403);
  });

  it('returns 404 when Discord connection does not exist in the workspace', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const res = await GET(makeReq('?workspaceId=ws_1&connectionId=conn_missing'));
    expect(res.status).toBe(404);
  });

  it('returns 200 with normalized messages and channel metadata on success', async () => {
    mockFetchChannelMessages.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          id: '200000000000000001',
          channelId: '300000000000000002',
          guildId: '500000000000000004',
          content: 'Hello from Discord!',
          timestamp: '2026-12-27T04:15:00.000Z',
          editedTimestamp: null,
          pinned: false,
          type: 0,
          author: {
            id: '400000000000000003',
            username: 'member',
            displayName: 'Member',
            avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
            isBot: false,
          },
          attachments: [],
          embeds: [],
          reactions: [],
          referencedMessage: null,
          jumpUrl: 'https://discord.com/channels/500000000000000004/300000000000000002/200000000000000001',
        },
      ],
    });

    const res = await GET(makeReq('?workspaceId=ws_1&connectionId=conn_1&limit=25'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.channelName).toBe('general');
    expect(body.guildName).toBe('My Server');
    expect(body.messages).toHaveLength(1);
    expect(mockFetchChannelMessages).toHaveBeenCalledWith('300000000000000002', {
      guildId: '500000000000000004',
      limit: 25,
      before: undefined,
    });
  });

  it('returns 200 with missingPermissions=true so UI shows Reconnect Discord CTA', async () => {
    mockFetchChannelMessages.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: 50013,
      missingPermissions: true,
      error: 'Missing Permissions',
    });

    const res = await GET(makeReq('?workspaceId=ws_1&connectionId=conn_1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.missingPermissions).toBe(true);
    expect(body.error).toBe('Missing Permissions');
  });
});

function makePostReq(body: unknown): NextRequest {
  return new NextRequest('https://unool.co/api/discord/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/discord/messages', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user_1' } } });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockRequireWorkspaceRole.mockResolvedValue({ allowed: true, role: 'editor' });
    mockMaybeSingle.mockResolvedValue({
      data: {
        id: 'conn_1',
        platform_user_id: '500000000000000004:300000000000000002',
        username: '#general · My Server',
        display_name: 'My Server · #general',
        metadata: {
          guild_id: '500000000000000004',
          channel_id: '300000000000000002',
          guild_name: 'My Server',
          channel_name: 'general',
        },
        access_token_encrypted: null,
      },
      error: null,
    });
  });

  it('returns 401 when unauthenticated', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    const res = await POST(makePostReq({ workspaceId: 'ws_1', connectionId: 'conn_1', content: 'Hi' }));
    expect(res.status).toBe(401);
  });

  it('returns 400 when required fields are missing or content exceeds 2000 chars', async () => {
    expect((await POST(makePostReq({ workspaceId: 'ws_1', connectionId: 'conn_1', content: '   ' }))).status).toBe(400);
    expect(
      (await POST(makePostReq({ workspaceId: 'ws_1', connectionId: 'conn_1', content: 'x'.repeat(2001) }))).status
    ).toBe(400);
  });

  it('returns 403 when user lacks owner/admin/editor role', async () => {
    mockRequireWorkspaceRole.mockResolvedValueOnce({ allowed: false, role: 'viewer' });
    const res = await POST(makePostReq({ workspaceId: 'ws_1', connectionId: 'conn_1', content: 'Hi' }));
    expect(res.status).toBe(403);
  });

  it('returns 404 when Discord connection is not found in workspace', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const res = await POST(makePostReq({ workspaceId: 'ws_1', connectionId: 'conn_missing', content: 'Hi' }));
    expect(res.status).toBe(404);
  });

  it('returns 201 with normalized created message and forwards replyToMessageId', async () => {
    mockSendChannelMessage.mockResolvedValueOnce({
      ok: true,
      message: {
        id: '200000000000000200',
        channelId: '300000000000000002',
        guildId: '500000000000000004',
        content: 'Replied inline!',
        timestamp: '2026-12-27T05:15:00.000Z',
        editedTimestamp: null,
        pinned: false,
        type: 19,
        author: {
          id: '400000000000000099',
          username: 'Unool',
          displayName: 'Unool',
          avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
          isBot: true,
        },
        attachments: [],
        embeds: [],
        reactions: [],
        referencedMessage: { id: '200000000000000001', authorName: 'Fan', content: 'Hello?' },
        jumpUrl: 'https://discord.com/channels/500000000000000004/300000000000000002/200000000000000200',
      },
    });

    const res = await POST(
      makePostReq({
        workspaceId: 'ws_1',
        connectionId: 'conn_1',
        content: 'Replied inline!',
        replyToMessageId: '200000000000000001',
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.message.content).toBe('Replied inline!');
    expect(mockSendChannelMessage).toHaveBeenCalledWith('300000000000000002', {
      content: 'Replied inline!',
      replyToMessageId: '200000000000000001',
      guildId: '500000000000000004',
    });
  });

  it('returns 200 with missingPermissions=true when bot cannot send messages', async () => {
    mockSendChannelMessage.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: 50013,
      missingPermissions: true,
      error: 'Missing Permissions',
    });

    const res = await POST(makePostReq({ workspaceId: 'ws_1', connectionId: 'conn_1', content: 'Hi' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.missingPermissions).toBe(true);
  });
});
