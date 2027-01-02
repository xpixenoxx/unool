import { describe, it, expect, vi, beforeEach } from 'vitest';

const { state } = vi.hoisted(() => ({
  state: {
    profilesByWorkspace: [] as any[],
    profilesByUser: [] as any[],
    brandPages: [] as any[],
    igCommentLogs: [] as any[],
    fbCommentLogs: [] as any[],
    updatedPayloads: [] as Array<{ table: string; data: any }>,
    rpcMock: null as ((fn: string, args: Record<string, any>) => Promise<{ data: any; error: any }>) | null,
    casConflictAttempts: 0,
    selectCallCount: 0,
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/config/schema', () => ({
  config: {
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test_service_key',
  },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: (fn: string, args: Record<string, any>) => {
      if (state.rpcMock) {
        return state.rpcMock(fn, args);
      }
      return Promise.resolve({
        data: null,
        error: { code: '42883', message: 'function does not exist' },
      });
    },
    from: (table: string) => {
      let filterCol = '';
      let isUpdate = false;
      let hasUpdatedAtEq = false;
      const chain: any = {
        select: () => {
          if (isUpdate && table === 'brand_materials_pages' && hasUpdatedAtEq) {
            if (state.casConflictAttempts > 0) {
              state.casConflictAttempts -= 1;
              return Promise.resolve({ data: [], error: null });
            }
            return Promise.resolve({ data: [{ id: state.brandPages[0]?.id ?? 'page_1' }], error: null });
          }
          state.selectCallCount += 1;
          return chain;
        },
        eq: (col: string) => {
          if (col === 'workspace_id' || col === 'user_id') {
            filterCol = col;
          }
          if (isUpdate && col === 'updated_at') {
            hasUpdatedAtEq = true;
          }
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => {
          const row = table === 'brand_materials_pages' ? (state.brandPages[0] ?? null) : null;
          return Promise.resolve({ data: row, error: null });
        },
        update: (data: any) => {
          isUpdate = true;
          state.updatedPayloads.push({ table, data });
          return chain;
        },
        then: (resolve: (v: any) => any, reject?: (e: any) => any) => {
          if (isUpdate) {
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          let data: any[] = [];
          if (table === 'profiles') {
            data = filterCol === 'user_id' ? state.profilesByUser : state.profilesByWorkspace;
          } else if (table === 'brand_materials_pages') {
            data = state.brandPages;
          } else if (table === 'instagram_comment_logs') {
            data = state.igCommentLogs;
          } else if (table === 'facebook_comment_logs') {
            data = state.fbCommentLogs;
          }
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  }),
}));

import {
  buildPostResourceDmMessage,
  buildPromotionalSubdomainUrl,
  buildSubdomainDeliveryUrl,
  hasCommenterReceivedPostResourceDm,
  isValidUnoolSubdomainUrl,
  linkPublishedMediaToBrandMaterialsPage,
  resolveCreatorDeliveryLink,
  resolvePostAttachedResource,
  resolveWorkspaceSubdomainUrl,
  rewriteStaleUnoolSubdomainUrl,
  rewriteStaleUnoolSubdomainsInText,
  supportsBrandMaterialsAutoLink,
} from '../linkResolver';

describe('linkResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.profilesByWorkspace = [];
    state.profilesByUser = [];
    state.brandPages = [];
    state.igCommentLogs = [];
    state.fbCommentLogs = [];
    state.updatedPayloads = [];
    state.rpcMock = null;
    state.casConflictAttempts = 0;
    state.selectCallCount = 0;
  });

  it('builds root URL for showcase slug and path URL for named slugs', () => {
    expect(buildSubdomainDeliveryUrl('@CreatorHub', 'showcase')).toBe('https://creatorhub.unool.co/');
    expect(buildSubdomainDeliveryUrl('creatorhub', '/vip-kit')).toBe('https://creatorhub.unool.co/vip-kit');
    expect(buildSubdomainDeliveryUrl('creatorhub', 'page')).toBe('https://creatorhub.unool.co/page');
  });

  it('prioritizes post-linked brand_materials_pages over configured link_url', async () => {
    state.profilesByWorkspace = [{ subdomain: 'creatorhub', deleted_at: null }];
    state.brandPages = [
      {
        slug: 'reel-pack',
        theme: { linked_posts: [{ id: 'media_reel_99' }] },
        is_published: true,
      },
    ];

    const url = await resolveCreatorDeliveryLink('ws_1', {
      configuredLinkUrl: 'https://custom.example.com/default',
      mediaId: 'media_reel_99',
    });

    expect(url).toBe('https://creatorhub.unool.co/reel-pack');
  });

  it('falls back from empty configured link_url to workspace subdomain + latest published page slug', async () => {
    state.profilesByWorkspace = [{ subdomain: 'studiox', deleted_at: null }];
    state.brandPages = [
      {
        slug: 'starter-guide',
        theme: {},
        is_published: true,
      },
    ];

    const url = await resolveCreatorDeliveryLink('ws_1', {
      configuredLinkUrl: '',
      brandUsername: 'studio.official', // has dot, must NOT be used as DNS subdomain
    });

    expect(url).toBe('https://studiox.unool.co/starter-guide');
  });

  it('never falls back to bare https://unool.co when neither configured link nor subdomain/CTA exists', async () => {
    const url = await resolveCreatorDeliveryLink('ws_empty', {
      brandUsername: 'dotted.ig.handle',
    });

    expect(url).toBeUndefined();
  });

  it('rewriteStaleUnoolSubdomainUrl rewrites stale creator subdomains and preserves external/reserved URLs', () => {
    expect(
      rewriteStaleUnoolSubdomainUrl('https://usha.unool.co/hey-checkout-this-shirt-and-co', 'newname')
    ).toBe('https://newname.unool.co/hey-checkout-this-shirt-and-co');
    expect(rewriteStaleUnoolSubdomainUrl('https://shop.example.com/item', 'newname')).toBe(
      'https://shop.example.com/item'
    );
    expect(rewriteStaleUnoolSubdomainUrl('https://app.unool.co/dashboard', 'newname')).toBe(
      'https://app.unool.co/dashboard'
    );
    expect(rewriteStaleUnoolSubdomainUrl('https://www.unool.co/', 'newname')).toBe(
      'https://www.unool.co/'
    );
  });

  it('resolveCreatorDeliveryLink automatically rewrites a stale configured *.unool.co link to the active subdomain', async () => {
    state.profilesByWorkspace = [{ subdomain: 'newname', deleted_at: null }];

    const url = await resolveCreatorDeliveryLink('ws_1', {
      configuredLinkUrl: 'https://usha.unool.co/hey-checkout-this-shirt-and-co',
    });

    expect(url).toBe('https://newname.unool.co/hey-checkout-this-shirt-and-co');
  });

  it('rewriteStaleUnoolSubdomainsInText rewrites stale embedded creator links while preserving reserved/external URLs', () => {
    const input =
      'Check https://usha.unool.co/shirt and also https://app.unool.co/dashboard or https://example.com/p!';
    expect(rewriteStaleUnoolSubdomainsInText(input, 'newname')).toBe(
      'Check https://newname.unool.co/shirt and also https://app.unool.co/dashboard or https://example.com/p!'
    );
  });

  it('buildPromotionalSubdomainUrl builds canonical root URL and rejects reserved/invalid labels', () => {
    expect(buildPromotionalSubdomainUrl('@MyBrand')).toBe('https://mybrand.unool.co');
    expect(buildPromotionalSubdomainUrl('studio-1')).toBe('https://studio-1.unool.co');
    expect(buildPromotionalSubdomainUrl('www')).toBeUndefined();
    expect(buildPromotionalSubdomainUrl('app')).toBeUndefined();
    expect(buildPromotionalSubdomainUrl('api')).toBeUndefined();
    expect(buildPromotionalSubdomainUrl('dotted.handle')).toBeUndefined();
    expect(buildPromotionalSubdomainUrl('')).toBeUndefined();
    expect(buildPromotionalSubdomainUrl('-bad')).toBeUndefined();
  });

  it('isValidUnoolSubdomainUrl strictly validates canonical https://{sub}.unool.co URLs', () => {
    expect(isValidUnoolSubdomainUrl('https://mybrand.unool.co')).toBe(true);
    expect(isValidUnoolSubdomainUrl('https://mybrand.unool.co/')).toBe(true);
    expect(isValidUnoolSubdomainUrl('https://unool.co')).toBe(false);
    expect(isValidUnoolSubdomainUrl('https://app.unool.co')).toBe(false);
    expect(isValidUnoolSubdomainUrl('https://www.unool.co')).toBe(false);
    expect(isValidUnoolSubdomainUrl('http://mybrand.unool.co')).toBe(false);
    expect(isValidUnoolSubdomainUrl('https://a.b.unool.co')).toBe(false);
    expect(isValidUnoolSubdomainUrl('https://mybrand.unool.co/slug')).toBe(false);
    expect(isValidUnoolSubdomainUrl('https://mybrand.unool.co?foo=bar')).toBe(false);
    expect(isValidUnoolSubdomainUrl('https://user:pass@mybrand.unool.co')).toBe(false);
    expect(isValidUnoolSubdomainUrl('https://evil.com')).toBe(false);
  });

  it('resolveWorkspaceSubdomainUrl prioritizes workspace_id and only falls back to ownerUserId', async () => {
    state.profilesByWorkspace = [{ subdomain: 'wsbrand', deleted_at: null }];
    state.profilesByUser = [{ subdomain: 'adminbrand', deleted_at: null }];
    expect(
      await resolveWorkspaceSubdomainUrl('ws_1', { ownerUserId: 'owner_1' })
    ).toBe('https://wsbrand.unool.co');

    // When workspace lookup misses, falls back to ownerUserId
    state.profilesByWorkspace = [];
    expect(
      await resolveWorkspaceSubdomainUrl('ws_1', { ownerUserId: 'owner_1' })
    ).toBe('https://adminbrand.unool.co');

    // Without ownerUserId, missing workspace subdomain returns undefined
    expect(await resolveWorkspaceSubdomainUrl('ws_1')).toBeUndefined();

    // Rejects reserved subdomain even if stored in DB
    state.profilesByWorkspace = [{ subdomain: 'app', deleted_at: null }];
    expect(await resolveWorkspaceSubdomainUrl('ws_1')).toBeUndefined();

    // Ignores deleted profile rows
    state.profilesByWorkspace = [{ subdomain: 'olddeleted', deleted_at: '2026-01-01T00:00:00Z' }];
    state.profilesByUser = [];
    expect(await resolveWorkspaceSubdomainUrl('ws_1')).toBeUndefined();
  });

  it('prefers the most post-specific brand_materials_pages when multiple pages match the same mediaId', async () => {
    state.profilesByWorkspace = [{ subdomain: 'usha', deleted_at: null }];
    state.brandPages = [
      {
        slug: 'checkout-this-materials',
        theme: { linked_posts: ['media_old', 'media_mid', 'media_new'] },
        is_published: true,
      },
      {
        slug: 'post-a-specific',
        theme: { linked_posts: ['media_old'] },
        is_published: true,
      },
    ];

    const url = await resolveCreatorDeliveryLink('ws_1', {
      configuredLinkUrl: 'https://usha.unool.co/checkout-this-materials',
      mediaId: 'media_old',
    });

    expect(url).toBe('https://usha.unool.co/post-a-specific');
  });

  it('linkPublishedMediaToBrandMaterialsPage appends mediaId deduplicated and preserves existing theme fields', async () => {
    state.brandPages = [
      {
        id: 'page_1',
        slug: 'post-a-materials',
        theme: { accentColor: '#8B5CF6', linked_posts: ['existing_media_1'] },
      },
    ];

    const okFirst = await linkPublishedMediaToBrandMaterialsPage({
      workspaceId: 'ws_1',
      slug: 'post-a-materials',
      mediaId: 'new_media_2',
    });
    expect(okFirst).toBe(true);
    expect(state.updatedPayloads).toHaveLength(1);
    expect(state.updatedPayloads[0].table).toBe('brand_materials_pages');
    expect(state.updatedPayloads[0].data.theme).toEqual({
      accentColor: '#8B5CF6',
      linked_posts: ['new_media_2', 'existing_media_1'],
    });

    // Deduplication: linking an already-present mediaId skips DB update
    const okDup = await linkPublishedMediaToBrandMaterialsPage({
      workspaceId: 'ws_1',
      slug: 'post-a-materials',
      mediaId: 'existing_media_1',
    });
    expect(okDup).toBe(true);
    expect(state.updatedPayloads).toHaveLength(1);
  });

  it('strictPostAttached returns attached page URL when matched and undefined when unattached', async () => {
    state.profilesByWorkspace = [{ subdomain: 'usha', deleted_at: null }];
    state.brandPages = [
      {
        slug: 'post-a-resource',
        theme: { linked_posts: ['media_attached'] },
        is_published: true,
      },
    ];

    expect(
      await resolveCreatorDeliveryLink('ws_1', {
        configuredLinkUrl: 'https://usha.unool.co/global-fallback',
        mediaId: 'media_attached',
        strictPostAttached: true,
      })
    ).toBe('https://usha.unool.co/post-a-resource');

    expect(
      await resolveCreatorDeliveryLink('ws_1', {
        configuredLinkUrl: 'https://usha.unool.co/global-fallback',
        mediaId: 'media_unattached',
        strictPostAttached: true,
      })
    ).toBeUndefined();

    expect(
      await resolveCreatorDeliveryLink('ws_1', {
        configuredLinkUrl: 'https://usha.unool.co/global-fallback',
        mediaId: null,
        strictPostAttached: true,
      })
    ).toBeUndefined();
  });

  it('hasCommenterReceivedPostResourceDm detects prior DM delivery per commenter and post', async () => {
    state.igCommentLogs = [];
    expect(
      await hasCommenterReceivedPostResourceDm({
        workspaceId: 'ws_1',
        platform: 'instagram',
        mediaId: 'media_1',
        commenterUsername: 'fan_1',
      })
    ).toBe(false);

    state.igCommentLogs = [{ dm_sent: true }];
    expect(
      await hasCommenterReceivedPostResourceDm({
        workspaceId: 'ws_1',
        platform: 'instagram',
        mediaId: 'media_1',
        commenterUsername: 'fan_1',
      })
    ).toBe(true);

    state.fbCommentLogs = [{ dm_sent: true }];
    expect(
      await hasCommenterReceivedPostResourceDm({
        workspaceId: 'ws_1',
        platform: 'facebook',
        mediaId: 'post_1',
        commenterId: 'fb_user_1',
      })
    ).toBe(true);

    const dmMsg = buildPostResourceDmMessage({
      url: 'https://usha.unool.co/kit',
      commenterUsername: 'fan_1',
      seed: 'cmt_1',
    });
    expect(dmMsg).toContain('https://usha.unool.co/kit');
  });

  it('resolvePostAttachedResource returns url, slug, title, and normalized funnel config when attached', async () => {
    state.profilesByWorkspace = [{ subdomain: 'usha', deleted_at: null }];
    state.brandPages = [
      {
        slug: 'my-kit',
        title: 'My Growth Kit',
        theme: {
          linked_posts: ['media_funnel_1'],
          funnel: {
            capture_email: true,
            send_email_delivery: true,
            capture_prompt: 'Drop your email!',
            require_follow: true,
          },
        },
        is_published: true,
      },
    ];

    const attached = await resolvePostAttachedResource('ws_1', { mediaId: 'media_funnel_1' });
    expect(attached).toEqual({
      url: 'https://usha.unool.co/my-kit',
      slug: 'my-kit',
      title: 'My Growth Kit',
      funnel: expect.objectContaining({
        capture_email: true,
        send_email_delivery: true,
        capture_prompt: 'Drop your email!',
        require_follow: true,
        capture_phone: false,
      }),
    });

    expect(await resolvePostAttachedResource('ws_1', { mediaId: 'media_other' })).toBeNull();
  });

  it('uses atomic append_brand_materials_linked_post RPC when available', async () => {
    const rpcSpy = vi.fn().mockResolvedValue({ data: true, error: null });
    state.rpcMock = rpcSpy;

    const ok = await linkPublishedMediaToBrandMaterialsPage({
      workspaceId: 'ws_1',
      slug: '/My-Kit/',
      mediaId: 'ig_media_123',
    });

    expect(ok).toBe(true);
    expect(rpcSpy).toHaveBeenCalledWith('append_brand_materials_linked_post', {
      p_workspace_id: 'ws_1',
      p_slug: 'my-kit',
      p_media_id: 'ig_media_123',
    });
    expect(state.updatedPayloads).toHaveLength(0);
  });

  it('retries CAS fallback on updated_at conflict when RPC is unavailable', async () => {
    state.rpcMock = null;
    state.casConflictAttempts = 1;
    state.brandPages = [
      {
        id: 'page_1',
        slug: 'my-kit',
        theme: { accentColor: '#8B5CF6', linked_posts: ['ig_first'] },
        updated_at: '2027-01-02T00:00:00.000Z',
      },
    ];

    const ok = await linkPublishedMediaToBrandMaterialsPage({
      workspaceId: 'ws_1',
      slug: 'my-kit',
      mediaId: 'fb_second',
    });

    expect(ok).toBe(true);
    expect(state.updatedPayloads).toHaveLength(2);
  });

  it('supportsBrandMaterialsAutoLink returns true only for Meta trio (ig, fb, threads)', () => {
    expect(supportsBrandMaterialsAutoLink('instagram')).toBe(true);
    expect(supportsBrandMaterialsAutoLink('facebook')).toBe(true);
    expect(supportsBrandMaterialsAutoLink('threads')).toBe(true);
    expect(supportsBrandMaterialsAutoLink('linkedin')).toBe(false);
    expect(supportsBrandMaterialsAutoLink('youtube')).toBe(false);
    expect(supportsBrandMaterialsAutoLink('x')).toBe(false);
  });
});

