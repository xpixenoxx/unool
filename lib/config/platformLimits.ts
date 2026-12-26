export type SupportedPlatform =
  | 'instagram'
  | 'linkedin'
  | 'threads'
  | 'facebook'
  | 'youtube'
  | 'pinterest'
  | 'discord'
  | 'x'
  | 'bluesky'
  | 'telegram'
  | 'reddit'
  | 'mastodon'
  | 'hashnode'
  | 'devto'
  | 'manual';

export interface PlatformLimitConfig {
  maxVideoSizeMB: number;
  maxImageSizeMB: number;
  maxDurationSeconds?: number;
  requiresMedia?: boolean;
}

export const PLATFORM_LIMITS: Record<SupportedPlatform, PlatformLimitConfig> = {
  linkedin: { maxVideoSizeMB: 5000, maxImageSizeMB: 10, maxDurationSeconds: 600 }, // 10 mins
  x: { maxVideoSizeMB: 512, maxImageSizeMB: 5, maxDurationSeconds: 140 }, // 2m 20s
  threads: { maxVideoSizeMB: 500, maxImageSizeMB: 8, maxDurationSeconds: 300 }, // 5 mins
  facebook: { maxVideoSizeMB: 1000, maxImageSizeMB: 10, maxDurationSeconds: 14400 }, // 4 hours
  instagram: { maxVideoSizeMB: 1000, maxImageSizeMB: 8, maxDurationSeconds: 900, requiresMedia: true }, // 15 mins
  youtube: { maxVideoSizeMB: 5000, maxImageSizeMB: 10, maxDurationSeconds: 43200, requiresMedia: true }, // 12 hours
  pinterest: { maxVideoSizeMB: 2000, maxImageSizeMB: 20, maxDurationSeconds: 900, requiresMedia: true }, // 15 mins
  bluesky: { maxVideoSizeMB: 50, maxImageSizeMB: 1, maxDurationSeconds: 60 },
  reddit: { maxVideoSizeMB: 0, maxImageSizeMB: 0, requiresMedia: false }, // Text-only; native external media upload disabled
  mastodon: { maxVideoSizeMB: 40, maxImageSizeMB: 8 },
  telegram: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  discord: { maxVideoSizeMB: 25, maxImageSizeMB: 25 },
  hashnode: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  devto: { maxVideoSizeMB: 50, maxImageSizeMB: 10 },
  manual: { maxVideoSizeMB: 5000, maxImageSizeMB: 50 },
};

export function getPlatformLimit(platform: string): PlatformLimitConfig {
  const normalized = platform.toLowerCase();
  if (normalized === 'twitter') return PLATFORM_LIMITS.x;
  return PLATFORM_LIMITS[normalized as SupportedPlatform] || { maxVideoSizeMB: 5000, maxImageSizeMB: 50 };
}
