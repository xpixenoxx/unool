import { describe, it, expect } from 'vitest';
import {
  appendLinkIfMissing,
  ensureBrandLinksInText,
  extractStudioDraftSnapshotFromVariants,
  sanitizeStudioDraftSnapshot,
} from '../studioDraftState';

describe('studioDraftState snapshot persistence & restore', () => {
  it('preserves all user-configured Studio fields on sanitize', () => {
    const snap = sanitizeStudioDraftSnapshot({
      version: 1,
      mode: 'ai',
      sourceContent: 'Launch announcement draft',
      quickContent: 'Quick version',
      selectedConnectionIds: ['conn-ig-1', 'conn-pin-1', 'conn-ig-1'],
      activeTab: 'conn-ig-1',
      previewPlatform: 'instagram',
      personalizeWithProfile: false,
      instagramFirstComment: 'Check the link in bio!',
      pinterestOptions: {
        boardId: 'board-123',
        title: 'Launch Pin',
        link: 'https://unool.co/launch',
        altText: 'Product launch preview',
      },
      youtubeOptions: {
        title: 'Launch Video',
        description: 'Demo walkthrough',
        visibility: 'unlisted',
        categoryId: '28',
        tags: ['launch', 'saas'],
      },
      redditOptions: {
        targetType: 'subreddit',
        subreddit: 'SideProject',
        title: 'We shipped!',
        postKind: 'self',
        nsfw: false,
        spoiler: false,
      },
      studioAutoDmRule: {
        enabled: true,
        keywords: 'GUIDE, LINK',
        dmMessage: 'Here is the link!',
        dmCtaUrl: 'https://unool.co/guide',
        requireFollow: true,
        captureEmail: true,
        capturePhone: false,
      },
      attachedBrandSlug: 'launch-kit',
      attachedBrandUrl: 'https://creator.unool.co/launch-kit',
      scheduleDate: '2026-12-31T09:00',
      scheduleStrategy: 'cascading',
    });

    expect(snap).toBeDefined();
    expect(snap?.selectedConnectionIds).toEqual(['conn-ig-1', 'conn-pin-1']);
    expect(snap?.instagramFirstComment).toBe('Check the link in bio!');
    expect(snap?.pinterestOptions?.boardId).toBe('board-123');
    expect(snap?.pinterestOptions?.title).toBe('Launch Pin');
    expect(snap?.redditOptions?.subreddit).toBe('SideProject');
    expect(snap?.studioAutoDmRule?.enabled).toBe(true);
    expect(snap?.studioAutoDmRule?.dmCtaUrl).toBe('https://unool.co/guide');
    expect(snap?.attachedBrandSlug).toBe('launch-kit');
    expect(snap?.attachedBrandUrl).toBe('https://creator.unool.co/launch-kit');
    expect(snap?.scheduleStrategy).toBe('cascading');
  });

  it('extracts studioState from variants and falls back to per-platform metadata on legacy drafts', () => {
    const legacy = extractStudioDraftSnapshotFromVariants([
      {
        platform: 'instagram',
        platformConnectionId: 'conn-ig',
        autoFirstComment: 'First comment on IG',
        platformMetadata: null,
      },
      {
        platform: 'pinterest',
        platformConnectionId: 'conn-pin',
        platformMetadata: {
          pinterest: {
            boardId: 'board-99',
            title: 'Legacy Pin Title',
            link: 'https://example.com',
            altText: 'Alt text',
          },
        },
      },
      {
        platform: 'reddit',
        platformConnectionId: 'conn-rd',
        platformMetadata: {
          reddit: {
            targetType: 'subreddit',
            subreddit: 'programming',
            title: 'Legacy Reddit',
            postKind: 'self',
          },
        },
      },
    ]);

    expect(legacy).not.toBeNull();
    expect(legacy?.selectedConnectionIds).toEqual(['conn-ig', 'conn-pin', 'conn-rd']);
    expect(legacy?.instagramFirstComment).toBe('First comment on IG');
    expect(legacy?.pinterestOptions?.boardId).toBe('board-99');
    expect(legacy?.redditOptions?.subreddit).toBe('programming');
  });
});

describe('Brand Materials link insertion & preservation', () => {
  it('appends links cleanly without duplicating existing URLs', () => {
    const url = 'https://usha.unool.co/new-post-resources';
    expect(appendLinkIfMissing('', url)).toBe(url);
    expect(appendLinkIfMissing('Check this out!', url)).toBe(`Check this out!\n\n${url}`);
    expect(appendLinkIfMissing(`See ${url} for details`, url)).toBe(`See ${url} for details`);
    expect(appendLinkIfMissing(`See ${url.toUpperCase()}`, url)).toBe(`See ${url.toUpperCase()}`);
  });

  it('preserves Brand Materials links dropped by AI adaptation', () => {
    const url = 'https://usha.unool.co/new-post-resources';
    const source = `Launching our guide today!\n\n${url}`;
    const aiDropped = 'Big launch day! Grab our brand-new guide now.';
    expect(ensureBrandLinksInText(aiDropped, source)).toBe(`${aiDropped}\n\n${url}`);

    const aiKept = `Big launch day! Full guide: ${url}`;
    expect(ensureBrandLinksInText(aiKept, source)).toBe(aiKept);

    const explicitOnly = ensureBrandLinksInText('Fresh draft', 'No link in idea', url);
    expect(explicitOnly).toBe(`Fresh draft\n\n${url}`);
  });
});
