import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import {
  PlatformAdapter,
  PlatformAuthConfig,
  TokenResponse,
  UserProfile,
  PublishInput,
  PublishResult,
} from './adapter';
import { APIError, platformFetch, fetchWithRetry } from '@/lib/utils/retry';
import { validateUrlForFetch } from '@/lib/utils/url-validation';

interface DiscordTokenPayload {
  accessToken: string;
  webhookUrl: string;
  channelId: string;
  guildId?: string;
  webhookId?: string;
  webhookName?: string;
  guildName?: string;
}

const MIME_TO_EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-m4v': 'm4v',
};

const SAFE_URL_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'mp4',
  'mov',
  'webm',
  'm4v',
]);

function resolveAttachmentFilename(
  index: number,
  contentType: string | null,
  url: string,
  hintedType?: 'image' | 'video'
): string {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase();
  const isVideo =
    mime.startsWith('video/') ||
    hintedType === 'video' ||
    /\.(mp4|mov|webm|m4v)(?:$|[?#])/i.test(url);

  let ext = MIME_TO_EXTENSION[mime];
  if (!ext) {
    try {
      const pathname = new URL(url).pathname;
      const match = pathname.match(/\.([a-zA-Z0-9]+)$/);
      const candidate = match?.[1]?.toLowerCase();
      if (candidate && SAFE_URL_EXTENSIONS.has(candidate)) {
        ext = candidate === 'jpeg' ? 'jpg' : candidate;
      }
    } catch {
      // Ignore malformed URL when extracting extension
    }
  }
  if (!ext) {
    ext = isVideo ? 'mp4' : 'jpg';
  }

  return `${isVideo ? 'video' : 'image'}-${index + 1}.${ext}`;
}

export function formatDiscordConnectionLabels(input: {
  guildName?: string;
  channelName?: string;
  channelId?: string;
  fallbackUsername?: string;
  userDisplayName?: string;
}): { username: string; displayName: string } {
  const cleanChannelName = (input.channelName || '').trim().replace(/^#+/, '').trim();
  const cleanGuildName = (input.guildName || '').trim();
  const fallbackUser = (input.fallbackUsername || '').trim() || 'discord';
  const userDisplay = (input.userDisplayName || '').trim() || fallbackUser;

  if (cleanChannelName) {
    return {
      username: cleanGuildName ? `#${cleanChannelName} · ${cleanGuildName}` : `#${cleanChannelName}`,
      displayName: cleanGuildName ? `${cleanGuildName} · #${cleanChannelName}` : `#${cleanChannelName}`,
    };
  }

  const channelSuffix = input.channelId ? `#${input.channelId.slice(-4)}` : '';
  return {
    username: cleanGuildName
      ? channelSuffix
        ? `${cleanGuildName} (${channelSuffix})`
        : cleanGuildName
      : channelSuffix
        ? `${fallbackUser} (${channelSuffix})`
        : fallbackUser,
    displayName: cleanGuildName
      ? `${userDisplay} · ${cleanGuildName}${channelSuffix ? ` (${channelSuffix})` : ''}`
      : channelSuffix
        ? `${userDisplay} (Channel ${channelSuffix})`
        : userDisplay,
  };
}

export class DiscordAdapter implements PlatformAdapter {
  readonly platform = 'discord' as const;

  private getBotToken(): string {
    return (config.DISCORD_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN || '').trim();
  }

  get authConfig(): PlatformAuthConfig {
    const hasBotToken = Boolean(this.getBotToken());
    return {
      clientId: config.DISCORD_CLIENT_ID || process.env.DISCORD_CLIENT_ID || '',
      clientSecret: config.DISCORD_CLIENT_SECRET || process.env.DISCORD_CLIENT_SECRET || '',
      redirectUri:
        config.DISCORD_REDIRECT_URI ||
        process.env.DISCORD_REDIRECT_URI ||
        `${(config.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '')}/api/auth/platform/callback`,
      scopes: hasBotToken
        ? ['identify', 'guilds', 'bot', 'webhook.incoming']
        : ['identify', 'guilds', 'webhook.incoming'],
    };
  }

  getAuthUrl(state: string, redirectUri?: string): string {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.authConfig.clientId,
      redirect_uri: effectiveRedirectUri,
      state,
      scope: this.authConfig.scopes.join(' '),
    });
    if (this.getBotToken()) {
      // VIEW_CHANNEL (read-only) so Unool can resolve channel names automatically
      params.set('permissions', '1024');
    }
    return `https://discord.com/api/oauth2/authorize?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, _codeVerifier?: string, redirectUri?: string): Promise<TokenResponse> {
    const effectiveRedirectUri = redirectUri || this.authConfig.redirectUri;
    const params = new URLSearchParams({
      client_id: this.authConfig.clientId,
      client_secret: this.authConfig.clientSecret,
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: effectiveRedirectUri,
    });

    return platformFetch('discord', async () => {
      const response = await fetchWithRetry('https://discord.com/api/v10/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Discord token exchange failed', { errorMessage: error, status: response.status });
        throw new Error(`Discord token exchange failed: ${error}`);
      }

      const data = await response.json();
      
      if (!data.webhook || !data.webhook.url) {
        throw new Error('Discord token exchange failed: No incoming webhook provisioned.');
      }

      const tokenPayload: DiscordTokenPayload = {
        accessToken: data.access_token,
        webhookUrl: data.webhook.url,
        channelId: data.webhook.channel_id,
        guildId: data.webhook.guild_id,
        ...(data.webhook.id ? { webhookId: data.webhook.id } : {}),
        ...(data.webhook.name ? { webhookName: data.webhook.name } : {}),
      };

      return {
        accessToken: JSON.stringify(tokenPayload),
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
        scope: data.scope,
      };
    });
  }

  async refreshAccessToken(refreshToken: string, previousTokenData?: string): Promise<TokenResponse> {
    const params = new URLSearchParams({
      client_id: this.authConfig.clientId,
      client_secret: this.authConfig.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    let preservedWebhookUrl = '';
    let preservedChannelId = '';
    let preservedGuildId: string | undefined;
    let preservedWebhookId: string | undefined;
    let preservedWebhookName: string | undefined;
    let preservedGuildName: string | undefined;
    if (previousTokenData) {
      try {
        const parsedPrev = this.parseToken(previousTokenData);
        preservedWebhookUrl = parsedPrev.webhookUrl || '';
        preservedChannelId = parsedPrev.channelId || '';
        preservedGuildId = parsedPrev.guildId;
        preservedWebhookId = parsedPrev.webhookId;
        preservedWebhookName = parsedPrev.webhookName;
        preservedGuildName = parsedPrev.guildName;
      } catch {
        // Ignore non-JSON previous token
      }
    }

    return platformFetch('discord', async () => {
      const response = await fetchWithRetry('https://discord.com/api/v10/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
      });

      if (!response.ok) {
        const error = await response.text();
        logger.error('Discord token refresh failed', { errorMessage: error, status: response.status });
        throw new Error(`Discord token refresh failed: ${error}`);
      }

      const data = await response.json();

      const webhookId = data.webhook?.id || preservedWebhookId;
      const webhookName = data.webhook?.name || preservedWebhookName;
      const tokenPayload: DiscordTokenPayload = {
        accessToken: data.access_token,
        webhookUrl: data.webhook?.url || preservedWebhookUrl,
        channelId: data.webhook?.channel_id || preservedChannelId,
        ...(data.webhook?.guild_id || preservedGuildId ? { guildId: data.webhook?.guild_id || preservedGuildId } : {}),
        ...(webhookId ? { webhookId } : {}),
        ...(webhookName ? { webhookName } : {}),
        ...(preservedGuildName ? { guildName: preservedGuildName } : {}),
      };

      return {
        accessToken: JSON.stringify(tokenPayload),
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in,
        scope: data.scope,
      };
    });
  }

  async getUserProfile(tokenData: string): Promise<UserProfile> {
    const { accessToken, channelId, guildId, guildName: storedGuildName } = this.parseToken(tokenData);

    return platformFetch('discord', async () => {
      const res = await fetchWithRetry('https://discord.com/api/v10/users/@me', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!res.ok) {
        const error = await res.text();
        logger.error('Discord getUserProfile failed', { errorMessage: error, status: res.status });
        throw new Error(`Discord auth failed: ${error}`);
      }

      const data = await res.json();
      const { id, username, global_name, avatar } = data;
      const userDisplayName = global_name || username;

      let guildName = '';
      let guildIcon: string | null = null;
      if (guildId && !storedGuildName) {
        try {
          const guildsRes = await fetchWithRetry('https://discord.com/api/v10/users/@me/guilds', {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          });
          if (guildsRes.ok) {
            const guilds = (await guildsRes.json()) as Array<{
              id?: string;
              name?: string;
              icon?: string | null;
            }>;
            const matchedGuild = Array.isArray(guilds)
              ? guilds.find((g) => g.id === guildId)
              : undefined;
            if (matchedGuild) {
              guildName = matchedGuild.name || '';
              guildIcon = matchedGuild.icon || null;
            }
          }
        } catch {
          // Non-fatal: fall back to user/channel identifier if guilds scope wasn't granted or call fails
        }
      }

      const botToken = this.getBotToken();
      let channelName = '';
      if (channelId && botToken) {
        try {
          const chRes = await fetchWithRetry(`https://discord.com/api/v10/channels/${channelId}`, {
            headers: {
              Authorization: `Bot ${botToken}`,
            },
          });
          if (chRes.ok) {
            const chData = (await chRes.json()) as { name?: string };
            if (typeof chData?.name === 'string' && chData.name.trim()) {
              channelName = chData.name.trim();
            }
          }
        } catch {
          // Non-fatal: bot token may not have access to this channel
        }
      }

      if (!guildName && !storedGuildName && botToken && guildId) {
        try {
          const guildRes = await fetchWithRetry(`https://discord.com/api/v10/guilds/${guildId}`, {
            headers: {
              Authorization: `Bot ${botToken}`,
            },
          });
          if (guildRes.ok) {
            const guildData = (await guildRes.json()) as { name?: string; icon?: string | null };
            if (typeof guildData?.name === 'string' && guildData.name.trim()) {
              guildName = guildData.name.trim();
            }
            if (typeof guildData?.icon === 'string' && guildData.icon.trim()) {
              guildIcon = guildData.icon.trim();
            }
          }
        } catch {
          // Non-fatal: bot token may not have access to this guild
        }
      }

      const platformUserId =
        guildId && channelId
          ? `${guildId}:${channelId}`
          : channelId
            ? `channel:${channelId}`
            : id;

      const resolvedGuildName = guildName || storedGuildName || '';
      const { username: channelUsername, displayName: channelDisplayName } =
        formatDiscordConnectionLabels({
          guildName: resolvedGuildName,
          channelName,
          channelId,
          fallbackUsername: username,
          userDisplayName,
        });
      const avatarUrl =
        guildId && guildIcon
          ? `https://cdn.discordapp.com/icons/${guildId}/${guildIcon}.png`
          : avatar
            ? `https://cdn.discordapp.com/avatars/${id}/${avatar}.png`
            : '';
      const profileUrl =
        guildId && channelId
          ? `https://discord.com/channels/${guildId}/${channelId}`
          : `https://discord.com/users/${id}`;

      return {
        platformUserId,
        username: channelUsername,
        displayName: channelDisplayName,
        avatarUrl,
        profileUrl,
      };
    });
  }

  async publish(tokenData: string, input: PublishInput): Promise<PublishResult> {
    const { webhookUrl, channelId, guildId } = this.parseToken(tokenData);
    
    if (!webhookUrl) {
      throw new Error('Discord webhook URL is missing from connection.');
    }

    return platformFetch('discord', async () => {
      const content = input.content || '';
      const rawEntries: Array<{ url: string; type?: 'image' | 'video'; alt?: string }> =
        input.mediaItems && input.mediaItems.length > 0
          ? input.mediaItems
          : (input.mediaUrls || []).map((url) => ({ url }));

      const mediaEntries = rawEntries
        .filter((entry) => Boolean(entry && typeof entry.url === 'string' && entry.url.trim()))
        .slice(0, 10);

      let postRes: Response;

      if (mediaEntries.length > 0) {
        const formData = new FormData();
        const attachments: Array<{ id: number; filename: string; description?: string }> = [];

        for (let i = 0; i < mediaEntries.length; i += 1) {
          const entry = mediaEntries[i];
          const ssrfCheck = await validateUrlForFetch(entry.url);
          if (!ssrfCheck.allowed) {
            throw new Error(`Discord media URL blocked: ${ssrfCheck.reason || 'disallowed URL'}`);
          }

          const mediaRes = await fetchWithRetry(entry.url, {
            redirect: 'follow',
          });
          if (!mediaRes.ok) {
            throw new Error(`Failed to download media for Discord (${mediaRes.status})`);
          }

          const arrayBuffer = await mediaRes.arrayBuffer();
          const rawContentType =
            mediaRes.headers.get('content-type') ||
            (entry.type === 'video' ? 'video/mp4' : 'image/jpeg');
          const mimeType = rawContentType.split(';')[0].trim() || (entry.type === 'video' ? 'video/mp4' : 'image/jpeg');
          const blob = new Blob([arrayBuffer], { type: mimeType });
          const filename = resolveAttachmentFilename(i, rawContentType, entry.url, entry.type);

          formData.append(`files[${i}]`, blob, filename);
          attachments.push({
            id: i,
            filename,
            ...(entry.alt ? { description: entry.alt } : {}),
          });
        }

        const payload: Record<string, unknown> = { attachments };
        if (content.trim().length > 0) {
          payload.content = content;
        }
        formData.append('payload_json', JSON.stringify(payload));

        try {
          postRes = await fetchWithRetry(`${webhookUrl}?wait=true`, {
            method: 'POST',
            body: formData,
          });
        } catch (err) {
          if (err instanceof APIError && err.statusCode === 413) {
            logger.error('Discord publish failed: payload too large', { status: 413 });
            throw new Error(
              'Discord publish failed: attachment exceeds the Discord server file upload size limit (10 MB on standard servers).'
            );
          }
          throw err;
        }
      } else {
        postRes = await fetchWithRetry(`${webhookUrl}?wait=true`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            content,
          }),
        });
      }

      if (!postRes.ok) {
        if (postRes.status === 413) {
          logger.error('Discord publish failed: payload too large', { status: postRes.status });
          throw new Error(
            'Discord publish failed: attachment exceeds the Discord server file upload size limit (10 MB on standard servers).'
          );
        }
        const error = await postRes.text();
        logger.error('Discord publish failed', { errorMessage: error, status: postRes.status });
        throw new Error(`Discord publish failed: ${error}`);
      }

      const postData = await postRes.json();
      const guildComp = guildId ? guildId : '@me';

      return {
        platformPostId: postData.id,
        platformUrl: `https://discord.com/channels/${guildComp}/${channelId}/${postData.id}`,
        publishedAt: new Date(),
      };
    });
  }

  async deletePost(tokenData: string, platformPostId: string): Promise<void> {
    const { webhookUrl } = this.parseToken(tokenData);
    if (!webhookUrl) throw new Error('Missing webhook URL');
    
    await fetchWithRetry(`${webhookUrl}/messages/${platformPostId}`, {
      method: 'DELETE',
    });
  }

  async getEngagement(_tokenData: string, _platformPostId: string): Promise<Record<string, unknown>> {
    return { likes: 0, comments: 0, shares: 0 };
  }

  private parseToken(tokenData: string): DiscordTokenPayload {
    try {
      return JSON.parse(tokenData);
    } catch {
      throw new Error('Invalid Discord token format');
    }
  }
}

export const discordAdapter = new DiscordAdapter();
