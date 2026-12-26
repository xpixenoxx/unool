import type { Metadata } from 'next';

export interface BrandMaterialsProfileVisibility {
  visibility?: string | null;
  user_id?: string | null;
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
