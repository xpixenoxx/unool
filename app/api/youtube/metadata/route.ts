import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { youtubeAdapter } from '@/lib/platforms/YoutubeAdapter';
import {
  withYouTubeConnection,
  hasYouTubeForceSslScope,
  YouTubeConnectionNotFoundError,
  YouTubeTokenDecryptError,
} from '@/lib/platforms/youtube/connectionHelper';
import { TokenExpiredError } from '@/lib/utils/retry';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

function mapYouTubeError(err: unknown): NextResponse {
  if (err instanceof YouTubeConnectionNotFoundError) {
    return NextResponse.json({ error: err.message, code: 'NO_CONNECTION' }, { status: 404 });
  }
  if (err instanceof YouTubeTokenDecryptError || err instanceof TokenExpiredError) {
    return NextResponse.json({ error: err.message, code: 'TOKEN_EXPIRED' }, { status: 401 });
  }
  const msg = err instanceof Error ? err.message : 'YouTube request failed';
  return NextResponse.json({ error: msg }, { status: 500 });
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const workspaceId = searchParams.get('workspaceId') || auth.workspaceId;
    if (!workspaceId) {
      return NextResponse.json({ error: 'Workspace ID required' }, { status: 400 });
    }

    const roleCheck = await requireWorkspaceRole(auth.userId, workspaceId, [
      'owner',
      'admin',
      'editor',
      'viewer',
    ]);
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const connectionId = searchParams.get('connectionId') || undefined;
    const regionCode = searchParams.get('regionCode') || 'US';

    const payload = await withYouTubeConnection(
      { workspaceId, connectionId },
      async (accessToken, connection) => {
        const hasForceSslScope = hasYouTubeForceSslScope(connection.scopes);
        const warnings: string[] = [];

        const [categoriesRes, playlistsRes, capabilitiesRes] = await Promise.allSettled([
          youtubeAdapter.listVideoCategories(accessToken, regionCode),
          youtubeAdapter.listPlaylists(accessToken),
          youtubeAdapter.getChannelCapabilities(accessToken),
        ]);

        const categories = categoriesRes.status === 'fulfilled' ? categoriesRes.value : [];
        if (categoriesRes.status === 'rejected') {
          warnings.push('Could not load YouTube video categories right now.');
        }

        const playlists = playlistsRes.status === 'fulfilled' ? playlistsRes.value : [];
        if (playlistsRes.status === 'rejected') {
          warnings.push('Could not load YouTube playlists right now.');
        }

        const capabilities = capabilitiesRes.status === 'fulfilled' ? capabilitiesRes.value : null;
        if (!hasForceSslScope) {
          warnings.push(
            'Reconnect your YouTube account in Channels to grant permission for adding videos to playlists and posting first comments.'
          );
        }

        return {
          categories,
          playlists,
          capabilities: {
            hasForceSslScope,
            canUploadCustomThumbnails: capabilities?.customThumbnailsEligible ?? null,
            longUploadsStatus: capabilities?.longUploadsStatus ?? null,
            channelTitle: capabilities?.title || connection.display_name || connection.username || '',
            channelId: capabilities?.channelId || connection.platform_user_id || '',
          },
          warnings,
        };
      }
    );

    return NextResponse.json(payload);
  } catch (err) {
    logger.warn('GET /api/youtube/metadata failed', { error: err });
    return mapYouTubeError(err);
  }
}
