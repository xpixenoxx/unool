import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import { syncWorkspaceStoryInteractions } from '@/lib/stories/storySync';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/instagram/stories/sync
 * Actively scans connected Instagram DM conversations for recent Story reactions & replies,
 * triggers configured auto-reactions / context-aware AI replies, and logs everything to Unool.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    let workspaceId = body.workspaceId || request.nextUrl.searchParams.get('workspaceId');

    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;
    const isCronAuthorized = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);

    if (!isCronAuthorized) {
      const userClient = await createSupabaseServerClient();
      const {
        data: { user },
      } = await userClient.auth.getUser();
      if (!user) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      if (!workspaceId) {
        const { data: m } = await supabaseAdmin
          .from('workspace_members')
          .select('workspace_id')
          .eq('user_id', user.id)
          .limit(1)
          .maybeSingle();
        workspaceId = m?.workspace_id;
      } else {
        const allowed = await verifyWorkspaceAccess(user.id, workspaceId);
        if (!allowed) {
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
      }
    }

    if (!workspaceId) {
      return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });
    }

    const result = await syncWorkspaceStoryInteractions(workspaceId, {
      maxConversationsPerAccount: 20,
      lookbackHours: 48,
    });

    return NextResponse.json(result);
  } catch (err) {
    logger.error('POST /api/instagram/stories/sync failed', {
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return NextResponse.json(
      { ok: false, error: 'Failed to sync Story reactions' },
      { status: 500 }
    );
  }
}
