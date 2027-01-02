import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetUser = vi.fn();
const mockVerifyWorkspaceAccess = vi.fn();
const mockSupabaseFrom = vi.fn();
const mockDecryptToken = vi.fn();
const mockGetPageAccessToken = vi.fn();
const mockGetMessengerSenderName = vi.fn();
const mockIsAutomationEnabledServer = vi.fn();

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: () => mockGetUser(),
    },
  }),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
  verifyWorkspaceAccess: (...args: unknown[]) => mockVerifyWorkspaceAccess(...args),
}));

vi.mock('@/lib/feature-flags-server', () => ({
  isAutomationEnabledServer: (...args: unknown[]) => mockIsAutomationEnabledServer(...args),
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/platforms/FacebookAdapter', () => ({
  facebookAdapter: {
    getPageAccessToken: (...args: unknown[]) => mockGetPageAccessToken(...args),
    getMessengerSenderName: (...args: unknown[]) => mockGetMessengerSenderName(...args),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
  },
}));

function makeQueryChain(
  result: { data?: unknown[]; error?: unknown; count?: number | null },
  onUpdate?: (values: unknown) => void
) {
  const filters: Record<string, unknown> = {};
  const chain: Record<string, any> = {};
  for (const method of ['select', 'not', 'order', 'range', 'ilike', 'limit', 'is']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.update = vi.fn((values: unknown) => {
    onUpdate?.(values);
    return chain;
  });
  chain.eq = vi.fn((col: string, val: unknown) => {
    filters[col] = val;
    return chain;
  });
  chain.then = (resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) => {
    const rows = Array.isArray(result.data) ? (result.data as Array<Record<string, unknown>>) : [];
    const filtered = rows.filter((r) => {
      if (filters.flagged_for_review === true && r.flagged_for_review !== true) return false;
      if (filters.escalated === true && r.escalated !== true) return false;
      return true;
    });
    return Promise.resolve({
      data: filtered,
      error: result.error ?? null,
      count: result.count ?? filtered.length,
    }).then(resolve, reject);
  };
  return chain;
}

describe('GET /api/facebook/comments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u-1' } } });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('fb_user_tok');
    mockGetPageAccessToken.mockResolvedValue('fb_page_tok');
    mockGetMessengerSenderName.mockResolvedValue(null);
    mockIsAutomationEnabledServer.mockResolvedValue(true);
  });

  it('merges facebook_comment_logs and facebook_dm_logs newest-first with stats and Messenger fallback name', async () => {
    const commentRows = [
      {
        id: 'cmt-1',
        comment_id: 'fb_cmt_1',
        post_id: 'page_1_post_1',
        comment_text: 'how can i get it?',
        commenter_name: 'Valar Morghulis',
        classification: 'link_request',
        suggested_reply: 'Sent you a DM!',
        auto_replied: true,
        flagged_for_review: false,
        dm_sent: true,
        created_at: '2026-12-18T06:22:40.847Z',
      },
    ];
    const dmRows = [
      {
        id: 'dm-1',
        page_id: '1312602685275570',
        message_id: 'm_1',
        sender_id: '29577146938617426',
        sender_name: null,
        message_text: 'Hey hi',
        classification: 'greeting',
        confidence: 0.99,
        ai_reply: 'Hey! Great to hear from you',
        auto_replied: true,
        delivery_status: 'sent',
        escalated: false,
        reasoning: null,
        created_at: '2026-12-20T06:44:53.128Z',
      },
    ];

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'facebook_comment_logs') return makeQueryChain({ data: commentRows });
      if (table === 'facebook_dm_logs') return makeQueryChain({ data: dmRows });
      return makeQueryChain({ data: [] });
    });

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/facebook/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.comments).toHaveLength(2);
    expect(json.comments[0]).toMatchObject({
      id: 'dm-1',
      item_type: 'dm',
      comment_text: 'Hey hi',
      commenter_name: 'Messenger User (617426)',
      suggested_reply: 'Hey! Great to hear from you',
      classification: 'greeting',
      auto_replied: true,
      dm_sent: true,
      flagged_for_review: false,
    });
    expect(json.comments[1]).toMatchObject({
      id: 'cmt-1',
      item_type: 'comment',
      commenter_name: 'Valar Morghulis',
    });
    expect(json.stats.commentsCount).toBe(1);
    expect(json.stats.dmsCount).toBe(1);
    expect(json.stats.autoReplied).toBe(2);
    expect(json.stats.total).toBe(2);
  });

  it('includes both flagged comments and escalated DMs when flagged=true', async () => {
    const commentRows = [
      {
        id: 'cmt-ok',
        comment_id: 'c_ok',
        comment_text: 'great post',
        classification: 'positive',
        auto_replied: true,
        flagged_for_review: false,
        created_at: '2026-12-20T05:00:00Z',
      },
      {
        id: 'cmt-flag',
        comment_id: 'c_flag',
        comment_text: 'bad product',
        classification: 'negative',
        auto_replied: false,
        flagged_for_review: true,
        created_at: '2026-12-20T06:00:00Z',
      },
    ];
    const dmRows = [
      {
        id: 'dm-esc',
        message_id: 'm_esc',
        sender_id: '999888777666',
        sender_name: 'Alex',
        message_text: 'I need a refund right now',
        classification: 'support',
        ai_reply: null,
        auto_replied: false,
        escalated: true,
        created_at: '2026-12-20T07:00:00Z',
      },
      {
        id: 'dm-ok',
        message_id: 'm_ok',
        sender_id: '111222333444',
        sender_name: 'Sam',
        message_text: 'hi',
        classification: 'greeting',
        ai_reply: 'hello!',
        auto_replied: true,
        escalated: false,
        created_at: '2026-12-20T06:30:00Z',
      },
    ];

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'facebook_comment_logs') return makeQueryChain({ data: commentRows });
      if (table === 'facebook_dm_logs') return makeQueryChain({ data: dmRows });
      return makeQueryChain({ data: [] });
    });

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/facebook/comments?workspaceId=ws-1&flagged=true'));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.comments.map((c: { id: string }) => c.id)).toEqual(['dm-esc', 'cmt-flag']);
    expect(json.comments[0].flagged_for_review).toBe(true);
    expect(json.comments[0].commenter_name).toBe('Alex');
    expect(json.stats.flagged).toBe(2);
  });

  it('backfills missing Messenger sender_name via FacebookAdapter and persists it to facebook_dm_logs', async () => {
    const dmUpdates: unknown[] = [];
    const dmRows = [
      {
        id: 'dm-missing',
        page_id: '1312602685275570',
        message_id: 'm_missing',
        sender_id: '29577146938617426',
        sender_name: null,
        message_text: 'Hey hi',
        classification: 'greeting',
        ai_reply: 'Hello!',
        auto_replied: true,
        escalated: false,
        created_at: '2026-12-20T06:44:53.128Z',
      },
    ];
    const fbConns = [
      {
        id: 'conn-kaaka',
        access_token_encrypted: 'enc_tok',
        scopes: ['fb_page_id:1312602685275570'],
        metadata: { page_id: '1312602685275570' },
      },
    ];

    mockGetMessengerSenderName.mockResolvedValueOnce('Priya Sharma');

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'facebook_dm_logs') return makeQueryChain({ data: dmRows }, (vals) => dmUpdates.push(vals));
      if (table === 'platform_connections') return makeQueryChain({ data: fbConns });
      return makeQueryChain({ data: [] });
    });

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/facebook/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.comments[0].commenter_name).toBe('Priya Sharma');
    expect(mockGetMessengerSenderName).toHaveBeenCalledWith(
      'fb_page_tok',
      '1312602685275570',
      '29577146938617426'
    );
    expect(dmUpdates).toContainEqual({ sender_name: 'Priya Sharma' });
  });

  it('fills a brand-safe fallback reasoning for flagged Messenger DMs with null reasoning while leaving non-flagged rows null', async () => {
    const dmRows = [
      {
        id: 'dm-flagged-null',
        page_id: '1312602685275570',
        message_id: 'm_flagged_null',
        sender_id: '111111222222',
        sender_name: 'Twiha',
        message_text: 'link',
        classification: 'link_request',
        ai_reply: 'SKIP',
        auto_replied: false,
        escalated: true,
        reasoning: null,
        created_at: '2027-01-02T06:28:00.000Z',
      },
      {
        id: 'dm-ok-null',
        page_id: '1312602685275570',
        message_id: 'm_ok_null',
        sender_id: '111111333333',
        sender_name: 'Sam',
        message_text: 'hi',
        classification: 'greeting',
        ai_reply: 'Hey!',
        auto_replied: true,
        escalated: false,
        reasoning: null,
        created_at: '2027-01-02T06:27:00.000Z',
      },
    ];

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'facebook_dm_logs') return makeQueryChain({ data: dmRows });
      return makeQueryChain({ data: [] });
    });

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/facebook/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.comments[0].id).toBe('dm-flagged-null');
    expect(json.comments[0].reasoning).toBe(
      'Routed to your inbox for a personal reply so this conversation gets the best touch.'
    );
    expect(json.comments[1].id).toBe('dm-ok-null');
    expect(json.comments[1].reasoning).toBeNull();
  });
});
