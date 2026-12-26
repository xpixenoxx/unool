import { describe, expect, it } from 'vitest';
import {
  canViewBrandMaterialsProfile,
  getBrandMaterialsRobots,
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
});
