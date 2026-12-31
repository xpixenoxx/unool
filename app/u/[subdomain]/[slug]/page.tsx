import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { config } from '@/lib/config/schema';
import BrandMaterialsPageView, {
  BrandMaterialsPageData,
  CreatorProfile,
  LivePostContext,
} from './BrandMaterialsPageView';
import Link from 'next/link';
import { ArrowLeft, Layers } from 'lucide-react';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { getUser } from '@/lib/supabase/server';
import {
  canViewBrandMaterialsProfile,
  getBrandMaterialsRobots,
  sanitizeBrandMaterialCtaUrl,
  sanitizeBrandMaterialUrl,
} from '@/lib/profile/brandMaterialsAccess';
import { normalizeTemplateId } from '@/lib/profile/templateNormalization';
import {
  getTemplateVisibilityConfig,
  resolveEffectiveTemplateId,
} from '@/lib/profile/templateVisibility';
import { normalizeHex } from '@/lib/profile/contrast';
import { sanitizeHref } from '@/lib/validation/profileSchemas';
import { normalizeFacebookUrl } from '@/lib/platforms/facebookUrl';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import { SupabasePlatformRepository } from '@/lib/repositories/supabase/SupabasePlatformRepository';
import { loadWorkspaceFollowReminderConfig } from '@/lib/services/automation/followReminder';

interface PageProps {
  params: Promise<{ subdomain: string; slug: string }>;
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

function buildSafePlatformUrl(platform: string, rawUrl?: string | null, rawPostId?: string | null): string | null {
  const lower = (platform || '').toLowerCase();
  let candidate = (rawUrl || '').trim();
  if (lower === 'facebook') {
    candidate = normalizeFacebookUrl(candidate, rawPostId || undefined);
  }
  const sanitized = sanitizeHref(candidate, { allowMailto: false });
  return sanitized || null;
}

async function resolveLivePostForBrandPage(params: {
  workspaceId: string;
  profileId: string;
  slug: string;
  linkedPostsRaw: unknown;
}): Promise<LivePostContext | null> {
  const { workspaceId, profileId, slug, linkedPostsRaw } = params;
  try {
    const postRepo = new SupabasePostRepository();
    const platformRepo = new SupabasePlatformRepository();

    const linkedEntries = Array.isArray(linkedPostsRaw) ? linkedPostsRaw : [];
    const linkedIds = linkedEntries
      .map((entry: any) => {
        if (typeof entry === 'string') return entry.trim();
        if (entry && typeof entry === 'object') {
          return String(entry.media_id || entry.id || '').trim();
        }
        return '';
      })
      .filter(Boolean);

    let matchedPost: Awaited<ReturnType<typeof postRepo.findById>> = null;

    // 1. Resolve via explicitly linked platform post / media IDs (strictly scoped to workspace_id)
    if (linkedIds.length > 0) {
      const { data: workspacePosts } = await supabaseAdmin
        .from('posts')
        .select('id')
        .eq('workspace_id', workspaceId)
        .order('published_at', { ascending: false, nullsFirst: false })
        .limit(100);

      const wsPostIds = (workspacePosts || []).map((p: any) => p.id).filter(Boolean);

      if (wsPostIds.length > 0) {
        const { data: variantMatches } = await supabaseAdmin
          .from('post_variants')
          .select('id, post_id, platform_post_id')
          .in('post_id', wsPostIds)
          .eq('status', 'published');

        const variants = variantMatches || [];
        const directVariant = variants.find(
          (v: any) => v.platform_post_id && linkedIds.includes(String(v.platform_post_id).trim())
        );

        if (directVariant?.post_id) {
          matchedPost = await postRepo.findById(directVariant.post_id).catch(() => null);
        } else if (variants.length > 0) {
          const variantIds = variants.map((v: any) => v.id).filter(Boolean);
          const { data: platformPostMatches } = await supabaseAdmin
            .from('platform_posts')
            .select('post_variant_id, platform_post_id')
            .in('post_variant_id', variantIds)
            .in('platform_post_id', linkedIds)
            .limit(1);

          const matchedVariantId = platformPostMatches?.[0]?.post_variant_id;
          const matchedVariant = variants.find((v: any) => v.id === matchedVariantId);
          if (matchedVariant?.post_id) {
            matchedPost = await postRepo.findById(matchedVariant.post_id).catch(() => null);
          }
        }

        // Also check if any linked entry matches the internal post UUID directly
        if (!matchedPost) {
          const directPostId = linkedIds.find((id) => wsPostIds.includes(id));
          if (directPostId) {
            matchedPost = await postRepo.findById(directPostId).catch(() => null);
          }
        }
      }
    }

    // 2. Resolve via published post_variants whose platform_metadata.brandMaterialsSlug === slug
    if (!matchedPost && slug) {
      const { data: workspacePosts } = await supabaseAdmin
        .from('posts')
        .select('id')
        .eq('workspace_id', workspaceId)
        .order('published_at', { ascending: false, nullsFirst: false })
        .limit(100);

      const wsPostIds = (workspacePosts || []).map((p: any) => p.id).filter(Boolean);
      if (wsPostIds.length > 0) {
        try {
          const { data: slugVariants } = await supabaseAdmin
            .from('post_variants')
            .select('post_id')
            .in('post_id', wsPostIds)
            .eq('status', 'published')
            .filter('platform_metadata->>brandMaterialsSlug', 'eq', slug)
            .limit(1);

          if (slugVariants?.[0]?.post_id) {
            matchedPost = await postRepo.findById(slugVariants[0].post_id).catch(() => null);
          }
        } catch {
          // platform_metadata column may be absent in older schemas
        }
      }
    }

    // 3. Fallback: latest published post for this profile/workspace
    if (!matchedPost) {
      let recentPosts = await postRepo.findByProfileId(profileId, { status: 'published', limit: 1 });
      if (recentPosts.length === 0) {
        recentPosts = await postRepo.findByWorkspaceId(workspaceId, { status: 'published', limit: 1 });
      }
      if (recentPosts.length === 0) {
        let candidatePosts = await postRepo.findByProfileId(profileId, { limit: 5 });
        if (candidatePosts.length === 0) {
          candidatePosts = await postRepo.findByWorkspaceId(workspaceId, { limit: 5 });
        }
        for (const candidate of candidatePosts) {
          const vs = await postRepo.findVariantsByPostId(candidate.id);
          if (vs.some((v) => v.status === 'published')) {
            recentPosts = [candidate];
            break;
          }
        }
      }
      matchedPost = recentPosts[0] ?? null;
    }

    // Guard workspace scoping before serializing any DB post
    if (matchedPost && matchedPost.workspaceId === workspaceId) {
      const variants = await postRepo.findVariantsByPostId(matchedPost.id);
      const publishedVariants = variants.filter((v) => v.status === 'published');

      const platformItems = await Promise.all(
        publishedVariants.map(async (v) => {
          const platformPosts = await platformRepo.findPlatformPostsByVariant(v.id);
          const rawUrl = platformPosts[0]?.platformUrl ?? (v as unknown as { platformUrl?: string }).platformUrl;
          const rawPostId = platformPosts[0]?.platformPostId ?? (v as unknown as { platformPostId?: string }).platformPostId;
          const safeUrl = buildSafePlatformUrl(v.platform, rawUrl, rawPostId);
          if (!safeUrl) return null;
          return {
            platform: String(v.platform),
            url: safeUrl,
            adaptedContent: v.adaptedContent,
          };
        })
      );

      const validPlatforms = platformItems.filter(
        (item): item is { platform: string; url: string; adaptedContent: string } => Boolean(item)
      );

      if (validPlatforms.length > 0 || matchedPost.content?.trim()) {
        return {
          id: matchedPost.id,
          content: matchedPost.content || validPlatforms[0]?.adaptedContent || '',
          publishedAt:
            matchedPost.publishedAt?.toISOString() ??
            matchedPost.updatedAt?.toISOString() ??
            matchedPost.createdAt?.toISOString() ??
            null,
          platforms: validPlatforms,
        };
      }
    }

    // 4. Last fallback: object entry in linked_posts with sanitized permalink + caption
    for (const entry of linkedEntries) {
      if (entry && typeof entry === 'object') {
        const safePermalink = sanitizeHref(String(entry.permalink || '').trim(), { allowMailto: false });
        const caption = typeof entry.caption === 'string' ? entry.caption.trim() : '';
        if (safePermalink && caption) {
          const platformGuess = safePermalink.includes('instagram.com')
            ? 'instagram'
            : safePermalink.includes('facebook.com') || safePermalink.includes('fb.com')
              ? 'facebook'
              : safePermalink.includes('threads.net')
                ? 'threads'
                : safePermalink.includes('linkedin.com')
                  ? 'linkedin'
                  : 'website';
          return {
            id: typeof entry.id === 'string' ? entry.id : undefined,
            content: caption,
            publishedAt: typeof entry.timestamp === 'string' ? entry.timestamp : null,
            platforms: [{ platform: platformGuess, url: safePermalink }],
          };
        }
      }
    }

    return null;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { subdomain, slug } = await params;

  try {
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('id, workspace_id, user_id, name, subdomain, headline, avatar_url, visibility')
      .eq('subdomain', subdomain)
      .maybeSingle();

    if (!profile || profile.visibility === 'private') {
      return {
        title: 'Brand Materials Not Found | UNOOL',
        robots: { index: false, follow: false },
      };
    }

    const { data: page } = await supabaseAdmin
      .from('brand_materials_pages')
      .select('title, tagline, description, is_published')
      .eq('workspace_id', profile.workspace_id)
      .eq('slug', slug)
      .eq('is_published', true)
      .maybeSingle();

    if (!page) {
      return {
        title: 'Brand Materials Not Found | UNOOL',
        robots: { index: false, follow: false },
      };
    }

    const pageTitle = page.title || `${profile.name || subdomain}'s Brand Materials`;
    const pageDescription =
      page.tagline ||
      page.description ||
      `Explore official brand and product materials curated by @${subdomain} on UNOOL.`;

    return {
      title: `${pageTitle} — @${subdomain} | UNOOL`,
      description: pageDescription,
      robots: getBrandMaterialsRobots(profile.visibility),
      openGraph: {
        title: `${pageTitle} — @${subdomain}`,
        description: pageDescription,
        images: profile.avatar_url ? [{ url: profile.avatar_url }] : [],
      },
    };
  } catch {
    return {
      title: 'Brand Materials Showcase | UNOOL',
    };
  }
}

export default async function BrandMaterialsSlugPage({ params, searchParams }: PageProps) {
  const { subdomain, slug } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : {};

  if (!subdomain) {
    notFound();
  }

  // Fetch creator profile including active template theme and visibility
  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, workspace_id, user_id, name, subdomain, headline, role, company, bio, avatar_url, theme, visibility')
    .eq('subdomain', subdomain)
    .maybeSingle();

  if (profile && profile.visibility === 'private') {
    let viewerUserId: string | null = null;
    try {
      const user = await getUser();
      viewerUserId = user?.id ?? null;
    } catch {
      viewerUserId = null;
    }
    if (!canViewBrandMaterialsProfile(profile, viewerUserId)) {
      notFound();
    }
  }

  if (!profile) {
    return (
      <div className="min-h-screen bg-[#08090C] text-[#F4EFE7] flex items-center justify-center p-6 text-center font-sans">
        <div className="max-w-md w-full p-8 rounded-3xl bg-white/[0.03] border border-white/10 backdrop-blur-md">
          <Layers className="w-12 h-12 text-white/30 mx-auto mb-4" />
          <h1 className="text-2xl font-bold mb-2">Profile Not Found</h1>
          <p className="text-sm text-white/60 mb-6">
            The profile for <span className="text-white font-mono">@{subdomain}</span> does not exist or has been updated.
          </p>
          <Link
            href="/"
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-xs font-semibold bg-white text-black hover:bg-white/90 transition-all"
          >
            Go to UNOOL Home
          </Link>
        </div>
      </div>
    );
  }

  // Fetch brand materials page for this workspace and slug — only published pages (B-14)
  const { data: pageData } = await supabaseAdmin
    .from('brand_materials_pages')
    .select('*')
    .eq('workspace_id', profile.workspace_id)
    .eq('slug', slug)
    .eq('is_published', true)
    .maybeSingle();

  // If page not published or not found yet
  if (!pageData) {
    return (
      <div className="min-h-screen bg-[#08090C] text-[#F4EFE7] flex items-center justify-center p-6 text-center font-sans">
        <div className="max-w-md w-full p-8 rounded-3xl bg-white/[0.03] border border-white/10 backdrop-blur-md flex flex-col items-center">
          <div className="w-14 h-14 rounded-full bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mb-4">
            <Layers className="w-6 h-6 text-indigo-400" />
          </div>
          <h1 className="text-2xl font-bold mb-2">Materials Page Coming Soon</h1>
          <p className="text-sm text-white/60 mb-6 leading-relaxed">
            <span className="text-white font-semibold">@{subdomain}</span> has not published brand materials under <span className="font-mono text-white/80">/{slug}</span> yet.
          </p>
          <Link
            href={`/u/${subdomain}`}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-xs font-semibold bg-white text-black hover:bg-white/90 transition-all"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Visit @{subdomain}'s Main Profile</span>
          </Link>
        </div>
      </div>
    );
  }

  const appUrl = config.NEXT_PUBLIC_APP_URL || 'https://unool.co';

  // Always derive template, accent color & color mode from the creator's LIVE profile theme
  const templateVisibility = await getTemplateVisibilityConfig();
  const profileTheme = (profile.theme && typeof profile.theme === 'object' ? profile.theme : {}) as Record<string, any>;
  const rawProfileTemplate = profileTheme.template || profileTheme.preset || 'lone';
  const liveTemplate = resolveEffectiveTemplateId(
    normalizeTemplateId(rawProfileTemplate),
    templateVisibility
  );
  const rawProfileAccent =
    typeof profileTheme.accentColor === 'string' && profileTheme.accentColor.trim()
      ? profileTheme.accentColor.trim()
      : typeof profileTheme.primaryColor === 'string' && profileTheme.primaryColor.trim()
        ? profileTheme.primaryColor.trim()
        : '';
  const profileAccentColor = rawProfileAccent ? normalizeHex(rawProfileAccent, '') : undefined;
  const profileColorMode =
    profileTheme.colorMode === 'dark' || profileTheme.colorMode === 'light'
      ? profileTheme.colorMode
      : undefined;

  // Mask Cloudflare R2 URLs and strictly sanitize outbound material/CTA URLs against XSS
  const maskUrl = (rawUrl?: string | null): string => sanitizeBrandMaterialUrl(rawUrl);

  const pageTheme = (pageData.theme && typeof pageData.theme === 'object' ? pageData.theme : {}) as Record<string, any>;
  const linkedPostsRaw = pageTheme.linked_posts ?? pageData.linked_posts ?? [];

  const [livePost, followReminder] = await Promise.all([
    resolveLivePostForBrandPage({
      workspaceId: profile.workspace_id,
      profileId: profile.id,
      slug,
      linkedPostsRaw,
    }),
    loadWorkspaceFollowReminderConfig(profile.workspace_id),
  ]);

  const creatorProfile: CreatorProfile = {
    name: profile.name,
    subdomain: profile.subdomain,
    avatarUrl: sanitizeHref(profile.avatar_url, { allowMailto: false }),
    headline: profile.headline,
    role: profile.role,
    company: profile.company,
    bio: profile.bio,
    location: typeof profileTheme.location === 'string' ? profileTheme.location : null,
  };

  const materialsPageData: BrandMaterialsPageData = {
    id: pageData.id,
    slug: pageData.slug,
    title: pageData.title,
    tagline: pageData.tagline,
    description: pageData.description,
    primary_cta_label: pageData.primary_cta_label,
    primary_cta_url: sanitizeBrandMaterialCtaUrl(pageData.primary_cta_url),
    materials: (pageData.materials || []).map((m: any) => ({
      ...m,
      url: maskUrl(m.url),
      thumbnailUrl: m.thumbnailUrl ? maskUrl(m.thumbnailUrl) : undefined,
    })),
    // Spread saved page theme FIRST so live profile template & accent always win over stale saved values
    theme: {
      ...pageTheme,
      accentColor: profileAccentColor || pageTheme.accentColor,
      template: liveTemplate,
    },
    is_published: pageData.is_published,
  };

  return (
    <BrandMaterialsPageView
      subdomain={subdomain}
      slug={slug}
      pageData={materialsPageData}
      profile={creatorProfile}
      appUrl={appUrl}
      liveTemplate={liveTemplate}
      profileAccentColor={profileAccentColor}
      profileColorMode={profileColorMode}
      livePost={livePost}
      searchParams={resolvedSearchParams}
      followReminder={followReminder}
    />
  );
}
