import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { requireAdmin } from '@/lib/auth/admin';
import { TEMPLATE_REGISTRY } from '@/components/profile/templates/registry';
import {
  getTemplateUsageCounts,
  getTemplateVisibilityConfig,
  saveTemplateVisibilityConfig,
  validateTemplateVisibilityPayload,
} from '@/lib/profile/templateVisibility';

export const dynamic = 'force-dynamic';

// GET /api/admin/templates — list all Magic Link templates with enabled state, fallback & usage counts
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const [config, usage] = await Promise.all([
      getTemplateVisibilityConfig({ bypassCache: true }),
      getTemplateUsageCounts(),
    ]);

    const enabledSet = new Set(config.enabledTemplateIds);
    const templates = TEMPLATE_REGISTRY.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      icon: t.icon,
      enabled: enabledSet.has(t.id),
      activeProfilesCount: usage.counts[t.id] || 0,
    }));

    return NextResponse.json({
      templates,
      enabledTemplateIds: config.enabledTemplateIds,
      fallbackTemplateId: config.fallbackTemplateId,
      updatedBy: config.updatedBy,
      updatedAt: config.updatedAt,
    });
  } catch (error) {
    console.error('[admin/templates GET] Failed:', error);
    return NextResponse.json({ error: 'Failed to load template settings' }, { status: 500 });
  }
}

async function handleSave(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const validation = validateTemplateVisibilityPayload({
      enabledTemplateIds: (body as Record<string, unknown>).enabledTemplateIds,
      fallbackTemplateId: (body as Record<string, unknown>).fallbackTemplateId,
    });
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const [previousConfig, usage] = await Promise.all([
      getTemplateVisibilityConfig({ bypassCache: true }),
      getTemplateUsageCounts(),
    ]);

    const adminIdentifier = auth.admin.email || auth.admin.userId || 'admin';
    const saved = await saveTemplateVisibilityConfig(
      validation.normalized,
      adminIdentifier
    );

    const prevEnabledSet = new Set(previousConfig.enabledTemplateIds);
    const nextEnabledSet = new Set(saved.enabledTemplateIds);

    // Compute subdomains whose effective rendered template changed
    const changedTemplateIds = new Set<string>();
    for (const id of prevEnabledSet) {
      if (!nextEnabledSet.has(id)) changedTemplateIds.add(id);
    }
    for (const id of nextEnabledSet) {
      if (!prevEnabledSet.has(id)) changedTemplateIds.add(id);
    }
    if (previousConfig.fallbackTemplateId !== saved.fallbackTemplateId) {
      for (const t of TEMPLATE_REGISTRY) {
        if (!nextEnabledSet.has(t.id)) {
          changedTemplateIds.add(t.id);
        }
      }
    }

    // Revalidate public gallery and affected subdomain SSR caches
    try {
      revalidateTag('profile-templates');
      revalidatePath('/templates');
      const seenSubs = new Set<string>();
      for (const templateId of changedTemplateIds) {
        const subs = usage.subdomainsByTemplate[templateId] || [];
        for (const sub of subs) {
          if (seenSubs.size >= 200) break;
          if (!seenSubs.has(sub)) {
            seenSubs.add(sub);
            revalidateTag(`profile:${sub}`);
            revalidatePath(`/u/${sub}`);
          }
        }
      }
    } catch {
      // Safe no-op outside Next runtime (e.g. Vitest)
    }

    let affectedProfilesCount = 0;
    for (const t of TEMPLATE_REGISTRY) {
      if (!nextEnabledSet.has(t.id)) {
        affectedProfilesCount += usage.counts[t.id] || 0;
      }
    }

    return NextResponse.json({
      success: true,
      config: saved,
      affectedProfilesCount,
    });
  } catch (error) {
    console.error('[admin/templates PUT] Failed:', error);
    return NextResponse.json({ error: 'Failed to save template settings' }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  return handleSave(request);
}

export async function POST(request: NextRequest) {
  return handleSave(request);
}
