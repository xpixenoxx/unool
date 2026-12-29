import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockGetUser,
  mockVerifyWorkspaceAccess,
  mockRequireWorkspaceRole,
  mockVerifyGuildBelongsToWorkspace,
  mockReviewModerationEvent,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockVerifyWorkspaceAccess: vi.fn(),
  mockRequireWorkspaceRole: vi.fn(),
  mockVerifyGuildBelongsToWorkspace: vi.fn(),
  mockReviewModerationEvent: vi.fn(),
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
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { from: vi.fn() },
}));

import { GET as getModeration, POST as postModeration } from '../moderation/route';
import { PUT as putConfig } from '../config/route';
import { verifyDiscordInteractionSignature } from '@/app/api/webhooks/discord/route';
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
});
