import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { requireWorkspaceRole, verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { config } from '@/lib/config/schema';
import { discordAdapter } from '@/lib/platforms/DiscordAdapter';
import { verifyGuildBelongsToWorkspace } from '@/lib/services/discord-ai/guildAccess';
import {
  getOrDefaultServerConfig,
  listChannelConfigs,
  upsertChannelConfig,
  upsertServerConfig,
} from '@/lib/services/discord-ai/communityContextEngine';
import {
  DiscordAIConfigUpdateSchema,
  DiscordChannelConfigUpdateSchema,
} from '@/lib/services/discord-ai/types';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

// GET /api/discord/ai/config?workspaceId=...&guildId=...
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const workspaceId = (request.nextUrl.searchParams.get('workspaceId') || '').trim();
    const guildId = (request.nextUrl.searchParams.get('guildId') || '').trim();
    if (!workspaceId || !guildId) {
      return NextResponse.json({ ok: false, error: 'workspaceId and guildId are required' }, { status: 400, headers: NO_STORE });
    }

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    const [serverConfig, channelConfigs, optOutsRes, logsRes, guildChannels] = await Promise.all([
      getOrDefaultServerConfig(workspaceId, guildId, guildCheck.guildName, {
        otherGuildNames: guildCheck.otherGuildNames,
      }),
      listChannelConfigs(workspaceId, guildId),
      supabaseAdmin
        .from('discord_member_opt_outs')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .order('opted_out_at', { ascending: false })
        .limit(100),
      supabaseAdmin
        .from('discord_ai_processing_logs')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .order('created_at', { ascending: false })
        .limit(30),
      discordAdapter.fetchGuildChannels(guildId),
    ]);

    const rawLogs = (logsRes.data || []) as Array<Record<string, unknown>>;
    const pendingMsgIds = Array.from(
      new Set(
        rawLogs
          .filter((l) => l.selected_action === 'pending' && typeof l.discord_message_id === 'string')
          .map((l) => String(l.discord_message_id))
      )
    );
    let reconciledLogs = rawLogs;
    if (pendingMsgIds.length > 0) {
      const { data: respStatuses } = await supabaseAdmin
        .from('discord_ai_responses')
        .select('discord_message_id, approval_status')
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .in('discord_message_id', pendingMsgIds);

      if (Array.isArray(respStatuses) && respStatuses.length > 0) {
        const statusByMsgId = new Map<string, string>();
        for (const r of respStatuses as Array<{ discord_message_id?: string; approval_status?: string }>) {
          if (r.discord_message_id && r.approval_status && r.approval_status !== 'pending') {
            statusByMsgId.set(r.discord_message_id, r.approval_status);
          }
        }
        if (statusByMsgId.size > 0) {
          reconciledLogs = rawLogs.map((l) => {
            const msgId = typeof l.discord_message_id === 'string' ? l.discord_message_id : '';
            const resolved = l.selected_action === 'pending' ? statusByMsgId.get(msgId) : undefined;
            return resolved ? { ...l, selected_action: resolved } : l;
          });
        }
      }
    }

    const botTokenConfigured = Boolean((config.DISCORD_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN || '').trim());
    const publicKeyConfigured = Boolean((config.DISCORD_PUBLIC_KEY || process.env.DISCORD_PUBLIC_KEY || '').trim());
    const aiProviderConfigured = Boolean(
      config.GROQ_API_KEY || config.ANTHROPIC_API_KEY || config.OPENAI_API_KEY
    );

    return NextResponse.json(
      {
        ok: true,
        serverConfig,
        channelConfigs,
        availableChannels: guildChannels.ok ? guildChannels.channels : [],
        optOuts: optOutsRes.data || [],
        recentLogs: reconciledLogs,
        health: {
          botTokenConfigured,
          publicKeyConfigured,
          aiProviderConfigured,
          channelsFetchOk: guildChannels.ok,
          channelsFetchError: guildChannels.ok ? null : guildChannels.error,
          missingPermissions: guildChannels.ok ? false : Boolean(guildChannels.missingPermissions),
        },
      },
      { status: 200, headers: NO_STORE }
    );
  } catch (err) {
    logger.error('GET /api/discord/ai/config error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// PUT /api/discord/ai/config
export async function PUT(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE });

    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
    const guildId = typeof body.guildId === 'string' ? body.guildId.trim() : '';
    if (!workspaceId || !guildId) {
      return NextResponse.json({ ok: false, error: 'workspaceId and guildId are required' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    let serverConfig = null;
    if (body.serverConfig && typeof body.serverConfig === 'object') {
      const parsed = DiscordAIConfigUpdateSchema.safeParse(body.serverConfig);
      if (!parsed.success) {
        const flat = parsed.error.flatten();
        const firstField = Object.entries(flat.fieldErrors).find(
          ([, errs]) => Array.isArray(errs) && errs.length > 0
        );
        const detailMsg = firstField
          ? `${firstField[0]}: ${firstField[1]![0]}`
          : flat.formErrors[0];
        return NextResponse.json(
          {
            ok: false,
            error: detailMsg
              ? `Invalid server configuration (${detailMsg})`
              : 'Invalid server configuration',
            details: flat,
          },
          { status: 400, headers: NO_STORE }
        );
      }
      const { guildName, ...fields } = parsed.data;
      serverConfig = await upsertServerConfig(workspaceId, guildId, {
        ...fields,
        ...(guildName !== undefined ? { guild_name: guildName } : guildCheck.guildName ? { guild_name: guildCheck.guildName } : {}),
      });
    }

    let channelConfig = null;
    if (body.channelConfig && typeof body.channelConfig === 'object') {
      const parsedCh = DiscordChannelConfigUpdateSchema.safeParse(body.channelConfig);
      if (!parsedCh.success) {
        return NextResponse.json(
          { ok: false, error: 'Invalid channel configuration', details: parsedCh.error.flatten() },
          { status: 400, headers: NO_STORE }
        );
      }
      const { channel_id, ...chFields } = parsedCh.data;
      channelConfig = await upsertChannelConfig(workspaceId, guildId, channel_id, chFields);
    }

    return NextResponse.json({ ok: true, serverConfig, channelConfig }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logger.error('PUT /api/discord/ai/config error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/discord/ai/config  { action: 'resume_takeover' | 'add_opt_out' | 'remove_opt_out', ... }
export async function POST(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const {
      data: { user },
    } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401, headers: NO_STORE });

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId.trim() : '';
    const guildId = typeof body?.guildId === 'string' ? body.guildId.trim() : '';
    const action = typeof body?.action === 'string' ? body.action.trim() : '';
    if (!workspaceId || !guildId || !action) {
      return NextResponse.json({ ok: false, error: 'workspaceId, guildId, and action are required' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    if (action === 'resume_takeover') {
      const channelId = typeof body?.channelId === 'string' ? body.channelId.trim() : '';
      if (!channelId) return NextResponse.json({ ok: false, error: 'channelId required' }, { status: 400, headers: NO_STORE });
      await supabaseAdmin
        .from('discord_channel_ai_configs')
        .update({ human_takeover_until: null, human_takeover_by: null, updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .eq('channel_id', channelId);
      return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
    }

    if (action === 'add_opt_out') {
      const discordUserId = typeof body?.discordUserId === 'string' ? body.discordUserId.trim() : '';
      const discordUsername = typeof body?.discordUsername === 'string' ? body.discordUsername.trim() : null;
      if (!discordUserId) return NextResponse.json({ ok: false, error: 'discordUserId required' }, { status: 400, headers: NO_STORE });
      await supabaseAdmin.from('discord_member_opt_outs').upsert(
        {
          workspace_id: workspaceId,
          guild_id: guildId,
          discord_user_id: discordUserId,
          discord_username: discordUsername,
          reason: 'admin_added',
          opted_out_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id,guild_id,discord_user_id' }
      );
      return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
    }

    if (action === 'remove_opt_out') {
      const discordUserId = typeof body?.discordUserId === 'string' ? body.discordUserId.trim() : '';
      if (!discordUserId) return NextResponse.json({ ok: false, error: 'discordUserId required' }, { status: 400, headers: NO_STORE });
      await supabaseAdmin
        .from('discord_member_opt_outs')
        .delete()
        .eq('workspace_id', workspaceId)
        .eq('guild_id', guildId)
        .eq('discord_user_id', discordUserId);
      return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE });
    }

    return NextResponse.json({ ok: false, error: 'Unsupported action' }, { status: 400, headers: NO_STORE });
  } catch (err) {
    logger.error('POST /api/discord/ai/config error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}
