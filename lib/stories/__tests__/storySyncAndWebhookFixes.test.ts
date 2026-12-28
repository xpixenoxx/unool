import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockFetchWithRetry = vi.fn();
const mockProcessStoryReplyInbound = vi.fn();
const mockDecryptToken = vi.fn();
const mockConnections: any[] = [];
const mockExistingLogs: any[] = [];

vi.mock('@/lib/utils/retry', () => ({
  fetchWithRetry: (...args: unknown[]) => mockFetchWithRetry(...args),
  platformFetch: (_p: string, fn: () => unknown) => fn(),
  TokenExpiredError: class TokenExpiredError extends Error {},
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/services/automation/velocity', () => ({
  velocityThrottle: {
    recordReply: vi.fn(async () => {}),
    canReply: vi.fn(async () => true),
  },
}));

vi.mock('../storyEngagement', async () => {
  const actual = await vi.importActual<typeof import('../storyEngagement')>('../storyEngagement');
  return {
    ...actual,
    processStoryReplyInbound: (...args: unknown[]) => mockProcessStoryReplyInbound(...args),
  };
});

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'platform_connections') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: async () => ({ data: mockConnections, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'instagram_automation_config') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        };
      }
      if (table === 'instagram_dm_logs') {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({ data: mockExistingLogs, error: null }),
            }),
          }),
        };
      }
      return {
        upsert: async () => ({ error: null }),
      };
    },
  },
}));

describe('Story reactions delivery fixes & active Meta Conversations sync', () => {
  beforeEach(() => {
    mockFetchWithRetry.mockReset();
    mockProcessStoryReplyInbound.mockReset();
    mockDecryptToken.mockReset();
    mockConnections.length = 0;
    mockExistingLogs.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends Instagram DMs and synthetic Story reaction replies via /me/messages on graph.instagram.com', async () => {
    mockFetchWithRetry.mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: async () => ({ message_id: 'm_out_1' }),
      text: async () => JSON.stringify({ message_id: 'm_out_1' }),
    });

    const nativeFetchSpy = vi.spyOn(globalThis, 'fetch');

    const { InstagramCommentAutomation } = await import('@/lib/services/InstagramCommentAutomation');
    const auto = new InstagramCommentAutomation('');

    // Synthetic react_ ID must skip sender_action: 'react' and go straight to /me/messages DM reply
    const res = await auto.sendMessageReaction(
      'IGAA_test_token',
      '17841400000000001',
      'viewer_igsid_9',
      'react_mid123_viewer_igsid_9',
      '❤️'
    );

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('emoji_dm_reply');
    expect(res.reactionSent).toBe('❤️');
    expect(nativeFetchSpy).not.toHaveBeenCalled();

    expect(mockFetchWithRetry).toHaveBeenCalledTimes(1);
    const [dmUrl] = mockFetchWithRetry.mock.calls[0] as [string, RequestInit];
    expect(dmUrl).toContain('https://graph.instagram.com/');
    expect(dmUrl).toContain('/me/messages');
    expect(dmUrl).not.toContain('17841400000000001/messages');
  });

  it('subscribes with messaging_reactions preserved in fallback field set', async () => {
    const triedFieldSets: string[] = [];
    mockFetchWithRetry.mockImplementation(async (url: string) => {
      const m = url.match(/subscribed_fields=([^&]+)/);
      const fields = m ? decodeURIComponent(m[1]) : '';
      triedFieldSets.push(fields);
      if (fields === 'comments,messages,messaging_reactions,messaging_postbacks') {
        return {
          ok: true,
          text: async () => JSON.stringify({ success: true }),
        };
      }
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ error: { message: 'Invalid field' } }),
      };
    });

    const { InstagramCommentAutomation } = await import('@/lib/services/InstagramCommentAutomation');
    const ok = await InstagramCommentAutomation.subscribeAccountToWebhook('IGAA_tok', '12345');

    expect(ok).toBe(true);
    expect(triedFieldSets[0]).toContain('message_reactions');
    expect(triedFieldSets[0]).not.toContain('messaging_reactions');
    expect(triedFieldSets).toContain('comments,messages,messaging_reactions,messaging_postbacks');
  });

  it('subscribes with Instagram Login message_reactions in the primary 7-field set first', async () => {
    const triedFieldSets: string[] = [];
    mockFetchWithRetry.mockImplementation(async (url: string) => {
      const m = url.match(/subscribed_fields=([^&]+)/);
      const fields = m ? decodeURIComponent(m[1]) : '';
      triedFieldSets.push(fields);
      return {
        ok: true,
        text: async () => JSON.stringify({ success: true }),
      };
    });

    const { InstagramCommentAutomation } = await import('@/lib/services/InstagramCommentAutomation');
    const ok = await InstagramCommentAutomation.subscribeAccountToWebhook('IGAA_tok', '12345');

    expect(ok).toBe(true);
    expect(triedFieldSets[0]).toBe(
      'comments,messages,live_comments,messaging_postbacks,messaging_referral,message_reactions,message_edit'
    );
  });

  it('syncWorkspaceStoryInteractions scans multiple IG accounts, skips self/duplicates, and processes Story reactions + replies', async () => {
    mockConnections.push(
      {
        id: 'conn-1',
        username: 'creator_one',
        platform_user_id: 'ig-1',
        access_token_encrypted: 'enc-1',
        status: 'connected',
      },
      {
        id: 'conn-2',
        username: 'creator_two',
        platform_user_id: 'ig-2',
        access_token_encrypted: 'enc-2',
        status: 'connected',
      }
    );

    mockDecryptToken.mockImplementation(async (enc: string) =>
      enc === 'enc-1' ? 'IGAA_token_1' : 'IGAA_token_2'
    );

    mockExistingLogs.push({ message_id: 'msg-already-logged' });

    const nowIso = new Date().toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/me?fields=')) {
          return {
            ok: true,
            json: async () => ({ id: url.includes('token_1') ? 'ig-1' : 'ig-2' }),
          };
        }
        if (url.includes('/me/subscribed_apps')) {
          return {
            ok: true,
            json: async () => ({
              data: [{ subscribed_fields: ['comments', 'messages', 'messaging_reactions'] }],
            }),
          };
        }
        if (url.includes('/me/conversations') && url.includes('IGAA_token_1')) {
          return {
            ok: true,
            json: async () => ({
              data: [
                {
                  id: 'conv-1',
                  messages: {
                    data: [
                      {
                        id: 'msg-already-logged',
                        from: { id: 'viewer-1', username: 'dup_user' },
                        message: 'Reacted 😍 to your story',
                        created_time: nowIso,
                      },
                      {
                        id: 'msg-reaction-new',
                        from: { id: 'viewer-2', username: 'private_fan' },
                        message: 'Reacted 😍 to your story',
                        story: { id: 'story-abc', link: 'https://ig.com/s/1' },
                        created_time: nowIso,
                      },
                      {
                        id: 'msg-self',
                        from: { id: 'ig-1', username: 'creator_one' },
                        message: 'Reacted ❤️ to your story',
                        story: { id: 'story-abc' },
                        created_time: nowIso,
                      },
                    ],
                  },
                },
              ],
            }),
          };
        }
        if (url.includes('/me/conversations') && url.includes('IGAA_token_2')) {
          return {
            ok: true,
            json: async () => ({
              data: [
                {
                  id: 'conv-2',
                  messages: {
                    data: [
                      {
                        id: 'msg-story-reply-2',
                        from: { id: 'viewer-3', username: 'public_fan' },
                        message: 'Love the new drop!',
                        story: { id: 'story-xyz' },
                        created_time: nowIso,
                      },
                    ],
                  },
                },
              ],
            }),
          };
        }
        return { ok: false, status: 404, text: async () => 'Not found' };
      })
    );

    mockProcessStoryReplyInbound.mockResolvedValue({
      handled: true,
      outcome: 'positive_reaction_sent',
    });

    const { syncWorkspaceStoryInteractions } = await import('../storySync');
    const result = await syncWorkspaceStoryInteractions('ws-1');

    expect(result.ok).toBe(true);
    expect(result.accountsChecked).toBe(2);
    expect(result.storyEventsFound).toBe(3); // dup + reaction + reply (self skipped)
    expect(result.newEventsProcessed).toBe(2);
    expect(result.repliesSent).toBe(2);
    expect(mockProcessStoryReplyInbound).toHaveBeenCalledTimes(2);

    const firstCall = mockProcessStoryReplyInbound.mock.calls[0][0];
    expect(firstCall.dmEvent.messageId).toBe('msg-reaction-new');
    expect(firstCall.dmEvent.text).toBe('😍');
    expect(firstCall.dmEvent.storyId).toBe('story-abc');

    const secondCall = mockProcessStoryReplyInbound.mock.calls[1][0];
    expect(secondCall.dmEvent.messageId).toBe('msg-story-reply-2');
    expect(secondCall.dmEvent.text).toBe('Love the new drop!');
  });
});
