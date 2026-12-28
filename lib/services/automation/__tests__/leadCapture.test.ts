import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockExistingContact, mockDispatchWebhooks, capturedUpserts } = vi.hoisted(() => ({
  mockExistingContact: { current: null as Record<string, unknown> | null },
  mockDispatchWebhooks: vi.fn().mockResolvedValue({ delivered: 1, failed: 0 }),
  capturedUpserts: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        upsert: (payload: Record<string, unknown>) => {
          capturedUpserts.push(payload);
          return {
            select: () => ({
              maybeSingle: async () => ({
                data: { id: 'contact_1', ...payload },
                error: null,
              }),
            }),
          };
        },
        maybeSingle: async () => ({ data: mockExistingContact.current, error: null }),
      };
      return chain;
    },
  },
}));

vi.mock('@/lib/services/automation/leadSync', () => ({
  dispatchWorkspaceWebhooks: (...args: unknown[]) => mockDispatchWebhooks(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  extractEmailAndPhone,
  evaluateLeadCaptureTurn,
  upsertWorkspaceContact,
  type LeadCaptureState,
} from '@/lib/services/automation/leadCapture';

describe('leadCapture — Conversational Email/Phone Extraction & Multi-Step State Machine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExistingContact.current = null;
    capturedUpserts.length = 0;
  });

  it('extracts emails and E.164 phone numbers from casual conversational replies', () => {
    expect(extractEmailAndPhone("sure it's Raj.Dev@Unool.co thanks!")).toEqual({
      email: 'raj.dev@unool.co',
      phone: null,
      declined: false,
    });

    expect(extractEmailAndPhone('my whatsapp is +91 98765-43210')).toEqual({
      email: null,
      phone: '+919876543210',
      declined: false,
    });

    expect(extractEmailAndPhone('no thanks')).toEqual({
      email: null,
      phone: null,
      declined: true,
    });
  });

  it('captures email, appends CTA link, handles polite decline, and falls through after 2 attempts', () => {
    const baseState: LeadCaptureState = {
      campaignId: 'camp-lead',
      awaiting: 'email',
      deliveryMessage: 'Here is your Notion system!',
      ctaUrl: 'https://unool.co/go/abc123',
      attempts: 0,
      startedAt: new Date().toISOString(),
    };

    const captured = evaluateLeadCaptureTurn('send it to founder@acme.io please', baseState);
    expect(captured.status).toBe('captured');
    if (captured.status === 'captured') {
      expect(captured.email).toBe('founder@acme.io');
      expect(captured.replyText).toContain('https://unool.co/go/abc123');
    }

    const declined = evaluateLeadCaptureTurn('skip', baseState);
    expect(declined.status).toBe('declined');
    if (declined.status === 'declined') {
      expect(declined.replyText).toContain('https://unool.co/go/abc123');
    }

    const reprompt = evaluateLeadCaptureTurn('Wait what is inside the template?', baseState);
    expect(reprompt.status).toBe('reprompt');
    if (reprompt.status === 'reprompt') {
      expect(reprompt.nextState.attempts).toBe(1);
    }

    const fallthrough = evaluateLeadCaptureTurn('still asking a question', { ...baseState, attempts: 2 });
    expect(fallthrough.status).toBe('fallthrough');
  });

  it('keeps monotonic intent_score, preserves real @username over numeric IDs, and fires vip.detected only on transition', async () => {
    mockExistingContact.current = {
      id: 'contact_1',
      workspace_id: 'ws_1',
      platform: 'instagram',
      platform_user_id: '29577146938617426',
      username: 'real_creator',
      is_vip: false,
      intent_score: 74,
      tags: [],
      total_comments: 1,
      total_dms: 2,
      total_clicks: 3,
    };

    await upsertWorkspaceContact({
      workspaceId: 'ws_1',
      platform: 'instagram',
      platformUserId: '29577146938617426',
      username: '29577146938617426',
      intentScore: 22,
      profile: {
        id: '29577146938617426',
        isVerifiedUser: true,
        followerCount: 25000,
      },
      vipFollowerThreshold: 10000,
    });

    expect(capturedUpserts).toHaveLength(1);
    expect(capturedUpserts[0].username).toBe('real_creator');
    expect(capturedUpserts[0].intent_score).toBe(74);
    expect(capturedUpserts[0].is_vip).toBe(true);
    expect(mockDispatchWebhooks).toHaveBeenCalledWith(
      'ws_1',
      'vip.detected',
      expect.objectContaining({
        contactId: 'contact_1',
        username: 'real_creator',
        isVerified: true,
      })
    );

    // Calling again when already VIP should NOT re-fire vip.detected
    mockDispatchWebhooks.mockClear();
    mockExistingContact.current = {
      ...mockExistingContact.current,
      is_vip: true,
    };
    await upsertWorkspaceContact({
      workspaceId: 'ws_1',
      platform: 'instagram',
      platformUserId: '29577146938617426',
      intentScore: 80,
    });
    expect(capturedUpserts[1].intent_score).toBe(80);
    expect(mockDispatchWebhooks).not.toHaveBeenCalled();
  });
});
