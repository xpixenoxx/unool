import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetUser = vi.fn();
const mockVerifyWorkspaceAccess = vi.fn();
const mockDecryptToken = vi.fn();
const mockGetMediaContext = vi.fn();
const mockSupabaseFrom = vi.fn();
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

vi.mock('@/lib/platforms/ThreadsAdapter', () => ({
  threadsAdapter: {
    getMediaContext: (...args: unknown[]) => mockGetMediaContext(...args),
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

function setupMocks(opts: {
  replyRows: Array<Record<string, unknown>>;
  platformPostRows?: Array<{ platform_post_id: string; platform_url: string | null }>;
  connectionRow?: { access_token_encrypted: string } | null;
}) {
  mockSupabaseFrom.mockImplementation((table: string) => {
    if (table === 'threads_reply_logs') {
      return {
        select: vi.fn((_cols: string, selectOpts?: { count?: string }) => {
          if (selectOpts?.count === 'exact') {
            return {
              eq: vi.fn().mockReturnThis(),
              not: vi.fn().mockReturnThis(),
              order: vi.fn().mockReturnThis(),
              ilike: vi.fn().mockReturnThis(),
              range: vi.fn().mockResolvedValue({
                data: opts.replyRows,
                error: null,
                count: opts.replyRows.length,
              }),
            };
          }
          return {
            eq: vi.fn().mockReturnThis(),
            not: vi.fn().mockResolvedValue({
              data: opts.replyRows,
              error: null,
            }),
          };
        }),
      };
    }

    if (table === 'platform_posts') {
      return {
        select: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        not: vi.fn().mockResolvedValue({
          data: opts.platformPostRows || [],
          error: null,
        }),
      };
    }

    if (table === 'platform_connections') {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({
          data: opts.connectionRow ?? { access_token_encrypted: 'enc_th_tok' },
          error: null,
        }),
      };
    }

    return {};
  });
}

describe('GET /api/threads/comments permalink resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockDecryptToken.mockResolvedValue('th_access_token');
    mockGetMediaContext.mockResolvedValue(null);
    mockIsAutomationEnabledServer.mockResolvedValue(true);
  });

  it('resolves permalink directly from platform_posts.platform_url without calling Threads API', async () => {
    setupMocks({
      replyRows: [
        {
          id: 'log-1',
          reply_id: 'reply_111',
          post_id: '18206964739377565',
          reply_text: 'So stupid',
          classification: 'negative',
          flagged_for_review: true,
          auto_replied: false,
          event_type: 'reply',
        },
      ],
      platformPostRows: [
        {
          platform_post_id: '18206964739377565',
          platform_url: 'https://www.threads.com/@dino_saur2926/post/DhHnoTkjaaU',
        },
      ],
    });

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/threads/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.comments[0].permalink).toBe('https://www.threads.com/@dino_saur2926/post/DhHnoTkjaaU');
    expect(mockGetMediaContext).not.toHaveBeenCalled();
  });

  it('falls back to threadsAdapter.getMediaContext when platform_posts has no row', async () => {
    setupMocks({
      replyRows: [
        {
          id: 'log-2',
          reply_id: 'mention_222',
          post_id: 'alice_post_999',
          reply_text: '@dino_saur2926 thoughts?',
          classification: 'question',
          flagged_for_review: true,
          auto_replied: false,
          event_type: 'mention',
        },
      ],
      platformPostRows: [],
    });

    mockGetMediaContext.mockResolvedValueOnce({
      id: 'mention_222',
      permalink: 'https://www.threads.com/@alice/post/AbCdEf123',
    });

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/threads/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.comments[0].permalink).toBe('https://www.threads.com/@alice/post/AbCdEf123');
    expect(mockGetMediaContext).toHaveBeenCalledWith('th_access_token', 'mention_222');
  });

  it('returns permalink: null gracefully when neither DB nor Threads API has a permalink', async () => {
    setupMocks({
      replyRows: [
        {
          id: 'log-3',
          reply_id: 'reply_333',
          post_id: '18206964739377565',
          reply_text: 'Unreachable post comment',
          classification: 'negative',
          flagged_for_review: true,
          auto_replied: false,
          event_type: 'reply',
        },
      ],
      platformPostRows: [],
    });

    mockGetMediaContext.mockResolvedValue(null);

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/threads/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.comments[0].permalink).toBeNull();
  });

  it('returns non-numeric replier_id as replier_username without calling Threads API when permalink is in DB', async () => {
    setupMocks({
      replyRows: [
        {
          id: 'log-4',
          reply_id: 'reply_444',
          post_id: '18206964739377565',
          replier_id: '@swiha_sri',
          reply_text: 'Nice post!',
          classification: 'positive',
          flagged_for_review: false,
          auto_replied: true,
          event_type: 'reply',
        },
      ],
      platformPostRows: [
        {
          platform_post_id: '18206964739377565',
          platform_url: 'https://www.threads.com/@dino_saur2926/post/DhHnoTkjaaU',
        },
      ],
    });

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/threads/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.comments[0].replier_username).toBe('swiha_sri');
    expect(mockGetMediaContext).not.toHaveBeenCalled();
  });

  it('does not treat numeric replier_id as username and enriches it from getMediaContext fallback', async () => {
    setupMocks({
      replyRows: [
        {
          id: 'log-5',
          reply_id: 'reply_555',
          post_id: 'missing_post_1',
          replier_id: '987654321',
          reply_text: 'How does this work?',
          classification: 'question',
          flagged_for_review: true,
          auto_replied: false,
          event_type: 'mention',
        },
        {
          id: 'log-6',
          reply_id: 'reply_666',
          post_id: 'missing_post_2',
          replier_id: '123456789',
          reply_text: 'Check this',
          classification: 'unrelated',
          flagged_for_review: false,
          auto_replied: false,
          event_type: 'reply',
        },
      ],
      platformPostRows: [],
    });

    mockGetMediaContext
      .mockResolvedValueOnce({
        id: 'reply_555',
        username: 'alice_threads',
        permalink: 'https://www.threads.com/@alice_threads/post/XyZ123',
      })
      .mockResolvedValueOnce(null);

    const { GET } = await import('../route');
    const res = await GET(new NextRequest('http://localhost:3000/api/threads/comments?workspaceId=ws-1'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.comments[0].replier_username).toBe('alice_threads');
    expect(json.comments[0].permalink).toBe('https://www.threads.com/@alice_threads/post/XyZ123');
    expect(json.comments[1].replier_username).toBeNull();
  });
});
