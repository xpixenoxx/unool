export interface PlatformAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
}

export interface TokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  scope?: string;
}

export interface UserProfile {
  platformUserId: string;
  username: string;
  displayName?: string;
  profileUrl?: string;
  avatarUrl?: string;
  instagramBusinessAccountId?: string;
  accountType?: string;
}

export interface PinterestPublishOptions {
  boardId?: string;
  boardSectionId?: string;
  title?: string;
  link?: string;
  altText?: string;
  coverImageUrl?: string;
  coverImageKeyFrameTime?: number;
}

export interface VideoCoverOptions {
  mode?: 'custom' | 'frame';
  coverImageUrl?: string;
  thumbOffsetMs?: number;
}

import type { YouTubePublishOptions, YouTubeExecutionState } from './youtube/options';
export type { YouTubePublishOptions, YouTubeExecutionState };
import type { RedditPublishOptions } from './reddit/options';
export type { RedditPublishOptions };

export interface PendingMediaState {
  mediaId: string;
  platform: 'pinterest' | 'instagram' | 'threads';
  igAccountId?: string;
  boardId?: string;
  attempt?: number;
  createdAt: string;
}

export class MediaProcessingPendingError extends Error {
  readonly pendingMedia: PendingMediaState;
  readonly retryAfterSeconds: number;

  constructor(message: string, pendingMedia: PendingMediaState, retryAfterSeconds = 15) {
    super(message);
    this.name = 'MediaProcessingPendingError';
    this.pendingMedia = pendingMedia;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface PublishInput {
  content: string;
  /** Normalized hashtags from the post variant's hashtagStrategy (e.g. ['#launch', '#saas']) */
  hashtags?: string[];
  mediaUrls?: string[];
  mediaItems?: Array<{ url: string; type: 'image' | 'video'; alt?: string }>;
  firstComment?: string;
  /** Pre-fetched from the stored connection — avoids an extra API call during publish */
  platformUserId?: string;
  /** Pre-fetched username from the stored connection */
  username?: string;
  /** Optional Pinterest-specific Pin metadata (board, title, destination link, alt text, cover image) */
  pinterestOptions?: PinterestPublishOptions;
  /** Optional Instagram Reel / Facebook Video cover page metadata (custom image or frame offset) */
  videoCover?: VideoCoverOptions;
  /** Optional YouTube Video / Shorts publishing options */
  youtubeOptions?: YouTubePublishOptions;
  /** Optional Reddit publishing options (profile text posting active; subreddit gated) */
  redditOptions?: RedditPublishOptions;
  /** Optional resumable media container/upload state from a prior async processing attempt */
  pendingMedia?: PendingMediaState;
}

export interface PublishResult {
  platformPostId: string;
  platformUrl: string;
  publishedAt: Date;
  youtubeExecution?: YouTubeExecutionState;
}

export interface AccountDemographics {
  age?: Record<string, number>;
  gender?: Record<string, number>;
  topCities?: Array<{ name: string; value: number }>;
  topCountries?: Array<{ name: string; value: number }>;
  thresholdLimited?: boolean;
  thresholdReason?: string;
}

export interface DailyAccountInsightPoint {
  date: string; // YYYY-MM-DD
  followersCount?: number;
  followersGained: number;
  followersLost: number;
  netFollowers: number;
  reach: number;
  views: number;
  profileViews: number;
  accountsEngaged: number;
  websiteClicks: number;
  totalInteractions: number;
}

export interface AccountInsightsResult {
  platform: string;
  followersCount: number;
  followsCount?: number;
  mediaCount?: number;
  followersGained: number;
  followersLost: number;
  netFollowers: number;
  reach: number;
  views: number;
  profileViews: number;
  accountsEngaged: number;
  websiteClicks: number;
  totalInteractions: number;
  gainLossSource: 'native_api' | 'snapshot_delta' | 'unavailable';
  thresholdLimited?: boolean;
  permissionLimited?: boolean;
  limitationNote?: string;
  demographics?: AccountDemographics;
  dailySeries?: DailyAccountInsightPoint[];
  rawMetrics?: Record<string, unknown>;
}

export interface NativeMediaPost {
  platformPostId: string;
  mediaType: string;
  caption: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  publishedAt: string;
  engagement: Record<string, unknown>;
}

export interface PlatformAdapter {
  readonly platform: 'linkedin' | 'x' | 'threads' | 'manual' | 'facebook' | 'instagram' | 'youtube' | 'pinterest' | 'bluesky' | 'reddit' | 'mastodon' | 'slack' | 'twitch' | 'telegram' | 'discord' | 'dribbble' | 'skool' | 'whop' | 'kick' | 'warpcast' | 'mewe' | 'nostr' | 'medium' | 'lemmy' | 'listmonk' | 'hashnode' | 'devto';
  readonly authConfig: PlatformAuthConfig;

  getAuthUrl(state: string, redirectUri?: string): string | Promise<{ url: string; pkceCookie?: string; codeVerifier?: string }>;
  exchangeCodeForToken(code: string, codeVerifier?: string, redirectUri?: string): Promise<TokenResponse>;
  refreshAccessToken(refreshToken: string): Promise<TokenResponse>;
  getUserProfile(accessToken: string): Promise<UserProfile>;
  publish(accessToken: string, input: PublishInput): Promise<PublishResult>;
  deletePost(accessToken: string, platformPostId: string): Promise<void>;
  revokeToken?(token: string, tokenTypeHint?: 'access_token' | 'refresh_token'): Promise<void>;
  getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>>;
  getAccountInsights?(
    accessToken: string,
    platformUserId: string,
    options?: { since?: Date; until?: Date }
  ): Promise<AccountInsightsResult | null>;
  getRecentMedia?(
    accessToken: string,
    platformUserId: string,
    limit?: number
  ): Promise<NativeMediaPost[]>;
}

export const platformAdapters: Record<string, PlatformAdapter> = {};
