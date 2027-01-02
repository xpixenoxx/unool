import { NextRequest, NextResponse } from 'next/server';
import { config } from '@/lib/config/schema';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { decryptToken } from '@/lib/crypto/encryption';
import { InstagramCommentAutomation } from '@/lib/services/InstagramCommentAutomation';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { API_VERSIONS } from '@/lib/platforms/apiVersions';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';



// POST /api/instagram/subscribe
// Body: { workspaceId: string }
// Subscribes the connected Instagram account to the app's webhooks in Meta Graph API
export async function POST(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const workspaceId = body.workspaceId || request.nextUrl.searchParams.get('workspaceId');
    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    // Fetch ALL active Instagram connections for this workspace (multi-account safe)
    const { data: connections } = await supabaseAdmin
      .from('platform_connections')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('platform', 'instagram')
      .eq('status', 'connected');

    if (!connections || connections.length === 0) {
      return NextResponse.json({ error: 'No active Instagram connection found for this workspace' }, { status: 400 });
    }

    const accounts: Array<{
      connectionId: string;
      username: string | null;
      platformUserId: string;
      subscribed: boolean;
      subscribedFields: string[];
      hasMessages: boolean;
      hasReactions: boolean;
      error?: string;
    }> = [];

    for (const connection of connections) {
      let accessToken: string;
      try {
        accessToken = await decryptToken(connection.access_token_encrypted);
      } catch (decErr) {
        void reportOperationalErrorToAdminAudit({
          action: 'system_platform_token_error',
          provider: 'instagram',
          platform: 'instagram',
          service: 'instagram_webhook_subscribe',
          workspaceId,
          connectionId: connection.id,
          rawError: decErr instanceof Error ? `Failed to decrypt access token: ${decErr.message}` : 'Failed to decrypt access token',
        });
        accounts.push({
          connectionId: connection.id,
          username: connection.username || null,
          platformUserId: connection.platform_user_id,
          subscribed: false,
          subscribedFields: [],
          hasMessages: false,
          hasReactions: false,
          error: 'Your Instagram connection needs to be refreshed — please reconnect it in Channels.',
        });
        continue;
      }

      // 1. Subscribe account to webhooks
      const subscribed = await InstagramCommentAutomation.subscribeAccountToWebhook(
        accessToken,
        connection.platform_user_id
      );

      // 2. Query subscribed_apps from Meta to verify current status
      let subscribedFields: string[] = [];
      try {
        let verifyRes = await fetch(
          `https://graph.instagram.com/${API_VERSIONS.instagram}/me/subscribed_apps?access_token=${accessToken}`
        );
        if (!verifyRes.ok) {
          verifyRes = await fetch(
            `https://graph.instagram.com/${API_VERSIONS.instagram}/${connection.platform_user_id}/subscribed_apps?access_token=${accessToken}`
          );
        }
        if (verifyRes.ok) {
          const verifyData = await verifyRes.json();
          subscribedFields = verifyData.data?.[0]?.subscribed_fields || [];
        }
      } catch (e) {
        logger.warn('Failed to query subscribed_apps after subscribe', {
          connectionId: connection.id,
          error: e,
        });
      }

      const normalizedFields = Array.isArray(subscribedFields) ? subscribedFields : [];
      accounts.push({
        connectionId: connection.id,
        username: connection.username || null,
        platformUserId: connection.platform_user_id,
        subscribed,
        subscribedFields: normalizedFields,
        hasMessages: normalizedFields.includes('messages'),
        hasReactions:
          normalizedFields.includes('message_reactions') ||
          normalizedFields.includes('messaging_reactions'),
      });
    }

    const primary = accounts[0];
    const anySubscribed = accounts.some((a) => a.subscribed);

    logger.info('Instagram webhook subscriptions synced for workspace', {
      workspaceId,
      accountCount: accounts.length,
      subscribedCount: accounts.filter((a) => a.subscribed).length,
    });

    return NextResponse.json({
      success: anySubscribed,
      subscribed: anySubscribed,
      username: primary?.username,
      platformUserId: primary?.platformUserId,
      subscribedFields:
        primary?.subscribedFields && primary.subscribedFields.length > 0
          ? primary.subscribedFields
          : ['comments', 'messages'],
      accounts,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('POST /api/instagram/subscribe error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
