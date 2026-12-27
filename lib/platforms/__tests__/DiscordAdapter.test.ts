import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockValidateUrlForFetch } = vi.hoisted(() => ({
  mockValidateUrlForFetch: vi.fn(),
}));

vi.mock('@/lib/utils/url-validation', () => ({
  validateUrlForFetch: mockValidateUrlForFetch,
}));

import {
  DISCORD_BOT_PERMISSIONS,
  DiscordAdapter,
  formatDiscordAvatarUrl,
  formatDiscordConnectionLabels,
  normalizeDiscordMessage,
} from '../DiscordAdapter';

const TOKEN_DATA = JSON.stringify({
  accessToken: 'discord_access_token',
  webhookUrl: 'https://discord.com/api/webhooks/123456/secret_token',
  channelId: '987654321',
  guildId: '111222333',
});

describe('DiscordAdapter.publish', () => {
  const adapter = new DiscordAdapter();
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockValidateUrlForFetch.mockReset();
    mockValidateUrlForFetch.mockResolvedValue({ allowed: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('sends text-only posts as application/json with content only', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'msg_text_1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await adapter.publish(TOKEN_DATA, {
      content: 'Hello Discord community!',
    });

    expect(result.platformPostId).toBe('msg_text_1');
    expect(result.platformUrl).toBe('https://discord.com/channels/111222333/987654321/msg_text_1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://discord.com/api/webhooks/123456/secret_token?wait=true');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual({
      content: 'Hello Discord community!',
    });
  });

  it('uploads images as native multipart attachments without including the R2 URL in content', async () => {
    const r2ImageUrl =
      'https://pub-f5f3abe30986442abc2cb62974eb9059.r2.dev/optimized/discord_7695f67b-ea87-4b7a-806d-baf2ba5b4355.jpg';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_img_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await adapter.publish(TOKEN_DATA, {
      content: 'Test no 2 image',
      mediaUrls: [r2ImageUrl],
    });

    expect(result.platformPostId).toBe('msg_img_1');
    expect(mockValidateUrlForFetch).toHaveBeenCalledWith(r2ImageUrl);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [webhookUrl, init] = fetchMock.mock.calls[1];
    expect(webhookUrl).toBe('https://discord.com/api/webhooks/123456/secret_token?wait=true');
    expect(init?.headers).toBeUndefined();
    expect(init?.body).toBeInstanceOf(FormData);

    const formData = init?.body as FormData;
    const rawPayload = String(formData.get('payload_json'));
    expect(rawPayload).not.toContain(r2ImageUrl);
    expect(rawPayload).not.toContain('r2.dev');
    expect(JSON.parse(rawPayload)).toEqual({
      content: 'Test no 2 image',
      attachments: [{ id: 0, filename: 'image-1.jpg' }],
    });

    const uploadedFile = formData.get('files[0]') as File;
    expect(uploadedFile).toBeTruthy();
    expect(uploadedFile.name).toBe('image-1.jpg');
    expect(uploadedFile.type).toBe('image/jpeg');
  });

  it('uploads videos as native multipart attachments without including the URL in content', async () => {
    const r2VideoUrl =
      'https://pub-f5f3abe30986442abc2cb62974eb9059.r2.dev/uploads/sample-clip.mp4';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18]), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_vid_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await adapter.publish(TOKEN_DATA, {
      content: 'Check out this clip',
      mediaItems: [{ url: r2VideoUrl, type: 'video' }],
    });

    expect(result.platformPostId).toBe('msg_vid_1');
    const formData = fetchMock.mock.calls[1][1]?.body as FormData;
    const rawPayload = String(formData.get('payload_json'));
    expect(rawPayload).not.toContain(r2VideoUrl);
    expect(JSON.parse(rawPayload)).toEqual({
      content: 'Check out this clip',
      attachments: [{ id: 0, filename: 'video-1.mp4' }],
    });

    const uploadedFile = formData.get('files[0]') as File;
    expect(uploadedFile.name).toBe('video-1.mp4');
    expect(uploadedFile.type).toBe('video/mp4');
  });

  it('uploads multiple mediaItems with alt descriptions and no URLs in content', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([4, 5, 6]), {
          status: 200,
          headers: { 'Content-Type': 'video/webm' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_multi_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await adapter.publish(TOKEN_DATA, {
      content: 'Gallery post',
      mediaItems: [
        { url: 'https://cdn.example.com/a.png', type: 'image', alt: 'First photo' },
        { url: 'https://cdn.example.com/b.webm', type: 'video', alt: 'Demo clip' },
      ],
    });

    const formData = fetchMock.mock.calls[2][1]?.body as FormData;
    const payload = JSON.parse(String(formData.get('payload_json')));
    expect(payload).toEqual({
      content: 'Gallery post',
      attachments: [
        { id: 0, filename: 'image-1.png', description: 'First photo' },
        { id: 1, filename: 'video-2.webm', description: 'Demo clip' },
      ],
    });
    expect(formData.get('files[0]')).toBeTruthy();
    expect(formData.get('files[1]')).toBeTruthy();
  });

  it('omits empty content when publishing media-only posts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/webp' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_only_media' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    await adapter.publish(TOKEN_DATA, {
      content: '   ',
      mediaUrls: ['https://cdn.example.com/pic.webp'],
    });

    const formData = fetchMock.mock.calls[1][1]?.body as FormData;
    expect(JSON.parse(String(formData.get('payload_json')))).toEqual({
      attachments: [{ id: 0, filename: 'image-1.webp' }],
    });
  });

  it('throws a clear size-limit error when Discord returns HTTP 413', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' },
        })
      )
      .mockResolvedValueOnce(new Response('Request entity too large', { status: 413 }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      adapter.publish(TOKEN_DATA, {
        content: 'Big video',
        mediaItems: [{ url: 'https://cdn.example.com/big.mp4', type: 'video' }],
      })
    ).rejects.toThrow(/file upload size limit/i);
  });

  it('blocks SSRF-disallowed media URLs and never calls the Discord webhook', async () => {
    mockValidateUrlForFetch.mockResolvedValueOnce({
      allowed: false,
      reason: 'private IP range',
    });
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      adapter.publish(TOKEN_DATA, {
        content: 'Blocked',
        mediaUrls: ['http://169.254.169.254/latest/meta-data/'],
      })
    ).rejects.toThrow(/Discord media URL blocked: private IP range/i);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('DiscordAdapter multi-server & multi-channel connections', () => {
  const adapter = new DiscordAdapter();
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('requests identify, guilds, and webhook.incoming scopes without bot token', () => {
    const prevToken = process.env.DISCORD_BOT_TOKEN;
    delete process.env.DISCORD_BOT_TOKEN;
    try {
      expect(adapter.authConfig.scopes).toEqual(['identify', 'guilds', 'webhook.incoming']);
      const url = new URL(adapter.getAuthUrl('state_1', 'https://unool.co/api/auth/platform/callback'));
      expect(url.searchParams.get('scope')).toBe('identify guilds webhook.incoming');
      expect(url.searchParams.get('permissions')).toBeNull();
    } finally {
      if (prevToken !== undefined) process.env.DISCORD_BOT_TOKEN = prevToken;
    }
  });

  it('adds bot scope and upgraded permissions=2251799813810304 (includes PIN_MESSAGES) when DISCORD_BOT_TOKEN is configured', () => {
    const prevToken = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      expect(DISCORD_BOT_PERMISSIONS).toBe('2251799813810304');
      expect(adapter.authConfig.scopes).toEqual(['identify', 'guilds', 'bot', 'webhook.incoming']);
      const url = new URL(adapter.getAuthUrl('state_1', 'https://unool.co/api/auth/platform/callback'));
      expect(url.searchParams.get('scope')).toBe('identify guilds bot webhook.incoming');
      expect(url.searchParams.get('permissions')).toBe('2251799813810304');
    } finally {
      if (prevToken === undefined) {
        delete process.env.DISCORD_BOT_TOKEN;
      } else {
        process.env.DISCORD_BOT_TOKEN = prevToken;
      }
    }
  });

  it('exchangeCodeForToken stores webhook metadata alongside channel and guild IDs', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'disc_acc_1',
          refresh_token: 'disc_ref_1',
          expires_in: 604800,
          scope: 'identify guilds webhook.incoming',
          webhook: {
            id: 'wh_999',
            name: 'Unool Announcements',
            url: 'https://discord.com/api/webhooks/wh_999/secret',
            channel_id: 'ch_11112222',
            guild_id: 'guild_aaa',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const result = await adapter.exchangeCodeForToken('code_123', undefined, 'https://unool.co/api/auth/platform/callback');
    expect(JSON.parse(result.accessToken)).toEqual({
      accessToken: 'disc_acc_1',
      webhookUrl: 'https://discord.com/api/webhooks/wh_999/secret',
      channelId: 'ch_11112222',
      guildId: 'guild_aaa',
      webhookId: 'wh_999',
      webhookName: 'Unool Announcements',
    });
  });

  it('getUserProfile keys connections by guildId:channelId so multiple servers and channels coexist', async () => {
    const meResponse = () =>
      new Response(
        JSON.stringify({ id: 'user_42', username: 'creator', global_name: 'Creator', avatar: 'usr_av' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    const guildsResponse = () =>
      new Response(
        JSON.stringify([
          { id: 'guild_1', name: 'Main Server', icon: 'icon_1' },
          { id: 'guild_2', name: 'VIP Club', icon: 'icon_2' },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(meResponse())
      .mockResolvedValueOnce(guildsResponse())
      .mockResolvedValueOnce(meResponse())
      .mockResolvedValueOnce(guildsResponse())
      .mockResolvedValueOnce(meResponse())
      .mockResolvedValueOnce(guildsResponse()) as unknown as typeof fetch;

    const ch1 = await adapter.getUserProfile(
      JSON.stringify({ accessToken: 't', webhookUrl: 'u1', guildId: 'guild_1', channelId: '1000001234' })
    );
    const ch2 = await adapter.getUserProfile(
      JSON.stringify({ accessToken: 't', webhookUrl: 'u2', guildId: 'guild_1', channelId: '1000005678' })
    );
    const server2 = await adapter.getUserProfile(
      JSON.stringify({ accessToken: 't', webhookUrl: 'u3', guildId: 'guild_2', channelId: '2000009999' })
    );

    expect(ch1.platformUserId).toBe('guild_1:1000001234');
    expect(ch2.platformUserId).toBe('guild_1:1000005678');
    expect(server2.platformUserId).toBe('guild_2:2000009999');
    expect(new Set([ch1.platformUserId, ch2.platformUserId, server2.platformUserId]).size).toBe(3);

    expect(ch1.username).toBe('Main Server (#1234)');
    expect(ch1.displayName).toBe('Creator · Main Server (#1234)');
    expect(ch1.avatarUrl).toBe('https://cdn.discordapp.com/icons/guild_1/icon_1.png');
    expect(ch1.profileUrl).toBe('https://discord.com/channels/guild_1/1000001234');

    expect(server2.username).toBe('VIP Club (#9999)');
    expect(server2.avatarUrl).toBe('https://cdn.discordapp.com/icons/guild_2/icon_2.png');
  });

  it('getUserProfile falls back gracefully if /users/@me/guilds fails', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'user_42', username: 'creator', global_name: 'Creator', avatar: 'usr_av' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(new Response('Forbidden', { status: 403 })) as unknown as typeof fetch;

    const profile = await adapter.getUserProfile(
      JSON.stringify({ accessToken: 't', webhookUrl: 'u1', guildId: 'guild_1', channelId: '1000001234' })
    );

    expect(profile.platformUserId).toBe('guild_1:1000001234');
    expect(profile.username).toBe('creator (#1234)');
    expect(profile.displayName).toBe('Creator (Channel #1234)');
    expect(profile.avatarUrl).toBe('https://cdn.discordapp.com/avatars/user_42/usr_av.png');
    expect(profile.profileUrl).toBe('https://discord.com/channels/guild_1/1000001234');
  });

  it('refreshAccessToken preserves webhook metadata and guildName', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'new_acc',
          refresh_token: 'new_ref',
          expires_in: 604800,
          scope: 'identify guilds webhook.incoming',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ) as unknown as typeof fetch;

    const prevTokenData = JSON.stringify({
      accessToken: 'old_acc',
      webhookUrl: 'https://discord.com/api/webhooks/wh_999/secret',
      channelId: 'ch_11112222',
      guildId: 'guild_aaa',
      webhookId: 'wh_999',
      webhookName: 'Unool Announcements',
      guildName: 'Main Server',
    });

    const refreshed = await adapter.refreshAccessToken('old_ref', prevTokenData);
    expect(JSON.parse(refreshed.accessToken)).toEqual({
      accessToken: 'new_acc',
      webhookUrl: 'https://discord.com/api/webhooks/wh_999/secret',
      channelId: 'ch_11112222',
      guildId: 'guild_aaa',
      webhookId: 'wh_999',
      webhookName: 'Unool Announcements',
      guildName: 'Main Server',
    });
  });

  it('formatDiscordConnectionLabels puts #channel-name first without @ and handles fallback', () => {
    expect(
      formatDiscordConnectionLabels({
        guildName: "Usha's server",
        channelName: '#announcements',
        channelId: '1000003912',
      })
    ).toEqual({
      username: "#announcements · Usha's server",
      displayName: "Usha's server · #announcements",
    });

    expect(
      formatDiscordConnectionLabels({
        guildName: "Usha's server",
        channelId: '1000003912',
        fallbackUsername: 'usha',
        userDisplayName: 'Usha',
      })
    ).toEqual({
      username: "Usha's server (#3912)",
      displayName: "Usha · Usha's server (#3912)",
    });
  });

  it('getUserProfile resolves #channel-name and guild fallback via Bot token when DISCORD_BOT_TOKEN is set', async () => {
    const prevToken = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      global.fetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ id: 'user_42', username: 'creator', global_name: 'Creator', avatar: 'usr_av' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
        .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ id: '1000003912', name: 'announcements' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ id: 'guild_1', name: "Usha's server", icon: 'icon_1' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        ) as unknown as typeof fetch;

      const profile = await adapter.getUserProfile(
        JSON.stringify({ accessToken: 't', webhookUrl: 'u1', guildId: 'guild_1', channelId: '1000003912' })
      );

      expect(profile.username).toBe("#announcements · Usha's server");
      expect(profile.displayName).toBe("Usha's server · #announcements");
      expect(profile.avatarUrl).toBe('https://cdn.discordapp.com/icons/guild_1/icon_1.png');
    } finally {
      if (prevToken === undefined) {
        delete process.env.DISCORD_BOT_TOKEN;
      } else {
        process.env.DISCORD_BOT_TOKEN = prevToken;
      }
    }
  });
});

describe('DiscordAdapter message monitoring & stream helpers', () => {
  const adapter = new DiscordAdapter();
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('formatDiscordAvatarUrl builds CDN avatar URLs and default embed avatars', () => {
    expect(formatDiscordAvatarUrl({ id: '123456789012345678', avatar: 'abc123' })).toBe(
      'https://cdn.discordapp.com/avatars/123456789012345678/abc123.png?size=64'
    );
    expect(formatDiscordAvatarUrl({ id: '123456789012345678', avatar: 'a_anim' })).toBe(
      'https://cdn.discordapp.com/avatars/123456789012345678/a_anim.gif?size=64'
    );
    expect(formatDiscordAvatarUrl({ id: '123456789012345678', discriminator: '0' })).toMatch(
      /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/
    );
  });

  it('normalizeDiscordMessage maps attachments, embeds, reactions, inline replies, and jumpUrl', () => {
    const msg = normalizeDiscordMessage(
      {
        id: '200000000000000001',
        channel_id: '300000000000000002',
        content: 'Hello community!',
        timestamp: '2026-12-27T04:00:00.000Z',
        edited_timestamp: '2026-12-27T04:05:00.000Z',
        pinned: true,
        type: 19,
        author: {
          id: '400000000000000003',
          username: 'usha',
          global_name: 'Usha',
          avatar: 'av_1',
          bot: false,
        },
        attachments: [
          { id: 'att_1', filename: 'photo.png', url: 'https://cdn.discordapp.com/photo.png', content_type: 'image/png', size: 1234 },
          { id: 'att_2', filename: 'clip.mp4', url: 'https://cdn.discordapp.com/clip.mp4', content_type: 'video/mp4', size: 5678 },
        ],
        embeds: [
          { title: 'New Reel', description: 'Check it out', url: 'https://unool.co', color: 0x5865f2 },
        ],
        reactions: [
          { emoji: { name: '🔥', id: null }, count: 3, me: true },
        ],
        referenced_message: {
          id: '199999999999999999',
          author: { username: 'fan', global_name: 'Super Fan' },
          content: 'When is the next drop?',
        },
      },
      '500000000000000004'
    );

    expect(msg.pinned).toBe(true);
    expect(msg.editedTimestamp).toBe('2026-12-27T04:05:00.000Z');
    expect(msg.author.displayName).toBe('Usha');
    expect(msg.attachments[0].kind).toBe('image');
    expect(msg.attachments[1].kind).toBe('video');
    expect(msg.embeds[0].title).toBe('New Reel');
    expect(msg.reactions[0]).toEqual({ emoji: '🔥', name: '🔥', id: null, count: 3, me: true });
    expect(msg.referencedMessage).toEqual({
      id: '199999999999999999',
      authorName: 'Super Fan',
      content: 'When is the next drop?',
    });
    expect(msg.jumpUrl).toBe('https://discord.com/channels/500000000000000004/300000000000000002/200000000000000001');
  });

  it('fetchChannelMessages returns missingBotToken when DISCORD_BOT_TOKEN is unset', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    delete process.env.DISCORD_BOT_TOKEN;
    try {
      const res = await adapter.fetchChannelMessages('300000000000000002');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.missingBotToken).toBe(true);
        expect(res.status).toBe(503);
      }
    } finally {
      if (prev !== undefined) process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('fetchChannelMessages rejects invalid channel snowflake IDs', async () => {
    const res = await adapter.fetchChannelMessages('not-a-snowflake');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
    }
  });

  it('fetchChannelMessages passes limit and before params and normalizes returned messages', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              id: '200000000000000010',
              channel_id: '300000000000000002',
              content: 'Stream test message',
              timestamp: '2026-12-27T04:10:00.000Z',
              pinned: false,
              author: { id: '400000000000000003', username: 'member' },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await adapter.fetchChannelMessages('300000000000000002', {
        guildId: '500000000000000004',
        limit: 20,
        before: '200000000000000099',
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.messages).toHaveLength(1);
        expect(res.messages[0].content).toBe('Stream test message');
      }
      const [calledUrl, init] = fetchMock.mock.calls[0];
      expect(calledUrl).toBe(
        'https://discord.com/api/v10/channels/300000000000000002/messages?limit=20&before=200000000000000099'
      );
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bot bot_test_token');
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('fetchChannelMessages maps Discord 403 / 50013 to missingPermissions=true', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 50013, message: 'Missing Permissions' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      ) as unknown as typeof fetch;

      const res = await adapter.fetchChannelMessages('300000000000000002');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.missingPermissions).toBe(true);
        expect(res.code).toBe(50013);
        expect(res.status).toBe(403);
      }
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('sendChannelMessage sends a plain message and normalizes the response', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '200000000000000123',
            channel_id: '300000000000000002',
            content: 'Hello from Unool!',
            timestamp: '2026-12-27T05:10:00.000Z',
            pinned: false,
            author: { id: '400000000000000099', username: 'Unool', bot: true },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await adapter.sendChannelMessage('300000000000000002', {
        content: '  Hello from Unool!  ',
        guildId: '500000000000000004',
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.message.content).toBe('Hello from Unool!');
        expect(res.message.jumpUrl).toBe(
          'https://discord.com/channels/500000000000000004/300000000000000002/200000000000000123'
        );
      }
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://discord.com/api/v10/channels/300000000000000002/messages');
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ content: 'Hello from Unool!' });
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('sendChannelMessage attaches message_reference for inline replies', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '200000000000000124',
            channel_id: '300000000000000002',
            content: 'Got your back!',
            timestamp: '2026-12-27T05:11:00.000Z',
            pinned: false,
            author: { id: '400000000000000099', username: 'Unool', bot: true },
            referenced_message: {
              id: '200000000000000001',
              author: { username: 'fan', global_name: 'Fan' },
              content: 'Can you help?',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await adapter.sendChannelMessage('300000000000000002', {
        content: 'Got your back!',
        replyToMessageId: '200000000000000001',
        guildId: '500000000000000004',
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.message.referencedMessage?.authorName).toBe('Fan');
      }
      const sentBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      expect(sentBody).toEqual({
        content: 'Got your back!',
        message_reference: {
          message_id: '200000000000000001',
          fail_if_not_exists: false,
        },
      });
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('sendChannelMessage validates empty text, >2000 chars, invalid reply ID, and missing bot token', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      expect((await adapter.sendChannelMessage('300000000000000002', { content: '   ' })).ok).toBe(false);
      expect((await adapter.sendChannelMessage('300000000000000002', { content: 'a'.repeat(2001) })).ok).toBe(false);
      expect(
        (
          await adapter.sendChannelMessage('300000000000000002', {
            content: 'hi',
            replyToMessageId: 'bad-id',
          })
        ).ok
      ).toBe(false);
      delete process.env.DISCORD_BOT_TOKEN;
      const missingRes = await adapter.sendChannelMessage('300000000000000002', { content: 'hi' });
      expect(missingRes.ok).toBe(false);
      if (!missingRes.ok) {
        expect(missingRes.missingBotToken).toBe(true);
      }
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('sendChannelMessage maps Discord 403 / 50013 to missingPermissions=true', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 50013, message: 'Missing Permissions' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      ) as unknown as typeof fetch;

      const res = await adapter.sendChannelMessage('300000000000000002', { content: 'hi' });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.missingPermissions).toBe(true);
        expect(res.code).toBe(50013);
      }
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('pinChannelMessage, unpinChannelMessage, and deleteChannelMessage call correct Discord v10 endpoints', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      global.fetch = fetchMock as unknown as typeof fetch;

      expect(await adapter.pinChannelMessage('300000000000000002', '200000000000000123')).toEqual({ ok: true });
      expect(await adapter.unpinChannelMessage('300000000000000002', '200000000000000123')).toEqual({ ok: true });
      expect(await adapter.deleteChannelMessage('300000000000000002', '200000000000000123')).toEqual({ ok: true });

      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://discord.com/api/v10/channels/300000000000000002/pins/200000000000000123'
      );
      expect(fetchMock.mock.calls[0][1]?.method).toBe('PUT');
      expect(fetchMock.mock.calls[1][0]).toBe(
        'https://discord.com/api/v10/channels/300000000000000002/pins/200000000000000123'
      );
      expect(fetchMock.mock.calls[1][1]?.method).toBe('DELETE');
      expect(fetchMock.mock.calls[2][0]).toBe(
        'https://discord.com/api/v10/channels/300000000000000002/messages/200000000000000123'
      );
      expect(fetchMock.mock.calls[2][1]?.method).toBe('DELETE');
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('toggleMessageReaction URL-encodes Unicode and custom emojis and validates inputs', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      global.fetch = fetchMock as unknown as typeof fetch;

      expect(
        await adapter.toggleMessageReaction('300000000000000002', '200000000000000123', '🔥', 'add')
      ).toEqual({ ok: true });
      expect(
        await adapter.toggleMessageReaction('300000000000000002', '200000000000000123', 'hype:999888', 'remove')
      ).toEqual({ ok: true });

      expect(fetchMock.mock.calls[0][0]).toBe(
        `https://discord.com/api/v10/channels/300000000000000002/messages/200000000000000123/reactions/${encodeURIComponent('🔥')}/@me`
      );
      expect(fetchMock.mock.calls[0][1]?.method).toBe('PUT');
      expect(fetchMock.mock.calls[1][0]).toBe(
        `https://discord.com/api/v10/channels/300000000000000002/messages/200000000000000123/reactions/${encodeURIComponent('hype:999888')}/@me`
      );
      expect(fetchMock.mock.calls[1][1]?.method).toBe('DELETE');

      // Invalid emojis / snowflakes
      expect((await adapter.toggleMessageReaction('bad', '200000000000000123', '🔥', 'add')).ok).toBe(false);
      expect((await adapter.toggleMessageReaction('300000000000000002', '200000000000000123', '../x', 'add')).ok).toBe(false);
      expect((await adapter.toggleMessageReaction('300000000000000002', '200000000000000123', ' ', 'add')).ok).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('pinChannelMessage maps Discord 403 / 50013 to missingPermissions=true', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 50013, message: 'Missing Permissions' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      ) as unknown as typeof fetch;

      const res = await adapter.pinChannelMessage('300000000000000002', '200000000000000123');
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.missingPermissions).toBe(true);
        expect(res.code).toBe(50013);
      }
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });
});

describe('DiscordAdapter guild channel management & bot-only publish', () => {
  const adapter = new DiscordAdapter();
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockValidateUrlForFetch.mockReset();
    mockValidateUrlForFetch.mockResolvedValue({ allowed: true });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('fetchGuildChannels filters to Text/Announcement/Voice, computes canPin, and sorts Text/Announcement before Voice', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            { id: '100000000000000004', name: 'General', type: 2, position: 0, parent_id: null },
            { id: '100000000000000001', name: 'cat', type: 4, position: 0 },
            { id: '100000000000000003', name: 'general', type: 0, position: 2, parent_id: '100000000000000001' },
            { id: '100000000000000002', name: 'announcements', type: 5, position: 1, parent_id: null },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await adapter.fetchGuildChannels('500000000000000004');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.channels.map((c) => c.name)).toEqual(['announcements', 'general', 'General']);
        expect(res.channels[0]).toMatchObject({ kind: 'announcement', canPin: true, type: 5 });
        expect(res.channels[1]).toMatchObject({ kind: 'text', canPin: true, type: 0 });
        expect(res.channels[2]).toMatchObject({ kind: 'voice', canPin: false, type: 2 });
      }
      expect(fetchMock.mock.calls[0][0]).toBe(
        'https://discord.com/api/v10/guilds/500000000000000004/channels'
      );
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('fetchChannelDetails returns normalized metadata and rejects invalid snowflakes', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      expect((await adapter.fetchChannelDetails('bad')).ok).toBe(false);

      global.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '300000000000000002',
            name: 'general',
            type: 0,
            guild_id: '500000000000000004',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      ) as unknown as typeof fetch;

      const res = await adapter.fetchChannelDetails('300000000000000002');
      expect(res).toEqual({
        ok: true,
        id: '300000000000000002',
        name: 'general',
        type: 0,
        guildId: '500000000000000004',
        kind: 'text',
        canPin: true,
      });
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('publish sends text posts via Bot token when webhookUrl is empty (botOnly channel)', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'msg_bot_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const botOnlyToken = JSON.stringify({
        accessToken: '',
        webhookUrl: '',
        botOnly: true,
        channelId: '300000000000000002',
        guildId: '500000000000000004',
      });

      const res = await adapter.publish(botOnlyToken, { content: 'Hello from bot channel!' });
      expect(res.platformPostId).toBe('msg_bot_1');
      expect(res.platformUrl).toBe(
        'https://discord.com/channels/500000000000000004/300000000000000002/msg_bot_1'
      );

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://discord.com/api/v10/channels/300000000000000002/messages');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bot bot_test_token');
      expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
      expect(JSON.parse(String(init?.body))).toEqual({ content: 'Hello from bot channel!' });
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });

  it('publish uploads multipart media attachments via Bot token without URLs in content', async () => {
    const prev = process.env.DISCORD_BOT_TOKEN;
    process.env.DISCORD_BOT_TOKEN = 'bot_test_token';
    try {
      const mediaUrl = 'https://cdn.example.com/photo.jpg';
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
            status: 200,
            headers: { 'Content-Type': 'image/jpeg' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: 'msg_bot_media_1' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      global.fetch = fetchMock as unknown as typeof fetch;

      const botOnlyToken = JSON.stringify({
        accessToken: '',
        webhookUrl: '',
        botOnly: true,
        channelId: '300000000000000002',
        guildId: '500000000000000004',
      });

      const res = await adapter.publish(botOnlyToken, {
        content: 'Bot media post',
        mediaUrls: [mediaUrl],
      });
      expect(res.platformPostId).toBe('msg_bot_media_1');

      const [url, init] = fetchMock.mock.calls[1];
      expect(url).toBe('https://discord.com/api/v10/channels/300000000000000002/messages');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bot bot_test_token');
      expect(init?.body).toBeInstanceOf(FormData);
      const rawPayload = String((init?.body as FormData).get('payload_json'));
      expect(rawPayload).not.toContain(mediaUrl);
      expect(JSON.parse(rawPayload)).toEqual({
        content: 'Bot media post',
        attachments: [{ id: 0, filename: 'image-1.jpg' }],
      });
    } finally {
      if (prev === undefined) delete process.env.DISCORD_BOT_TOKEN;
      else process.env.DISCORD_BOT_TOKEN = prev;
    }
  });
});
