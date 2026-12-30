import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetUser,
  mockVerifyWorkspaceAccess,
  mockRequireWorkspaceRole,
  mockSelectRows,
  mockDeleteMaybeSingle,
  mockEncryptToken,
  mockDecryptToken,
  mockFetchGuildChannels,
  mockFetchChannelDetails,
  mockRepoCreate,
  mockRepoFindByWorkspaceId,
  mockGetPlanContext,
  mockInvalidateConnectionsCache,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockVerifyWorkspaceAccess: vi.fn(),
  mockRequireWorkspaceRole: vi.fn(),
  mockSelectRows: vi.fn(),
  mockDeleteMaybeSingle: vi.fn(),
  mockEncryptToken: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockFetchGuildChannels: vi.fn(),
  mockFetchChannelDetails: vi.fn(),
  mockRepoCreate: vi.fn(),
  mockRepoFindByWorkspaceId: vi.fn(),
  mockGetPlanContext: vi.fn(),
  mockInvalidateConnectionsCache: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: mockGetUser },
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
            neq: mockSelectRows,
          }),
        }),
      }),
      delete: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: mockDeleteMaybeSingle,
              }),
            }),
          }),
        }),
      }),
    }),
  },
}));

vi.mock('@/lib/crypto/encryption', () => ({
  encryptToken: mockEncryptToken,
  decryptToken: mockDecryptToken,
}));

vi.mock('@/lib/platforms/DiscordAdapter', () => ({
  discordAdapter: {
    fetchGuildChannels: mockFetchGuildChannels,
    fetchChannelDetails: mockFetchChannelDetails,
  },
  formatDiscordConnectionLabels: ({ guildName, channelName, channelId }: any) => ({
    username: channelName ? `#${channelName} · ${guildName}` : `${guildName} (#${String(channelId).slice(-4)})`,
    displayName: channelName ? `${guildName} · #${channelName}` : `${guildName} (#${String(channelId).slice(-4)})`,
  }),
}));

vi.mock('@/lib/repositories/supabase/SupabasePlatformRepository', () => ({
  SupabasePlatformRepository: class {
    create = mockRepoCreate;
    findByWorkspaceId = mockRepoFindByWorkspaceId;
  },
}));

vi.mock('@/lib/middleware/plan-enforcement-middleware', () => ({
  getPlanContext: mockGetPlanContext,
}));

vi.mock('@/lib/cache/connectionsCache', () => ({
  invalidateConnectionsCache: mockInvalidateConnectionsCache,
}));

import { GET, POST, DELETE } from '../route';

const EXISTING_ROW = {
  id: 'conn_1',
  platform_user_id: '500000000000000001:300000000000000001',
  status: 'connected',
  username: '#general · My Server',
  display_name: 'My Server · #general',
  avatar_url: 'https://cdn.discordapp.com/icons/500000000000000001/icon.png',
  metadata: {
    guild_id: '500000000000000001',
    channel_id: '300000000000000001',
    guild_name: 'My Server',
    channel_name: 'general',
    channel_type: 0,
  },
  access_token_encrypted: null,
};

describe('/api/discord/servers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user_1' } } });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockRequireWorkspaceRole.mockResolvedValue({ allowed: true, role: 'owner' });
    mockSelectRows.mockResolvedValue({ data: [EXISTING_ROW], error: null });
    mockEncryptToken.mockResolvedValue('v1:encrypted');
    mockRepoFindByWorkspaceId.mockResolvedValue([{ id: 'conn_1', status: 'connected' }]);
    mockGetPlanContext.mockResolvedValue({ plan: 'pro', limits: { channels: 20 } });
    mockInvalidateConnectionsCache.mockResolvedValue(undefined);
  });

  it('GET returns 401/403 on auth failures and groups connected servers with channels', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await GET(new NextRequest('https://unool.co/api/discord/servers?workspaceId=ws_1'))).status).toBe(401);

    mockVerifyWorkspaceAccess.mockResolvedValueOnce(false);
    expect((await GET(new NextRequest('https://unool.co/api/discord/servers?workspaceId=ws_1'))).status).toBe(403);

    mockFetchGuildChannels.mockResolvedValueOnce({
      ok: true,
      channels: [
        { id: '300000000000000001', name: 'general', type: 0, kind: 'text', position: 0, parentId: null, canPin: true },
        { id: '300000000000000002', name: 'announcements', type: 5, kind: 'announcement', position: 1, parentId: null, canPin: true },
      ],
    });

    const res = await GET(new NextRequest('https://unool.co/api/discord/servers?workspaceId=ws_1'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.servers).toHaveLength(1);
    expect(body.servers[0].guildId).toBe('500000000000000001');
    expect(body.servers[0].channels[0]).toMatchObject({ id: '300000000000000001', connected: true, connectionId: 'conn_1' });
    expect(body.servers[0].channels[1]).toMatchObject({ id: '300000000000000002', connected: false, connectionId: null });
  });

  it('POST rejects guilds not already connected to the workspace', async () => {
    const req = new NextRequest('https://unool.co/api/discord/servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws_1',
        guildId: '999999999999999999',
        channelId: '300000000000000002',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(mockFetchChannelDetails).not.toHaveBeenCalled();
  });

  it('POST rejects channels whose guildId does not match the requested guild', async () => {
    mockFetchChannelDetails.mockResolvedValueOnce({
      ok: true,
      id: '300000000000000002',
      name: 'other-server-channel',
      type: 0,
      guildId: '888888888888888888',
      kind: 'text',
      canPin: true,
    });

    const req = new NextRequest('https://unool.co/api/discord/servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws_1',
        guildId: '500000000000000001',
        channelId: '300000000000000002',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(mockRepoCreate).not.toHaveBeenCalled();
  });

  it('POST creates a bot-only Discord channel connection and returns 201', async () => {
    mockFetchChannelDetails.mockResolvedValueOnce({
      ok: true,
      id: '300000000000000002',
      name: 'announcements',
      type: 5,
      guildId: '500000000000000001',
      kind: 'announcement',
      canPin: true,
    });
    mockRepoCreate.mockResolvedValueOnce({
      id: 'conn_2',
      platformUserId: '500000000000000001:300000000000000002',
      username: '#announcements · My Server',
      displayName: 'My Server · #announcements',
      avatarUrl: EXISTING_ROW.avatar_url,
      status: 'connected',
    });

    const req = new NextRequest('https://unool.co/api/discord/servers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId: 'ws_1',
        guildId: '500000000000000001',
        channelId: '300000000000000002',
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.connection).toMatchObject({
      id: 'conn_2',
      channelId: '300000000000000002',
      channelName: 'announcements',
      channelType: 5,
      authMethod: 'bot_channel',
    });
    expect(mockRepoCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws_1',
        platform: 'discord',
        platformUserId: '500000000000000001:300000000000000002',
        accessToken: 'v1:encrypted',
        scopes: ['bot'],
        metadata: expect.objectContaining({
          guild_id: '500000000000000001',
          channel_id: '300000000000000002',
          channel_name: 'announcements',
          channel_type: 5,
          auth_method: 'bot_channel',
        }),
      })
    );
    expect(mockInvalidateConnectionsCache).toHaveBeenCalledWith('ws_1');
  });

  it('DELETE enforces 401/403/404 and returns 200 on successful removal', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await DELETE(new NextRequest('https://unool.co/api/discord/servers?workspaceId=ws_1&connectionId=conn_1', { method: 'DELETE' }))).status).toBe(401);

    mockRequireWorkspaceRole.mockResolvedValueOnce({ allowed: false, role: 'viewer' });
    expect((await DELETE(new NextRequest('https://unool.co/api/discord/servers?workspaceId=ws_1&connectionId=conn_1', { method: 'DELETE' }))).status).toBe(403);

    mockDeleteMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    expect((await DELETE(new NextRequest('https://unool.co/api/discord/servers?workspaceId=ws_1&connectionId=missing', { method: 'DELETE' }))).status).toBe(404);

    mockDeleteMaybeSingle.mockResolvedValueOnce({ data: { id: 'conn_1' }, error: null });
    const res = await DELETE(new NextRequest('https://unool.co/api/discord/servers?workspaceId=ws_1&connectionId=conn_1', { method: 'DELETE' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, connectionId: 'conn_1' });
    expect(mockInvalidateConnectionsCache).toHaveBeenCalledWith('ws_1');
  });
});
