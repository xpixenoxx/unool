import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { ContentGuard } from '@/lib/ai/ContentGuard';

const mocks = vi.hoisted(() => ({
  getCurrentAuth: vi.fn(),
  findByWorkspaceIdProfile: vi.fn(),
  createProfile: vi.fn(),
  findByWorkspaceIdPlatforms: vi.fn(),
  createPost: vi.fn(),
  updatePostStatus: vi.fn(),
  createVariant: vi.fn(),
  optimizeMediaForPlatform: vi.fn(),
  publishToAllPlatforms: vi.fn(),
}));

vi.mock('@/lib/auth/server', () => ({
  getCurrentAuth: mocks.getCurrentAuth,
}));

vi.mock('@/lib/middleware/plan-enforcement-middleware', () => ({
  planEnforcement: {
    createPost: (req: NextRequest, handler: (r: NextRequest) => Promise<Response>) => handler(req),
  },
}));

vi.mock('@/lib/repositories/supabase/SupabaseProfileRepository', () => ({
  SupabaseProfileRepository: class {
    findByWorkspaceId = mocks.findByWorkspaceIdProfile;
    create = mocks.createProfile;
  },
}));

vi.mock('@/lib/repositories/supabase/SupabasePlatformRepository', () => ({
  SupabasePlatformRepository: class {
    findByWorkspaceId = mocks.findByWorkspaceIdPlatforms;
  },
}));

vi.mock('@/lib/repositories/supabase/SupabasePostRepository', () => ({
  SupabasePostRepository: class {
    create = mocks.createPost;
    updateStatus = mocks.updatePostStatus;
    createVariant = mocks.createVariant;
    findById = vi.fn();
    update = vi.fn();
  },
}));

vi.mock('@/lib/media/ImageOptimizer', () => ({
  optimizeMediaForPlatform: mocks.optimizeMediaForPlatform,
}));

vi.mock('@/lib/services/PublishService', () => ({
  publishService: {
    publishToAllPlatforms: mocks.publishToAllPlatforms,
  },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    QSTASH_TOKEN: '',
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: vi.fn(),
  },
}));

import { POST } from '../route';

describe('Quick Broadcast API — captionless media-only publishing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentAuth.mockResolvedValue({ userId: 'u-1', workspaceId: 'ws-1' });
    mocks.findByWorkspaceIdProfile.mockResolvedValue({
      id: 'prof-1',
      workspaceId: 'ws-1',
      studioProfile: null,
    });
    mocks.findByWorkspaceIdPlatforms.mockResolvedValue([
      { id: 'conn-ig', platform: 'instagram', status: 'connected' },
      { id: 'conn-fb', platform: 'facebook', status: 'connected' },
      { id: 'conn-th', platform: 'threads', status: 'connected' },
    ]);
    mocks.createPost.mockResolvedValue({ id: 'post-media-1', workspaceId: 'ws-1' });
    mocks.updatePostStatus.mockResolvedValue(undefined);
    mocks.createVariant.mockImplementation(async (v: any) => ({ id: `var-${v.platform}`, ...v }));
    mocks.optimizeMediaForPlatform.mockImplementation(async (m: any) => m);
    mocks.publishToAllPlatforms.mockResolvedValue({});
  });

  it('allows ContentGuard.validateForBroadcast with empty text only when allowEmpty is true', () => {
    const blocked = ContentGuard.validateForBroadcast('   ', { route: 'composer/broadcast' });
    expect(blocked.safe).toBe(false);

    const allowed = ContentGuard.validateForBroadcast('   ', {
      route: 'composer/broadcast',
      allowEmpty: true,
    });
    expect(allowed.safe).toBe(true);
    if (allowed.safe) {
      expect(allowed.sanitizedContent).toBe('');
    }
  });

  it('rejects requests with neither text nor media', async () => {
    const req = new NextRequest('http://localhost:3000/api/composer/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '   ',
        mediaItems: [],
        selectedTargets: [{ platform: 'instagram', platformConnectionId: 'conn-ig' }],
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(400);
    expect(data.error).toBe('Content or media is required');
    expect(mocks.createPost).not.toHaveBeenCalled();
  });

  it('publishes an image post with an empty description', async () => {
    const req = new NextRequest('http://localhost:3000/api/composer/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: '',
        mediaItems: [{ url: 'https://cdn.example.com/photo.jpg', type: 'image' }],
        selectedTargets: [
          { platform: 'instagram', platformConnectionId: 'conn-ig' },
          { platform: 'facebook', platformConnectionId: 'conn-fb' },
        ],
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ success: true, postId: 'post-media-1' });
    expect(mocks.createPost).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '',
        adaptationPromptVersion: 'direct-broadcast',
      })
    );
    expect(mocks.createVariant).toHaveBeenCalledTimes(2);
    expect(mocks.createVariant).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'instagram',
        adaptedContent: '',
        characterCount: 0,
        status: 'publishing',
        mediaUrls: [{ url: 'https://cdn.example.com/photo.jpg', type: 'image' }],
      })
    );
  });

  it('publishes a video post with an omitted description', async () => {
    const req = new NextRequest('http://localhost:3000/api/composer/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaItems: [{ url: 'https://cdn.example.com/reel.mp4', type: 'video' }],
        selectedTargets: [{ platform: 'instagram', platformConnectionId: 'conn-ig' }],
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ success: true, postId: 'post-media-1' });
    expect(mocks.createVariant).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'instagram',
        adaptedContent: '',
        mediaUrls: [{ url: 'https://cdn.example.com/reel.mp4', type: 'video' }],
      })
    );
  });

  it('broadcasts a video post to Threads with publishing status and no error', async () => {
    const req = new NextRequest('http://localhost:3000/api/composer/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Threads video launch',
        mediaItems: [{ url: 'https://cdn.example.com/clip.mp4', type: 'video' }],
        selectedTargets: [{ platform: 'threads', platformConnectionId: 'conn-th' }],
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ success: true, postId: 'post-media-1' });
    expect(mocks.createVariant).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'threads',
        status: 'publishing',
        error: null,
        mediaUrls: [{ url: 'https://cdn.example.com/clip.mp4', type: 'video' }],
      })
    );
  });

  it('attaches brandMaterialsSlug to Instagram, Facebook, and Threads variants only', async () => {
    mocks.findByWorkspaceIdPlatforms.mockResolvedValue([
      { id: 'conn-ig', platform: 'instagram', status: 'connected' },
      { id: 'conn-fb', platform: 'facebook', status: 'connected' },
      { id: 'conn-th', platform: 'threads', status: 'connected' },
      { id: 'conn-li', platform: 'linkedin', status: 'connected' },
    ]);

    const req = new NextRequest('http://localhost:3000/api/composer/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: 'Cross-platform launch with brand page',
        brandMaterialsSlug: 'Launch-Kit',
        selectedTargets: [
          { platform: 'instagram', platformConnectionId: 'conn-ig' },
          { platform: 'facebook', platformConnectionId: 'conn-fb' },
          { platform: 'threads', platformConnectionId: 'conn-th' },
          { platform: 'linkedin', platformConnectionId: 'conn-li' },
        ],
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);

    for (const metaPlatform of ['instagram', 'facebook', 'threads']) {
      expect(mocks.createVariant).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: metaPlatform,
          platformMetadata: { brandMaterialsSlug: 'launch-kit' },
        })
      );
    }

    const linkedinCall = mocks.createVariant.mock.calls.find(
      (call: any[]) => call[0]?.platform === 'linkedin'
    );
    expect(linkedinCall).toBeTruthy();
    expect(linkedinCall![0].platformMetadata).toBeUndefined();
  });
});
