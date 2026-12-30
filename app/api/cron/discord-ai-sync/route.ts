import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { syncWorkspaceDiscordAI } from '@/lib/services/discord-ai/eventProcessor';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/cron/discord-ai-sync
// Triggered by pg_cron / external scheduler every 5 minutes using CRON_SECRET
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    logger.error('CRON_SECRET is not set — rejecting discord-ai-sync cron');
    return NextResponse.json({ error: 'Server misconfigured: CRON_SECRET not set' }, { status: 500 });
  }
  const authHeader = request.headers.get('authorization');
  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { data: configs, error } = await supabaseAdmin
      .from('discord_ai_configs')
      .select('workspace_id, guild_id')
      .eq('enabled', true)
      .limit(50);

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    const results = [];
    for (const row of configs || []) {
      try {
        const r = await syncWorkspaceDiscordAI({
          workspaceId: String(row.workspace_id),
          guildId: String(row.guild_id),
        });
        results.push({ workspaceId: row.workspace_id, guildId: row.guild_id, ...r });
      } catch (err) {
        results.push({
          workspaceId: row.workspace_id,
          guildId: row.guild_id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return NextResponse.json({ ok: true, syncedServers: results.length, results }, { status: 200 });
  } catch (err) {
    logger.error('GET /api/cron/discord-ai-sync error', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ ok: false, error: 'Internal server error' }, { status: 500 });
  }
}
