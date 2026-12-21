import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignalStoriesPanel } from '../SignalStoriesPanel';
import type { SignalStoriesPayload } from '@/lib/stories/storyAnalytics';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function buildMockStoriesPayload(): SignalStoriesPayload {
  return {
    range: '30d',
    operational: {
      total: 2,
      published: 1,
      draft: 1,
      scheduled: 0,
      failed: 0,
      publishing: 0,
    },
    totals: {
      replies: 7,
      reactions: 14,
      likes: 9,
      views: 1250,
      reach: 980,
      shares: 12,
      aiRepliesSent: 6,
      flaggedCount: 1,
    },
    syncHealth: {
      lastSyncedAt: '2026-12-21T10:00:00Z',
      syncedJobs: 1,
      expiredWindowJobs: 0,
      unsupportedJobs: 0,
    },
    stories: [
      {
        id: 'story-pub-1',
        title: 'Launch Day Teaser',
        status: 'published',
        isTemplate: false,
        slideCount: 2,
        thumbnailUrl: null,
        thumbnailMediaType: 'none',
        firstSlideHeadline: 'Big news dropping soon!',
        destinations: ['instagram_story'],
        scheduledAt: null,
        publishedAt: '2026-12-21T09:00:00Z',
        createdAt: '2026-12-21T08:00:00Z',
        updatedAt: '2026-12-21T09:00:00Z',
        jobs: [],
        metrics: {
          replies: 7,
          reactions: 14,
          likes: 9,
          positiveReactions: 13,
          negativeReactions: 1,
          views: 1250,
          reach: 980,
          shares: 12,
          totalInteractions: 33,
          aiRepliesSent: 6,
          flaggedCount: 1,
          hasMetaInsights: true,
          hasWebhookData: true,
          lastSyncedAt: '2026-12-21T10:00:00Z',
        },
        recentEvents: [
          {
            id: 'ev-1',
            type: 'reply',
            senderUsername: 'maya',
            text: 'Love this launch!',
            sentiment: 'positive',
            outcome: 'story_reply_sent',
            aiReply: 'Thanks so much Maya! Glad you liked it.',
            timestamp: '2026-12-21T09:30:00Z',
          },
        ],
        canResume: true,
        resumeUrl: '/dashboard/stories?storyId=story-pub-1',
      },
      {
        id: 'story-draft-1',
        title: 'Weekend Promo Draft',
        status: 'draft',
        isTemplate: false,
        slideCount: 1,
        thumbnailUrl: null,
        thumbnailMediaType: 'none',
        firstSlideHeadline: null,
        destinations: ['instagram_story'],
        scheduledAt: null,
        publishedAt: null,
        createdAt: '2026-12-21T10:00:00Z',
        updatedAt: '2026-12-21T10:15:00Z',
        jobs: [],
        metrics: {
          replies: 0,
          reactions: 0,
          likes: 0,
          positiveReactions: 0,
          negativeReactions: 0,
          views: null,
          reach: null,
          shares: null,
          totalInteractions: 0,
          aiRepliesSent: 0,
          flaggedCount: 0,
          hasMetaInsights: false,
          hasWebhookData: false,
          lastSyncedAt: null,
        },
        recentEvents: [],
        canResume: true,
        resumeUrl: '/dashboard/stories?storyId=story-draft-1',
      },
    ],
  };
}

describe('SignalStoriesPanel', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('renders KPI cards, published & resumable draft cards, filter pills, and expandable activity', () => {
    const onFilterChange = vi.fn();
    const root = createRoot(container);

    act(() => {
      root.render(
        <SignalStoriesPanel
          data={buildMockStoriesPayload()}
          loading={false}
          error={null}
          isSyncing={false}
          filters={{ status: 'all', destination: 'all', sort: 'newest', search: '' }}
          onSync={vi.fn()}
          onRefresh={vi.fn()}
          onFilterChange={onFilterChange}
        />
      );
    });

    // KPI counts
    expect(container.querySelector('[data-testid="stories-kpi-replies"]')?.textContent).toBe('7');
    expect(container.querySelector('[data-testid="stories-kpi-reactions"]')?.textContent).toBe('14');
    expect(container.querySelector('[data-testid="stories-kpi-likes"]')?.textContent).toBe('9');
    expect(container.querySelector('[data-testid="stories-kpi-views"]')?.textContent).toBe('1.3k');

    // Resume Draft link points directly to /dashboard/stories?storyId=story-draft-1
    const resumeDraftLink = container.querySelector(
      '[data-testid="story-resume-link-story-draft-1"]'
    ) as HTMLAnchorElement;
    expect(resumeDraftLink).not.toBeNull();
    expect(resumeDraftLink.textContent).toContain('Resume Draft');
    expect(resumeDraftLink.getAttribute('href')).toBe('/dashboard/stories?storyId=story-draft-1');

    // Open in Studio link for published story
    const openPubLink = container.querySelector(
      '[data-testid="story-resume-link-story-pub-1"]'
    ) as HTMLAnchorElement;
    expect(openPubLink.textContent).toContain('Open in Studio');

    // Status filter pill callback
    act(() => {
      (container.querySelector('[data-testid="stories-filter-draft"]') as HTMLButtonElement).click();
    });
    expect(onFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'draft' })
    );

    // Expand activity drawer on published story
    act(() => {
      (container.querySelector('[data-testid="story-activity-toggle-story-pub-1"]') as HTMLButtonElement).click();
    });
    const drawer = container.querySelector('[data-testid="story-activity-drawer-story-pub-1"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain('Love this launch!');
    expect(drawer?.textContent).toContain('@maya');

    act(() => {
      root.unmount();
    });
  });
});
