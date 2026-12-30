import { logger } from '@/lib/logger';
import { TokenExpiredError } from '@/lib/utils/retry';
import {
  hasYouTubeAnalyticsScope,
  hasYouTubeMonetaryScope,
  listWorkspaceYouTubeConnections,
  withYouTubeConnection,
  type YouTubeConnectionSummary,
} from './connectionHelper';

const YOUTUBE_DATA_API_BASE = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_ANALYTICS_API_BASE = 'https://youtubeanalytics.googleapis.com/v2/reports';

export interface YouTubeChannelOption {
  connectionId: string;
  channelId: string | null;
  title: string;
  handle: string | null;
  avatarUrl: string | null;
  hasAnalyticsScope: boolean;
  hasMonetaryScope: boolean;
}

export interface YouTubeSelectedChannel {
  connectionId: string;
  channelId: string;
  title: string;
  handle: string | null;
  avatarUrl: string | null;
  subscribers: number;
  hiddenSubscriberCount: boolean;
  lifetimeViews: number;
  videoCount: number;
  publishedAt: string | null;
}

export interface YouTubePermissionsSummary {
  hasAnalyticsScope: boolean;
  hasMonetaryScope: boolean;
  needsAnalyticsReconnect: boolean;
  needsMonetaryReconnect: boolean;
  reconnectUrl: string | null;
}

export interface YouTubeOverviewMetrics {
  subscribers: number;
  subscribersGained: number | null;
  subscribersLost: number | null;
  netSubscribers: number | null;
  views: number | null;
  watchTimeMinutes: number | null;
  averageViewDurationSec: number | null;
  averageViewPercentage: number | null;
  likes: number | null;
  dislikes: number | null;
  comments: number | null;
  shares: number | null;
}

export interface YouTubeDailyPoint {
  date: string;
  views: number;
  watchTimeMinutes: number;
  averageViewDurationSec: number;
  likes: number;
  dislikes: number;
  comments: number;
  shares: number;
  subscribersGained: number;
  subscribersLost: number;
  netSubscribers: number;
}

export interface YouTubeVideoMetric {
  videoId: string;
  title: string;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  durationSec: number | null;
  isShort: boolean;
  url: string;
  views: number;
  watchTimeMinutes: number | null;
  averageViewDurationSec: number | null;
  averageViewPercentage: number | null;
  likes: number;
  dislikes: number | null;
  comments: number;
  shares: number | null;
  subscribersGained: number | null;
  subscribersLost: number | null;
  dataSource: 'analytics' | 'data_api';
  metricWindow?: 'range' | 'lifetime';
}

export interface YouTubeAgeGroupItem {
  label: string;
  rawKey: string;
  percentage: number;
}

export interface YouTubeGenderItem {
  label: string;
  rawKey: string;
  percentage: number;
}

export interface YouTubeCountryItem {
  countryCode: string;
  views: number;
  watchTimeMinutes: number;
  sharePct: number;
}

export interface YouTubeDemographics {
  available: boolean;
  reason?: string;
  ageGroups: YouTubeAgeGroupItem[];
  genders: YouTubeGenderItem[];
  topCountries: YouTubeCountryItem[];
}

export interface YouTubeRevenueDailyPoint {
  date: string;
  estimatedRevenue: number;
  estimatedAdRevenue: number;
  estimatedRedPartnerRevenue: number;
  monetizedPlaybacks: number;
}

export interface YouTubeRevenueMetrics {
  status: 'available' | 'scope_missing' | 'not_monetized' | 'unavailable';
  reason?: string;
  currency: string;
  estimatedRevenue: number | null;
  estimatedAdRevenue: number | null;
  estimatedRedPartnerRevenue: number | null;
  cpm: number | null;
  playbackBasedCpm: number | null;
  monetizedPlaybacks: number | null;
  dailySeries: YouTubeRevenueDailyPoint[];
}

export interface SignalYouTubePayload {
  connected: boolean;
  workspaceId: string;
  range: string;
  startDate: string;
  endDate: string;
  channels: YouTubeChannelOption[];
  selectedChannel: YouTubeSelectedChannel | null;
  permissions: YouTubePermissionsSummary;
  overview: YouTubeOverviewMetrics;
  dailySeries: YouTubeDailyPoint[];
  videos: YouTubeVideoMetric[];
  demographics: YouTubeDemographics;
  revenue: YouTubeRevenueMetrics;
  notices: string[];
  fetchedAt: string;
}

export interface YouTubeReportResponse {
  columnHeaders?: Array<{ name: string; columnType?: string; dataType?: string }>;
  rows?: Array<Array<string | number>>;
}

type ReportQueryResult =
  | { ok: true; data: YouTubeReportResponse }
  | { ok: false; status: number; reason: string; message: string };

const AGE_LABELS: Record<string, string> = {
  'age13-17': '13–17',
  'age18-24': '18–24',
  'age25-34': '25–34',
  'age35-44': '35–44',
  'age45-54': '45–54',
  'age55-64': '55–64',
  'age65-': '65+',
};

const AGE_ORDER = ['age13-17', 'age18-24', 'age25-34', 'age35-44', 'age45-54', 'age55-64', 'age65-'];

const GENDER_LABELS: Record<string, string> = {
  male: 'Male',
  female: 'Female',
  user_specified: 'Other',
};

const CORE_ANALYTICS_METRICS =
  'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,dislikes,comments,shares,subscribersGained,subscribersLost';

const CORE_ANALYTICS_METRICS_NO_PCT =
  'views,estimatedMinutesWatched,averageViewDuration,likes,dislikes,comments,shares,subscribersGained,subscribersLost';

const CORE_ANALYTICS_METRICS_BASIC =
  'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares';

const REVENUE_ANALYTICS_METRICS =
  'estimatedRevenue,estimatedAdRevenue,estimatedRedPartnerRevenue,cpm,playbackBasedCpm,monetizedPlaybacks';

function toUtcDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function roundTo(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function resolveYouTubeWatchTimeMinutes(
  estimatedMinutesWatched: unknown,
  views: number,
  averageViewDurationSec: number | null | undefined
): number {
  const raw = Math.max(0, toFiniteNumber(estimatedMinutesWatched, 0));
  if (raw > 0) return roundTo(raw, 2);
  if (views > 0 && averageViewDurationSec && averageViewDurationSec > 0) {
    return roundTo((views * averageViewDurationSec) / 60, 2);
  }
  return 0;
}

export function buildYouTubeReconnectUrl(workspaceId: string, connectionId: string): string {
  const params = new URLSearchParams({
    platform: 'youtube',
    workspaceId,
    reconnectConnectionId: connectionId,
    returnUrl: '/dashboard/signal?view=youtube',
  });
  return `/api/auth/platform/connect?${params.toString()}`;
}

export function resolveYouTubeDateWindow(
  range: string,
  now: Date = new Date(),
  channelPublishedAt?: string | null
): { range: string; startDate: string; endDate: string } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const endDate = toUtcDateString(end);
  const normalized = (range || '30d').toLowerCase();

  const daysMap: Record<string, number> = {
    '7d': 7,
    '14d': 14,
    '30d': 30,
    '90d': 90,
    '365d': 365,
  };

  if (normalized === 'all') {
    if (channelPublishedAt) {
      const parsed = Date.parse(channelPublishedAt);
      if (Number.isFinite(parsed)) {
        const pubDate = new Date(parsed);
        const pubStr = toUtcDateString(pubDate);
        return { range: 'all', startDate: pubStr <= endDate ? pubStr : '2015-01-01', endDate };
      }
    }
    return { range: 'all', startDate: '2015-01-01', endDate };
  }

  const days = daysMap[normalized] ?? 30;
  const effectiveRange = daysMap[normalized] ? normalized : '30d';
  const start = new Date(end.getTime());
  start.setUTCDate(start.getUTCDate() - (days - 1));
  return {
    range: effectiveRange,
    startDate: toUtcDateString(start),
    endDate,
  };
}

export function parseYouTubeReportRows(
  report: YouTubeReportResponse | null | undefined
): Array<Record<string, string | number>> {
  const headers = report?.columnHeaders;
  const rows = report?.rows;
  if (!Array.isArray(headers) || headers.length === 0 || !Array.isArray(rows) || rows.length === 0) {
    return [];
  }

  return rows.map((row) => {
    const obj: Record<string, string | number> = {};
    for (let i = 0; i < headers.length; i += 1) {
      const name = headers[i]?.name;
      if (!name) continue;
      const cell = row[i];
      obj[name] = cell ?? 0;
    }
    return obj;
  });
}

export function parseIsoDurationToSeconds(iso: string | null | undefined): number | null {
  if (!iso || typeof iso !== 'string') return null;
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const seconds = match[3] ? Number(match[3]) : 0;
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) ? total : null;
}

export function normalizeDemographics(
  ageGenderRows: Array<Record<string, string | number>>,
  countryRows: Array<Record<string, string | number>>,
  unavailableReason?: string
): YouTubeDemographics {
  const ageMap = new Map<string, number>();
  const genderMap = new Map<string, number>();

  for (const row of ageGenderRows) {
    const ageKey = String(row.ageGroup || '').trim();
    const genderKey = String(row.gender || '').trim().toLowerCase();
    const pct = toFiniteNumber(row.viewerPercentage, 0);
    if (ageKey) {
      ageMap.set(ageKey, (ageMap.get(ageKey) || 0) + pct);
    }
    if (genderKey) {
      genderMap.set(genderKey, (genderMap.get(genderKey) || 0) + pct);
    }
  }

  const ageGroups: YouTubeAgeGroupItem[] = Array.from(ageMap.entries())
    .map(([rawKey, pct]) => ({
      rawKey,
      label: AGE_LABELS[rawKey] || rawKey.replace(/^age/i, ''),
      percentage: roundTo(pct, 1),
    }))
    .sort((a, b) => {
      const idxA = AGE_ORDER.indexOf(a.rawKey);
      const idxB = AGE_ORDER.indexOf(b.rawKey);
      if (idxA === -1 && idxB === -1) return a.label.localeCompare(b.label);
      if (idxA === -1) return 1;
      if (idxB === -1) return -1;
      return idxA - idxB;
    });

  const genders: YouTubeGenderItem[] = Array.from(genderMap.entries())
    .map(([rawKey, pct]) => ({
      rawKey,
      label: GENDER_LABELS[rawKey] || rawKey,
      percentage: roundTo(pct, 1),
    }))
    .sort((a, b) => b.percentage - a.percentage);

  const totalCountryViews = countryRows.reduce((sum, r) => sum + toFiniteNumber(r.views, 0), 0);
  const topCountries: YouTubeCountryItem[] = countryRows
    .map((row) => {
      const views = Math.max(0, Math.round(toFiniteNumber(row.views, 0)));
      const watchTimeMinutes = roundTo(Math.max(0, toFiniteNumber(row.estimatedMinutesWatched, 0)), 1);
      return {
        countryCode: String(row.country || 'UNKNOWN').toUpperCase(),
        views,
        watchTimeMinutes,
        sharePct: totalCountryViews > 0 ? roundTo((views / totalCountryViews) * 100, 1) : 0,
      };
    })
    .filter((c) => c.countryCode && c.countryCode !== 'UNKNOWN');

  const available = ageGroups.length > 0 || genders.length > 0 || topCountries.length > 0;
  return {
    available,
    reason: available
      ? undefined
      : unavailableReason ||
        'YouTube requires sufficient viewer volume in this date range before exposing age, gender, or country demographics.',
    ageGroups,
    genders,
    topCountries,
  };
}

function emptyOverview(subscribers = 0): YouTubeOverviewMetrics {
  return {
    subscribers,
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
  };
}

function emptyPayload(workspaceId: string, range: string, startDate: string, endDate: string): SignalYouTubePayload {
  return {
    connected: false,
    workspaceId,
    range,
    startDate,
    endDate,
    channels: [],
    selectedChannel: null,
    permissions: {
      hasAnalyticsScope: false,
      hasMonetaryScope: false,
      needsAnalyticsReconnect: false,
      needsMonetaryReconnect: false,
      reconnectUrl: null,
    },
    overview: emptyOverview(0),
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
  };
}

function isAnalyticsApiDisabledError(status: number, reason: string, message: string): boolean {
  if (status !== 403) return false;
  const hay = `${reason} ${message}`.toLowerCase();
  return (
    hay.includes('accessnotconfigured') ||
    hay.includes('has not been used in project') ||
    (hay.includes('youtubeanalytics.googleapis.com') && hay.includes('disabled')) ||
    hay.includes('api has not been enabled') ||
    hay.includes('access not configured')
  );
}

function isInsufficientScopeError(status: number, reason: string, message: string): boolean {
  if (status !== 403) return false;
  if (isAnalyticsApiDisabledError(status, reason, message)) return false;
  const hay = `${reason} ${message}`.toLowerCase();
  return (
    hay.includes('insufficient') ||
    hay.includes('permission') ||
    hay.includes('scope') ||
    hay.includes('forbidden') ||
    hay.includes('unauthorized')
  );
}

function isMonetaryNotEnabledError(status: number, reason: string, message: string): boolean {
  if (status !== 403 && status !== 400) return false;
  const hay = `${reason} ${message}`.toLowerCase();
  return (
    hay.includes('monetiz') ||
    hay.includes('partner') ||
    hay.includes('revenue') ||
    hay.includes('monetary') ||
    hay.includes('not eligible') ||
    hay.includes('disabled')
  );
}

async function queryYouTubeAnalyticsReport(
  accessToken: string,
  params: Record<string, string>
): Promise<ReportQueryResult> {
  const qs = new URLSearchParams({ ids: 'channel==MINE', ...params });
  const res = await fetch(`${YOUTUBE_ANALYTICS_API_BASE}?${qs.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  if (res.status === 401) {
    throw new TokenExpiredError('YouTube access token expired.', 'youtube');
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({} as Record<string, any>));
    const reason = String(body?.error?.errors?.[0]?.reason || body?.error?.status || '');
    const message = String(body?.error?.message || `YouTube Analytics API returned ${res.status}`);
    return { ok: false, status: res.status, reason, message };
  }

  const data = (await res.json().catch(() => ({}))) as YouTubeReportResponse;
  return { ok: true, data };
}

async function fetchVideoMetadataMap(
  accessToken: string,
  videoIds: string[]
): Promise<Map<string, Record<string, any>>> {
  const uniqueIds = Array.from(new Set(videoIds.map((id) => id.trim()).filter(Boolean)));
  const map = new Map<string, Record<string, any>>();
  if (uniqueIds.length === 0) return map;

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const batch = uniqueIds.slice(i, i + 50);
    const params = new URLSearchParams({
      part: 'snippet,statistics,contentDetails',
      id: batch.join(','),
      maxResults: '50',
    });
    const res = await fetch(`${YOUTUBE_DATA_API_BASE}/videos?${params.toString()}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (res.status === 401) {
      throw new TokenExpiredError('YouTube access token expired.', 'youtube');
    }
    if (!res.ok) continue;
    const json = (await res.json().catch(() => ({}))) as { items?: Array<Record<string, any>> };
    for (const item of json.items || []) {
      if (item?.id) {
        map.set(String(item.id), item);
      }
    }
  }

  return map;
}

async function fetchRecentUploadsFallback(
  accessToken: string,
  uploadsPlaylistId: string | null | undefined,
  maxResults = 20
): Promise<YouTubeVideoMetric[]> {
  if (!uploadsPlaylistId) return [];

  const params = new URLSearchParams({
    part: 'contentDetails',
    playlistId: uploadsPlaylistId,
    maxResults: String(maxResults),
  });
  const res = await fetch(`${YOUTUBE_DATA_API_BASE}/playlistItems?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  if (res.status === 401) {
    throw new TokenExpiredError('YouTube access token expired.', 'youtube');
  }
  if (!res.ok) return [];

  const json = (await res.json().catch(() => ({}))) as { items?: Array<Record<string, any>> };
  const videoIds = (json.items || [])
    .map((item) => String(item?.contentDetails?.videoId || '').trim())
    .filter(Boolean);
  if (videoIds.length === 0) return [];

  const metaMap = await fetchVideoMetadataMap(accessToken, videoIds);
  return videoIds
    .map((id) => metaMap.get(id))
    .filter((item): item is Record<string, any> => Boolean(item))
    .map((item) => buildVideoMetricFromMeta(String(item.id), item, null));
}

async function queryCoreAnalyticsWithFallback(
  accessToken: string,
  params: Record<string, string>
): Promise<ReportQueryResult> {
  const tiers = [
    CORE_ANALYTICS_METRICS,
    CORE_ANALYTICS_METRICS_NO_PCT,
    CORE_ANALYTICS_METRICS_BASIC,
  ];
  let lastResult: ReportQueryResult = {
    ok: false,
    status: 500,
    reason: 'unknown',
    message: 'No metrics query attempted',
  };

  for (const metrics of tiers) {
    const res = await queryYouTubeAnalyticsReport(accessToken, {
      ...params,
      metrics,
    });
    if (res.ok || res.status !== 400) {
      return res;
    }
    lastResult = res;
    logger.warn('YouTube Analytics query returned 400; retrying with reduced metric set', {
      dimensions: params.dimensions,
      metricsCount: metrics.split(',').length,
      message: res.message,
    });
  }

  return lastResult;
}

function buildVideoMetricFromMeta(
  videoId: string,
  meta: Record<string, any> | undefined,
  analyticsRow: Record<string, string | number> | null,
  metricWindow?: 'range' | 'lifetime'
): YouTubeVideoMetric {
  const snippet = meta?.snippet || {};
  const stats = meta?.statistics || {};
  const contentDetails = meta?.contentDetails || {};
  const durationSec = parseIsoDurationToSeconds(contentDetails.duration);
  const title = String(snippet.title || `Video ${videoId}`);
  const thumbnails = snippet.thumbnails || {};
  const thumbnailUrl =
    thumbnails.medium?.url || thumbnails.high?.url || thumbnails.default?.url || null;
  const isShort = durationSec !== null && durationSec > 0 && durationSec <= 60;
  const url = isShort
    ? `https://www.youtube.com/shorts/${videoId}`
    : `https://www.youtube.com/watch?v=${videoId}`;

  if (analyticsRow) {
    const resolvedViews = Math.max(
      0,
      Math.round(toFiniteNumber(analyticsRow.views, toFiniteNumber(stats.viewCount, 0)))
    );
    const resolvedAvgDur =
      analyticsRow.averageViewDuration !== undefined
        ? Math.max(0, Math.round(toFiniteNumber(analyticsRow.averageViewDuration, 0)))
        : null;
    return {
      videoId,
      title,
      thumbnailUrl,
      publishedAt: snippet.publishedAt ?? null,
      durationSec,
      isShort,
      url,
      views: resolvedViews,
      watchTimeMinutes:
        analyticsRow.estimatedMinutesWatched !== undefined
          ? resolveYouTubeWatchTimeMinutes(
              analyticsRow.estimatedMinutesWatched,
              resolvedViews,
              resolvedAvgDur
            )
          : null,
      averageViewDurationSec: resolvedAvgDur,
      averageViewPercentage:
        analyticsRow.averageViewPercentage !== undefined
          ? roundTo(Math.max(0, toFiniteNumber(analyticsRow.averageViewPercentage, 0)), 1)
          : null,
      likes: Math.max(0, Math.round(toFiniteNumber(analyticsRow.likes, toFiniteNumber(stats.likeCount, 0)))),
      dislikes:
        analyticsRow.dislikes !== undefined
          ? Math.max(0, Math.round(toFiniteNumber(analyticsRow.dislikes, 0)))
          : null,
      comments: Math.max(0, Math.round(toFiniteNumber(analyticsRow.comments, toFiniteNumber(stats.commentCount, 0)))),
      shares:
        analyticsRow.shares !== undefined
          ? Math.max(0, Math.round(toFiniteNumber(analyticsRow.shares, 0)))
          : null,
      subscribersGained:
        analyticsRow.subscribersGained !== undefined
          ? Math.max(0, Math.round(toFiniteNumber(analyticsRow.subscribersGained, 0)))
          : null,
      subscribersLost:
        analyticsRow.subscribersLost !== undefined
          ? Math.max(0, Math.round(toFiniteNumber(analyticsRow.subscribersLost, 0)))
          : null,
      dataSource: 'analytics',
      metricWindow: metricWindow || 'range',
    };
  }

  return {
    videoId,
    title,
    thumbnailUrl,
    publishedAt: snippet.publishedAt ?? null,
    durationSec,
    isShort,
    url,
    views: Math.max(0, Math.round(toFiniteNumber(stats.viewCount, 0))),
    watchTimeMinutes: null,
    averageViewDurationSec: null,
    averageViewPercentage: null,
    likes: Math.max(0, Math.round(toFiniteNumber(stats.likeCount, 0))),
    dislikes: null,
    comments: Math.max(0, Math.round(toFiniteNumber(stats.commentCount, 0))),
    shares: null,
    subscribersGained: null,
    subscribersLost: null,
    dataSource: 'data_api',
  };
}

function mapConnectionOption(conn: YouTubeConnectionSummary): YouTubeChannelOption {
  return {
    connectionId: conn.id,
    channelId: conn.platformAccountId,
    title: conn.accountName || conn.accountHandle || 'YouTube Channel',
    handle: conn.accountHandle,
    avatarUrl: conn.avatarUrl,
    hasAnalyticsScope: hasYouTubeAnalyticsScope(conn.scopes),
    hasMonetaryScope: hasYouTubeMonetaryScope(conn.scopes),
  };
}

/**
 * Loads live YouTube channel & video performance analytics for Signal.
 * Gracefully degrades to Data API v3 stats when YouTube Analytics OAuth scopes
 * have not yet been granted, and cleanly distinguishes non-monetized channels.
 */
export async function loadWorkspaceYouTubeAnalytics(
  workspaceId: string,
  options: { range?: string; connectionId?: string | null; now?: Date } = {}
): Promise<SignalYouTubePayload> {
  const initialWindow = resolveYouTubeDateWindow(options.range || '30d', options.now);
  const connections = await listWorkspaceYouTubeConnections(workspaceId);

  if (connections.length === 0) {
    return emptyPayload(workspaceId, initialWindow.range, initialWindow.startDate, initialWindow.endDate);
  }

  const targetConn =
    (options.connectionId && connections.find((c) => c.id === options.connectionId)) ||
    connections[0];

  const channels = connections.map(mapConnectionOption);
  const reconnectUrl = buildYouTubeReconnectUrl(workspaceId, targetConn.id);

  return withYouTubeConnection(
    { workspaceId, connectionId: targetConn.id },
    async (accessToken, connection) => {
      const notices: string[] = [];
      const storedScopes = connection.scopes ?? targetConn.scopes;
      const scopeListPresent = Array.isArray(storedScopes)
        ? storedScopes.length > 0
        : typeof storedScopes === 'string' && storedScopes.trim().length > 0;

      let hasAnalyticsScope = hasYouTubeAnalyticsScope(storedScopes);
      let hasMonetaryScope = hasYouTubeMonetaryScope(storedScopes);

      // 1. Always fetch YouTube Data API v3 channel overview (requires youtube.readonly)
      const chRes = await fetch(
        `${YOUTUBE_DATA_API_BASE}/channels?part=snippet,statistics,contentDetails&mine=true`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
        }
      );

      if (chRes.status === 401) {
        throw new TokenExpiredError('YouTube access token expired.', 'youtube');
      }

      if (!chRes.ok) {
        const body = await chRes.json().catch(() => ({} as Record<string, any>));
        const message = String(body?.error?.message || `YouTube Data API returned ${chRes.status}`);
        throw new Error(message);
      }

      const chJson = (await chRes.json().catch(() => ({}))) as { items?: Array<Record<string, any>> };
      const chItem = chJson.items?.[0];
      if (!chItem) {
        throw new Error('No YouTube channel found for the connected Google account.');
      }

      const snippet = chItem.snippet || {};
      const stats = chItem.statistics || {};
      const uploadsPlaylistId = chItem.contentDetails?.relatedPlaylists?.uploads || null;
      const channelPublishedAt = snippet.publishedAt ?? null;
      const dateWindow = resolveYouTubeDateWindow(options.range || '30d', options.now, channelPublishedAt);

      const selectedChannel: YouTubeSelectedChannel = {
        connectionId: targetConn.id,
        channelId: String(chItem.id || targetConn.platformAccountId || ''),
        title: String(snippet.title || targetConn.accountName || 'YouTube Channel'),
        handle: snippet.customUrl ?? targetConn.accountHandle ?? null,
        avatarUrl:
          snippet.thumbnails?.medium?.url ||
          snippet.thumbnails?.default?.url ||
          targetConn.avatarUrl ||
          null,
        subscribers: Math.max(0, Math.round(toFiniteNumber(stats.subscriberCount, 0))),
        hiddenSubscriberCount: Boolean(stats.hiddenSubscriberCount),
        lifetimeViews: Math.max(0, Math.round(toFiniteNumber(stats.viewCount, 0))),
        videoCount: Math.max(0, Math.round(toFiniteNumber(stats.videoCount, 0))),
        publishedAt: channelPublishedAt,
      };

      // Update channel list item with live handle/title/avatar
      const updatedChannels = channels.map((c) =>
        c.connectionId === targetConn.id
          ? {
              ...c,
              channelId: selectedChannel.channelId || c.channelId,
              title: selectedChannel.title,
              handle: selectedChannel.handle,
              avatarUrl: selectedChannel.avatarUrl,
            }
          : c
      );

      // Probe Analytics API when scopes column is empty on legacy rows; skip only if scopes were
      // explicitly recorded WITHOUT yt-analytics.readonly
      const shouldQueryAnalytics = hasAnalyticsScope || !scopeListPresent;

      if (!shouldQueryAnalytics) {
        const fallbackVideos = await fetchRecentUploadsFallback(accessToken, uploadsPlaylistId, 20);
        notices.push(
          'Reconnect YouTube to unlock watch time, average view duration, subscriber gains/losses, dislikes, shares, demographics, and revenue metrics.'
        );
        return {
          connected: true,
          workspaceId,
          range: dateWindow.range,
          startDate: dateWindow.startDate,
          endDate: dateWindow.endDate,
          channels: updatedChannels,
          selectedChannel,
          permissions: {
            hasAnalyticsScope: false,
            hasMonetaryScope: false,
            needsAnalyticsReconnect: true,
            needsMonetaryReconnect: true,
            reconnectUrl,
          },
          overview: emptyOverview(selectedChannel.subscribers),
          dailySeries: [],
          videos: fallbackVideos,
          demographics: {
            available: false,
            reason:
              'Reconnect your YouTube channel with Analytics access to unlock age, gender, and country demographics.',
            ageGroups: [],
            genders: [],
            topCountries: [],
          },
          revenue: {
            status: 'scope_missing',
            reason:
              'Reconnect your YouTube channel with Analytics monetary access to check Partner Program revenue metrics.',
            currency: 'USD',
            estimatedRevenue: null,
            estimatedAdRevenue: null,
            estimatedRedPartnerRevenue: null,
            cpm: null,
            playbackBasedCpm: null,
            monetizedPlaybacks: null,
            dailySeries: [],
          },
          notices,
          fetchedAt: new Date().toISOString(),
        };
      }

      // 2. Query YouTube Analytics API v2 reports AND live recent uploads in parallel
      const baseDateParams = {
        startDate: dateWindow.startDate,
        endDate: dateWindow.endDate,
      };

      const shouldQueryRevenue = hasMonetaryScope || !scopeListPresent;

      const [dailyResult, videosResult, ageGenderResult, countryResult, revenueResult, recentUploads] =
        await Promise.all([
          queryCoreAnalyticsWithFallback(accessToken, {
            ...baseDateParams,
            dimensions: 'day',
            sort: 'day',
          }),
          queryCoreAnalyticsWithFallback(accessToken, {
            ...baseDateParams,
            dimensions: 'video',
            sort: '-views',
            maxResults: '25',
          }),
          queryYouTubeAnalyticsReport(accessToken, {
            ...baseDateParams,
            dimensions: 'ageGroup,gender',
            metrics: 'viewerPercentage',
          }),
          queryYouTubeAnalyticsReport(accessToken, {
            ...baseDateParams,
            dimensions: 'country',
            metrics: 'views,estimatedMinutesWatched',
            sort: '-views',
            maxResults: '10',
          }),
          shouldQueryRevenue
            ? queryYouTubeAnalyticsReport(accessToken, {
                ...baseDateParams,
                dimensions: 'day',
                metrics: REVENUE_ANALYTICS_METRICS,
                sort: 'day',
              })
            : Promise.resolve<ReportQueryResult>({
                ok: false,
                status: 403,
                reason: 'scope_missing',
                message: 'Monetary Analytics scope not granted yet.',
              }),
          fetchRecentUploadsFallback(accessToken, uploadsPlaylistId, 25).catch(() => []),
        ]);

      // If Google Cloud project has not enabled the YouTube Analytics API itself, surface an
      // actionable enable-API notice instead of falsely prompting OAuth reconnect.
      if (
        !dailyResult.ok &&
        isAnalyticsApiDisabledError(dailyResult.status, dailyResult.reason, dailyResult.message)
      ) {
        logger.warn('YouTube Analytics API is disabled in Google Cloud project', {
          workspaceId,
          connectionId: targetConn.id,
          reason: dailyResult.reason,
        });
        const projectMatch = dailyResult.message.match(/project(?:=|\s+)(\d{4,18})/i);
        const projectNum = projectMatch?.[1];
        notices.push(
          projectNum
            ? `YouTube Analytics API is disabled in Google Cloud project ${projectNum}. Enable it directly at https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com?project=${projectNum} then wait 2 minutes and refresh.`
            : `YouTube Analytics API is disabled in your Google Cloud project (${dailyResult.message}). Enable 'YouTube Analytics API' in Google Cloud Console → APIs & Services → Library, then refresh.`
        );
        return {
          connected: true,
          workspaceId,
          range: dateWindow.range,
          startDate: dateWindow.startDate,
          endDate: dateWindow.endDate,
          channels: updatedChannels,
          selectedChannel,
          permissions: {
            hasAnalyticsScope: false,
            hasMonetaryScope: false,
            needsAnalyticsReconnect: false,
            needsMonetaryReconnect: false,
            reconnectUrl,
          },
          overview: emptyOverview(selectedChannel.subscribers),
          dailySeries: [],
          videos: recentUploads,
          demographics: {
            available: false,
            reason:
              "Enable 'YouTube Analytics API' in your Google Cloud project to load audience demographics.",
            ageGroups: [],
            genders: [],
            topCountries: [],
          },
          revenue: {
            status: 'unavailable',
            reason:
              "Enable 'YouTube Analytics API' in your Google Cloud project to check revenue metrics.",
            currency: 'USD',
            estimatedRevenue: null,
            estimatedAdRevenue: null,
            estimatedRedPartnerRevenue: null,
            cpm: null,
            playbackBasedCpm: null,
            monetizedPlaybacks: null,
            dailySeries: [],
          },
          notices,
          fetchedAt: new Date().toISOString(),
        };
      }

      // If daily report returned 403 insufficient permissions, degrade gracefully to Data API v3
      if (
        !dailyResult.ok &&
        isInsufficientScopeError(dailyResult.status, dailyResult.reason, dailyResult.message)
      ) {
        logger.info('YouTube Analytics scope missing; falling back to Data API v3', {
          workspaceId,
          connectionId: targetConn.id,
          reason: dailyResult.reason,
        });
        notices.push(
          'Reconnect YouTube to grant Analytics read access (watch time, avg view duration, subscriber gains/losses, dislikes, shares, demographics & revenue).'
        );
        return {
          connected: true,
          workspaceId,
          range: dateWindow.range,
          startDate: dateWindow.startDate,
          endDate: dateWindow.endDate,
          channels: updatedChannels,
          selectedChannel,
          permissions: {
            hasAnalyticsScope: false,
            hasMonetaryScope: false,
            needsAnalyticsReconnect: true,
            needsMonetaryReconnect: true,
            reconnectUrl,
          },
          overview: emptyOverview(selectedChannel.subscribers),
          dailySeries: [],
          videos: recentUploads,
          demographics: {
            available: false,
            reason:
              'Reconnect your YouTube channel with Analytics access to unlock age, gender, and country demographics.',
            ageGroups: [],
            genders: [],
            topCountries: [],
          },
          revenue: {
            status: 'scope_missing',
            reason:
              'Reconnect your YouTube channel with monetary Analytics access to check revenue metrics.',
            currency: 'USD',
            estimatedRevenue: null,
            estimatedAdRevenue: null,
            estimatedRedPartnerRevenue: null,
            cpm: null,
            playbackBasedCpm: null,
            monetizedPlaybacks: null,
            dailySeries: [],
          },
          notices,
          fetchedAt: new Date().toISOString(),
        };
      }

      hasAnalyticsScope = dailyResult.ok || hasAnalyticsScope;

      // Build daily series & channel totals
      const dailySeries: YouTubeDailyPoint[] = [];
      let overview: YouTubeOverviewMetrics = emptyOverview(selectedChannel.subscribers);

      if (dailyResult.ok) {
        const rows = parseYouTubeReportRows(dailyResult.data);
        let views = 0;
        let watchTimeMinutes = 0;
        let likes = 0;
        let dislikes = 0;
        let comments = 0;
        let shares = 0;
        let subscribersGained = 0;
        let subscribersLost = 0;
        let weightedDurationSum = 0;
        let weightedPctSum = 0;
        let durationSum = 0;
        let pctSum = 0;

        for (const row of rows) {
          const dayViews = Math.max(0, Math.round(toFiniteNumber(row.views, 0)));
          const dayAvgDur = Math.max(0, Math.round(toFiniteNumber(row.averageViewDuration, 0)));
          const dayWatch = resolveYouTubeWatchTimeMinutes(
            row.estimatedMinutesWatched,
            dayViews,
            dayAvgDur
          );
          const dayAvgPct = roundTo(Math.max(0, toFiniteNumber(row.averageViewPercentage, 0)), 1);
          const dayLikes = Math.max(0, Math.round(toFiniteNumber(row.likes, 0)));
          const dayDislikes = Math.max(0, Math.round(toFiniteNumber(row.dislikes, 0)));
          const dayComments = Math.max(0, Math.round(toFiniteNumber(row.comments, 0)));
          const dayShares = Math.max(0, Math.round(toFiniteNumber(row.shares, 0)));
          const daySubsGained = Math.max(0, Math.round(toFiniteNumber(row.subscribersGained, 0)));
          const daySubsLost = Math.max(0, Math.round(toFiniteNumber(row.subscribersLost, 0)));

          views += dayViews;
          watchTimeMinutes += dayWatch;
          likes += dayLikes;
          dislikes += dayDislikes;
          comments += dayComments;
          shares += dayShares;
          subscribersGained += daySubsGained;
          subscribersLost += daySubsLost;

          weightedDurationSum += dayAvgDur * dayViews;
          weightedPctSum += dayAvgPct * dayViews;
          durationSum += dayAvgDur;
          pctSum += dayAvgPct;

          dailySeries.push({
            date: String(row.day || ''),
            views: dayViews,
            watchTimeMinutes: dayWatch,
            averageViewDurationSec: dayAvgDur,
            likes: dayLikes,
            dislikes: dayDislikes,
            comments: dayComments,
            shares: dayShares,
            subscribersGained: daySubsGained,
            subscribersLost: daySubsLost,
            netSubscribers: daySubsGained - daySubsLost,
          });
        }

        const avgDurationSec =
          rows.length === 0
            ? 0
            : views > 0
              ? Math.round(weightedDurationSum / views)
              : Math.round(durationSum / rows.length);
        const avgViewPct =
          rows.length === 0
            ? 0
            : views > 0
              ? roundTo(weightedPctSum / views, 1)
              : roundTo(pctSum / rows.length, 1);

        const totalWatchMinutes =
          watchTimeMinutes > 0
            ? roundTo(watchTimeMinutes, 2)
            : resolveYouTubeWatchTimeMinutes(0, views, avgDurationSec);

        overview = {
          subscribers: selectedChannel.subscribers,
          subscribersGained,
          subscribersLost,
          netSubscribers: subscribersGained - subscribersLost,
          views,
          watchTimeMinutes: totalWatchMinutes,
          averageViewDurationSec: avgDurationSec,
          averageViewPercentage: avgViewPct,
          likes,
          dislikes,
          comments,
          shares,
        };
      } else {
        notices.push(
          `Daily YouTube Analytics could not be loaded (${dailyResult.status}): ${dailyResult.message}`
        );
      }

      // Build video performance list (Analytics v2 merged with lifetime hydration & live Data API v3 uploads)
      let videos: YouTubeVideoMetric[] = [];
      const recentById = new Map(recentUploads.map((v) => [v.videoId, v]));

      if (videosResult.ok) {
        const videoRows = parseYouTubeReportRows(videosResult.data);
        if (videoRows.length > 0) {
          const videoIds = videoRows.map((r) => String(r.video || '').trim()).filter(Boolean);
          const metaMap = await fetchVideoMetadataMap(accessToken, videoIds);
          videos = videoRows
            .map((row) => {
              const videoId = String(row.video || '').trim();
              if (!videoId) return null;
              const metric = buildVideoMetricFromMeta(videoId, metaMap.get(videoId), row, dateWindow.range === 'all' ? 'lifetime' : 'range');
              // On lifetime ("all") window, reflect real-time Data API spikes immediately
              if (dateWindow.range === 'all') {
                const live = recentById.get(videoId);
                const liveStats = metaMap.get(videoId)?.statistics || {};
                const liveViews = live?.views ?? Math.max(0, Math.round(toFiniteNumber(liveStats.viewCount, 0)));
                const liveLikes = live?.likes ?? Math.max(0, Math.round(toFiniteNumber(liveStats.likeCount, 0)));
                const liveComments = live?.comments ?? Math.max(0, Math.round(toFiniteNumber(liveStats.commentCount, 0)));
                metric.views = Math.max(metric.views, liveViews);
                metric.likes = Math.max(metric.likes, liveLikes);
                metric.comments = Math.max(metric.comments, liveComments);
              }
              return metric;
            })
            .filter((v): v is YouTubeVideoMetric => Boolean(v));
        }
      } else {
        notices.push(
          `Video Analytics could not be loaded (${videosResult.status}): ${videosResult.message}`
        );
      }

      const seenIds = new Set(videos.map((v) => v.videoId));
      const missingUploads = recentUploads.filter((u) => !seenIds.has(u.videoId));

      // Hydrate older uploads that had 0 views inside the selected window with their lifetime Analytics metrics
      let lifetimeHydrated: YouTubeVideoMetric[] = [];
      let stillPendingUploads = missingUploads;
      if (hasAnalyticsScope && dateWindow.range !== 'all' && missingUploads.length > 0) {
        const lifetimeWindow = resolveYouTubeDateWindow('all', options.now, channelPublishedAt);
        // Prefer Google's canonical unfiltered top-videos query (avoids filters= quirks on some channels)
        const lifetimeTopRes = await queryCoreAnalyticsWithFallback(accessToken, {
          startDate: lifetimeWindow.startDate,
          endDate: lifetimeWindow.endDate,
          dimensions: 'video',
          sort: '-views',
          maxResults: '50',
        });

        const ltById = new Map<string, Record<string, string | number>>();
        if (lifetimeTopRes.ok) {
          for (const row of parseYouTubeReportRows(lifetimeTopRes.data)) {
            const vid = String(row.video || '').trim();
            if (vid) ltById.set(vid, row);
          }
        } else {
          notices.push(
            `Lifetime Video Analytics failed (${lifetimeTopRes.status}): ${lifetimeTopRes.message}`
          );
        }

        // For channels with >50 videos, query any still-unmatched IDs with a targeted filter
        const remainingIds = missingUploads
          .map((u) => u.videoId)
          .filter((id) => !ltById.has(id))
          .slice(0, 50);
        if (lifetimeTopRes.ok && ltById.size >= 50 && remainingIds.length > 0) {
          const filteredRes = await queryCoreAnalyticsWithFallback(accessToken, {
            startDate: lifetimeWindow.startDate,
            endDate: lifetimeWindow.endDate,
            dimensions: 'video',
            filters: `video==${remainingIds.join(',')}`,
            sort: '-views',
            maxResults: '50',
          });
          if (filteredRes.ok) {
            for (const row of parseYouTubeReportRows(filteredRes.data)) {
              const vid = String(row.video || '').trim();
              if (vid) ltById.set(vid, row);
            }
          }
        }

        if (ltById.size > 0) {
          lifetimeHydrated = [];
          stillPendingUploads = [];
          for (const upload of missingUploads) {
            const row = ltById.get(upload.videoId);
            if (!row) {
              stillPendingUploads.push(upload);
              continue;
            }
            const hydratedViews = Math.max(upload.views, Math.round(toFiniteNumber(row.views, upload.views)));
            const hydratedAvgDur =
              row.averageViewDuration !== undefined
                ? Math.max(0, Math.round(toFiniteNumber(row.averageViewDuration, 0)))
                : null;
            lifetimeHydrated.push({
              ...upload,
              views: hydratedViews,
              watchTimeMinutes:
                row.estimatedMinutesWatched !== undefined
                  ? resolveYouTubeWatchTimeMinutes(
                      row.estimatedMinutesWatched,
                      hydratedViews,
                      hydratedAvgDur
                    )
                  : null,
              averageViewDurationSec: hydratedAvgDur,
              averageViewPercentage:
                row.averageViewPercentage !== undefined
                  ? roundTo(Math.max(0, toFiniteNumber(row.averageViewPercentage, 0)), 1)
                  : null,
              likes: Math.max(upload.likes, Math.round(toFiniteNumber(row.likes, upload.likes))),
              dislikes:
                row.dislikes !== undefined
                  ? Math.max(0, Math.round(toFiniteNumber(row.dislikes, 0)))
                  : null,
              comments: Math.max(upload.comments, Math.round(toFiniteNumber(row.comments, upload.comments))),
              shares:
                row.shares !== undefined
                  ? Math.max(0, Math.round(toFiniteNumber(row.shares, 0)))
                  : null,
              subscribersGained:
                row.subscribersGained !== undefined
                  ? Math.max(0, Math.round(toFiniteNumber(row.subscribersGained, 0)))
                  : null,
              subscribersLost:
                row.subscribersLost !== undefined
                  ? Math.max(0, Math.round(toFiniteNumber(row.subscribersLost, 0)))
                  : null,
              dataSource: 'analytics',
              metricWindow: 'lifetime',
            });
          }
        }
      }

      videos = [...videos, ...lifetimeHydrated, ...stillPendingUploads];
      if (videos.length > 0 && videosResult.ok && parseYouTubeReportRows(videosResult.data).length === 0) {
        if (lifetimeHydrated.length > 0) {
          notices.push(
            `No views occurred in the last ${dateWindow.range.toUpperCase()} window on YouTube Analytics — showing lifetime Analytics metrics for older uploads.`
          );
        } else {
          notices.push(
            'No YouTube Analytics video rows were returned for this date range yet (YouTube typically lags ~2 days). Showing latest uploads from Data API v3.'
          );
        }
      }

      // Demographics
      const ageGenderRows = ageGenderResult.ok ? parseYouTubeReportRows(ageGenderResult.data) : [];
      const countryRows = countryResult.ok ? parseYouTubeReportRows(countryResult.data) : [];
      const demoReason =
        !ageGenderResult.ok && !countryResult.ok
          ? `Demographics unavailable: ${ageGenderResult.message}`
          : undefined;
      const demographics = normalizeDemographics(ageGenderRows, countryRows, demoReason);

      // Revenue
      let revenue: YouTubeRevenueMetrics;
      if (!shouldQueryRevenue) {
        revenue = {
          status: 'scope_missing',
          reason:
            'Reconnect YouTube to grant monetary Analytics access (yt-analytics-monetary.readonly) for revenue & CPM metrics.',
          currency: 'USD',
          estimatedRevenue: null,
          estimatedAdRevenue: null,
          estimatedRedPartnerRevenue: null,
          cpm: null,
          playbackBasedCpm: null,
          monetizedPlaybacks: null,
          dailySeries: [],
        };
      } else if (revenueResult.ok) {
        hasMonetaryScope = true;
        const revRows = parseYouTubeReportRows(revenueResult.data);
        if (revRows.length === 0) {
          revenue = {
            status: 'not_monetized',
            reason:
              'No revenue data was returned for this date range. Revenue metrics appear only for channels enrolled in the YouTube Partner Program with monetized views.',
            currency: 'USD',
            estimatedRevenue: null,
            estimatedAdRevenue: null,
            estimatedRedPartnerRevenue: null,
            cpm: null,
            playbackBasedCpm: null,
            monetizedPlaybacks: null,
            dailySeries: [],
          };
        } else {
          let estimatedRevenue = 0;
          let estimatedAdRevenue = 0;
          let estimatedRedPartnerRevenue = 0;
          let monetizedPlaybacks = 0;
          let weightedCpmSum = 0;
          let weightedPlaybackCpmSum = 0;
          let cpmSum = 0;
          let playbackCpmSum = 0;

          const revDaily: YouTubeRevenueDailyPoint[] = revRows.map((row) => {
            const rev = roundTo(Math.max(0, toFiniteNumber(row.estimatedRevenue, 0)), 2);
            const adRev = roundTo(Math.max(0, toFiniteNumber(row.estimatedAdRevenue, 0)), 2);
            const redRev = roundTo(Math.max(0, toFiniteNumber(row.estimatedRedPartnerRevenue, 0)), 2);
            const cpm = Math.max(0, toFiniteNumber(row.cpm, 0));
            const playbackCpm = Math.max(0, toFiniteNumber(row.playbackBasedCpm, 0));
            const mp = Math.max(0, Math.round(toFiniteNumber(row.monetizedPlaybacks, 0)));

            estimatedRevenue += rev;
            estimatedAdRevenue += adRev;
            estimatedRedPartnerRevenue += redRev;
            monetizedPlaybacks += mp;
            weightedCpmSum += cpm * mp;
            weightedPlaybackCpmSum += playbackCpm * mp;
            cpmSum += cpm;
            playbackCpmSum += playbackCpm;

            return {
              date: String(row.day || ''),
              estimatedRevenue: rev,
              estimatedAdRevenue: adRev,
              estimatedRedPartnerRevenue: redRev,
              monetizedPlaybacks: mp,
            };
          });

          const avgCpm =
            monetizedPlaybacks > 0
              ? roundTo(weightedCpmSum / monetizedPlaybacks, 2)
              : roundTo(cpmSum / revRows.length, 2);
          const avgPlaybackCpm =
            monetizedPlaybacks > 0
              ? roundTo(weightedPlaybackCpmSum / monetizedPlaybacks, 2)
              : roundTo(playbackCpmSum / revRows.length, 2);

          revenue = {
            status: 'available',
            currency: 'USD',
            estimatedRevenue: roundTo(estimatedRevenue, 2),
            estimatedAdRevenue: roundTo(estimatedAdRevenue, 2),
            estimatedRedPartnerRevenue: roundTo(estimatedRedPartnerRevenue, 2),
            cpm: avgCpm,
            playbackBasedCpm: avgPlaybackCpm,
            monetizedPlaybacks,
            dailySeries: revDaily,
          };
        }
      } else if (
        isMonetaryNotEnabledError(revenueResult.status, revenueResult.reason, revenueResult.message)
      ) {
        revenue = {
          status: 'not_monetized',
          reason:
            'Revenue metrics are only available for channels enrolled in the YouTube Partner Program with monetization enabled.',
          currency: 'USD',
          estimatedRevenue: null,
          estimatedAdRevenue: null,
          estimatedRedPartnerRevenue: null,
          cpm: null,
          playbackBasedCpm: null,
          monetizedPlaybacks: null,
          dailySeries: [],
        };
      } else if (
        isInsufficientScopeError(revenueResult.status, revenueResult.reason, revenueResult.message)
      ) {
        revenue = {
          status: 'scope_missing',
          reason:
            'Reconnect YouTube to grant monetary Analytics access (yt-analytics-monetary.readonly) to check revenue metrics.',
          currency: 'USD',
          estimatedRevenue: null,
          estimatedAdRevenue: null,
          estimatedRedPartnerRevenue: null,
          cpm: null,
          playbackBasedCpm: null,
          monetizedPlaybacks: null,
          dailySeries: [],
        };
      } else {
        revenue = {
          status: 'unavailable',
          reason: `Revenue metrics are currently unavailable: ${revenueResult.message}`,
          currency: 'USD',
          estimatedRevenue: null,
          estimatedAdRevenue: null,
          estimatedRedPartnerRevenue: null,
          cpm: null,
          playbackBasedCpm: null,
          monetizedPlaybacks: null,
          dailySeries: [],
        };
      }

      const needsAnalyticsReconnect = !hasAnalyticsScope;
      const needsMonetaryReconnect = revenue.status === 'scope_missing';

      return {
        connected: true,
        workspaceId,
        range: dateWindow.range,
        startDate: dateWindow.startDate,
        endDate: dateWindow.endDate,
        channels: updatedChannels.map((c) =>
          c.connectionId === targetConn.id
            ? { ...c, hasAnalyticsScope, hasMonetaryScope }
            : c
        ),
        selectedChannel,
        permissions: {
          hasAnalyticsScope,
          hasMonetaryScope,
          needsAnalyticsReconnect,
          needsMonetaryReconnect,
          reconnectUrl,
        },
        overview,
        dailySeries,
        videos,
        demographics,
        revenue,
        notices,
        fetchedAt: new Date().toISOString(),
      };
    }
  );
}
