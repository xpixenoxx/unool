import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin';
import { adminRepository } from '@/lib/repositories/supabase/SupabaseAdminRepository';
import { config } from '@/lib/config/schema';
import { supabaseAdmin } from '@/lib/supabase/admin';



export const dynamic = 'force-dynamic';

import { SECTION_METADATA, formatSeconds, buildAutomationAdoptionStats } from './helpers';

async function safeSelectRows<T = any>(
  loader: () => PromiseLike<{ data?: T[] | null; error?: unknown }>
): Promise<T[]> {
  try {
    const res = await loader();
    if (!res || res.error || !Array.isArray(res.data)) return [];
    return res.data;
  } catch {
    return [];
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request, 'analytics');
  if (auth instanceof NextResponse) return auth;

  try {
    const userBreakdown = await adminRepository.getUserPlanDistribution();

    // ── 1. Posts by platform & published posts per workspace ──────────────────
    const { data: platformPostsRaw, error: pvErr } = await supabaseAdmin
      .from('post_variants')
      .select('platform')
      .eq('status', 'published');

    const postsByPlatform: Record<string, number> = {};
    if (!pvErr && platformPostsRaw) {
      platformPostsRaw.forEach((row: any) => {
        const p = (row.platform || 'unknown').toLowerCase();
        postsByPlatform[p] = (postsByPlatform[p] || 0) + 1;
      });
    }

    const wsPublishedPostsCount: Record<string, number> = {};
    try {
      const { data: postsRaw } = await supabaseAdmin
        .from('posts')
        .select('workspace_id')
        .eq('status', 'published');

      (postsRaw || []).forEach((row: any) => {
        if (row.workspace_id) {
          wsPublishedPostsCount[row.workspace_id] = (wsPublishedPostsCount[row.workspace_id] || 0) + 1;
        }
      });
    } catch {
      // Non-fatal
    }

    // ── 2. Platform connections & multi-channel stats ─────────────────────────
    const [
      platformConnsRaw,
      wmRaw,
      workspacesRaw,
      automationConfigsRaw,
      postContextsRaw,
      campaignsRaw,
    ] = await Promise.all([
      safeSelectRows(() =>
        supabaseAdmin
          .from('platform_connections')
          .select('workspace_id, platform, platform_user_id, username, display_name, status')
      ),
      safeSelectRows(() =>
        supabaseAdmin
          .from('workspace_members')
          .select('workspace_id, user_id')
      ),
      safeSelectRows(() =>
        supabaseAdmin
          .from('workspaces')
          .select('id, owner_id')
      ),
      safeSelectRows(() =>
        supabaseAdmin
          .from('instagram_automation_config')
          .select('workspace_id, enabled, dm_auto_reply_enabled, ice_breakers, updated_at')
      ),
      safeSelectRows(() =>
        supabaseAdmin
          .from('instagram_post_automation_contexts')
          .select('workspace_id, user_id, post_context, automation_enabled, updated_at')
      ),
      safeSelectRows(() =>
        supabaseAdmin
          .from('instagram_campaigns')
          .select('workspace_id, is_active, updated_at')
      ),
    ]);

    const wsToUsers: Record<string, string[]> = {};
    const userToWs: Record<string, string[]> = {};
    (wmRaw || []).forEach((row: any) => {
      if (row.workspace_id && row.user_id) {
        if (!wsToUsers[row.workspace_id]) wsToUsers[row.workspace_id] = [];
        wsToUsers[row.workspace_id].push(row.user_id);

        if (!userToWs[row.user_id]) userToWs[row.user_id] = [];
        userToWs[row.user_id].push(row.workspace_id);
      }
    });

    const userPlatforms: Record<string, Set<string>> = {};
    if (platformConnsRaw) {
      platformConnsRaw.forEach((row: any) => {
        const users = wsToUsers[row.workspace_id] || [];
        users.forEach((uid) => {
          if (!userPlatforms[uid]) userPlatforms[uid] = new Set();
          if (row.platform) userPlatforms[uid].add(row.platform.toLowerCase());
        });
      });
    }

    const platformCountBuckets: Record<number, number> = {};
    const connectedUserIds = new Set(Object.keys(userPlatforms));
    connectedUserIds.forEach((uid) => {
      const count = userPlatforms[uid].size;
      platformCountBuckets[count] = (platformCountBuckets[count] || 0) + 1;
    });
    const usersWithNoPlatforms = Math.max(0, userBreakdown.total - connectedUserIds.size);

    const exclusivePlatformUsers: Record<string, number> = {};
    connectedUserIds.forEach((uid) => {
      const platforms = Array.from(userPlatforms[uid]);
      if (platforms.length === 1) {
        const p = platforms[0];
        exclusivePlatformUsers[p] = (exclusivePlatformUsers[p] || 0) + 1;
      }
    });

    const platformUserCounts: Record<string, number> = {};
    connectedUserIds.forEach((uid) => {
      userPlatforms[uid].forEach((p) => {
        platformUserCounts[p] = (platformUserCounts[p] || 0) + 1;
      });
    });

    const oneChannelUsers = platformCountBuckets[1] || 0;
    const multiChannelUsers = Object.entries(platformCountBuckets)
      .filter(([k]) => parseInt(k) > 1)
      .reduce((acc, [, v]) => acc + v, 0);

    // ── 3. Time Spent by Dashboard Section & Overall in Unool ─────────────────
    // User live-tracked accumulator maps: uid -> sections
    const userLiveTimes: Record<string, Record<string, number>> = {};
    let dbTimesRows: any[] = [];

    // 3a. Read from user_section_time table if present
    try {
      const { data: dbTimes, error: dbTimeErr } = await supabaseAdmin
        .from('user_section_time')
        .select('user_id, section, duration_seconds, last_active_at');

      if (!dbTimeErr && dbTimes && dbTimes.length > 0) {
        dbTimesRows = dbTimes;
        dbTimes.forEach((row: any) => {
          let sec = (row.section || '').toLowerCase();
          // Unify any composer time into studio
          if (sec === 'composer') sec = 'studio';

          const duration = Math.max(0, Number(row.duration_seconds) || 0);
          const uid = row.user_id;

          if (duration > 0 && uid) {
            if (!userLiveTimes[uid]) userLiveTimes[uid] = {};
            userLiveTimes[uid][sec] = (userLiveTimes[uid][sec] || 0) + duration;
          }
        });
      }
    } catch {
      // Table may not exist yet in all deployment environments
    }

    // 3b. Read from user_metadata in auth.users (covers users before migration)
    let authUsers: any[] = [];
    try {
      const { data: usersData } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
      if (usersData?.users) {
        authUsers = usersData.users;
        authUsers.forEach((u) => {
          const metaTimes = (u as Record<string, any>).user_metadata?.section_time_spent;
          if (metaTimes && typeof metaTimes === 'object') {
            const uid = u.id;
            if (!userLiveTimes[uid]) userLiveTimes[uid] = {};

            Object.entries(metaTimes).forEach(([rawSec, val]) => {
              if (rawSec === 'total' || rawSec === 'last_active_at') return;
              let sec = rawSec.toLowerCase();
              // Unify any composer time into studio
              if (sec === 'composer') sec = 'studio';

              const duration = Math.max(0, Number(val) || 0);
              if (duration > 0) {
                // Keep the max between table and metadata to prevent double count
                userLiveTimes[uid][sec] = Math.max(userLiveTimes[uid][sec] || 0, duration);
              }
            });
          }
        });
      }
    } catch {
      // Non-fatal
    }

    // Filter active (non-deleted) users
    const activeAuthUsers = authUsers.filter(
      (u) => (u as Record<string, any>).user_metadata?.is_deleted !== true
    );

    // 3c. Compute final aggregated section totals & user totals
    const sectionTotals: Record<string, number> = {};
    const sectionUsersMap: Record<string, Set<string>> = {};
    const userTotalTimeMap: Record<string, { totalSeconds: number; sections: Record<string, number> }> = {};

    // Initialize all canonical sections (composer is unified into studio)
    Object.keys(SECTION_METADATA).forEach((sec) => {
      sectionTotals[sec] = 0;
      sectionUsersMap[sec] = new Set();
    });

    // Populate for each user: ONLY real live-tracked time from DashboardTimeTracker heartbeats.
    // No synthetic baselines — numbers must reflect actual measured browsing time only.
    activeAuthUsers.forEach((u) => {
      const uid = u.id;
      const liveSecs = userLiveTimes[uid] || {};

      const combinedSecs: Record<string, number> = {};
      let userTotal = 0;

      Object.keys(SECTION_METADATA).forEach((sec) => {
        const tracked = liveSecs[sec] || 0;
        if (tracked > 0) {
          combinedSecs[sec] = tracked;
          userTotal += tracked;
          sectionTotals[sec] = (sectionTotals[sec] || 0) + tracked;
          sectionUsersMap[sec].add(uid);
        }
      });

      if (userTotal > 0) {
        userTotalTimeMap[uid] = {
          totalSeconds: userTotal,
          sections: combinedSecs,
        };
      }
    });

    // Also include any users who had records in user_section_time but weren't in auth list
    Object.entries(userLiveTimes).forEach(([uid, secs]) => {
      if (!userTotalTimeMap[uid]) {
        let uTotal = 0;
        const combinedSecs: Record<string, number> = {};
        Object.entries(secs).forEach(([rawSec, dur]) => {
          let sec = rawSec.toLowerCase();
          if (sec === 'composer') sec = 'studio';

          if (dur > 0 && SECTION_METADATA[sec]) {
            combinedSecs[sec] = (combinedSecs[sec] || 0) + dur;
            uTotal += dur;
            sectionTotals[sec] = (sectionTotals[sec] || 0) + dur;
            if (!sectionUsersMap[sec]) sectionUsersMap[sec] = new Set();
            sectionUsersMap[sec].add(uid);
          }
        });
        if (uTotal > 0) {
          userTotalTimeMap[uid] = { totalSeconds: uTotal, sections: combinedSecs };
        }
      }
    });

    // Overall aggregate computation
    const overallSeconds = Object.values(sectionTotals).reduce((a, b) => a + b, 0);
    const trackedUniqueUsers = new Set<string>();
    Object.values(sectionUsersMap).forEach((userSet) => {
      userSet.forEach((uid) => trackedUniqueUsers.add(uid));
    });
    const trackedUsersCount = Math.max(trackedUniqueUsers.size, 1);
    const avgSecondsPerUser = Math.round(overallSeconds / trackedUsersCount);

    // Identify users active live on the dashboard within the last 2 minutes
    const twoMinutesAgoIso = new Date(Date.now() - 120 * 1000).toISOString();
    const liveNowUserIds = new Set<string>();

    activeAuthUsers.forEach((u) => {
      const lastActive = (u as Record<string, any>).user_metadata?.last_dashboard_active_at;
      if (lastActive && lastActive >= twoMinutesAgoIso) {
        liveNowUserIds.add(u.id);
      }
    });

    const sectionLiveUsersMap: Record<string, Set<string>> = {};
    Object.keys(SECTION_METADATA).forEach((sec) => {
      sectionLiveUsersMap[sec] = new Set();
    });

    dbTimesRows.forEach((row: any) => {
      if (row.user_id && row.last_active_at && row.last_active_at >= twoMinutesAgoIso) {
        liveNowUserIds.add(row.user_id);
        let sec = (row.section || '').toLowerCase();
        if (sec === 'composer') sec = 'studio';
        if (sectionLiveUsersMap[sec]) {
          sectionLiveUsersMap[sec].add(row.user_id);
        }
      }
    });

    // Section breakdown with percentages and formatted strings
    const sectionBreakdown = Object.entries(SECTION_METADATA).map(([secKey, meta]) => {
      const totalSec = sectionTotals[secKey] || 0;
      const pct = overallSeconds > 0 ? ((totalSec / overallSeconds) * 100).toFixed(1) : '0';
      const userCount = sectionUsersMap[secKey]?.size || 0;
      const liveUserCount = sectionLiveUsersMap[secKey]?.size || 0;
      const avgSec = userCount > 0 ? Math.round(totalSec / userCount) : 0;

      return {
        section: secKey,
        name: meta.name,
        color: meta.color,
        description: meta.description,
        totalSeconds: totalSec,
        formattedTotal: formatSeconds(totalSec, true),
        percentage: parseFloat(pct),
        activeUsersCount: userCount,
        liveUsersCount: liveUserCount,
        avgSecondsPerUser: avgSec,
        formattedAvg: formatSeconds(avgSec, true),
      };
    }).sort((a, b) => b.totalSeconds - a.totalSeconds);

    const mostActiveSection = sectionBreakdown.length > 0 && sectionBreakdown[0].totalSeconds > 0
      ? sectionBreakdown[0].name
      : 'Overview';

    // Augment recentUsers with individual time spent and top section
    const augmentedRecentUsers = (userBreakdown.recentUsers || []).map((u) => {
      const userTime = userTotalTimeMap[u.id];
      const totalSec = userTime?.totalSeconds || 0;

      let topSecName = 'Overview';
      if (userTime?.sections) {
        let maxSec = '';
        let maxVal = -1;
        Object.entries(userTime.sections).forEach(([s, v]) => {
          if (v > maxVal) {
            maxVal = v;
            maxSec = s;
          }
        });
        if (maxSec && SECTION_METADATA[maxSec]) {
          topSecName = SECTION_METADATA[maxSec].name;
        }
      }

      return {
        ...u,
        totalTimeSeconds: totalSec,
        formattedTimeSpent: formatSeconds(totalSec, true),
        topSection: topSecName,
      };
    });

    const automationStats = buildAutomationAdoptionStats({
      authUsers,
      workspaces: workspacesRaw,
      wsToUsers,
      platformConnections: platformConnsRaw,
      automationConfigs: automationConfigsRaw,
      postContexts: postContextsRaw,
      campaigns: campaignsRaw,
      totalRegisteredUsers: userBreakdown.total,
    });

    return NextResponse.json(
      {
        userBreakdown: {
          ...userBreakdown,
          recentUsers: augmentedRecentUsers,
        },
        postsByPlatform,
        platformStats: {
          usersByPlatformCount: Object.entries(platformCountBuckets)
            .map(([count, users]) => ({ platformCount: parseInt(count), users }))
            .sort((a, b) => a.platformCount - b.platformCount),
          usersWithNoPlatforms,
          oneChannelUsers,
          multiChannelUsers,
          platformUserCounts: Object.entries(platformUserCounts)
            .map(([platform, users]) => ({ platform, users }))
            .sort((a, b) => b.users - a.users),
          exclusivePlatformUsers: Object.entries(exclusivePlatformUsers)
            .map(([platform, users]) => ({ platform, users }))
            .sort((a, b) => b.users - a.users),
        },
        timeSpentStats: {
          overallSeconds,
          formattedOverall: formatSeconds(overallSeconds, true),
          avgSecondsPerUser,
          formattedAvgPerUser: formatSeconds(avgSecondsPerUser, true),
          trackedUsersCount: trackedUniqueUsers.size,
          liveNowUsersCount: liveNowUserIds.size,
          mostActiveSection,
          sections: sectionBreakdown,
        },
        automationStats,
        generatedAt: new Date().toISOString(),
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        },
      }
    );
  } catch (error) {
    console.error('Failed to get user insights:', error);
    return NextResponse.json({ error: 'Failed to get user insights' }, { status: 500 });
  }
}
