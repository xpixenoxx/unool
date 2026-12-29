import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockFindById,
  mockFindVariantsByPostId,
  mockFindVariantById,
  mockUpdateVariant,
  mockClaimForPublishing,
  mockClaimVariantForPublishing,
  mockUpdateStatus,
  mockPublishToAllPlatforms,
  mockPublishPost,
  mockEnqueueScheduledPublishTask,
  mockPostFirstComment,
  mockDecryptToken,
  mockFrom,
  mockReceiverVerify,
} = vi.hoisted(() => ({
  mockFindById: vi.fn(),
  mockFindVariantsByPostId: vi.fn(),
  mockFindVariantById: vi.fn(),
  mockUpdateVariant: vi.fn(),
  mockClaimForPublishing: vi.fn(),
  mockClaimVariantForPublishing: vi.fn(),
  mockUpdateStatus: vi.fn(),
  mockPublishToAllPlatforms: vi.fn(),
  mockPublishPost: vi.fn(),
  mockEnqueueScheduledPublishTask: vi.fn(),
  mockPostFirstComment: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockFrom: vi.fn(),
  mockReceiverVerify: vi.fn(),
}));

vi.mock('@/lib/repositories/supabase/SupabasePostRepository', () => ({
  SupabasePostRepository: vi.fn().mockImplementation(() => ({
    findById: mockFindById,
    findVariantsByPostId: mockFindVariantsByPostId,
    findVariantById: mockFindVariantById,
    updateVariant: mockUpdateVariant,
    claimForPublishing: mockClaimForPublishing,
    claimVariantForPublishing: mockClaimVariantForPublishing,
    updateStatus: mockUpdateStatus,
  })),
}));

vi.mock('@/lib/platforms/firstComment', () => ({
  postFirstComment: (...args: unknown[]) => mockPostFirstComment(...args),
}));

vi.mock('@/lib/crypto/encryption', () => ({
  decryptToken: (...args: unknown[]) => mockDecryptToken(...args),
}));

vi.mock('@/lib/services/PublishService', () => ({
  publishService: {
    publishToAllPlatforms: mockPublishToAllPlatforms,
    publishPost: mockPublishPost,
  },
}));

vi.mock('@/lib/services/QueueService', () => ({
  queueService: {
    enqueueScheduledPublishTask: mockEnqueueScheduledPublishTask,
  },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn().mockImplementation(() => ({
    from: mockFrom,
  })),
}));

vi.mock('@upstash/qstash', () => ({
  Receiver: vi.fn().mockImplementation(() => ({
    verify: mockReceiverVerify,
  })),
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    QSTASH_CURRENT_SIGNING_KEY: undefined,
    QSTASH_NEXT_SIGNING_KEY: undefined,
    NEXT_PUBLIC_APP_URL: 'https://app.unool.co',
    SUPABASE_URL: 'https://supabase.local',
    SUPABASE_SERVICE_ROLE_KEY: 'test-key',
  },
}));

import { POST } from '../route';

describe('/api/webhooks/qstash/publish route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClaimForPublishing.mockResolvedValue({ id: 'claimed' });
    mockClaimVariantForPublishing.mockResolvedValue({ id: 'claimed-var' });
    mockFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: { settings: {} } }),
        }),
      }),
    });
  });

  it('skips scheduled dispatch if post is already published (delayed QStash defense)', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-1',
      workspaceId: 'ws-1',
      status: 'published',
    });

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'post-1',
        workspaceId: 'ws-1',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe('already_published');
    expect(mockPublishToAllPlatforms).not.toHaveBeenCalled();
  });

  it('skips publish if workspace queue is on hold', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-1',
      workspaceId: 'ws-1',
      status: 'scheduled',
    });

    const futureHold = new Date(Date.now() + 3600_000).toISOString();
    mockFrom.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({
            data: { settings: { queue_held_until: futureHold } },
          }),
        }),
      }),
    });

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'post-1',
        workspaceId: 'ws-1',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe('queue_held');
    expect(mockPublishToAllPlatforms).not.toHaveBeenCalled();
  });

  it('publishes scheduled flight plan post and enqueues first-comments for published variants', async () => {
    mockFindById.mockResolvedValue({
      id: 'flightplan-post-1',
      workspaceId: 'ws-1',
      status: 'scheduled',
    });

    mockPublishToAllPlatforms.mockResolvedValue({
      instagram: { success: true, platformPostId: 'ig-post-99' },
      x: { success: true, platformPostId: 'x-post-88' },
    });

    mockFindVariantsByPostId.mockResolvedValue([
      {
        id: 'var-ig',
        postId: 'flightplan-post-1',
        platform: 'instagram',
        status: 'published',
        platformPostId: 'ig-post-99',
        autoFirstComment: 'Check bio link for details!',
      },
      {
        id: 'var-x',
        postId: 'flightplan-post-1',
        platform: 'x',
        status: 'published',
        platformPostId: 'x-post-88',
        autoFirstComment: null,
      },
    ]);

    mockEnqueueScheduledPublishTask.mockResolvedValue('msg-fc-1');

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'flightplan-post-1',
        workspaceId: 'ws-1',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(mockPublishToAllPlatforms).toHaveBeenCalledWith('flightplan-post-1', 'ws-1');

    // Verify first-comment was enqueued ONLY for the variant with autoFirstComment (never firstCommentHint)
    expect(mockEnqueueScheduledPublishTask).toHaveBeenCalledTimes(1);
    expect(mockEnqueueScheduledPublishTask).toHaveBeenCalledWith(
      expect.objectContaining({
        postId: 'flightplan-post-1',
        workspaceId: 'ws-1',
        variantId: 'first-comment:var-ig:ig-post-99',
        autoFirstComment: 'Check bio link for details!',
      })
    );
  });

  it('does NOT auto-post unapproved firstCommentHint when autoFirstComment is null (BUG-02)', async () => {
    mockFindById.mockResolvedValue({
      id: 'flightplan-post-2',
      workspaceId: 'ws-1',
      status: 'scheduled',
    });

    mockPublishToAllPlatforms.mockResolvedValue({
      linkedin: { success: true, platformPostId: 'li-post-77' },
    });

    mockFindVariantsByPostId.mockResolvedValue([
      {
        id: 'var-li',
        postId: 'flightplan-post-2',
        platform: 'linkedin',
        status: 'published',
        platformPostId: 'li-post-77',
        autoFirstComment: null,
        firstCommentHint: 'Unapproved AI hint that must not be posted',
      },
    ]);

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'flightplan-post-2',
        workspaceId: 'ws-1',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockEnqueueScheduledPublishTask).not.toHaveBeenCalled();
  });

  it('skips scheduled publish if atomic claimForPublishing is lost to a concurrent worker (BUG-16)', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-race-1',
      workspaceId: 'ws-1',
      status: 'scheduled',
    });
    mockClaimForPublishing.mockResolvedValueOnce(null);

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'post-race-1',
        workspaceId: 'ws-1',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe('already_claimed');
    expect(mockPublishToAllPlatforms).not.toHaveBeenCalled();
  });

  it('returns HTTP 502 on transient platform failure so QStash retries work (BUG-17)', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-transient-fail',
      workspaceId: 'ws-1',
      status: 'scheduled',
    });
    mockPublishToAllPlatforms.mockResolvedValue({
      linkedin: { success: false, error: '503 Service Unavailable from LinkedIn API' },
    });
    mockFindVariantsByPostId.mockResolvedValue([]);

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'post-transient-fail',
        workspaceId: 'ws-1',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.retryable).toBe(true);
  });

  it('returns HTTP 200 (no retry) when failure is permanent (e.g. No active connection)', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-perm-fail',
      workspaceId: 'ws-1',
      status: 'scheduled',
    });
    mockPublishToAllPlatforms.mockResolvedValue({
      linkedin: {
        success: false,
        error: 'No active connection for linkedin. Please connect this platform in settings.',
      },
    });
    mockFindVariantsByPostId.mockResolvedValue([]);

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'post-perm-fail',
        workspaceId: 'ws-1',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(false);
  });

  it('executes delayed first-comment even when isScheduled=true and post.status is already published', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-fc-1',
      workspaceId: 'ws-1',
      status: 'published',
    });
    mockFindVariantById.mockResolvedValue({
      id: 'var-ig-1',
      postId: 'post-fc-1',
      platform: 'instagram',
      platformConnectionId: 'conn-ig-1',
      platformMetadata: {},
    });
    mockUpdateVariant.mockResolvedValue({});
    mockDecryptToken.mockResolvedValue('IGAA_VALID_TOKEN');
    mockPostFirstComment.mockResolvedValue({ commentId: 'ig_comment_999' });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'platform_connections') {
        const chain: any = {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue({
            data: [
              {
                id: 'conn-ig-1',
                platform_user_id: 'ig_user_1',
                access_token_encrypted: 'enc_ig_tok',
                metadata: { auth_method: 'instagram_login' },
              },
            ],
          }),
        };
        return chain;
      }
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: { settings: {} } }),
          }),
        }),
      };
    });

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'post-fc-1',
        workspaceId: 'ws-1',
        variantId: 'first-comment:var-ig-1:1800123456789',
        autoFirstComment: 'Link in bio!',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.firstComment).toBe(true);
    expect(body.commentId).toBe('ig_comment_999');
    expect(mockPostFirstComment).toHaveBeenCalledWith(
      'IGAA_VALID_TOKEN',
      '1800123456789',
      'Link in bio!',
      'instagram',
      { platformUserId: 'ig_user_1', authMethod: 'instagram_login' }
    );
    expect(mockUpdateVariant).toHaveBeenCalledWith(
      'var-ig-1',
      expect.objectContaining({
        platformMetadata: expect.objectContaining({
          firstCommentExecution: expect.objectContaining({
            status: 'posted',
            commentId: 'ig_comment_999',
          }),
        }),
      })
    );
  });

  it('skips duplicate QStash first-comment retry when already posted', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-fc-dup',
      workspaceId: 'ws-1',
      status: 'published',
    });
    mockFindVariantById.mockResolvedValue({
      id: 'var-ig-dup',
      postId: 'post-fc-dup',
      platform: 'instagram',
      platformMetadata: {
        firstCommentExecution: { status: 'posted', commentId: 'ig_cmt_done' },
      },
    });

    const req = new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
      method: 'POST',
      body: JSON.stringify({
        postId: 'post-fc-dup',
        workspaceId: 'ws-1',
        variantId: 'first-comment:var-ig-dup:1800123456789',
        autoFirstComment: 'Link in bio!',
        isScheduled: true,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe('already_posted');
    expect(mockPostFirstComment).not.toHaveBeenCalled();
  });

  it('returns HTTP 502 on transient Meta propagation error and 200 on permanent error', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-fc-err',
      workspaceId: 'ws-1',
      status: 'published',
    });
    mockFindVariantById.mockResolvedValue({
      id: 'var-ig-err',
      postId: 'post-fc-err',
      platform: 'instagram',
      platformConnectionId: 'conn-ig-1',
      platformMetadata: {},
    });
    mockUpdateVariant.mockResolvedValue({});
    mockDecryptToken.mockResolvedValue('IGAA_VALID_TOKEN');
    mockFrom.mockImplementation((table: string) => {
      if (table === 'platform_connections') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue({
            data: [
              {
                id: 'conn-ig-1',
                platform_user_id: 'ig_user_1',
                access_token_encrypted: 'enc_ig_tok',
                metadata: { auth_method: 'instagram_login' },
              },
            ],
          }),
        };
      }
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: { settings: {} } }),
          }),
        }),
      };
    });

    // Transient error -> 502 so QStash retries
    mockPostFirstComment.mockRejectedValueOnce(new Error('Media not found or does not exist yet'));
    const transientRes = await POST(
      new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
        method: 'POST',
        body: JSON.stringify({
          postId: 'post-fc-err',
          workspaceId: 'ws-1',
          variantId: 'first-comment:var-ig-err:1800123456789',
          autoFirstComment: 'Check link!',
          isScheduled: true,
        }),
      })
    );
    expect(transientRes.status).toBe(502);
    const transientBody = await transientRes.json();
    expect(transientBody.retryable).toBe(true);

    // Permanent permission error -> 200 (no retry) and records failed state
    mockPostFirstComment.mockRejectedValueOnce(new Error('First comment failed (403): Insufficient permissions'));
    const permRes = await POST(
      new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
        method: 'POST',
        body: JSON.stringify({
          postId: 'post-fc-err',
          workspaceId: 'ws-1',
          variantId: 'first-comment:var-ig-err:1800123456789',
          autoFirstComment: 'Check link!',
          isScheduled: true,
        }),
      })
    );
    expect(permRes.status).toBe(200);
    const permBody = await permRes.json();
    expect(permBody.success).toBe(false);
    expect(mockUpdateVariant).toHaveBeenLastCalledWith(
      'var-ig-err',
      expect.objectContaining({
        platformMetadata: expect.objectContaining({
          firstCommentExecution: expect.objectContaining({
            status: 'failed',
            error: expect.stringContaining('Insufficient permissions'),
          }),
        }),
      })
    );
  });

  it('runs immediate single-variant fan-out without claimVariantForPublishing and reconciles parent post', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-fanout-1',
      workspaceId: 'ws-1',
      status: 'publishing',
    });
    mockFindVariantById.mockResolvedValue({
      id: 'var-1',
      postId: 'post-fanout-1',
      platform: 'discord',
      platformConnectionId: 'conn-1',
      status: 'publishing',
    });
    mockPublishPost.mockResolvedValue({
      ok: true,
      value: { success: true, platformPostId: 'disc-123' },
    });
    mockFindVariantsByPostId.mockResolvedValue([
      { id: 'var-1', status: 'published' },
      { id: 'var-2', status: 'published' },
    ]);

    const res = await POST(
      new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
        method: 'POST',
        body: JSON.stringify({
          postId: 'post-fanout-1',
          workspaceId: 'ws-1',
          variantId: 'var-1',
          isScheduled: false,
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(mockClaimVariantForPublishing).not.toHaveBeenCalled();
    expect(mockPublishPost).toHaveBeenCalledWith(
      expect.objectContaining({
        postVariantId: 'var-1',
        platform: 'discord',
        platformConnectionId: 'conn-1',
        workspaceId: 'ws-1',
      })
    );
    expect(mockUpdateStatus).toHaveBeenCalledWith('post-fanout-1', 'published');
  });

  it('skips duplicate immediate retry when variant is already published', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-dup-1',
      workspaceId: 'ws-1',
      status: 'publishing',
    });
    mockFindVariantById.mockResolvedValue({
      id: 'var-dup-1',
      postId: 'post-dup-1',
      platform: 'telegram',
      status: 'published',
    });

    const res = await POST(
      new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
        method: 'POST',
        body: JSON.stringify({
          postId: 'post-dup-1',
          workspaceId: 'ws-1',
          variantId: 'var-dup-1',
          isScheduled: false,
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ skipped: true, reason: 'already_published' });
    expect(mockPublishPost).not.toHaveBeenCalled();
  });

  it('returns HTTP 200 pending:true (not 502) when single-variant media processing is handed off to QStash continuation', async () => {
    mockFindById.mockResolvedValue({
      id: 'post-cont-1',
      workspaceId: 'ws-1',
      status: 'publishing',
    });
    mockFindVariantById.mockResolvedValue({
      id: 'var-pin-1',
      postId: 'post-cont-1',
      platform: 'pinterest',
      status: 'publishing',
    });
    mockPublishPost.mockResolvedValue({
      ok: true,
      value: { success: false, pending: true, postVariantId: 'var-pin-1' },
    });
    mockFindVariantsByPostId.mockResolvedValue([
      { id: 'var-pin-1', status: 'publishing' },
      { id: 'var-tg-1', status: 'published' },
    ]);

    const res = await POST(
      new NextRequest('https://app.unool.co/api/webhooks/qstash/publish', {
        method: 'POST',
        body: JSON.stringify({
          postId: 'post-cont-1',
          workspaceId: 'ws-1',
          variantId: 'var-pin-1',
          isScheduled: false,
        }),
      })
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ success: true, pending: true });
    expect(mockUpdateStatus).not.toHaveBeenCalled();
  });
});
