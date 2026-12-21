import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { logger } from '@/lib/logger';
import { loadWorkspaceYouTubeAnalytics } from '@/lib/platforms/youtube/analytics';
import {
  YouTubeConnectionNotFoundError,
  YouTubeTokenDecryptError,
} from '@/lib/platforms/youtube/connectionHelper';
import { TokenExpiredError } from '@/lib/utils/retry';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

export async function GET(request: NextRequest) {
  const auth = await getCurrentAuth(request);
  if (!auth?.userId || !auth?.workspaceId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const sp = request.nextUrl.searchParams;
  const requestedWorkspaceId = sp.get('workspaceId');
  let workspaceId = auth.workspaceId;

  if (requestedWorkspaceId && requestedWorkspaceId !== auth.workspaceId) {
    const allowed = await verifyWorkspaceAccess(auth.userId, requestedWorkspaceId);
    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    workspaceId = requestedWorkspaceId;
  }

  const range = sp.get('range') || '30d';
  const connectionId = sp.get('connectionId') || null;

  try {
    const payload = await loadWorkspaceYouTubeAnalytics(workspaceId, {
      range,
      connectionId,
    });
    return NextResponse.json(payload, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof YouTubeConnectionNotFoundError) {
      return NextResponse.json(
        {
          connected: false,
          workspaceId,
          range,
          startDate: '',
          endDate: '',
          channels: [],
          selectedChannel: null,
          permissions: {
            hasAnalyticsScope: false,
            hasMonetaryScope: false,
            needsAnalyticsReconnect: false,
            needsMonetaryReconnect: false,
            reconnectUrl: null,
          },
          overview: {
            subscribers: 0,
            subscribersGained: null,
            subscribersLost: null,
            netSubscribers: null,
            views: null,
            watchTimeMinutes: null,
            averageViewDurationSec: null,
            averageViewPercentage: null,
            likes: null,
            dislikes: null,
            comments: null,
            shares: null,
          },
          dailySeries: [],
          videos: [],
          demographics: {
            available: false,
            reason: 'Connect a YouTube channel to view audience demographics.',
            ageGroups: [],
            genders: [],
            topCountries: [],
          },
          revenue: {
            status: 'unavailable',
            reason: 'Connect a YouTube channel to view revenue metrics.',
            currency: 'USD',
            estimatedRevenue: null,
            estimatedAdRevenue: null,
            estimatedRedPartnerRevenue: null,
            cpm: null,
            playbackBasedCpm: null,
            monetizedPlaybacks: null,
            dailySeries: [],
          },
          notices: [],
          fetchedAt: new Date().toISOString(),
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    if (err instanceof TokenExpiredError || err instanceof YouTubeTokenDecryptError) {
      return NextResponse.json(
        {
          error: err.message,
          needsReconnect: true,
          reconnectUrl: `/api/auth/platform/connect?platform=youtube&workspaceId=${encodeURIComponent(workspaceId)}${connectionId ? `&reconnectConnectionId=${encodeURIComponent(connectionId)}` : ''}&returnUrl=${encodeURIComponent('/dashboard/signal?view=youtube')}`,
        },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    logger.error('Failed to load Signal YouTube analytics', {
      workspaceId,
      connectionId,
      error: err instanceof Error ? err.message : String(err),
    });

    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load YouTube analytics' },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
