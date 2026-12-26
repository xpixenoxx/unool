import type { Metadata } from 'next';
import { sanitizeHref } from '@/lib/validation/profileSchemas';

export interface BrandMaterialsProfileVisibility {
  visibility?: string | null;
  user_id?: string | null;
}

/**
 * Masks Cloudflare R2 asset URLs to `/api/media/...` and strictly validates
 * all outbound URLs against `http:` / `https:` to prevent stored XSS (`javascript:`, `data:`, `vbscript:`).
 */
export function sanitizeBrandMaterialUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  const matchR2Dev = trimmed.match(/^https?:\/\/[^/]+\.r2\.dev\/(.+)$/i);
  if (matchR2Dev) return `/api/media/${matchR2Dev[1]}`;
  const matchR2Storage = trimmed.match(/^https?:\/\/[^/]+\.r2\.cloudflarestorage\.com\/[^/]+\/(.+)$/i);
  if (matchR2Storage) return `/api/media/${matchR2Storage[1]}`;
  if (trimmed.startsWith('/api/media/') && !trimmed.startsWith('//')) return trimmed;

  return sanitizeHref(trimmed, { allowMailto: false }) || '';
}

export function sanitizeBrandMaterialCtaUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  return sanitizeHref(rawUrl.trim(), { allowMailto: true });
}

/**
 * Enforces visibility access control on /u/[subdomain]/[slug].
 * - `public` and `unlisted` profiles are viewable by direct link.
 * - `private` profiles are viewable ONLY by the owning authenticated user.
 */
export function canViewBrandMaterialsProfile(
  profile: BrandMaterialsProfileVisibility | null | undefined,
  viewerUserId?: string | null
): boolean {
  if (!profile) return false;
  const visibility = (profile.visibility || 'public').toLowerCase();
  if (visibility === 'private') {
    return Boolean(viewerUserId && profile.user_id && viewerUserId === profile.user_id);
  }
  return true;
}

/**
 * Returns robots directives for Brand Materials pages.
 * `private` and `unlisted` pages must never be indexed by search engines.
 */
export function getBrandMaterialsRobots(visibility?: string | null): Metadata['robots'] {
  const normalized = (visibility || 'public').toLowerCase();
  if (normalized === 'public') {
    return { index: true, follow: true };
  }
  return { index: false, follow: false };
}
