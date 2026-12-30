import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { enforcePlanLimits } from '@/lib/entitlements';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { isAutomationEnabledServer } from '@/lib/feature-flags-server';
import { normalizeTemplateId } from '@/lib/profile/templateNormalization';


function maskCloudflareUrl(url: string): string {
  if (!url) return url;
  const matchR2Dev = url.match(/https?:\/\/[^/]+\.r2\.dev\/(.+)$/);
  if (matchR2Dev) return `/api/media/${matchR2Dev[1]}`;
  const matchR2Storage = url.match(/https?:\/\/[^/]+\.r2\.cloudflarestorage\.com\/[^/]+\/(.+)$/);
  if (matchR2Storage) return `/api/media/${matchR2Storage[1]}`;
  return url;
}

function sanitizeMaterial(item: any): any {
  const url = maskCloudflareUrl(item.url);
  const rawThumb = item.thumbnailUrl ? maskCloudflareUrl(item.thumbnailUrl) : undefined;
  // Avoid duplicating large inline data URLs across both url and thumbnailUrl
  const thumbnailUrl = rawThumb && url && rawThumb === url && url.startsWith('data:') ? undefined : rawThumb;
  return {
    ...item,
    url,
    thumbnailUrl,
  };
}

function normalizePageRecord(page: any): any {
  return {
    ...page,
    linked_posts: page.linked_posts || page.theme?.linked_posts || [],
    materials: (page.materials || []).map(sanitizeMaterial),
  };
}

function buildSubdomainPageUrl(subdomain: string, slug: string, queryParam?: string): string {
  const host = `https://${subdomain}.unool.co`;
  const base = `${host}/${slug}`;
  return queryParam ? `${base}?${queryParam}` : base;
}

// GET /api/brand-materials?workspaceId=xxx or ?subdomain=xxx
export async function GET(request: NextRequest) {
  try {
    const subdomainParam = request.nextUrl.searchParams.get('subdomain');
    if (subdomainParam) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('id, workspace_id, name, subdomain, avatar_url, role, company, bio, theme')
        .eq('subdomain', subdomainParam)
        .is('deleted_at', null)
        .limit(1)
        .maybeSingle();

      if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });

      const profileTheme = (profile?.theme && typeof profile.theme === 'object' ? profile.theme : {}) as Record<string, any>;
      const liveTemplate = normalizeTemplateId(profileTheme.template || profileTheme.preset || 'lone');
      const profileAccentColor = profileTheme.accentColor || profileTheme.primaryColor || null;
      const profileColorMode = profileTheme.colorMode === 'dark' || profileTheme.colorMode === 'light'
        ? profileTheme.colorMode
        : null;

      const { data: pageResults } = await supabaseAdmin
        .from('brand_materials_pages')
        .select('*')
        .eq('workspace_id', profile.workspace_id)
        .eq('is_published', true)
        .order('updated_at', { ascending: false })
        .limit(1);

      const pageData = pageResults && pageResults.length > 0 ? pageResults[0] : null;

      if (!pageData) {
        return NextResponse.json({ error: 'Showcase not found' }, { status: 404 });
      }

      const pageTheme = (pageData.theme && typeof pageData.theme === 'object' ? pageData.theme : {}) as Record<string, any>;
      const page = {
        ...pageData,
        linked_posts: pageData.linked_posts || pageTheme.linked_posts || [],
        materials: (pageData.materials || []).map(sanitizeMaterial),
        theme: {
          ...pageTheme,
          accentColor: profileAccentColor || pageTheme.accentColor || '#8B5CF6',
          template: liveTemplate,
          linked_posts: pageData.linked_posts || pageTheme.linked_posts || [],
        },
      };

      const firstMaterial = (page.materials && page.materials.length > 0) ? page.materials[0] : null;
      const cleanSlug = firstMaterial ? encodeURIComponent(
        (firstMaterial.title || 'asset')
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_|_$/g, '')
          .substring(0, 40)
      ) : '';
      const pageUrl = `https://${profile.subdomain}.unool.co/${cleanSlug ? `?item=${cleanSlug}` : ''}`;

      return NextResponse.json({
        success: true,
        page,
        subdomain: profile.subdomain,
        pageUrl,
        liveTemplate,
        profile: {
          name: profile.name,
          avatarUrl: profile.avatar_url,
          subdomain: profile.subdomain,
          role: profile.role,
          company: profile.company,
          bio: profile.bio,
          theme: profile.theme,
          profileAccentColor,
          profileColorMode,
        },
      });
    }

    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const workspaceId = request.nextUrl.searchParams.get('workspaceId');
    const slug = request.nextUrl.searchParams.get('slug') || 'showcase';

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const globalAutomationEnabled = await isAutomationEnabledServer();
    if (!globalAutomationEnabled) {
      return NextResponse.json({
        success: true,
        page: null,
        pages: [],
        subdomain: 'user',
        pageUrl: '',
        liveTemplate: 'the-voice',
        disabledByAdmin: true,
      });
    }

    // Fetch user profile to get subdomain & live page template theme
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('subdomain, name, avatar_url, role, company, theme')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();

    const subdomain = profile?.subdomain || 'user';
    const profileTheme = (profile?.theme && typeof profile.theme === 'object' ? profile.theme : {}) as Record<string, any>;
    const liveTemplate = normalizeTemplateId(profileTheme.template || profileTheme.preset || 'lone');
    const profileAccentColor = profileTheme.accentColor || profileTheme.primaryColor || null;
    const profileColorMode = profileTheme.colorMode === 'dark' || profileTheme.colorMode === 'light'
      ? profileTheme.colorMode
      : null;

    // Fetch all existing brand materials pages for workspace
    const { data: allPages } = await supabaseAdmin
      .from('brand_materials_pages')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false });

    const sanitizedPages = (allPages || []).map(normalizePageRecord);

    let pageData = null;
    if (slug && slug !== 'page') {
      pageData = sanitizedPages.find((p: any) => p.slug === slug) || null;
    } else {
      pageData = sanitizedPages.length > 0 ? sanitizedPages[0] : null;
    }

    const effectiveSlug = pageData?.slug || slug || 'showcase';

    // Default structure if not created yet
    const page = pageData ? {
      ...pageData,
      linked_posts: pageData.linked_posts || pageData.theme?.linked_posts || [],
    } : {
      slug: effectiveSlug,
      title: profile?.name ? `${profile.name}'s Brand Showcase` : 'Brand & Product Showcase',
      tagline: 'Official materials, catalogues, lookbooks & resources',
      description: 'Explore our latest releases, documents, lookbooks, and brand materials curated in one central hub.',
      primary_cta_label: 'Visit Official Website',
      primary_cta_url: '',
      materials: [],
      linked_posts: [],
      theme: { accentColor: '#8B5CF6', template: liveTemplate, linked_posts: [] },
      is_published: true,
    };

    // Generate query string based on user's first uploaded file/URL if available
    const firstMaterial = (page.materials && page.materials.length > 0) ? page.materials[0] : null;
    let queryParam = '';
    if (firstMaterial) {
      const cleanSlug = encodeURIComponent(
        (firstMaterial.title || 'asset')
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_|_$/g, '')
          .substring(0, 40)
      );
      if (firstMaterial.type === 'image' || firstMaterial.type === 'pdf' || firstMaterial.type === 'doc') {
        queryParam = `file=${cleanSlug}`;
      } else {
        queryParam = `item=${cleanSlug}`;
      }
    }
    const fullUrl = buildSubdomainPageUrl(subdomain, page.slug, queryParam);

    return NextResponse.json({
      success: true,
      page,
      pages: sanitizedPages,
      subdomain,
      subdomainBase: `https://${subdomain}.unool.co/`,
      pageUrl: fullUrl,
      cleanPageUrl: buildSubdomainPageUrl(subdomain, page.slug),
      liveTemplate,
      profile: {
        name: profile?.name,
        avatarUrl: profile?.avatar_url,
        subdomain,
        theme: profile?.theme,
        profileAccentColor,
        profileColorMode,
      },
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/brand-materials error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PUT /api/brand-materials
export async function PUT(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 });
    }
    const {
      workspaceId,
      slug = 'page',
      title,
      tagline,
      description,
      primaryCtaLabel,
      primaryCtaUrl,
      materials,
      theme,
      linked_posts,
      isPublished = true,
      updateAutomationLink = true,
    } = body;

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const globalAutomationEnabled = await isAutomationEnabledServer();
    if (!globalAutomationEnabled) {
      return NextResponse.json({ error: 'Brand page creation is disabled by administrator' }, { status: 403 });
    }

    // Sanitize slug: lowercase alphanumeric and hyphens only
    const sanitizedSlug = (slug || 'page').toLowerCase().replace(/[^a-z0-9-_]/g, '').trim() || 'page';

    // Check whether this updates an existing page or creates a new brand voice slot
    const { data: existingPage, error: existingPageError } = await supabaseAdmin
      .from('brand_materials_pages')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('slug', sanitizedSlug)
      .maybeSingle();

    if (existingPageError) {
      logger.error('Failed to look up existing brand materials page', { error: existingPageError, workspaceId, sanitizedSlug });
      return NextResponse.json({ error: 'Failed to verify existing brand materials page' }, { status: 500 });
    }

    if (!existingPage) {
      const planCheck = await enforcePlanLimits(workspaceId, 'brand_voice');
      if (!planCheck.allowed) {
        const failedCheck = Object.values(planCheck.checks)[0];
        return NextResponse.json(
          {
            error: failedCheck?.message || 'Brand materials limit reached for your current plan.',
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: planCheck.workspacePlan.planId,
          },
          { status: 403 }
        );
      }
    }

    // Fetch user profile subdomain and live template theme
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('subdomain, name, theme')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();

    const subdomain = profile?.subdomain || 'user';
    const profileTheme = (profile?.theme && typeof profile.theme === 'object' ? profile.theme : {}) as Record<string, any>;
    const liveTemplate = normalizeTemplateId(profileTheme.template || profileTheme.preset || 'lone');

    // Ensure all materials have Cloudflare URLs masked
    const sanitizedMaterials = (Array.isArray(materials) ? materials : []).map(sanitizeMaterial);

    const incomingTheme = (theme && typeof theme === 'object' ? theme : {}) as Record<string, any>;
    const explicitTemplate =
      typeof incomingTheme.template === 'string' &&
      incomingTheme.template.trim() &&
      incomingTheme.template.trim().toLowerCase() !== 'auto'
        ? normalizeTemplateId(incomingTheme.template)
        : 'auto';

    // Store 'auto' unless caller explicitly chose a non-auto template override so future
    // live profile template changes propagate immediately to every brand materials page.
    const mergedTheme = {
      accentColor: incomingTheme.accentColor || '#8B5CF6',
      ...incomingTheme,
      template: explicitTemplate,
      linked_posts: linked_posts || incomingTheme.linked_posts || [],
    };

    const upsertPayload = {
      workspace_id: workspaceId,
      slug: sanitizedSlug,
      title: title || `${profile?.name || 'Brand'} Materials`,
      tagline: tagline || null,
      description: description || null,
      primary_cta_label: primaryCtaLabel || 'Visit Website',
      primary_cta_url: primaryCtaUrl || null,
      materials: sanitizedMaterials,
      theme: mergedTheme,
      is_published: isPublished ?? true,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabaseAdmin
      .from('brand_materials_pages')
      .upsert(upsertPayload, { onConflict: 'workspace_id,slug' })
      .select()
      .single();

    if (error) {
      logger.error('Failed to upsert brand materials page', { error, workspaceId });
      return NextResponse.json({ error: 'Failed to save brand materials' }, { status: 500 });
    }

    // Generate query string based on user's first uploaded file or URL
    const firstMaterial = sanitizedMaterials.length > 0 ? sanitizedMaterials[0] : null;
    let queryParam = '';
    if (firstMaterial) {
      const cleanSlug = encodeURIComponent(
        (firstMaterial.title || 'asset')
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_|_$/g, '')
          .substring(0, 40)
      );
      queryParam = `item=${cleanSlug}`;
    }
    let pageUrl = '';
    if (sanitizedSlug && sanitizedSlug !== 'showcase') {
      pageUrl = `https://${subdomain}.unool.co/${sanitizedSlug}`;
    } else {
      pageUrl = `https://${subdomain}.unool.co/${queryParam ? `?${queryParam}` : ''}`;
    }
    const cleanPageUrl = `https://${subdomain}.unool.co/`;

    // When requested (or by default), update the active platform's automation canonical resource link
    // so any audience asking for links in DMs or comments receives this newly created page.
    // Pass `updateAutomationLink: 'if_empty'` (used by Composer post-specific attachments) to avoid
    // overwriting an existing global fallback link for other unlinked posts.
    if (updateAutomationLink === true || updateAutomationLink === 'if_empty') {
      const onlyIfEmpty = updateAutomationLink === 'if_empty';
      const targetPlatform = body.platform === 'facebook' ? 'facebook' : 'instagram';
      const nowIso = new Date().toISOString();
      if (targetPlatform === 'facebook') {
        try {
          let shouldUpdateFb = true;
          if (onlyIfEmpty) {
            const { data: existingFb } = await supabaseAdmin
              .from('facebook_automation_config')
              .select('link_url')
              .eq('workspace_id', workspaceId)
              .maybeSingle();
            if (typeof existingFb?.link_url === 'string' && existingFb.link_url.trim().length > 0) {
              shouldUpdateFb = false;
            }
          }
          if (shouldUpdateFb) {
            await supabaseAdmin
              .from('facebook_automation_config')
              .update({ link_url: pageUrl, updated_at: nowIso })
              .eq('workspace_id', workspaceId);
            const { data: wsRow } = await supabaseAdmin
              .from('workspaces')
              .select('settings')
              .eq('id', workspaceId)
              .maybeSingle();
            const curSettings = (wsRow?.settings as Record<string, any>) || {};
            if (curSettings.facebook_automation) {
              await supabaseAdmin
                .from('workspaces')
                .update({
                  settings: {
                    ...curSettings,
                    facebook_automation: {
                      ...curSettings.facebook_automation,
                      link_url: pageUrl,
                      updated_at: nowIso,
                    },
                  },
                })
                .eq('id', workspaceId);
            }
            logger.info('Updated Facebook automation link_url to brand page', { workspaceId, pageUrl });
          }
        } catch (linkErr) {
          logger.warn('Failed to auto-update facebook_automation_config link_url', { error: linkErr });
        }
      } else {
        try {
          let shouldUpdateIg = true;
          if (onlyIfEmpty) {
            const { data: existingIg } = await supabaseAdmin
              .from('instagram_automation_config')
              .select('link_url')
              .eq('workspace_id', workspaceId)
              .maybeSingle();
            if (typeof existingIg?.link_url === 'string' && existingIg.link_url.trim().length > 0) {
              shouldUpdateIg = false;
            }
          }
          if (shouldUpdateIg) {
            await supabaseAdmin
              .from('instagram_automation_config')
              .update({
                link_url: pageUrl,
                updated_at: nowIso,
              })
              .eq('workspace_id', workspaceId);
            logger.info('Updated Instagram automation link_url to brand page', { workspaceId, pageUrl });
          }
        } catch (linkErr) {
          logger.warn('Failed to auto-update instagram_automation_config link_url', { error: linkErr });
        }
      }
    }

    // Fetch updated list of all pages for workspace
    const { data: updatedPages } = await supabaseAdmin
      .from('brand_materials_pages')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false });

    const sanitizedUpdatedPages = (updatedPages || []).map(normalizePageRecord);

    return NextResponse.json({
      success: true,
      data,
      pages: sanitizedUpdatedPages,
      pageUrl,
      cleanPageUrl,
      subdomain,
      slug: sanitizedSlug,
      liveTemplate,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('PUT /api/brand-materials error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE /api/brand-materials?workspaceId=xxx&slug=yyy or &id=yyy
export async function DELETE(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const workspaceId = request.nextUrl.searchParams.get('workspaceId');
    const slug = request.nextUrl.searchParams.get('slug');
    const id = request.nextUrl.searchParams.get('id');

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const globalAutomationEnabled = await isAutomationEnabledServer();
    if (!globalAutomationEnabled) {
      return NextResponse.json({ error: 'Brand page creation is disabled by administrator' }, { status: 403 });
    }

    let deleteQuery = supabaseAdmin
      .from('brand_materials_pages')
      .delete()
      .eq('workspace_id', workspaceId);

    if (id) {
      deleteQuery = deleteQuery.eq('id', id);
    } else if (slug) {
      deleteQuery = deleteQuery.eq('slug', slug);
    } else {
      return NextResponse.json({ error: 'slug or id required' }, { status: 400 });
    }

    const { error } = await deleteQuery;
    if (error) {
      return NextResponse.json({ error: 'Failed to delete brand page' }, { status: 500 });
    }

    // Return remaining pages
    const { data: remainingPages } = await supabaseAdmin
      .from('brand_materials_pages')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false });

    return NextResponse.json({
      success: true,
      pages: (remainingPages || []).map(normalizePageRecord),
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('DELETE /api/brand-materials error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
