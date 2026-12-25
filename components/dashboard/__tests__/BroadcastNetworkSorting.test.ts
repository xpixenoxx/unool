import { describe, it, expect } from 'vitest';
import {
  ALL_EXISTING_PLATFORMS,
  getSortedBroadcastPlatforms,
} from '@/app/dashboard/DashboardClient';

describe('Broadcast Network Overview - Platform Sorting and Display', () => {
  it('contains exactly 15 active supported platforms in Core-first order', () => {
    expect(ALL_EXISTING_PLATFORMS).toHaveLength(15);

    const ids = ALL_EXISTING_PLATFORMS.map((p) => p.id);
    expect(ids).toEqual([
      'instagram',
      'linkedin',
      'threads',
      'facebook',
      'youtube',
      'pinterest',
      'discord',
      'x',
      'bluesky',
      'telegram',
      'reddit',
      'mastodon',
      'hashnode',
      'devto',
      'manual',
    ]);
  });

  it('shows exactly 8 platforms when 0 platforms are connected (Core-first)', () => {
    const emptyConnections = {};
    const result = getSortedBroadcastPlatforms(emptyConnections);

    expect(result).toHaveLength(8);
    expect(result.every((p) => p.connected === false)).toBe(true);
    expect(result.map((p) => p.id)).toEqual([
      'instagram',
      'linkedin',
      'threads',
      'facebook',
      'youtube',
      'pinterest',
      'discord',
      'x',
    ]);
  });

  it('sorts connected platforms first and fills remainder up to exactly 8 platforms (7 connected)', () => {
    const connections = {
      instagram: { status: 'connected' },
      linkedin: { status: 'connected' },
      threads: { status: 'connected' },
      facebook: { status: 'connected' },
      youtube: { status: 'connected' },
      pinterest: { status: 'connected' },
      discord: { status: 'connected' },
      x: { status: 'not_connected' },
      reddit: { status: 'not_connected' },
    };

    const result = getSortedBroadcastPlatforms(connections);

    expect(result).toHaveLength(8);
    expect(result.slice(0, 7).every((p) => p.connected === true)).toBe(true);
    expect(result.slice(0, 7).map((p) => p.id)).toEqual([
      'instagram',
      'linkedin',
      'threads',
      'facebook',
      'youtube',
      'pinterest',
      'discord',
    ]);
    expect(result[7].id).toBe('x');
    expect(result[7].connected).toBe(false);
  });

  it('promotes any connected platform from the 15 active platforms into the top 8 (e.g. YouTube & Reddit)', () => {
    const connections = {
      youtube: { status: 'connected' },
      reddit: { status: 'connected' },
    };

    const result = getSortedBroadcastPlatforms(connections);

    expect(result).toHaveLength(8);
    expect(result[0].id).toBe('youtube');
    expect(result[0].connected).toBe(true);
    expect(result[1].id).toBe('reddit');
    expect(result[1].connected).toBe(true);

    expect(result.slice(2)).toHaveLength(6);
    expect(result.slice(2).every((p) => p.connected === false)).toBe(true);
    expect(result.slice(2).map((p) => p.id)).toEqual([
      'instagram',
      'linkedin',
      'threads',
      'facebook',
      'pinterest',
      'discord',
    ]);
  });

  it('always caps at exactly 8 platforms even if more than 8 platforms are connected', () => {
    const connections: Record<string, { status: string }> = {};
    const twelveIds = [
      'instagram',
      'linkedin',
      'threads',
      'facebook',
      'youtube',
      'pinterest',
      'discord',
      'x',
      'bluesky',
      'telegram',
      'reddit',
      'mastodon',
    ];
    for (const id of twelveIds) {
      connections[id] = { status: 'connected' };
    }

    const result = getSortedBroadcastPlatforms(connections);

    expect(result).toHaveLength(8);
    expect(result.every((p) => p.connected === true)).toBe(true);
    expect(result.map((p) => p.id)).toEqual(twelveIds.slice(0, 8));
  });

  it('dynamically adapts when a platform is disconnected', () => {
    const connections: Record<string, { status: string }> = {
      instagram: { status: 'connected' },
      linkedin: { status: 'connected' },
      threads: { status: 'connected' },
    };

    let result = getSortedBroadcastPlatforms(connections);
    expect(result).toHaveLength(8);
    expect(result[0].id).toBe('instagram');
    expect(result[0].connected).toBe(true);

    connections.instagram = { status: 'not_connected' };
    result = getSortedBroadcastPlatforms(connections);

    expect(result).toHaveLength(8);
    expect(result[0].id).toBe('linkedin');
    expect(result[0].connected).toBe(true);
    expect(result[1].id).toBe('threads');
    expect(result[1].connected).toBe(true);
    expect(result[2].id).toBe('instagram');
    expect(result[2].connected).toBe(false);
  });
});

