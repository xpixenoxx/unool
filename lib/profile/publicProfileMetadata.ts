import type { Metadata } from 'next';
import type { PublicProfileApiPayload } from './publicProfilePayload';

const DEFAULT_APP_URL = 'https://unool.co';

function getSafeBaseUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_URL).trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Fallback to default origin
  }
  return DEFAULT_APP_URL;
}

/**
 * Allows only safe http/https URLs for OpenGraph and Twitter images.
 * Rejects javascript:, data:, relative protocol, or malformed strings.
 */
export function sanitizeOgImageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Builds SEO, canonical, OpenGraph, Twitter, and robots metadata for /u/[subdomain].
 * Never leaks data for missing or private profiles.
 */
export function buildPublicProfileMetadata(
  profile: PublicProfileApiPayload | null,
  cleanSubdomain: string
): Metadata {
  if (!profile || profile.visibility === 'private') {
    return {
      title: 'Profile Not Found | Unool',
      description: 'This profile is unavailable.',
      robots: { index: false, follow: false },
    };
  }

  const safeSlug = encodeURIComponent((profile.subdomain || cleanSubdomain || '').trim().toLowerCase());
  const canonicalUrl = `${getSafeBaseUrl()}/u/${safeSlug}`;
  const displayName = (profile.name || profile.subdomain || cleanSubdomain).trim();
  const title = (profile.seo?.title || `${displayName} (@${profile.subdomain || cleanSubdomain}) | Unool`).slice(0, 120);
  const rawDescription =
    profile.seo?.description ||
    profile.headline ||
    profile.bio ||
    `Explore ${displayName}'s links and portfolio on Unool.`;
  const description = rawDescription.replace(/\s+/g, ' ').trim().slice(0, 200);
  const safeImage = sanitizeOgImageUrl(profile.seo?.image || profile.avatarUrl);
  const isIndexable = profile.visibility === 'public';

  return {
    title,
    description,
    alternates: {
      canonical: canonicalUrl,
    },
    robots: isIndexable
      ? { index: true, follow: true }
      : { index: false, follow: false },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      type: 'profile',
      ...(safeImage ? { images: [{ url: safeImage }] } : {}),
    },
    twitter: {
      card: safeImage ? 'summary_large_image' : 'summary',
      title,
      description,
      ...(safeImage ? { images: [safeImage] } : {}),
    },
  };
}
