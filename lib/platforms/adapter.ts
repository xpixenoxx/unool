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

export interface PublishInput {
  content: string;
  mediaUrls?: string[];
  mediaItems?: Array<{ url: string; type: 'image' | 'video'; alt?: string }>;
  firstComment?: string;
  /** Pre-fetched from the stored connection — avoids an extra API call during publish */
  platformUserId?: string;
  /** Pre-fetched username from the stored connection */
  username?: string;
  /** Optional Pinterest-specific Pin metadata (board, title, destination link, alt text, cover image) */
  pinterestOptions?: PinterestPublishOptions;
}

export interface PublishResult {
  platformPostId: string;
  platformUrl: string;
  publishedAt: Date;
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
  getEngagement(accessToken: string, platformPostId: string): Promise<Record<string, unknown>>;
}

export const platformAdapters: Record<string, PlatformAdapter> = {};
