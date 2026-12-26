export type SupportedPlatform = 'linkedin' | 'x' | 'twitter' | 'threads' | 'facebook' | 'instagram' | 'youtube' | 'pinterest' | 'bluesky' | 'reddit' | 'mastodon' | 'slack' | 'twitch' | 'telegram' | 'discord' | 'manual' | 'dribbble' | 'skool' | 'whop' | 'kick' | 'warpcast' | 'mewe' | 'nostr' | 'medium' | 'lemmy' | 'listmonk' | 'hashnode' | 'devto';

export interface PlatformLimitConfig {
  maxVideoSizeMB: number;
  maxImageSizeMB: number;
  maxDurationSeconds?: number;
  requiresMedia?: boolean;
}

export const PLATFORM_LIMITS: Record<SupportedPlatform, PlatformLimitConfig> = {
  linkedin: { maxVideoSizeMB: 5000, maxImageSizeMB: 10, maxDurationSeconds: 600 }, // 10 mins
  x: { maxVideoSizeMB: 512, maxImageSizeMB: 5, maxDurationSeconds: 140 }, // 2m 20s
  twitter: { maxVideoSizeMB: 512, maxImageSizeMB: 5, maxDurationSeconds: 140 },
  threads: { maxVideoSizeMB: 500, maxImageSizeMB: 8, maxDurationSeconds: 300 }, // 5 mins
  facebook: { maxVideoSizeMB: 1000, maxImageSizeMB: 10, maxDurationSeconds: 14400 }, // 4 hours
  instagram: { maxVideoSizeMB: 1000, maxImageSizeMB: 8, maxDurationSeconds: 900, requiresMedia: true }, // 15 mins
  youtube: { maxVideoSizeMB: 5000, maxImageSizeMB: 10, maxDurationSeconds: 43200, requiresMedia: true }, // 12 hours
  pinterest: { maxVideoSizeMB: 2000, maxImageSizeMB: 20, maxDurationSeconds: 900, requiresMedia: true }, // 15 mins
  bluesky: { maxVideoSizeMB: 50, maxImageSizeMB: 1, maxDurationSeconds: 60 },
  reddit: { maxVideoSizeMB: 0, maxImageSizeMB: 0, requiresMedia: false }, // Text-only; native external media upload disabled
  mastodon: { maxVideoSizeMB: 40, maxImageSizeMB: 8 },
  slack: { maxVideoSizeMB: 1000, maxImageSizeMB: 1000 },
  twitch: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  telegram: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  discord: { maxVideoSizeMB: 25, maxImageSizeMB: 25 },
  manual: { maxVideoSizeMB: 5000, maxImageSizeMB: 50 },
  dribbble: { maxVideoSizeMB: 24, maxImageSizeMB: 10, requiresMedia: true },
  skool: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  whop: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  kick: { maxVideoSizeMB: 5000, maxImageSizeMB: 10, maxDurationSeconds: 43200 },
  warpcast: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  mewe: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  nostr: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  medium: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  lemmy: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  listmonk: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  hashnode: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  devto: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
};

export function getPlatformLimit(platform: string): PlatformLimitConfig {
  return PLATFORM_LIMITS[platform.toLowerCase() as SupportedPlatform] || { maxVideoSizeMB: 5000, maxImageSizeMB: 50 };
}
