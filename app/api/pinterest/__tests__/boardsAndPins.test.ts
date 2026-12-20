import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getCurrentAuth: vi.fn(),
  requireWorkspaceRole: vi.fn(),
  maybeSingle: vi.fn(),
  decryptToken: vi.fn(),
  refreshPlatformConnectionToken: vi.fn(),
  listBoards: vi.fn(),
  createBoard: vi.fn(),
  updateBoard: vi.fn(),
  deleteBoard: vi.fn(),
  listPins: vi.fn(),
  updatePin: vi.fn(),
  deletePost: vi.fn(),
}));

vi.mock('@/lib/auth/server', () => ({ getCurrentAuth: mocks.getCurrentAuth }));
vi.mock('@/lib/auth/workspaceAccess', () => ({ requireWorkspaceRole: mocks.requireWorkspaceRole }));
vi.mock('@/lib/crypto/encryption', () => ({ decryptToken: mocks.decryptToken }));
vi.mock('@/lib/services/automation/tokenRefresh', () => ({
  refreshPlatformConnectionToken: mocks.refreshPlatformConnectionToken,
}));
vi.mock('@/lib/supabase/admin', () => {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: mocks.maybeSingle,
  };
  return {
    supabaseAdmin: {
      from: () => chain,
    },
  };
});
vi.mock('@/lib/platforms/PinterestAdapter', () => ({
  pinterestAdapter: {
    listBoards: mocks.listBoards,
    createBoard: mocks.createBoard,
    updateBoard: mocks.updateBoard,
    deleteBoard: mocks.deleteBoard,
    listPins: mocks.listPins,
    updatePin: mocks.updatePin,
    deletePost: mocks.deletePost,
  },
}));

import { GET as getBoards, POST as createBoardRoute } from '../boards/route';
import { PATCH as updatePinRoute, DELETE as deletePinRoute } from '../pins/[pinId]/route';
import { TokenExpiredError } from '@/lib/utils/retry';

describe('Pinterest API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentAuth.mockResolvedValue({ userId: 'u1', workspaceId: 'ws1' });
    mocks.requireWorkspaceRole.mockResolvedValue({ allowed: true, role: 'editor' });
    mocks.maybeSingle.mockResolvedValue({
      data: {
        id: 'conn1',
        workspace_id: 'ws1',
        platform: 'pinterest',
        status: 'connected',
        access_token_encrypted: 'enc_tok_1',
      },
      error: null,
    });
    mocks.decryptToken.mockImplementation(async (enc: string) =>
      enc === 'enc_tok_2' ? 'fresh_token' : 'old_token'
    );
  });

  it('returns 401 when unauthenticated', async () => {
    mocks.getCurrentAuth.mockResolvedValueOnce(null);
    const req = new NextRequest('https://unool.co/api/pinterest/boards?workspaceId=ws1');
    const res = await getBoards(req);
    expect(res.status).toBe(401);
  });

  it('returns 403 when viewer tries to create a board', async () => {
    mocks.requireWorkspaceRole.mockResolvedValueOnce({ allowed: false, reason: 'insufficient_role' });
    const req = new NextRequest('https://unool.co/api/pinterest/boards', {
      method: 'POST',
      body: JSON.stringify({ workspaceId: 'ws1', name: 'New Board' }),
    });
    const res = await createBoardRoute(req);
    expect(res.status).toBe(403);
    expect(mocks.createBoard).not.toHaveBeenCalled();
  });

  it('retries GET /api/pinterest/boards once after refreshing an expired token', async () => {
    mocks.listBoards
      .mockRejectedValueOnce(new TokenExpiredError('expired', 'pinterest'))
      .mockResolvedValueOnce({ items: [{ id: 'b1', name: 'Brand Ideas' }], bookmark: undefined });
    mocks.refreshPlatformConnectionToken.mockResolvedValueOnce({
      ok: true,
      accessTokenEncrypted: 'enc_tok_2',
    });

    const req = new NextRequest('https://unool.co/api/pinterest/boards?workspaceId=ws1');
    const res = await getBoards(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.boards).toEqual([{ id: 'b1', name: 'Brand Ideas' }]);
    expect(mocks.refreshPlatformConnectionToken).toHaveBeenCalledTimes(1);
    expect(mocks.listBoards).toHaveBeenNthCalledWith(1, 'old_token', undefined);
    expect(mocks.listBoards).toHaveBeenNthCalledWith(2, 'fresh_token', undefined);
  });

  it('creates a board with validated input', async () => {
    mocks.createBoard.mockResolvedValueOnce({ id: 'b_new', name: 'Launches', privacy: 'PUBLIC' });
    const req = new NextRequest('https://unool.co/api/pinterest/boards', {
      method: 'POST',
      body: JSON.stringify({ workspaceId: 'ws1', name: '  Launches  ', privacy: 'PUBLIC' }),
    });
    const res = await createBoardRoute(req);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.board.id).toBe('b_new');
    expect(mocks.createBoard).toHaveBeenCalledWith('old_token', {
      name: 'Launches',
      description: undefined,
      privacy: 'PUBLIC',
    });
  });

  it('updates and deletes a pin via /api/pinterest/pins/[pinId]', async () => {
    mocks.updatePin.mockResolvedValueOnce({ id: 'pin_1', title: 'Updated' });
    const patchReq = new NextRequest('https://unool.co/api/pinterest/pins/pin_1', {
      method: 'PATCH',
      body: JSON.stringify({ workspaceId: 'ws1', title: 'Updated', link: 'https://unool.co/x' }),
    });
    const patchRes = await updatePinRoute(patchReq, { params: Promise.resolve({ pinId: 'pin_1' }) });
    expect(patchRes.status).toBe(200);
    expect(mocks.updatePin).toHaveBeenCalledWith('old_token', 'pin_1', {
      title: 'Updated',
      link: 'https://unool.co/x',
    });

    mocks.deletePost.mockResolvedValueOnce(undefined);
    const delReq = new NextRequest('https://unool.co/api/pinterest/pins/pin_1?workspaceId=ws1', {
      method: 'DELETE',
    });
    const delRes = await deletePinRoute(delReq, { params: Promise.resolve({ pinId: 'pin_1' }) });
    expect(delRes.status).toBe(200);
    expect(mocks.deletePost).toHaveBeenCalledWith('old_token', 'pin_1');
  });
});
