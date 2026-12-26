import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  buildPublicProfileMetadata,
  sanitizeOgImageUrl,
} from '../publicProfileMetadata';
import type { PublicProfileApiPayload } from '../publicProfilePayload';

function makeProfile(overrides: Partial<PublicProfileApiPayload> = {}): PublicProfileApiPayload {
  return {
    id: 'prof-1',
    workspaceId: 'ws-1',
    workspace_id: 'ws-1',
    userId: 'user-1',
    user_id: 'user-1',
    subdomain: 'arjun',
    name: 'Arjun Rao',
    headline: 'Founder & Creator',
    bio: 'Building practical AI workflows.',
    role: 'founder',
    company: 'DemoCo',
    avatarUrl: 'https://unool.co/avatar.png',
    avatar_url: 'https://unool.co/avatar.png',
    location: 'Bengaluru',
    timezone: 'Asia/Kolkata',
    availabilityBadge: null,
    links: [],
    proofPoints: [],
    proof_points: [],
    proofs: [],
    openTo: [],
    open_to: [],
    socialHandles: {},
    seo: {
      title: 'Arjun Rao — Official Profile',
      description: 'Founder & creator page on Unool.',
      image: 'https://unool.co/og-arjun.png',
    },
    theme: {
      template: 'lone',
      preset: 'minimal',
      accentColor: '#2563EB',
      customCss: null,
    },
    hideBadge: false,
    whiteLabel: false,
    features: { badge_removal: false, white_label: false },
    visibility: 'public',
    recentActivity: null,
    createdAt: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('buildPublicProfileMetadata & sanitizeOgImageUrl', () => {
  it('builds canonical, OpenGraph, Twitter, and indexable robots for public profiles', () => {
    const meta = buildPublicProfileMetadata(makeProfile(), 'arjun');
    expect(meta.title).toBe('Arjun Rao — Official Profile');
    expect(meta.description).toBe('Founder & creator page on Unool.');
    expect(meta.alternates?.canonical).toBe('https://unool.co/u/arjun');
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.openGraph?.title).toBe('Arjun Rao — Official Profile');
    expect(meta.twitter).toMatchObject({
      card: 'summary_large_image',
      images: ['https://unool.co/og-arjun.png'],
    });
  });

  it('sets noindex/nofollow for unlisted profiles while preserving share card metadata', () => {
    const meta = buildPublicProfileMetadata(makeProfile({ visibility: 'unlisted' }), 'arjun');
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.openGraph?.title).toBe('Arjun Rao — Official Profile');
  });

  it('never leaks private or missing profile data into metadata', () => {
    const privMeta = buildPublicProfileMetadata(
      makeProfile({
        visibility: 'private',
        name: 'SECRET_NAME',
        bio: 'SECRET_BIO',
        email: 'secret@example.com',
        seo: { title: 'SECRET_TITLE', description: 'SECRET_DESC', image: 'https://secret.local/img.png' },
      }),
      'secret-user'
    );
    expect(privMeta.title).toBe('Profile Not Found | Unool');
    expect(privMeta.robots).toEqual({ index: false, follow: false });
    expect(JSON.stringify(privMeta)).not.toContain('SECRET_');
    expect(JSON.stringify(privMeta)).not.toContain('secret@example.com');

    const nullMeta = buildPublicProfileMetadata(null, 'missing');
    expect(nullMeta.title).toBe('Profile Not Found | Unool');
    expect(nullMeta.robots).toEqual({ index: false, follow: false });
  });

  it('rejects javascript:, data:, and malformed OG image URLs', () => {
    expect(sanitizeOgImageUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeOgImageUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBeNull();
    expect(sanitizeOgImageUrl('ftp://example.com/a.png')).toBeNull();
    expect(sanitizeOgImageUrl('//evil.com/x.png')).toBeNull();
    expect(sanitizeOgImageUrl('https://unool.co/ok.png')).toBe('https://unool.co/ok.png');
  });

  it('property-based: never emits non-http(s) OG image URLs or leaks private names', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 60 }),
        fc.oneof(
          fc.constant('javascript:alert(1)'),
          fc.constant('data:text/html,<script>alert(1)</script>'),
          fc.constant('vbscript:msgbox(1)'),
          fc.string({ maxLength: 80 })
        ),
        (secretName, rawImg) => {
          const sanitized = sanitizeOgImageUrl(rawImg);
          if (sanitized !== null) {
            expect(sanitized.startsWith('https://') || sanitized.startsWith('http://')).toBe(true);
          }

          const privMeta = buildPublicProfileMetadata(
            makeProfile({
              visibility: 'private',
              name: secretName,
              seo: { title: secretName, description: secretName, image: rawImg },
            }),
            'private-slug'
          );
          expect(privMeta.robots).toEqual({ index: false, follow: false });
          expect(privMeta.openGraph).toBeUndefined();
          expect(privMeta.title).toBe('Profile Not Found | Unool');
        }
      ),
      { numRuns: 100 }
    );
  });
});
