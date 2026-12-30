import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const { mockRequireAdmin, mockSupabaseFrom } = vi.hoisted(() => ({
  mockRequireAdmin: vi.fn(),
  mockSupabaseFrom: vi.fn(),
}));

vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: mockRequireAdmin,
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
  },
}));

import { TEMPLATE_REGISTRY } from '@/components/profile/templates/registry';
import {
  ALL_CANONICAL_TEMPLATE_IDS,
  clearTemplateVisibilityCache,
  filterEnabledTemplates,
  getDefaultTemplateVisibilityConfig,
  isTemplateEnabled,
  resolveEffectiveTemplateId,
  validateTemplateVisibilityPayload,
} from '@/lib/profile/templateVisibility';
import { GET as adminTemplatesGet, PUT as adminTemplatesPut } from '@/app/api/admin/templates/route';

function makeAdminTableMocks(options?: {
  settingsRow?: {
    enabled_template_ids: string[];
    fallback_template_id: string;
    updated_by?: string | null;
    updated_at?: string | null;
  } | null;
  profilesRows?: Array<{ subdomain: string; theme: Record<string, unknown> }>;
}) {
  mockSupabaseFrom.mockImplementation((table: string) => {
    if (table === 'admin_template_settings') {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: options?.settingsRow ?? null,
              error: null,
            }),
          }),
        }),
        upsert: async () => ({ error: null }),
      };
    }
    if (table === 'admin_audit_log') {
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        }),
        insert: async () => ({ error: null }),
      };
    }
    if (table === 'admin_users') {
      return {
        select: () => ({
          limit: () => ({
            maybeSingle: async () => ({
              data: { id: '00000000-0000-0000-0000-000000000001' },
              error: null,
            }),
          }),
        }),
      };
    }
    if (table === 'profiles') {
      return {
        select: () => ({
          is: async () => ({
            data: options?.profilesRows ?? [],
            error: null,
          }),
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    };
  });
}

describe('Magic Link Template Visibility & Fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTemplateVisibilityCache();
    mockRequireAdmin.mockResolvedValue({
      admin: {
        userId: '00000000-0000-0000-0000-000000000001',
        email: 'admin@unool.co',
        role: 'super_admin',
        permissions: {},
      },
    });
  });

  it('defaults to all 24 canonical templates enabled with lone fallback', () => {
    const def = getDefaultTemplateVisibilityConfig();
    expect(def.enabledTemplateIds).toHaveLength(24);
    expect(def.enabledTemplateIds).toEqual(ALL_CANONICAL_TEMPLATE_IDS);
    expect(def.fallbackTemplateId).toBe('lone');
  });

  it('validates payloads: rejects empty list, unknown IDs, and disabled fallback', () => {
    expect(
      validateTemplateVisibilityPayload({
        enabledTemplateIds: [],
        fallbackTemplateId: 'vision',
      })
    ).toMatchObject({ valid: false });

    expect(
      validateTemplateVisibilityPayload({
        enabledTemplateIds: ['vision', 'lone'],
        fallbackTemplateId: 'rebellion',
      })
    ).toMatchObject({ valid: false });

    expect(
      validateTemplateVisibilityPayload({
        enabledTemplateIds: ['nonexistent-theme'],
        fallbackTemplateId: 'nonexistent-theme',
      })
    ).toMatchObject({ valid: false });

    const valid = validateTemplateVisibilityPayload({
      enabledTemplateIds: ['vision', 'lone', 'vision'],
      fallbackTemplateId: 'vision',
    });
    expect(valid.valid).toBe(true);
    if (valid.valid) {
      expect(valid.normalized.enabledTemplateIds).toEqual(['lone', 'vision']);
      expect(valid.normalized.fallbackTemplateId).toBe('vision');
    }
  });

  it('resolves disabled templates to fallback and restores them when re-enabled', () => {
    const enabledWithoutRebellion = ALL_CANONICAL_TEMPLATE_IDS.filter((id) => id !== 'rebellion');
    const disabledConfig = {
      enabledTemplateIds: enabledWithoutRebellion,
      fallbackTemplateId: 'vision',
      updatedBy: 'admin@unool.co',
      updatedAt: null,
    };

    expect(isTemplateEnabled('rebellion', disabledConfig)).toBe(false);
    expect(isTemplateEnabled('vision', disabledConfig)).toBe(true);
    expect(resolveEffectiveTemplateId('rebellion', disabledConfig)).toBe('vision');
    expect(resolveEffectiveTemplateId('minimal', disabledConfig)).toBe('lone');

    const visibleList = filterEnabledTemplates(TEMPLATE_REGISTRY, disabledConfig);
    expect(visibleList.some((t) => t.id === 'rebellion')).toBe(false);
    expect(visibleList).toHaveLength(TEMPLATE_REGISTRY.length - 1);

    // Re-enabling rebellion restores the original choice automatically
    const restoredConfig = {
      ...disabledConfig,
      enabledTemplateIds: [...ALL_CANONICAL_TEMPLATE_IDS],
    };
    expect(resolveEffectiveTemplateId('rebellion', restoredConfig)).toBe('rebellion');
  });

  it('GET /api/admin/templates enforces auth and returns enabled state + profile counts', async () => {
    mockRequireAdmin.mockResolvedValueOnce(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    );
    const unauthRes = await adminTemplatesGet(
      new NextRequest('http://localhost/api/admin/templates')
    );
    expect(unauthRes.status).toBe(401);

    makeAdminTableMocks({
      settingsRow: {
        enabled_template_ids: ALL_CANONICAL_TEMPLATE_IDS.filter((id) => id !== 'rebellion'),
        fallback_template_id: 'vision',
        updated_by: 'admin@unool.co',
        updated_at: '2026-12-26T05:00:00Z',
      },
      profilesRows: [
        { subdomain: 'alice', theme: { template: 'rebellion' } },
        { subdomain: 'bob', theme: { template: 'rebellion' } },
        { subdomain: 'carol', theme: { template: 'vision' } },
      ],
    });

    const res = await adminTemplatesGet(
      new NextRequest('http://localhost/api/admin/templates')
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.fallbackTemplateId).toBe('vision');
    const rebellion = json.templates.find((t: { id: string }) => t.id === 'rebellion');
    expect(rebellion.enabled).toBe(false);
    expect(rebellion.activeProfilesCount).toBe(2);
    const vision = json.templates.find((t: { id: string }) => t.id === 'vision');
    expect(vision.enabled).toBe(true);
    expect(vision.activeProfilesCount).toBe(1);
  });

  it('PUT /api/admin/templates rejects invalid payloads and saves valid config with affected count', async () => {
    makeAdminTableMocks({
      profilesRows: [
        { subdomain: 'alice', theme: { template: 'rebellion' } },
        { subdomain: 'bob', theme: { template: 'rebellion' } },
      ],
    });

    // Reject disabling all templates
    const emptyRes = await adminTemplatesPut(
      new NextRequest('http://localhost/api/admin/templates', {
        method: 'PUT',
        body: JSON.stringify({ enabledTemplateIds: [], fallbackTemplateId: 'vision' }),
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(emptyRes.status).toBe(400);

    // Reject unchecked fallback
    const badFbRes = await adminTemplatesPut(
      new NextRequest('http://localhost/api/admin/templates', {
        method: 'PUT',
        body: JSON.stringify({
          enabledTemplateIds: ['vision', 'lone'],
          fallbackTemplateId: 'rebellion',
        }),
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(badFbRes.status).toBe(400);

    // Accept valid save disabling rebellion with vision fallback
    const okRes = await adminTemplatesPut(
      new NextRequest('http://localhost/api/admin/templates', {
        method: 'PUT',
        body: JSON.stringify({
          enabledTemplateIds: ALL_CANONICAL_TEMPLATE_IDS.filter((id) => id !== 'rebellion'),
          fallbackTemplateId: 'vision',
        }),
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(okRes.status).toBe(200);
    const json = await okRes.json();
    expect(json.success).toBe(true);
    expect(json.config.fallbackTemplateId).toBe('vision');
    expect(json.config.enabledTemplateIds).not.toContain('rebellion');
    expect(json.affectedProfilesCount).toBe(2);
  });
});
