export * from './adapter';
export { linkedInAdapter, LinkedInAdapter } from './LinkedInAdapter';
export { threadsAdapter, ThreadsAdapter } from './ThreadsAdapter';
export { xAdapter, XAdapter } from './XAdapter';
export { manualAdapter, ManualAdapter } from './ManualAdapter';
export { facebookAdapter, FacebookAdapter } from './FacebookAdapter';
export { pinterestAdapter, PinterestAdapter } from './PinterestAdapter';
export { youtubeAdapter, YoutubeAdapter } from './YoutubeAdapter';
export { instagramAdapter, InstagramAdapter } from './InstagramAdapter';
export { blueskyAdapter, BlueskyAdapter } from './BlueskyAdapter';
export { redditAdapter, RedditAdapter } from './RedditAdapter';
export { mastodonAdapter, MastodonAdapter } from './MastodonAdapter';
export { telegramAdapter, TelegramAdapter } from './TelegramAdapter';
export { discordAdapter, DiscordAdapter } from './DiscordAdapter';
export { hashnodeAdapter, HashnodeAdapter } from './HashnodeAdapter';
export { devtoAdapter, DevtoAdapter } from './DevtoAdapter';
export { formatFacebookPostUrl, normalizeFacebookUrl } from './facebookUrl';

import { linkedInAdapter } from './LinkedInAdapter';
import { threadsAdapter } from './ThreadsAdapter';
import { xAdapter } from './XAdapter';
import { manualAdapter } from './ManualAdapter';
import { facebookAdapter } from './FacebookAdapter';
import { pinterestAdapter } from './PinterestAdapter';
import { youtubeAdapter } from './YoutubeAdapter';
import { instagramAdapter } from './InstagramAdapter';
import { blueskyAdapter } from './BlueskyAdapter';
import { redditAdapter } from './RedditAdapter';
import { mastodonAdapter } from './MastodonAdapter';
import { telegramAdapter } from './TelegramAdapter';
import { discordAdapter } from './DiscordAdapter';
import { hashnodeAdapter } from './HashnodeAdapter';
import { devtoAdapter } from './DevtoAdapter';
import type { PlatformAdapter } from './adapter';

export const platformAdapters: Record<string, PlatformAdapter> = {
  instagram: instagramAdapter,
  linkedin: linkedInAdapter,
  threads: threadsAdapter,
  facebook: facebookAdapter,
  youtube: youtubeAdapter,
  x: xAdapter,
  twitter: xAdapter,
  bluesky: blueskyAdapter,
  pinterest: pinterestAdapter,
  telegram: telegramAdapter,
  discord: discordAdapter,
  reddit: redditAdapter,
  mastodon: mastodonAdapter,
  hashnode: hashnodeAdapter,
  devto: devtoAdapter,
  'dev.to': devtoAdapter,
  manual: manualAdapter,
};

export function getPlatformAdapter(platform: string): PlatformAdapter | null {
  const key = platform.trim().toLowerCase();
  return platformAdapters[key] ?? null;
}

export const SUPPORTED_PLATFORMS = [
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
] as const;

export type SupportedPlatform = typeof SUPPORTED_PLATFORMS[number];

export type PlatformPublishMode = 'native' | 'webhook' | 'chat' | 'manual' | 'unsupported';
export type PlatformTierCategory = 'core' | 'labs';
export type ChannelBucket = 'core' | 'addon' | 'labs';

export interface PlatformCapability {
  platform: SupportedPlatform;
  publishMode: PlatformPublishMode;
  tier: PlatformTierCategory;
  channelBucket: ChannelBucket;
  supportsDirectPublish: boolean;
  description: string;
}

export const PLATFORM_CAPABILITIES: Record<SupportedPlatform, PlatformCapability> = {
  instagram: {
    platform: 'instagram',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'core',
    supportsDirectPublish: true,
    description: 'Native Instagram Graph API publishing + Anti-"Check DM" Human Conversation Automation',
  },
  linkedin: {
    platform: 'linkedin',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'core',
    supportsDirectPublish: true,
    description: 'Native LinkedIn Posts API (text, images, video, PDF carousels)',
  },
  threads: {
    platform: 'threads',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'core',
    supportsDirectPublish: true,
    description: 'Native Meta Threads API publishing + conversation threads',
  },
  facebook: {
    platform: 'facebook',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'core',
    supportsDirectPublish: true,
    description: 'Native Facebook Pages Graph API publishing',
  },
  youtube: {
    platform: 'youtube',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'core',
    supportsDirectPublish: true,
    description: 'Native YouTube Data API v3 video & Shorts upload',
  },
  x: {
    platform: 'x',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'addon',
    supportsDirectPublish: true,
    description: 'Native X API v2 publishing (Paid Metered Add-On; hard-capped to prevent API overage)',
  },
  bluesky: {
    platform: 'bluesky',
    publishMode: 'native',
    tier: 'labs',
    channelBucket: 'labs',
    supportsDirectPublish: true,
    description: 'Native AT Protocol (Bluesky) feed publishing (Creator Labs)',
  },
  pinterest: {
    platform: 'pinterest',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'core',
    supportsDirectPublish: true,
    description: 'Native Pinterest API v5 Pin creation (images, video, carousels & boards)',
  },
  telegram: {
    platform: 'telegram',
    publishMode: 'native',
    tier: 'labs',
    channelBucket: 'labs',
    supportsDirectPublish: true,
    description: 'Native Telegram Bot API channel broadcasting (Creator Labs)',
  },
  discord: {
    platform: 'discord',
    publishMode: 'native',
    tier: 'core',
    channelBucket: 'core',
    supportsDirectPublish: true,
    description: 'Native Discord server channel webhook broadcasting',
  },
  reddit: {
    platform: 'reddit',
    publishMode: 'native',
    tier: 'labs',
    channelBucket: 'labs',
    supportsDirectPublish: true,
    description: 'Native Reddit OAuth profile text posting (Creator Labs; subreddit & media publishing disabled pending commercial approval)',
  },
  mastodon: {
    platform: 'mastodon',
    publishMode: 'native',
    tier: 'labs',
    channelBucket: 'labs',
    supportsDirectPublish: true,
    description: 'Native ActivityPub / Mastodon instance publishing (Creator Labs)',
  },
  hashnode: {
    platform: 'hashnode',
    publishMode: 'native',
    tier: 'labs',
    channelBucket: 'labs',
    supportsDirectPublish: true,
    description: 'Native Hashnode GraphQL article publishing (Creator Labs)',
  },
  devto: {
    platform: 'devto',
    publishMode: 'native',
    tier: 'labs',
    channelBucket: 'labs',
    supportsDirectPublish: true,
    description: 'Native Forem / Dev.to article publishing (Creator Labs)',
  },
  manual: {
    platform: 'manual',
    publishMode: 'manual',
    tier: 'labs',
    channelBucket: 'labs',
    supportsDirectPublish: true,
    description: 'Manual copy-to-clipboard workflow',
  },
};

export function getPlatformCapability(platform: string): PlatformCapability | null {
  const normalized = platform.trim().toLowerCase();
  const key =
    normalized === 'twitter' ? 'x' : normalized === 'dev.to' ? 'devto' : normalized;
  return PLATFORM_CAPABILITIES[key as SupportedPlatform] ?? null;
}
