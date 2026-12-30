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
  botOnly?: boolean;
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

export const DISCORD_BOT_PERMISSIONS = '2251799813810304';
// 64 (ADD_REACTIONS) + 1024 (VIEW_CHANNEL) + 2048 (SEND_MESSAGES) +
// 8192 (MANAGE_MESSAGES) + 16384 (EMBED_LINKS) + 32768 (ATTACH_FILES) +
// 65536 (READ_MESSAGE_HISTORY) + 2251799813685248 (PIN_MESSAGES, bit 51) = 2251799813810304

// Optional thread permission bit (SEND_MESSAGES_IN_THREADS = 1 << 38) for Discord AI thread replies
export const DISCORD_AI_THREAD_PERMISSION_BIT = '274877906944';

export interface DiscordBotUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
}

export interface DiscordGuildThread {
  id: string;
  name: string;
  parentId: string | null;
  type: number;
  archived: boolean;
}

export interface DiscordGuildChannel {
  id: string;
  name: string;
  type: number;
  kind: 'text' | 'announcement' | 'voice';
  position: number;
  parentId: string | null;
  canPin: boolean;
}

export type DiscordGuildChannelsResult =
  | {
      ok: true;
      channels: DiscordGuildChannel[];
    }
  | {
      ok: false;
      status: number;
      code?: number;
      error: string;
      missingBotToken?: boolean;
      missingPermissions?: boolean;
      rateLimited?: boolean;
    };

export type DiscordChannelDetailsResult =
  | {
      ok: true;
      id: string;
      name: string;
      type: number;
      guildId: string | null;
      kind: 'text' | 'announcement' | 'voice' | 'other';
      canPin: boolean;
    }
  | {
      ok: false;
      status: number;
      code?: number;
      error: string;
      missingBotToken?: boolean;
      missingPermissions?: boolean;
      rateLimited?: boolean;
    };

export interface DiscordStreamAuthor {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  isBot: boolean;
}

export interface DiscordStreamAttachment {
  id: string;
  filename: string;
  url: string;
  contentType: string | null;
  width: number | null;
  height: number | null;
  size: number;
  kind: 'image' | 'video' | 'file';
}

export interface DiscordStreamEmbed {
  title: string | null;
  description: string | null;
  url: string | null;
  color: number | null;
  thumbnailUrl: string | null;
  imageUrl: string | null;
  footerText: string | null;
}

export interface DiscordStreamReaction {
  emoji: string;
  name: string;
  id: string | null;
  count: number;
  me: boolean;
}

export interface DiscordStreamMessage {
  id: string;
  channelId: string;
  guildId: string | null;
  content: string;
  timestamp: string;
  editedTimestamp: string | null;
  pinned: boolean;
  type: number;
  author: DiscordStreamAuthor;
  attachments: DiscordStreamAttachment[];
  embeds: DiscordStreamEmbed[];
  reactions: DiscordStreamReaction[];
  referencedMessage: {
    id: string;
    authorName: string;
    content: string;
  } | null;
  jumpUrl: string | null;
}

export type DiscordMessagesResult =
  | {
      ok: true;
      messages: DiscordStreamMessage[];
    }
  | {
      ok: false;
      status: number;
      code?: number;
      error: string;
      missingBotToken?: boolean;
      missingPermissions?: boolean;
      rateLimited?: boolean;
    };

export type DiscordSendMessageResult =
  | {
      ok: true;
      message: DiscordStreamMessage;
    }
  | {
      ok: false;
      status: number;
      code?: number;
      error: string;
      missingBotToken?: boolean;
      missingPermissions?: boolean;
      rateLimited?: boolean;
    };

export type DiscordActionResult =
  | {
      ok: true;
    }
  | {
      ok: false;
      status: number;
      code?: number;
      error: string;
      missingBotToken?: boolean;
      missingPermissions?: boolean;
      rateLimited?: boolean;
    };

const DISCORD_SNOWFLAKE_REGEX = /^\d{15,22}$/;

export function formatDiscordAvatarUrl(author: {
  id?: string;
  avatar?: string | null;
  discriminator?: string | null;
}): string {
  const id = (author.id || '').trim();
  if (id && author.avatar) {
    const ext = author.avatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${id}/${author.avatar}.${ext}?size=64`;
  }
  if (author.discriminator && author.discriminator !== '0') {
    const idx = parseInt(author.discriminator, 10) % 5;
    if (Number.isFinite(idx)) {
      return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
    }
  }
  if (id && /^\d+$/.test(id)) {
    try {
      const idx = Number((BigInt(id) >> BigInt(22)) % BigInt(6));
      return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
    } catch {
      return 'https://cdn.discordapp.com/embed/avatars/0.png';
    }
  }
  return 'https://cdn.discordapp.com/embed/avatars/0.png';
}

export function normalizeDiscordMessage(
  raw: Record<string, any>,
  guildId?: string | null
): DiscordStreamMessage {
  const rawAuthor = raw.author || {};
  const authorId = typeof rawAuthor.id === 'string' ? rawAuthor.id : '';
  const username = typeof rawAuthor.username === 'string' ? rawAuthor.username : 'unknown';
  const displayName =
    (typeof rawAuthor.global_name === 'string' && rawAuthor.global_name.trim()) || username;
  const channelId = typeof raw.channel_id === 'string' ? raw.channel_id : '';
  const messageId = typeof raw.id === 'string' ? raw.id : '';
  const resolvedGuildId = guildId || (typeof raw.guild_id === 'string' ? raw.guild_id : null) || null;

  const attachments: DiscordStreamAttachment[] = Array.isArray(raw.attachments)
    ? raw.attachments.map((att: any) => {
        const contentType = typeof att?.content_type === 'string' ? att.content_type : null;
        const filename = typeof att?.filename === 'string' ? att.filename : 'file';
        const isImage =
          (contentType && contentType.startsWith('image/')) ||
          /\.(png|jpe?g|gif|webp)$/i.test(filename);
        const isVideo =
          (contentType && contentType.startsWith('video/')) ||
          /\.(mp4|mov|webm|m4v)$/i.test(filename);
        return {
          id: typeof att?.id === 'string' ? att.id : '',
          filename,
          url: typeof att?.url === 'string' ? att.url : '',
          contentType,
          width: typeof att?.width === 'number' ? att.width : null,
          height: typeof att?.height === 'number' ? att.height : null,
          size: typeof att?.size === 'number' ? att.size : 0,
          kind: isImage ? 'image' : isVideo ? 'video' : 'file',
        };
      })
    : [];

  const embeds: DiscordStreamEmbed[] = Array.isArray(raw.embeds)
    ? raw.embeds.map((em: any) => ({
        title: typeof em?.title === 'string' ? em.title : null,
        description: typeof em?.description === 'string' ? em.description : null,
        url: typeof em?.url === 'string' ? em.url : null,
        color: typeof em?.color === 'number' ? em.color : null,
        thumbnailUrl: typeof em?.thumbnail?.url === 'string' ? em.thumbnail.url : null,
        imageUrl: typeof em?.image?.url === 'string' ? em.image.url : null,
        footerText: typeof em?.footer?.text === 'string' ? em.footer.text : null,
      }))
    : [];

  const reactions: DiscordStreamReaction[] = Array.isArray(raw.reactions)
    ? raw.reactions.map((rx: any) => {
        const name = typeof rx?.emoji?.name === 'string' ? rx.emoji.name : '';
        const id = typeof rx?.emoji?.id === 'string' ? rx.emoji.id : null;
        const emoji = id ? `:${name}:` : name;
        return {
          emoji,
          name,
          id,
          count: typeof rx?.count === 'number' ? rx.count : 0,
          me: Boolean(rx?.me),
        };
      })
    : [];

  const ref = raw.referenced_message;
  const referencedMessage =
    ref && typeof ref === 'object' && typeof ref.id === 'string'
      ? {
          id: ref.id,
          authorName:
            (typeof ref.author?.global_name === 'string' && ref.author.global_name.trim()) ||
            (typeof ref.author?.username === 'string' ? ref.author.username : 'Member'),
          content: typeof ref.content === 'string' ? ref.content : '',
        }
      : null;

  const jumpUrl =
    resolvedGuildId && channelId && messageId
      ? `https://discord.com/channels/${resolvedGuildId}/${channelId}/${messageId}`
      : null;

  return {
    id: messageId,
    channelId,
    guildId: resolvedGuildId,
    content: typeof raw.content === 'string' ? raw.content : '',
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : new Date().toISOString(),
    editedTimestamp: typeof raw.edited_timestamp === 'string' ? raw.edited_timestamp : null,
    pinned: Boolean(raw.pinned),
    type: typeof raw.type === 'number' ? raw.type : 0,
    author: {
      id: authorId,
      username,
      displayName,
      avatarUrl: formatDiscordAvatarUrl(rawAuthor),
      isBot: Boolean(rawAuthor.bot),
    },
    attachments,
    embeds,
    reactions,
    referencedMessage,
    jumpUrl,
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
      // Upgraded permissions so Unool can read, monitor, reply, pin, delete & react
      params.set('permissions', DISCORD_BOT_PERMISSIONS);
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
    const botToken = this.getBotToken();
    const useBotChannel = !webhookUrl && Boolean(channelId && botToken);

    if (!webhookUrl && !useBotChannel) {
      throw new Error('Discord webhook URL is missing from connection.');
    }

    const targetUrl = useBotChannel
      ? `https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages`
      : `${webhookUrl}?wait=true`;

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
          const init: RequestInit = {
            method: 'POST',
            body: formData,
            ...(useBotChannel ? { headers: { Authorization: `Bot ${botToken}` } } : {}),
          };
          postRes = await fetchWithRetry(targetUrl, init);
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
        postRes = await fetchWithRetry(targetUrl, {
          method: 'POST',
          headers: {
            ...(useBotChannel ? { Authorization: `Bot ${botToken}` } : {}),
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

  /**
   * Fetches recent messages from a Discord channel using the configured Bot token.
   */
  async fetchChannelMessages(
    channelId: string,
    options: { guildId?: string | null; limit?: number; before?: string; after?: string } = {}
  ): Promise<DiscordMessagesResult> {
    const cleanChannelId = (channelId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel ID.' };
    }
    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 30)));
    const params = new URLSearchParams({ limit: String(limit) });
    if (options.before && DISCORD_SNOWFLAKE_REGEX.test(options.before.trim())) {
      params.set('before', options.before.trim());
    }
    if (options.after && DISCORD_SNOWFLAKE_REGEX.test(options.after.trim())) {
      params.set('after', options.after.trim());
    }

    try {
      const res = await fetch(
        `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}/messages?${params.toString()}`,
        {
          headers: { Authorization: `Bot ${botToken}` },
          signal: AbortSignal.timeout(8000),
        }
      );

      if (res.ok) {
        const rawList = await res.json();
        const messages = Array.isArray(rawList)
          ? rawList.map((m) => normalizeDiscordMessage(m, options.guildId))
          : [];
        return { ok: true, messages };
      }

      const rawText = await res.text().catch(() => '');
      let parsed: { code?: number; message?: string } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON response
      }
      const code = typeof parsed.code === 'number' ? parsed.code : undefined;

      if (res.status === 403 || code === 50001 || code === 50013) {
        return {
          ok: false,
          status: 403,
          code,
          missingPermissions: true,
          error:
            parsed.message ||
            'Bot lacks access or Read Message History permission in this Discord channel. Reconnect Discord to grant updated permissions.',
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code,
          rateLimited: true,
          error: 'Discord rate limit reached. Please retry in a few seconds.',
        };
      }

      return {
        ok: false,
        status: res.status,
        code,
        error: parsed.message || `Discord API error (${res.status}).`,
      };
    } catch (err) {
      logger.warn('Discord fetchChannelMessages failed', {
        channelId: cleanChannelId,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
  }

  /**
   * Sends a new message or threaded inline reply to a Discord channel via Bot token.
   */
  async sendChannelMessage(
    channelId: string,
    options: { content: string; replyToMessageId?: string; guildId?: string | null }
  ): Promise<DiscordSendMessageResult> {
    const cleanChannelId = (channelId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel ID.' };
    }

    const content = (options.content || '').trim();
    if (!content) {
      return { ok: false, status: 400, error: 'Message content cannot be empty.' };
    }
    if (content.length > 2000) {
      return { ok: false, status: 400, error: 'Discord messages must be 2000 characters or fewer.' };
    }

    const replyToId = options.replyToMessageId?.trim() || '';
    if (replyToId && !DISCORD_SNOWFLAKE_REGEX.test(replyToId)) {
      return { ok: false, status: 400, error: 'Invalid reply target message ID.' };
    }

    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    const bodyPayload: Record<string, unknown> = { content };
    if (replyToId) {
      bodyPayload.message_reference = {
        message_id: replyToId,
        fail_if_not_exists: false,
      };
    }

    try {
      const res = await fetch(
        `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bot ${botToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(8000),
        }
      );

      if (res.ok) {
        const rawMsg = await res.json();
        return { ok: true, message: normalizeDiscordMessage(rawMsg, options.guildId) };
      }

      const rawText = await res.text().catch(() => '');
      let parsed: { code?: number; message?: string } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON response
      }
      const code = typeof parsed.code === 'number' ? parsed.code : undefined;

      if (res.status === 403 || code === 50001 || code === 50013) {
        return {
          ok: false,
          status: 403,
          code,
          missingPermissions: true,
          error:
            parsed.message ||
            'Bot lacks Send Messages permission in this Discord channel. Reconnect Discord to grant updated permissions.',
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code,
          rateLimited: true,
          error: 'Discord rate limit reached. Please retry in a few seconds.',
        };
      }

      return {
        ok: false,
        status: res.status,
        code,
        error: parsed.message || `Discord API error (${res.status}).`,
      };
    } catch (err) {
      logger.warn('Discord sendChannelMessage failed', {
        channelId: cleanChannelId,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
  }

  private async runBotMessageAction(
    url: string,
    method: 'PUT' | 'DELETE',
    missingPermMessage: string
  ): Promise<DiscordActionResult> {
    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    try {
      const res = await fetch(url, {
        method,
        headers: { Authorization: `Bot ${botToken}` },
        signal: AbortSignal.timeout(8000),
      });

      if (res.ok) {
        return { ok: true };
      }

      const rawText = await res.text().catch(() => '');
      let parsed: { code?: number; message?: string } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON response
      }
      const code = typeof parsed.code === 'number' ? parsed.code : undefined;

      if (res.status === 403 || code === 50001 || code === 50013) {
        return {
          ok: false,
          status: 403,
          code,
          missingPermissions: true,
          error: parsed.message || missingPermMessage,
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code,
          rateLimited: true,
          error: 'Discord rate limit reached. Please retry in a few seconds.',
        };
      }

      return {
        ok: false,
        status: res.status,
        code,
        error: parsed.message || `Discord API error (${res.status}).`,
      };
    } catch (err) {
      logger.warn('Discord bot message action failed', {
        method,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
  }

  /**
   * Pins a message in a Discord channel via Bot token (requires MANAGE_MESSAGES).
   */
  async pinChannelMessage(channelId: string, messageId: string): Promise<DiscordActionResult> {
    const cleanChannelId = (channelId || '').trim();
    const cleanMessageId = (messageId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId) || !DISCORD_SNOWFLAKE_REGEX.test(cleanMessageId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel or message ID.' };
    }
    return this.runBotMessageAction(
      `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}/pins/${encodeURIComponent(cleanMessageId)}`,
      'PUT',
      'Bot lacks Manage Messages permission to pin messages. Reconnect Discord to grant updated permissions.'
    );
  }

  /**
   * Unpins a message in a Discord channel via Bot token (requires MANAGE_MESSAGES).
   */
  async unpinChannelMessage(channelId: string, messageId: string): Promise<DiscordActionResult> {
    const cleanChannelId = (channelId || '').trim();
    const cleanMessageId = (messageId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId) || !DISCORD_SNOWFLAKE_REGEX.test(cleanMessageId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel or message ID.' };
    }
    return this.runBotMessageAction(
      `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}/pins/${encodeURIComponent(cleanMessageId)}`,
      'DELETE',
      'Bot lacks Manage Messages permission to unpin messages. Reconnect Discord to grant updated permissions.'
    );
  }

  /**
   * Deletes a message in a Discord channel via Bot token (requires MANAGE_MESSAGES for others' messages).
   */
  async deleteChannelMessage(channelId: string, messageId: string): Promise<DiscordActionResult> {
    const cleanChannelId = (channelId || '').trim();
    const cleanMessageId = (messageId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId) || !DISCORD_SNOWFLAKE_REGEX.test(cleanMessageId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel or message ID.' };
    }
    return this.runBotMessageAction(
      `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}/messages/${encodeURIComponent(cleanMessageId)}`,
      'DELETE',
      'Bot lacks Manage Messages permission to delete this message. Reconnect Discord to grant updated permissions.'
    );
  }

  /**
   * Adds or removes a bot reaction on a Discord message (requires ADD_REACTIONS + READ_MESSAGE_HISTORY).
   */
  async toggleMessageReaction(
    channelId: string,
    messageId: string,
    emoji: string,
    action: 'add' | 'remove'
  ): Promise<DiscordActionResult> {
    const cleanChannelId = (channelId || '').trim();
    const cleanMessageId = (messageId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId) || !DISCORD_SNOWFLAKE_REGEX.test(cleanMessageId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel or message ID.' };
    }
    const cleanEmoji = (emoji || '').trim();
    if (
      !cleanEmoji ||
      cleanEmoji.length > 64 ||
      /[\/\s]/.test(cleanEmoji) ||
      cleanEmoji.includes('..')
    ) {
      return { ok: false, status: 400, error: 'Invalid Discord reaction emoji.' };
    }
    return this.runBotMessageAction(
      `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}/messages/${encodeURIComponent(cleanMessageId)}/reactions/${encodeURIComponent(cleanEmoji)}/@me`,
      action === 'add' ? 'PUT' : 'DELETE',
      'Bot lacks Add Reactions permission in this Discord channel. Reconnect Discord to grant updated permissions.'
    );
  }

  /**
   * Lists Text (0), Announcement (5), and Voice (2) channels for a Discord guild via Bot token.
   */
  async fetchGuildChannels(guildId: string): Promise<DiscordGuildChannelsResult> {
    const cleanGuildId = (guildId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanGuildId)) {
      return { ok: false, status: 400, error: 'Invalid Discord server ID.' };
    }

    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    try {
      const res = await fetch(
        `https://discord.com/api/v10/guilds/${encodeURIComponent(cleanGuildId)}/channels`,
        {
          headers: { Authorization: `Bot ${botToken}` },
          signal: AbortSignal.timeout(8000),
        }
      );

      if (res.ok) {
        const rawList = await res.json();
        const channels: DiscordGuildChannel[] = Array.isArray(rawList)
          ? rawList
              .filter(
                (ch: any) =>
                  ch &&
                  typeof ch.id === 'string' &&
                  typeof ch.name === 'string' &&
                  (ch.type === 0 || ch.type === 5 || ch.type === 2)
              )
              .map((ch: any) => {
                const kind: 'text' | 'announcement' | 'voice' =
                  ch.type === 5 ? 'announcement' : ch.type === 2 ? 'voice' : 'text';
                return {
                  id: ch.id,
                  name: ch.name,
                  type: ch.type,
                  kind,
                  position: typeof ch.position === 'number' ? ch.position : 0,
                  parentId: typeof ch.parent_id === 'string' ? ch.parent_id : null,
                  canPin: ch.type === 0 || ch.type === 5,
                };
              })
              .sort((a, b) => {
                const aRank = a.kind === 'voice' ? 1 : 0;
                const bRank = b.kind === 'voice' ? 1 : 0;
                if (aRank !== bRank) return aRank - bRank;
                if (a.position !== b.position) return a.position - b.position;
                return a.name.localeCompare(b.name);
              })
          : [];
        return { ok: true, channels };
      }

      const rawText = await res.text().catch(() => '');
      let parsed: { code?: number; message?: string } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON response
      }
      const code = typeof parsed.code === 'number' ? parsed.code : undefined;

      if (res.status === 403 || code === 50001 || code === 50013) {
        return {
          ok: false,
          status: 403,
          code,
          missingPermissions: true,
          error:
            parsed.message ||
            'Bot lacks access to list channels in this Discord server. Reconnect Discord to grant updated permissions.',
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code,
          rateLimited: true,
          error: 'Discord rate limit reached. Please retry in a few seconds.',
        };
      }

      return {
        ok: false,
        status: res.status,
        code,
        error: parsed.message || `Discord API error (${res.status}).`,
      };
    } catch (err) {
      logger.warn('Discord fetchGuildChannels failed', {
        guildId: cleanGuildId,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
  }

  /**
   * Fetches metadata (name, type, guildId) for a single Discord channel via Bot token.
   */
  async fetchChannelDetails(channelId: string): Promise<DiscordChannelDetailsResult> {
    const cleanChannelId = (channelId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel ID.' };
    }

    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    try {
      const res = await fetch(
        `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}`,
        {
          headers: { Authorization: `Bot ${botToken}` },
          signal: AbortSignal.timeout(8000),
        }
      );

      if (res.ok) {
        const ch = (await res.json()) as {
          id?: string;
          name?: string;
          type?: number;
          guild_id?: string;
        };
        const type = typeof ch.type === 'number' ? ch.type : 0;
        const kind: 'text' | 'announcement' | 'voice' | 'other' =
          type === 5 ? 'announcement' : type === 2 ? 'voice' : type === 0 ? 'text' : 'other';
        return {
          ok: true,
          id: typeof ch.id === 'string' ? ch.id : cleanChannelId,
          name: typeof ch.name === 'string' ? ch.name : '',
          type,
          guildId: typeof ch.guild_id === 'string' ? ch.guild_id : null,
          kind,
          canPin: type === 0 || type === 5,
        };
      }

      const rawText = await res.text().catch(() => '');
      let parsed: { code?: number; message?: string } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON response
      }
      const code = typeof parsed.code === 'number' ? parsed.code : undefined;

      if (res.status === 403 || code === 50001 || code === 50013) {
        return {
          ok: false,
          status: 403,
          code,
          missingPermissions: true,
          error:
            parsed.message ||
            'Bot lacks access to this Discord channel. Reconnect Discord to grant updated permissions.',
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code,
          rateLimited: true,
          error: 'Discord rate limit reached. Please retry in a few seconds.',
        };
      }

      return {
        ok: false,
        status: res.status,
        code,
        error: parsed.message || `Discord API error (${res.status}).`,
      };
    } catch (err) {
      logger.warn('Discord fetchChannelDetails failed', {
        channelId: cleanChannelId,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
  }

  private cachedBotUser: { user: DiscordBotUser; expiresAt: number } | null = null;

  /**
   * Fetches the authenticated Discord bot user (/users/@me) with a 10-minute in-memory cache.
   */
  async fetchBotUser(): Promise<
    | { ok: true; user: DiscordBotUser }
    | { ok: false; status: number; error: string; missingBotToken?: boolean }
  > {
    if (this.cachedBotUser && this.cachedBotUser.expiresAt > Date.now()) {
      return { ok: true, user: this.cachedBotUser.user };
    }

    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    try {
      const res = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bot ${botToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        const rawText = await res.text().catch(() => '');
        return {
          ok: false,
          status: res.status,
          error: rawText || `Discord API error (${res.status}).`,
        };
      }
      const raw = (await res.json()) as {
        id?: string;
        username?: string;
        global_name?: string | null;
        avatar?: string | null;
        discriminator?: string | null;
      };
      const user: DiscordBotUser = {
        id: typeof raw.id === 'string' ? raw.id : '',
        username: typeof raw.username === 'string' ? raw.username : 'unool-bot',
        displayName:
          (typeof raw.global_name === 'string' && raw.global_name.trim()) ||
          (typeof raw.username === 'string' ? raw.username : 'Unool Bot'),
        avatarUrl: formatDiscordAvatarUrl(raw),
      };
      if (user.id) {
        this.cachedBotUser = { user, expiresAt: Date.now() + 10 * 60 * 1000 };
      }
      return { ok: true, user };
    } catch (err) {
      logger.warn('Discord fetchBotUser failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
  }

  /**
   * Fetches pinned messages in a Discord channel via Bot token.
   */
  async fetchChannelPins(
    channelId: string,
    guildId?: string | null
  ): Promise<DiscordMessagesResult> {
    const cleanChannelId = (channelId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanChannelId)) {
      return { ok: false, status: 400, error: 'Invalid Discord channel ID.' };
    }
    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    try {
      const res = await fetch(
        `https://discord.com/api/v10/channels/${encodeURIComponent(cleanChannelId)}/pins`,
        {
          headers: { Authorization: `Bot ${botToken}` },
          signal: AbortSignal.timeout(8000),
        }
      );

      if (res.ok) {
        const rawList = await res.json();
        const messages = Array.isArray(rawList)
          ? rawList.map((m) => normalizeDiscordMessage(m, guildId))
          : [];
        return { ok: true, messages };
      }

      const rawText = await res.text().catch(() => '');
      let parsed: { code?: number; message?: string } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON
      }
      const code = typeof parsed.code === 'number' ? parsed.code : undefined;

      if (res.status === 403 || code === 50001 || code === 50013) {
        return {
          ok: false,
          status: 403,
          code,
          missingPermissions: true,
          error: parsed.message || 'Bot lacks permission to read pinned messages in this channel.',
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code,
          rateLimited: true,
          error: 'Discord rate limit reached. Please retry in a few seconds.',
        };
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: parsed.message || `Discord API error (${res.status}).`,
      };
    } catch (err) {
      logger.warn('Discord fetchChannelPins failed', {
        channelId: cleanChannelId,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
  }

  /**
   * Lists active public/private threads in a Discord guild via Bot token.
   */
  async fetchActiveGuildThreads(guildId: string): Promise<
    | { ok: true; threads: DiscordGuildThread[] }
    | {
        ok: false;
        status: number;
        code?: number;
        error: string;
        missingBotToken?: boolean;
        missingPermissions?: boolean;
        rateLimited?: boolean;
      }
  > {
    const cleanGuildId = (guildId || '').trim();
    if (!DISCORD_SNOWFLAKE_REGEX.test(cleanGuildId)) {
      return { ok: false, status: 400, error: 'Invalid Discord server ID.' };
    }
    const botToken = this.getBotToken();
    if (!botToken) {
      return {
        ok: false,
        status: 503,
        missingBotToken: true,
        error: 'DISCORD_BOT_TOKEN is not configured on the server.',
      };
    }

    try {
      const res = await fetch(
        `https://discord.com/api/v10/guilds/${encodeURIComponent(cleanGuildId)}/threads/active`,
        {
          headers: { Authorization: `Bot ${botToken}` },
          signal: AbortSignal.timeout(8000),
        }
      );

      if (res.ok) {
        const payload = (await res.json()) as { threads?: any[] };
        const rawList = Array.isArray(payload?.threads) ? payload.threads : [];
        const threads: DiscordGuildThread[] = rawList
          .filter((th) => th && typeof th.id === 'string' && typeof th.name === 'string')
          .map((th) => ({
            id: th.id,
            name: th.name,
            parentId: typeof th.parent_id === 'string' ? th.parent_id : null,
            type: typeof th.type === 'number' ? th.type : 11,
            archived: Boolean(th.thread_metadata?.archived),
          }));
        return { ok: true, threads };
      }

      const rawText = await res.text().catch(() => '');
      let parsed: { code?: number; message?: string } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        // non-JSON
      }
      const code = typeof parsed.code === 'number' ? parsed.code : undefined;

      if (res.status === 403 || code === 50001 || code === 50013) {
        return {
          ok: false,
          status: 403,
          code,
          missingPermissions: true,
          error: parsed.message || 'Bot lacks access to list active threads in this server.',
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: 429,
          code,
          rateLimited: true,
          error: 'Discord rate limit reached. Please retry in a few seconds.',
        };
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: parsed.message || `Discord API error (${res.status}).`,
      };
    } catch (err) {
      logger.warn('Discord fetchActiveGuildThreads failed', {
        guildId: cleanGuildId,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        ok: false,
        status: 502,
        error: err instanceof Error ? err.message : 'Failed to reach Discord API.',
      };
    }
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
