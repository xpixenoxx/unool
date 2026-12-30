import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetUser,
  mockRequireWorkspaceRole,
  mockMaybeSingle,
  mockDecryptToken,
  mockPin,
  mockUnpin,
  mockDelete,
  mockToggleReaction,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockRequireWorkspaceRole: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockPin: vi.fn(),
  mockUnpin: vi.fn(),
  mockDelete: vi.fn(),
  mockToggleReaction: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: mockGetUser,
    },
  }),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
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
    pinChannelMessage: mockPin,
    unpinChannelMessage: mockUnpin,
    deleteChannelMessage: mockDelete,
    toggleMessageReaction: mockToggleReaction,
  },
}));

import { POST } from '../route';

function makeReq(body: unknown): NextRequest {
  return new NextRequest('https://unool.co/api/discord/messages/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/discord/messages/actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'user_1' } } });
    mockRequireWorkspaceRole.mockResolvedValue({ allowed: true, role: 'owner' });
    mockMaybeSingle.mockResolvedValue({
      data: {
        id: 'conn_1',
        platform_user_id: '500000000000000004:300000000000000002',
        metadata: { channel_id: '300000000000000002' },
        access_token_encrypted: null,
      },
      error: null,
    });
  });

  it('returns 401 when unauthenticated', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    const res = await POST(
      makeReq({ workspaceId: 'ws_1', connectionId: 'conn_1', messageId: '200000000000000001', action: 'pin' })
    );
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid action or missing emoji on react/unreact', async () => {
    expect(
      (await POST(makeReq({ workspaceId: 'ws_1', connectionId: 'conn_1', messageId: '200000000000000001', action: 'bogus' }))).status
    ).toBe(400);
    expect(
      (await POST(makeReq({ workspaceId: 'ws_1', connectionId: 'conn_1', messageId: '200000000000000001', action: 'react' }))).status
    ).toBe(400);
  });

  it('returns 403 when user lacks write role', async () => {
    mockRequireWorkspaceRole.mockResolvedValueOnce({ allowed: false, role: 'viewer' });
    const res = await POST(
      makeReq({ workspaceId: 'ws_1', connectionId: 'conn_1', messageId: '200000000000000001', action: 'pin' })
    );
    expect(res.status).toBe(403);
  });

  it('returns 404 when Discord connection does not exist in workspace', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const res = await POST(
      makeReq({ workspaceId: 'ws_1', connectionId: 'conn_missing', messageId: '200000000000000001', action: 'delete' })
    );
    expect(res.status).toBe(404);
  });

  it('dispatches pin, unpin, delete, react, and unreact cleanly', async () => {
    mockPin.mockResolvedValueOnce({ ok: true });
    mockUnpin.mockResolvedValueOnce({ ok: true });
    mockDelete.mockResolvedValueOnce({ ok: true });
    mockToggleReaction.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true });

    const base = { workspaceId: 'ws_1', connectionId: 'conn_1', messageId: '200000000000000001' };

    expect((await POST(makeReq({ ...base, action: 'pin' }))).status).toBe(200);
    expect((await POST(makeReq({ ...base, action: 'unpin' }))).status).toBe(200);
    expect((await POST(makeReq({ ...base, action: 'delete' }))).status).toBe(200);
    expect((await POST(makeReq({ ...base, action: 'react', emoji: '🔥' }))).status).toBe(200);
    expect((await POST(makeReq({ ...base, action: 'unreact', emoji: '🔥' }))).status).toBe(200);

    expect(mockPin).toHaveBeenCalledWith('300000000000000002', '200000000000000001');
    expect(mockUnpin).toHaveBeenCalledWith('300000000000000002', '200000000000000001');
    expect(mockDelete).toHaveBeenCalledWith('300000000000000002', '200000000000000001');
    expect(mockToggleReaction).toHaveBeenNthCalledWith(1, '300000000000000002', '200000000000000001', '🔥', 'add');
    expect(mockToggleReaction).toHaveBeenNthCalledWith(2, '300000000000000002', '200000000000000001', '🔥', 'remove');
  });

  it('returns 200 with missingPermissions=true when bot lacks permissions', async () => {
    mockPin.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: 50013,
      missingPermissions: true,
      error: 'Missing Permissions',
    });

    const res = await POST(
      makeReq({ workspaceId: 'ws_1', connectionId: 'conn_1', messageId: '200000000000000001', action: 'pin' })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.missingPermissions).toBe(true);
  });
});
