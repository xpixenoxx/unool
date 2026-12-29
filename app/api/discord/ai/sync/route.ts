import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { verifyGuildBelongsToWorkspace } from '@/lib/services/discord-ai/guildAccess';
import {
  processDiscordMessageEvent,
  syncWorkspaceDiscordAI,
} from '@/lib/services/discord-ai/eventProcessor';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

// POST /api/discord/ai/sync
// Runs manual Discord AI sync OR dry-run simulator ({ workspaceId, guildId, dryRunMessage?, channelId? })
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
    if (!workspaceId || !guildId) {
      return NextResponse.json({ ok: false, error: 'workspaceId and guildId are required' }, { status: 400, headers: NO_STORE });
    }

    const roleCheck = await requireWorkspaceRole(user.id, workspaceId, ['owner', 'admin', 'editor']);
    if (!roleCheck.allowed) return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403, headers: NO_STORE });

    const guildCheck = await verifyGuildBelongsToWorkspace(workspaceId, guildId);
    if (!guildCheck.allowed) {
      return NextResponse.json({ ok: false, error: 'Discord server not connected to this workspace' }, { status: 403, headers: NO_STORE });
    }

    const dryRunMessage = typeof body?.dryRunMessage === 'string' ? body.dryRunMessage.trim() : '';
    if (dryRunMessage) {
      const channelId =
        typeof body?.channelId === 'string' && body.channelId.trim()
          ? body.channelId.trim()
          : guildCheck.connections[0]?.channelId || '000000000000000000';
      const sim = await processDiscordMessageEvent({
        jobId: `sim-${Date.now()}`,
        workspaceId,
        guildId,
        channelId,
        message: {
          id: `sim-${Date.now()}`,
          channelId,
          guildId,
          content: dryRunMessage.slice(0, 1500),
          timestamp: new Date().toISOString(),
          type: 0,
          authorId: 'simulator-user',
          authorUsername: 'test_member',
          authorDisplayName: 'Test Member',
          isBot: false,
          hasAttachments: false,
          hasEmbeds: false,
          jumpUrl: null,
        },
        source: 'manual_reprocess',
        dryRun: true,
        recentMessages: [],
        botUserId: 'unool-bot',
      });
      return NextResponse.json({ ok: true, simulation: sim }, { status: 200, headers: NO_STORE });
    }

    const result = await syncWorkspaceDiscordAI({ workspaceId, guildId, preferInline: true });
    return NextResponse.json(result, { status: 200, headers: NO_STORE });
  } catch (err) {
    logger.error('POST /api/discord/ai/sync error', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500, headers: NO_STORE });
  }
}
