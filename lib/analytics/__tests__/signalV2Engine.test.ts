import { describe, expect, it } from 'vitest';
import { computeSignalAnalytics } from '@/lib/analytics/signalEngine';
import {
  buildDeterministicExploreInsights,
  computeAnalyticsDataHash,
  sanitizeInternalHref,
} from '@/lib/analytics/exploreInsights';

describe('Signal 2.0 Analytics Engine', () => {
  const now = new Date('2026-12-21T10:00:00Z');

  it('computes followers gained/lost, net growth, demographics, and ±24h post spike attribution', () => {
    const payload = computeSignalAnalytics({
      now: undefined,
      posts: [
        {
          id: 'p1',
          content: 'Stop sending Check DM replies — try this human opener instead',
          status: 'published',
          publishedAt: '2026-12-20T09:00:00Z',
          createdAt: '2026-12-20T09:00:00Z',
          source: 'unool',
          variants: [
            {
              id: 'v1',
              platform: 'instagram',
              platformPostId: 'ig_media_1',
              status: 'published',
              rawEngagement: {
                likes: 180,
                comments: 42,
                shares: 25,
                saves: 60,
                views: 5000,
                avgWatchTimeMs: 9200,
              },
            },
          ],
        },
        {
          id: 'native:ext_1',
          content: 'Imported Reel straight from Instagram native history',
          status: 'published',
          publishedAt: '2026-12-18T12:00:00Z',
          createdAt: '2026-12-18T12:00:00Z',
          source: 'native',
          aiOrigin: 'native',
          variants: [
            {
              id: 'native-var:ext_1',
              platform: 'instagram',
              platformPostId: 'ig_media_native',
              status: 'published',
              rawEngagement: { likes: 90, comments: 10, shares: 8, saves: 15, views: 2000 },
            },
          ],
        },
      ],
      connectedAccounts: [
        { id: 'conn-ig', platform: 'instagram', accountLabel: 'moremarha', status: 'connected' },
      ],
      accountSnapshots: [
        {
          platformConnectionId: 'conn-ig',
          platform: 'instagram',
          accountLabel: 'moremarha',
          snapshotDate: '2026-12-19',
          followersCount: 1000,
          followersGained: 12,
          followersLost: 3,
          netFollowers: 9,
          reach: 3000,
          views: 4500,
          profileViews: 120,
          accountsEngaged: 250,
          websiteClicks: 18,
          totalInteractions: 310,
        },
        {
          platformConnectionId: 'conn-ig',
          platform: 'instagram',
          accountLabel: 'moremarha',
          snapshotDate: '2026-12-20',
          followersCount: 1031,
          followersGained: 36,
          followersLost: 5,
          netFollowers: 31,
          reach: 6200,
          views: 9100,
          profileViews: 260,
          accountsEngaged: 490,
          websiteClicks: 44,
          totalInteractions: 640,
          demographics: {
            age: { '25-34': 540, '18-24': 310 },
            gender: { F: 420, M: 430 },
            topCountries: [{ name: 'IN', value: 700 }],
            topCities: [{ name: 'Hyderabad', value: 210 }],
            thresholdLimited: false,
          },
          rawMetrics: { gainLossSource: 'native_api' },
        },
      ],
      postAttribution: {
        'instagram::ig_media_1': {
          commentReplies: 38,
          dmsTriggered: 34,
          trackedClicks: 19,
          leadsCaptured: 9,
        },
      },
      bioAnalytics: {
        profileViews: 200,
        profileLinkClicks: 28,
        profileCtaClicks: 6,
        ctrPct: 17,
        topLinks: [],
        topReferrers: [],
      },
      automationSummary: {
        commentReplies: 38,
        dmSent: 34,
        followGateUnlocked: 12,
        highIntentLeads: 15,
        flaggedCount: 0,
        trackedClicks: 19,
        leadsCaptured: 9,
      },
      fullLoopExtra: {
        fbCommentReplies: 10,
        fbDmSent: 7,
        threadsReplies: 5,
      },
      options: { range: '30d', timezone: 'UTC', now },
    });

    expect(payload.audienceGrowth?.totalFollowers).toBe(1031);
    expect(payload.audienceGrowth?.followersGained).toBe(48);
    expect(payload.audienceGrowth?.followersLost).toBe(8);
    expect(payload.audienceGrowth?.netFollowers).toBe(40);
    expect(payload.audienceGrowth?.demographics.hasData).toBe(true);
    expect(payload.audienceGrowth?.demographics.topCities[0]?.name).toBe('Hyderabad');
    expect(payload.audienceGrowth?.postFollowerSpikes[0]?.postId).toBe('p1');

    const p1 = payload.posts.find((p) => p.id === 'p1');
    expect(p1?.virality?.avgWatchTimeMs).toBe(9200);
    expect(p1?.virality?.saveRatePct).toBe(1.2);
    expect(p1?.attribution?.dmsTriggered).toBe(34);
    expect(p1?.attribution?.leadsCaptured).toBe(9);
    expect(p1?.attribution?.followerDelta24h).toBe(31);

    const nativePost = payload.posts.find((p) => p.id === 'native:ext_1');
    expect(nativePost?.originKind).toBe('native');
    expect(nativePost?.source).toBe('native');

    expect(payload.fullLoopFunnel?.stages.length).toBe(6);
    expect(payload.fullLoopFunnel?.platformsIncluded).toContain('Facebook');
    expect(payload.fullLoopFunnel?.platformsIncluded).toContain('Threads');
    expect(payload.recurringPatterns && payload.recurringPatterns.length > 0).toBe(true);

    // Explore Insights deterministic briefing & data hash
    const briefing = buildDeterministicExploreInsights(payload);
    expect(briefing.topWinners[0]?.postId).toBe('p1');
    expect(briefing.followerForensics.gained).toBe(48);
    expect(briefing.followerForensics.lost).toBe(8);
    expect(computeAnalyticsDataHash(payload)).toHaveLength(24);
  });

  it('sanitizes AI-generated internal action hrefs strictly to allowed app paths', () => {
    expect(sanitizeInternalHref('/dashboard/studio?mode=ai')).toBe('/dashboard/studio?mode=ai');
    expect(sanitizeInternalHref('https://evil.example.com/phish')).toBe('/dashboard/studio');
    expect(sanitizeInternalHref('//evil.example.com')).toBe('/dashboard/studio');
    expect(sanitizeInternalHref('javascript:alert(1)')).toBe('/dashboard/studio');
  });
});
