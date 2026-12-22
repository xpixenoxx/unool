import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignalYouTubePanel } from '../SignalYouTubePanel';
import type { SignalYouTubePayload } from '@/lib/platforms/youtube/analytics';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function buildFullPayload(): SignalYouTubePayload {
  return {
    connected: true,
    workspaceId: 'ws-1',
    range: '30d',
    startDate: '2026-11-22',
    endDate: '2026-12-21',
    channels: [
      {
        connectionId: 'conn-1',
        channelId: 'UC123',
        title: 'Unool Creator Lab',
        handle: '@unoollab',
        avatarUrl: null,
        hasAnalyticsScope: true,
        hasMonetaryScope: true,
      },
    ],
    selectedChannel: {
      connectionId: 'conn-1',
      channelId: 'UC123',
      title: 'Unool Creator Lab',
      handle: '@unoollab',
      avatarUrl: null,
      subscribers: 25400,
      hiddenSubscriberCount: false,
      lifetimeViews: 1200000,
      videoCount: 64,
      publishedAt: '2022-01-01T00:00:00Z',
    },
    permissions: {
      hasAnalyticsScope: true,
      hasMonetaryScope: true,
      needsAnalyticsReconnect: false,
      needsMonetaryReconnect: false,
      reconnectUrl: '/api/auth/platform/connect?platform=youtube&workspaceId=ws-1&reconnectConnectionId=conn-1',
    },
    overview: {
      subscribers: 25400,
      subscribersGained: 420,
      subscribersLost: 70,
      netSubscribers: 350,
      views: 84200,
      watchTimeMinutes: 18600, // 310 hrs
      averageViewDurationSec: 215, // 3:35
      averageViewPercentage: 54.2,
      likes: 4100,
      dislikes: 95,
      comments: 312,
      shares: 640,
    },
    dailySeries: [
      {
        date: '2026-12-19',
        views: 2500,
        watchTimeMinutes: 600,
        averageViewDurationSec: 210,
        likes: 120,
        dislikes: 3,
        comments: 12,
        shares: 25,
        subscribersGained: 20,
        subscribersLost: 4,
        netSubscribers: 16,
      },
      {
        date: '2026-12-20',
        views: 3100,
        watchTimeMinutes: 740,
        averageViewDurationSec: 220,
        likes: 180,
        dislikes: 2,
        comments: 18,
        shares: 30,
        subscribersGained: 25,
        subscribersLost: 5,
        netSubscribers: 20,
      },
    ],
    videos: [
      {
        videoId: 'vid-alpha',
        title: 'How to Grow on YouTube',
        thumbnailUrl: null,
        publishedAt: '2026-12-10T00:00:00Z',
        durationSec: 480,
        isShort: false,
        url: 'https://www.youtube.com/watch?v=vid-alpha',
        views: 50000,
        watchTimeMinutes: 12000,
        averageViewDurationSec: 240,
        averageViewPercentage: 50.0,
        likes: 2500,
        dislikes: 60,
        comments: 210,
        shares: 400,
        subscribersGained: 280,
        subscribersLost: 35,
        dataSource: 'analytics',
      },
      {
        videoId: 'vid-beta',
        title: 'Fast Editing Short',
        thumbnailUrl: null,
        publishedAt: '2026-12-18T00:00:00Z',
        durationSec: 42,
        isShort: true,
        url: 'https://www.youtube.com/shorts/vid-beta',
        views: 15000,
        watchTimeMinutes: 1200,
        averageViewDurationSec: 36,
        averageViewPercentage: 85.7,
        likes: 900,
        dislikes: 10,
        comments: 45,
        shares: 180,
        subscribersGained: 95,
        subscribersLost: 12,
        dataSource: 'analytics',
      },
    ],
    demographics: {
      available: true,
      ageGroups: [
        { rawKey: 'age18-24', label: '18–24', percentage: 35.0 },
        { rawKey: 'age25-34', label: '25–34', percentage: 48.5 },
      ],
      genders: [
        { rawKey: 'male', label: 'Male', percentage: 62.0 },
        { rawKey: 'female', label: 'Female', percentage: 38.0 },
      ],
      topCountries: [
        { countryCode: 'US', views: 45000, watchTimeMinutes: 9900, sharePct: 60.0 },
        { countryCode: 'GB', views: 15000, watchTimeMinutes: 3300, sharePct: 20.0 },
      ],
    },
    revenue: {
      status: 'available',
      currency: 'USD',
      estimatedRevenue: 342.8,
      estimatedAdRevenue: 290.2,
      estimatedRedPartnerRevenue: 52.6,
      cpm: 7.45,
      playbackBasedCpm: 9.1,
      monetizedPlaybacks: 46000,
      dailySeries: [
        {
          date: '2026-12-19',
          estimatedRevenue: 140.5,
          estimatedAdRevenue: 120.0,
          estimatedRedPartnerRevenue: 20.5,
          monetizedPlaybacks: 19000,
        },
        {
          date: '2026-12-20',
          estimatedRevenue: 202.3,
          estimatedAdRevenue: 170.2,
          estimatedRedPartnerRevenue: 32.1,
          monetizedPlaybacks: 27000,
        },
      ],
    },
    notices: [],
    fetchedAt: '2026-12-21T12:00:00Z',
  };
}

describe('SignalYouTubePanel', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('renders full channel metrics, video performance, demographics, and revenue', () => {
    const root = createRoot(container);
    act(() => {
      root.render(
        <SignalYouTubePanel
          data={buildFullPayload()}
          loading={false}
          syncing={false}
          error={null}
          selectedConnectionId="conn-1"
          onSelectConnection={vi.fn()}
          onSync={vi.fn()}
        />
      );
    });

    const text = container.textContent || '';
    expect(text).toContain('Unool Creator Lab');
    expect(text).toContain('25.4k');
    expect(text).toContain('+420');
    expect(text).toContain('-70');
    expect(text).toContain('+350 net');
    expect(text).toContain('84.2k');
    expect(text).toContain('310 hrs');
    expect(text).toContain('3:35');
    expect(text).toContain('4.1k'); // likes
    expect(text).toContain('95'); // dislikes
    expect(text).toContain('312'); // comments
    expect(text).toContain('640'); // shares
    expect(text).toContain('$342.80');
    expect(text).toContain('$290.20');
    expect(text).toContain('$52.60');
    expect(text).toContain('$7.45');
    expect(text).toContain('25–34');
    expect(text).toContain('Male:');
    expect(text).toContain('US');

    // Search filters video table
    const searchInput = container.querySelector('input[type="search"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(searchInput, 'Short');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('Fast Editing Short');
    expect(container.textContent).not.toContain('How to Grow on YouTube');

    act(() => {
      root.unmount();
    });
  });

  it('renders reconnect banner and honest em-dashes when Analytics scope is missing', () => {
    const payload = buildFullPayload();
    payload.permissions.hasAnalyticsScope = false;
    payload.permissions.hasMonetaryScope = false;
    payload.permissions.needsAnalyticsReconnect = true;
    payload.permissions.needsMonetaryReconnect = true;
    payload.overview = {
      subscribers: 25400,
      subscribersGained: null,
      subscribersLost: null,
      netSubscribers: null,
      views: null,
      watchTimeMinutes: null,
      averageViewDurationSec: null,
      averageViewPercentage: null,
      likes: null,
      dislikes: null,
      comments: null,
      shares: null,
    };
    payload.dailySeries = [];
    payload.demographics = {
      available: false,
      reason: 'Reconnect your YouTube channel with Analytics access.',
      ageGroups: [],
      genders: [],
      topCountries: [],
    };
    payload.revenue = {
      status: 'scope_missing',
      reason: 'Reconnect for monetary Analytics access.',
      currency: 'USD',
      estimatedRevenue: null,
      estimatedAdRevenue: null,
      estimatedRedPartnerRevenue: null,
      cpm: null,
      playbackBasedCpm: null,
      monetizedPlaybacks: null,
      dailySeries: [],
    };

    const root = createRoot(container);
    act(() => {
      root.render(
        <SignalYouTubePanel
          data={payload}
          loading={false}
          syncing={false}
          error={null}
          selectedConnectionId="conn-1"
          onSelectConnection={vi.fn()}
          onSync={vi.fn()}
        />
      );
    });

    const banner = container.querySelector('[data-testid="youtube-reconnect-banner"]');
    expect(banner).not.toBeNull();
    const reconnectLink = banner?.querySelector('a') as HTMLAnchorElement;
    expect(reconnectLink?.getAttribute('href')).toContain('reconnectConnectionId=conn-1');
    expect(container.textContent).toContain('Reconnect for revenue scope');
    expect(container.textContent).toContain('—');
    const videoReconnect = container.querySelector('[data-testid="youtube-video-reconnect-cta"]') as HTMLAnchorElement;
    expect(videoReconnect).not.toBeNull();
    expect(videoReconnect?.getAttribute('href')).toContain('reconnectConnectionId=conn-1');

    act(() => {
      root.unmount();
    });
  });

  it('renders live status indicator and toggles real-time refresh', () => {
    const onToggleLiveRefresh = vi.fn();
    const root = createRoot(container);
    act(() => {
      root.render(
        <SignalYouTubePanel
          data={buildFullPayload()}
          loading={false}
          syncing={false}
          error={null}
          selectedConnectionId="conn-1"
          onSelectConnection={vi.fn()}
          onSync={vi.fn()}
          liveRefresh={true}
          onToggleLiveRefresh={onToggleLiveRefresh}
        />
      );
    });

    const liveStatus = container.querySelector('[data-testid="youtube-live-status"]');
    expect(liveStatus?.textContent).toContain('Live');
    const toggleBtn = container.querySelector('[data-testid="youtube-live-toggle"]') as HTMLButtonElement;
    expect(toggleBtn?.textContent).toContain('Live 30s');
    act(() => {
      toggleBtn.click();
    });
    expect(onToggleLiveRefresh).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
  });

  it('renders connect CTA when no YouTube channel is connected', () => {
    const root = createRoot(container);
    act(() => {
      root.render(
        <SignalYouTubePanel
          data={{
            ...buildFullPayload(),
            connected: false,
            channels: [],
            selectedChannel: null,
          }}
          loading={false}
          syncing={false}
          error={null}
          selectedConnectionId={null}
          onSelectConnection={vi.fn()}
          onSync={vi.fn()}
        />
      );
    });

    expect(container.textContent).toContain('Connect your YouTube channel');
    const link = container.querySelector('a') as HTMLAnchorElement;
    expect(link?.getAttribute('href')).toBe('/onboarding/connect');

    act(() => {
      root.unmount();
    });
  });

  it('renders Lifetime badge on lifetime-hydrated videos and inline diagnostic notice when all videos are data_api', () => {
    const payload = buildFullPayload();
    payload.notices = ['YouTube Analytics API is disabled in your Google Cloud project.'];
    payload.videos = [
      {
        ...payload.videos[0],
        dataSource: 'data_api',
        metricWindow: 'lifetime',
        watchTimeMinutes: null,
        averageViewDurationSec: null,
        dislikes: null,
        shares: null,
        subscribersGained: null,
        subscribersLost: null,
      },
    ];

    const root = createRoot(container);
    act(() => {
      root.render(
        <SignalYouTubePanel
          data={payload}
          loading={false}
          syncing={false}
          error={null}
          selectedConnectionId="conn-1"
          onSelectConnection={vi.fn()}
          onSync={vi.fn()}
        />
      );
    });

    expect(container.querySelector('[data-testid="youtube-video-diagnostic-notice"]')?.textContent).toContain(
      'YouTube Analytics API is disabled'
    );
    expect(container.querySelector('[data-testid="youtube-video-lifetime-badge"]')?.textContent).toBe(
      'Lifetime'
    );

    act(() => {
      root.unmount();
    });
  });
});
