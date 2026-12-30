export const SECTION_METADATA: Record<string, { name: string; color: string; description: string }> = {
  overview:     { name: 'Overview',     color: '#3b82f6', description: 'Dashboard home & high-level stats' },
  studio:       { name: 'Studio',       color: '#8b5cf6', description: 'AI idea generator, post editor & content creation' },
  flightplan:   { name: 'Flight Plan',  color: '#f59e0b', description: 'Plan, schedule & calendar view' },
  signal:       { name: 'Signal',       color: '#ec4899', description: 'Publishing & cross-platform stream' },
  automation:   { name: 'Automation',   color: '#10b981', description: 'Instagram comment automation' },
  'unlock-gates': { name: 'Unlock Gates', color: '#6366f1', description: 'Follow-to-unlock content gates' },
  referrals:    { name: 'Referrals',    color: '#eab308', description: 'Referral ledger & rewards' },
  profile:      { name: 'Profile',      color: '#06b6d4', description: 'Public page builder & templates' },
  billing:      { name: 'Billing',      color: '#14b8a6', description: 'Subscriptions, plans & checkout' },
  settings:     { name: 'Settings',     color: '#64748b', description: 'Account & workspace configuration' },
};

export function formatSeconds(seconds: number, showSeconds: boolean = false): string {
  if (!seconds || seconds <= 0) return '0s';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);

  if (d > 0) {
    return showSeconds && s > 0 ? `${d}d ${h}h ${m}m ${s}s` : `${d}d ${h}h ${m}m`;
  }
  if (h > 0) {
    return showSeconds && s > 0 ? `${h}h ${m}m ${s}s` : `${h}h ${m}m`;
  }
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export interface AutomationInstagramAccount {
  platformUserId: string;
  username: string | null;
  displayName: string | null;
  status: string;
}

export interface ActiveAutomationUserItem {
  userId: string;
  email: string;
  instagramAccounts: AutomationInstagramAccount[];
  commentsAutoEnabled: boolean;
  dmAutoEnabled: boolean;
  usingPostContext: boolean;
  activePostContextsCount: number;
  totalPostContextsCount: number;
  usingCampaigns: boolean;
  activeCampaignsCount: number;
  totalCampaignsCount: number;
  usingIcebreakers: boolean;
  icebreakersCount: number;
  lastUpdatedAt: string | null;
}

export interface AutomationAdoptionStats {
  activeAutomationUsersCount: number;
  totalRegisteredUsers: number;
  usingPostContextCount: number;
  totalActivePostContexts: number;
  usingCampaignsCount: number;
  totalActiveCampaigns: number;
  usingIcebreakersCount: number;
  totalIcebreakersConfigured: number;
  activeUsers: ActiveAutomationUserItem[];
}

export interface BuildAutomationStatsInput {
  authUsers: Array<{
    id: string;
    email?: string | null;
    user_metadata?: Record<string, any>;
  }>;
  workspaces: Array<{ id: string; owner_id?: string | null }>;
  wsToUsers: Record<string, string[]>;
  platformConnections: Array<{
    workspace_id?: string | null;
    platform?: string | null;
    platform_user_id?: string | null;
    username?: string | null;
    display_name?: string | null;
    status?: string | null;
  }>;
  automationConfigs: Array<{
    workspace_id?: string | null;
    enabled?: boolean | null;
    dm_auto_reply_enabled?: boolean | null;
    ice_breakers?: unknown;
    updated_at?: string | null;
  }>;
  postContexts: Array<{
    workspace_id?: string | null;
    user_id?: string | null;
    post_context?: string | null;
    automation_enabled?: boolean | null;
    updated_at?: string | null;
  }>;
  campaigns: Array<{
    workspace_id?: string | null;
    is_active?: boolean | null;
    updated_at?: string | null;
  }>;
  totalRegisteredUsers: number;
}

function pickLaterIso(a: string | null, b: string | null | undefined): string | null {
  if (!b) return a;
  if (!a) return b;
  return b > a ? b : a;
}

function countValidIcebreakers(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  return raw.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    const q = (item as { question?: unknown }).question;
    return typeof q === 'string' && q.trim().length > 0;
  }).length;
}

export function buildAutomationAdoptionStats(
  input: BuildAutomationStatsInput
): AutomationAdoptionStats {
  const emailByUser = new Map<string, string>();
  const deletedUserIds = new Set<string>();

  for (const u of input.authUsers || []) {
    if (!u?.id) continue;
    if (u.user_metadata?.is_deleted === true) {
      deletedUserIds.add(u.id);
      continue;
    }
    if (u.email) emailByUser.set(u.id, u.email);
  }

  const wsOwnerMap = new Map<string, string>();
  for (const ws of input.workspaces || []) {
    if (ws?.id && ws.owner_id) {
      wsOwnerMap.set(ws.id, ws.owner_id);
    }
  }

  const resolveUsersForWorkspace = (
    workspaceId: string | null | undefined,
    fallbackUserId?: string | null
  ): string[] => {
    if (workspaceId) {
      const ownerId = wsOwnerMap.get(workspaceId);
      if (ownerId) return [ownerId];
      const members = input.wsToUsers[workspaceId];
      if (members && members.length > 0) return Array.from(new Set(members));
    }
    if (fallbackUserId) return [fallbackUserId];
    return [];
  };

  interface MutableUserAgg {
    userId: string;
    igById: Map<string, AutomationInstagramAccount>;
    commentsAutoEnabled: boolean;
    dmAutoEnabled: boolean;
    activePostContextsCount: number;
    totalPostContextsCount: number;
    activeCampaignsCount: number;
    totalCampaignsCount: number;
    icebreakersCount: number;
    lastUpdatedAt: string | null;
  }

  const userAggs = new Map<string, MutableUserAgg>();
  const ensureAgg = (uid: string): MutableUserAgg => {
    let agg = userAggs.get(uid);
    if (!agg) {
      agg = {
        userId: uid,
        igById: new Map(),
        commentsAutoEnabled: false,
        dmAutoEnabled: false,
        activePostContextsCount: 0,
        totalPostContextsCount: 0,
        activeCampaignsCount: 0,
        totalCampaignsCount: 0,
        icebreakersCount: 0,
        lastUpdatedAt: null,
      };
      userAggs.set(uid, agg);
    }
    return agg;
  };

  // Map Instagram connections per user (preferring connected accounts over disconnected)
  for (const conn of input.platformConnections || []) {
    if ((conn.platform || '').toLowerCase() !== 'instagram') continue;
    const status = (conn.status || 'connected').toLowerCase();
    const igId = String(conn.platform_user_id || '').trim();
    if (!igId) continue;

    for (const uid of resolveUsersForWorkspace(conn.workspace_id)) {
      if (deletedUserIds.has(uid)) continue;
      const agg = ensureAgg(uid);
      const existing = agg.igById.get(igId);
      if (!existing || (existing.status !== 'connected' && status === 'connected')) {
        agg.igById.set(igId, {
          platformUserId: igId,
          username: conn.username || existing?.username || null,
          displayName: conn.display_name || existing?.displayName || null,
          status,
        });
      }
    }
  }

  // Automation config (comments toggle, DM AI toggle, icebreakers)
  for (const cfg of input.automationConfigs || []) {
    const ibCount = countValidIcebreakers(cfg.ice_breakers);
    for (const uid of resolveUsersForWorkspace(cfg.workspace_id)) {
      if (deletedUserIds.has(uid)) continue;
      const agg = ensureAgg(uid);
      if (cfg.enabled === true) agg.commentsAutoEnabled = true;
      if (cfg.dm_auto_reply_enabled === true) agg.dmAutoEnabled = true;
      if (ibCount > 0) agg.icebreakersCount += ibCount;
      if (cfg.enabled === true || cfg.dm_auto_reply_enabled === true || ibCount > 0) {
        agg.lastUpdatedAt = pickLaterIso(agg.lastUpdatedAt, cfg.updated_at);
      }
    }
  }

  // Post contexts
  for (const ctx of input.postContexts || []) {
    const isActive =
      ctx.automation_enabled === true &&
      typeof ctx.post_context === 'string' &&
      ctx.post_context.trim().length > 0;
    for (const uid of resolveUsersForWorkspace(ctx.workspace_id, ctx.user_id)) {
      if (deletedUserIds.has(uid)) continue;
      const agg = ensureAgg(uid);
      agg.totalPostContextsCount += 1;
      if (isActive) {
        agg.activePostContextsCount += 1;
        agg.lastUpdatedAt = pickLaterIso(agg.lastUpdatedAt, ctx.updated_at);
      }
    }
  }

  // Campaigns
  for (const camp of input.campaigns || []) {
    const isActive = camp.is_active === true;
    for (const uid of resolveUsersForWorkspace(camp.workspace_id)) {
      if (deletedUserIds.has(uid)) continue;
      const agg = ensureAgg(uid);
      agg.totalCampaignsCount += 1;
      if (isActive) {
        agg.activeCampaignsCount += 1;
        agg.lastUpdatedAt = pickLaterIso(agg.lastUpdatedAt, camp.updated_at);
      }
    }
  }

  const activeUsers: ActiveAutomationUserItem[] = [];
  let usingPostContextCount = 0;
  let totalActivePostContexts = 0;
  let usingCampaignsCount = 0;
  let totalActiveCampaigns = 0;
  let usingIcebreakersCount = 0;
  let totalIcebreakersConfigured = 0;

  for (const agg of userAggs.values()) {
    const usingPostContext = agg.activePostContextsCount > 0;
    const usingCampaigns = agg.activeCampaignsCount > 0;
    const usingIcebreakers = agg.icebreakersCount > 0;
    const isActive =
      agg.commentsAutoEnabled ||
      agg.dmAutoEnabled ||
      usingPostContext ||
      usingCampaigns ||
      usingIcebreakers;

    if (!isActive) continue;

    if (usingPostContext) {
      usingPostContextCount += 1;
      totalActivePostContexts += agg.activePostContextsCount;
    }
    if (usingCampaigns) {
      usingCampaignsCount += 1;
      totalActiveCampaigns += agg.activeCampaignsCount;
    }
    if (usingIcebreakers) {
      usingIcebreakersCount += 1;
      totalIcebreakersConfigured += agg.icebreakersCount;
    }

    const instagramAccounts = Array.from(agg.igById.values()).sort((a, b) => {
      if (a.status === 'connected' && b.status !== 'connected') return -1;
      if (b.status === 'connected' && a.status !== 'connected') return 1;
      return (a.username || a.platformUserId).localeCompare(b.username || b.platformUserId);
    });

    activeUsers.push({
      userId: agg.userId,
      email: emailByUser.get(agg.userId) || `unknown (${agg.userId.slice(0, 8)})`,
      instagramAccounts,
      commentsAutoEnabled: agg.commentsAutoEnabled,
      dmAutoEnabled: agg.dmAutoEnabled,
      usingPostContext,
      activePostContextsCount: agg.activePostContextsCount,
      totalPostContextsCount: agg.totalPostContextsCount,
      usingCampaigns,
      activeCampaignsCount: agg.activeCampaignsCount,
      totalCampaignsCount: agg.totalCampaignsCount,
      usingIcebreakers,
      icebreakersCount: agg.icebreakersCount,
      lastUpdatedAt: agg.lastUpdatedAt,
    });
  }

  const featureScore = (u: ActiveAutomationUserItem) =>
    (u.commentsAutoEnabled ? 1 : 0) +
    (u.dmAutoEnabled ? 1 : 0) +
    (u.usingPostContext ? 1 : 0) +
    (u.usingCampaigns ? 1 : 0) +
    (u.usingIcebreakers ? 1 : 0);

  activeUsers.sort((a, b) => {
    const scoreDiff = featureScore(b) - featureScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    const tA = a.lastUpdatedAt || '';
    const tB = b.lastUpdatedAt || '';
    if (tA !== tB) return tB.localeCompare(tA);
    return a.email.localeCompare(b.email);
  });

  return {
    activeAutomationUsersCount: activeUsers.length,
    totalRegisteredUsers: input.totalRegisteredUsers,
    usingPostContextCount,
    totalActivePostContexts,
    usingCampaignsCount,
    totalActiveCampaigns,
    usingIcebreakersCount,
    totalIcebreakersConfigured,
    activeUsers,
  };
}

