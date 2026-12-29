import { describe, it, expect, vi, beforeEach } from 'vitest';

const { state } = vi.hoisted(() => ({
  state: {
    profilesByWorkspace: [] as any[],
    profilesByUser: [] as any[],
    brandPages: [] as any[],
    updatedPayloads: [] as Array<{ table: string; data: any }>,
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
    from: (table: string) => {
      let filterCol = '';
      const chain: any = {
        select: () => chain,
        eq: (col: string) => {
          if (col === 'workspace_id' || col === 'user_id') {
            filterCol = col;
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
          state.updatedPayloads.push({ table, data });
          return chain;
        },
        then: (resolve: (v: any) => any, reject?: (e: any) => any) => {
          let data: any[] = [];
          if (table === 'profiles') {
            data = filterCol === 'user_id' ? state.profilesByUser : state.profilesByWorkspace;
          } else if (table === 'brand_materials_pages') {
            data = state.brandPages;
          }
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  }),
}));

import {
  buildPromotionalSubdomainUrl,
  buildSubdomainDeliveryUrl,
  isValidUnoolSubdomainUrl,
  linkPublishedMediaToBrandMaterialsPage,
  resolveCreatorDeliveryLink,
  resolveWorkspaceSubdomainUrl,
  rewriteStaleUnoolSubdomainUrl,
  rewriteStaleUnoolSubdomainsInText,
} from '../linkResolver';

describe('linkResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.profilesByWorkspace = [];
    state.profilesByUser = [];
    state.brandPages = [];
    state.updatedPayloads = [];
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
});

