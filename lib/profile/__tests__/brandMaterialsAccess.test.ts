import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  canViewBrandMaterialsProfile,
  getBrandMaterialsRobots,
  sanitizeBrandMaterialCtaUrl,
  sanitizeBrandMaterialUrl,
} from '../brandMaterialsAccess';

describe('brandMaterialsAccess visibility enforcement', () => {
  it('allows public and unlisted profiles by direct link', () => {
    expect(canViewBrandMaterialsProfile({ visibility: 'public', user_id: 'owner-1' }, null)).toBe(true);
    expect(canViewBrandMaterialsProfile({ visibility: 'unlisted', user_id: 'owner-1' }, null)).toBe(true);
    expect(canViewBrandMaterialsProfile({ visibility: null, user_id: 'owner-1' }, null)).toBe(true);
  });

  it('blocks private profiles for anonymous users and non-owners, allows owner only', () => {
    const privateProfile = { visibility: 'private', user_id: 'owner-1' };
    expect(canViewBrandMaterialsProfile(privateProfile, null)).toBe(false);
    expect(canViewBrandMaterialsProfile(privateProfile, undefined)).toBe(false);
    expect(canViewBrandMaterialsProfile(privateProfile, 'other-user')).toBe(false);
    expect(canViewBrandMaterialsProfile(privateProfile, 'owner-1')).toBe(true);
    expect(canViewBrandMaterialsProfile(null, 'owner-1')).toBe(false);
  });

  it('returns indexable robots only for public profiles and noindex for unlisted/private', () => {
    expect(getBrandMaterialsRobots('public')).toEqual({ index: true, follow: true });
    expect(getBrandMaterialsRobots('unlisted')).toEqual({ index: false, follow: false });
    expect(getBrandMaterialsRobots('private')).toEqual({ index: false, follow: false });
  });

  it('masks R2 URLs, preserves https/api-media URLs, and strips XSS schemes', () => {
    expect(sanitizeBrandMaterialUrl('https://pub-abc.r2.dev/assets/kit.pdf')).toBe('/api/media/assets/kit.pdf');
    expect(sanitizeBrandMaterialUrl('/api/media/assets/deck.pdf')).toBe('/api/media/assets/deck.pdf');
    expect(sanitizeBrandMaterialUrl('https://unool.co/deck')).toBe('https://unool.co/deck');
    expect(sanitizeBrandMaterialUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeBrandMaterialUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeBrandMaterialUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeBrandMaterialCtaUrl('mailto:founder@unool.co')).toBe('mailto:founder@unool.co');
    expect(sanitizeBrandMaterialCtaUrl('javascript:alert(document.cookie)')).toBeNull();
  });

  it('fuzz-rejects dangerous schemes in material & CTA URLs (100 fast-check runs)', () => {
    const badSchemeArb = fc.constantFrom('javascript:', 'data:', 'vbscript:', 'file:', '//');
    fc.assert(
      fc.property(badSchemeArb, fc.string({ minLength: 1, maxLength: 40 }), (prefix, tail) => {
        const candidate = `${prefix}${tail}`;
        expect(sanitizeBrandMaterialUrl(candidate)).toBe('');
        expect(sanitizeBrandMaterialCtaUrl(candidate)).toBeNull();
      }),
      { numRuns: 100 }
    );
  });
});
