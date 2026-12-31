'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { UnoolSelect } from '@/components/ui/unool-select';
import {
  AlertTriangle,
  Clock,
  DollarSign,
  ExternalLink,
  Eye,
  Globe,
  MessageSquare,
  RefreshCw,
  Search,
  Share2,
  ThumbsDown,
  ThumbsUp,
  TrendingDown,
  TrendingUp,
  Users,
  Video,
} from 'lucide-react';
import { PlatformBrandLogo } from '@/components/dashboard/PlatformLogos';
import type { SignalYouTubePayload, YouTubeVideoMetric } from '@/lib/platforms/youtube/analytics';

export interface SignalYouTubePanelProps {
  data: SignalYouTubePayload | null;
  loading: boolean;
  syncing: boolean;
  error: string | null;
  reconnectUrl?: string | null;
  selectedConnectionId: string | null;
  onSelectConnection: (connectionId: string) => void;
  onSync: () => void;
  liveRefresh?: boolean;
  onToggleLiveRefresh?: () => void;
}

type VideoSortKey =
  | 'views'
  | 'watchTimeMinutes'
  | 'averageViewDurationSec'
  | 'likes'
  | 'dislikes'
  | 'comments'
  | 'shares'
  | 'newest';

type TrendMetricKey = 'views' | 'watchTimeMinutes' | 'netSubscribers' | 'engagement';

function formatCompact(num: number | null | undefined): string {
  if (num === null || num === undefined || !Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  if (abs >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(Math.round(num));
}

function formatWatchTime(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  if (minutes >= 60) {
    const hrs = minutes / 60;
    return hrs >= 100 ? `${Math.round(hrs).toLocaleString()} hrs` : `${hrs.toFixed(1)} hrs`;
  }
  if (minutes > 0 && minutes < 1) {
    return `${Math.max(1, Math.round(minutes * 60))} sec`;
  }
  if (minutes >= 1 && minutes < 10 && Math.abs(minutes - Math.round(minutes)) >= 0.05) {
    return `${minutes.toFixed(1)} min`;
  }
  return `${Math.round(minutes)} min`;
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatCurrency(amount: number | null | undefined, currency = 'USD'): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '—';
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatAxisDate(dateStr: string): string {
  const parsed = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return dateStr;
  return new Date(parsed).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function compareNullableDesc(a: number | null | undefined, b: number | null | undefined): number {
  const aValid = typeof a === 'number' && Number.isFinite(a);
  const bValid = typeof b === 'number' && Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return (b as number) - (a as number);
}

export function SignalYouTubePanel({
  data,
  loading,
  syncing,
  error,
  reconnectUrl,
  selectedConnectionId,
  onSelectConnection,
  onSync,
  liveRefresh = true,
  onToggleLiveRefresh,
}: SignalYouTubePanelProps) {
  const [trendMetric, setTrendMetric] = useState<TrendMetricKey>('views');
  const [videoSearch, setVideoSearch] = useState('');
  const [videoSort, setVideoSort] = useState<VideoSortKey>('views');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const ticker = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(ticker);
  }, []);

  const updatedAgoLabel = useMemo(() => {
    if (!data?.fetchedAt) return null;
    const parsed = Date.parse(data.fetchedAt);
    if (!Number.isFinite(parsed)) return null;
    const diffSec = Math.max(0, Math.round((nowMs - parsed) / 1000));
    if (diffSec < 10) return 'Updated just now';
    if (diffSec < 60) return `Updated ${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    return `Updated ${mins}m ago`;
  }, [data?.fetchedAt, nowMs]);

  const filteredVideos = useMemo(() => {
    const list: YouTubeVideoMetric[] = Array.isArray(data?.videos) ? data.videos : [];
    const q = videoSearch.trim().toLowerCase();
    const filtered = q ? list.filter((v) => v.title.toLowerCase().includes(q)) : list;

    return [...filtered].sort((a, b) => {
      switch (videoSort) {
        case 'watchTimeMinutes':
          return compareNullableDesc(a.watchTimeMinutes, b.watchTimeMinutes);
        case 'averageViewDurationSec':
          return compareNullableDesc(a.averageViewDurationSec, b.averageViewDurationSec);
        case 'likes':
          return b.likes - a.likes;
        case 'dislikes':
          return compareNullableDesc(a.dislikes, b.dislikes);
        case 'comments':
          return b.comments - a.comments;
        case 'shares':
          return compareNullableDesc(a.shares, b.shares);
        case 'newest': {
          const ta = a.publishedAt ? Date.parse(a.publishedAt) : 0;
          const tb = b.publishedAt ? Date.parse(b.publishedAt) : 0;
          return tb - ta;
        }
        case 'views':
        default:
          return b.views - a.views;
      }
    });
  }, [data?.videos, videoSearch, videoSort]);

  const trendSeries = useMemo(() => {
    const raw = Array.isArray(data?.dailySeries) ? data.dailySeries : [];
    return raw.map((point) => {
      let value = 0;
      switch (trendMetric) {
        case 'watchTimeMinutes':
          value = point.watchTimeMinutes;
          break;
        case 'netSubscribers':
          value = point.netSubscribers;
          break;
        case 'engagement':
          value = point.likes + point.dislikes + point.comments + point.shares;
          break;
        case 'views':
        default:
          value = point.views;
          break;
      }
      return { date: point.date, value, raw: point };
    });
  }, [data?.dailySeries, trendMetric]);

  const maxAbsTrend = useMemo(() => {
    return trendSeries.reduce((max, pt) => Math.max(max, Math.abs(pt.value)), 0);
  }, [trendSeries]);

  const maxRevenueDaily = useMemo(() => {
    const list = data?.revenue?.dailySeries || [];
    return list.reduce((max, pt) => Math.max(max, pt.estimatedRevenue), 0);
  }, [data?.revenue?.dailySeries]);

  if (loading && !data) {
    return (
      <div className="space-y-4" data-testid="youtube-loading">
        <div className="h-20 rounded-2xl bg-white border border-[#E8E0D4] animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-28 rounded-2xl bg-white border border-[#E8E0D4] animate-pulse" />
          ))}
        </div>
        <div className="h-64 rounded-2xl bg-white border border-[#E8E0D4] animate-pulse" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-2xl p-5 space-y-3 text-rose-900">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-rose-600" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">Unable to load YouTube analytics</h3>
            <p className="text-xs text-rose-800">{error}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSync}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-rose-300 text-xs font-semibold text-rose-900 hover:bg-rose-100"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
          {reconnectUrl && (
            <a
              href={reconnectUrl}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-[#332C25]"
            >
              <span>Reconnect YouTube</span>
            </a>
          )}
        </div>
      </div>
    );
  }

  if (!data || !data.connected || !data.selectedChannel) {
    return (
      <section className="bg-white border border-[#E8E0D4] rounded-2xl p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-[#FAF7F2] border border-[#E8E0D4] flex items-center justify-center mx-auto">
          <PlatformBrandLogo platform="youtube" className="w-6 h-6" />
        </div>
        <div className="max-w-md mx-auto space-y-1.5">
          <h2 className="text-base font-bold text-[#1A1612]">Connect your YouTube channel</h2>
          <p className="text-xs text-[#57534E] leading-relaxed">
            Track subscribers, views, subscriber gains &amp; losses, watch time, average view
            duration, likes, dislikes, comments, shares, audience demographics, and revenue metrics
            directly inside Signal.
          </p>
        </div>
        <Link
          href="/onboarding/connect"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-[#332C25]"
        >
          <span>Connect YouTube Channel</span>
          <ExternalLink className="w-3.5 h-3.5" />
        </Link>
      </section>
    );
  }

  const { selectedChannel, permissions, overview, demographics, revenue, notices } = data;
  const effectiveReconnectUrl = permissions.reconnectUrl || reconnectUrl || '/onboarding/connect';
  const showReconnectBanner =
    permissions.needsAnalyticsReconnect || permissions.needsMonetaryReconnect;

  const netSubs = overview.netSubscribers;

  return (
    <div className="space-y-5" data-testid="signal-youtube-panel">
      {/* ── Channel Header Bar ──────────────────────────────────────────────── */}
      <section className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {selectedChannel.avatarUrl ? (
            <img
              src={selectedChannel.avatarUrl}
              alt={selectedChannel.title}
              className="w-12 h-12 rounded-full object-cover border border-[#E8E0D4] shrink-0"
            />
          ) : (
            <div className="w-12 h-12 rounded-full bg-[#FAF7F2] border border-[#E8E0D4] flex items-center justify-center shrink-0">
              <PlatformBrandLogo platform="youtube" className="w-6 h-6" />
            </div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-[#1A1612] truncate">
                {selectedChannel.title}
              </h2>
              {selectedChannel.handle && (
                <span className="text-xs text-[#78716C] truncate">{selectedChannel.handle}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#57534E] mt-1 tabular-nums">
              <span>
                <strong className="text-[#1A1612]">
                  {selectedChannel.hiddenSubscriberCount
                    ? 'Hidden'
                    : formatCompact(selectedChannel.subscribers)}
                </strong>{' '}
                subscribers
              </span>
              <span>
                <strong className="text-[#1A1612]">
                  {formatCompact(selectedChannel.lifetimeViews)}
                </strong>{' '}
                lifetime views
              </span>
              <span>
                <strong className="text-[#1A1612]">
                  {selectedChannel.videoCount.toLocaleString()}
                </strong>{' '}
                videos
              </span>
              {data.startDate && data.endDate && (
                <span className="text-[#78716C]">
                  Window: {data.startDate} → {data.endDate}
                </span>
              )}
              {updatedAgoLabel && (
                <span
                  data-testid="youtube-live-status"
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                    liveRefresh
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-[#FAF7F2] text-[#78716C] border-[#E8E0D4]'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      liveRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-[#A8A29E]'
                    }`}
                  />
                  {liveRefresh ? 'Live' : 'Paused'} · {updatedAgoLabel}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onToggleLiveRefresh && (
            <button
              type="button"
              onClick={onToggleLiveRefresh}
              data-testid="youtube-live-toggle"
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                liveRefresh
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                  : 'bg-[#FAF7F2] border-[#E8E0D4] text-[#57534E] hover:border-[#C8613D]'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  liveRefresh ? 'bg-emerald-500 animate-pulse' : 'bg-[#A8A29E]'
                }`}
              />
              <span>{liveRefresh ? 'Live 30s' : 'Paused'}</span>
            </button>
          )}
          {data.channels.length > 1 && (
            <UnoolSelect
              aria-label="Select YouTube channel"
              value={selectedConnectionId || selectedChannel.connectionId}
              onValueChange={onSelectConnection}
              variant="pill"
              size="sm"
              options={data.channels.map((ch) => ({
                value: ch.connectionId,
                label: ch.title,
                description: ch.handle || undefined,
              }))}
            />
          )}
          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            aria-label={syncing ? 'Refreshing YouTube metrics' : 'Refresh YouTube'}
            title={syncing ? 'Refreshing YouTube metrics…' : 'Refresh YouTube'}
            className="inline-flex items-center justify-center p-2 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4] text-[#1A1612] hover:border-[#C8613D] disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 text-[#C8613D] ${syncing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </section>

      {/* ── Scope Upgrade / Reconnect Banner ────────────────────────────────── */}
      {showReconnectBanner && (
        <div
          className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
          data-testid="youtube-reconnect-banner"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-amber-950">
                {permissions.needsAnalyticsReconnect
                  ? 'Reconnect YouTube to unlock Watch Time, Demographics & Revenue'
                  : 'Reconnect YouTube to check monetization & revenue metrics'}
              </p>
              <p className="text-[11px] text-amber-900 leading-relaxed">
                {permissions.needsAnalyticsReconnect
                  ? 'Currently showing YouTube Data API v3 stats (subscribers, lifetime views, video views/likes/comments). Reconnecting grants read-only Analytics access for subscriber gains & losses, watch time, average view duration, dislikes, shares, demographics, and revenue where eligible.'
                  : 'Core channel & video analytics are active, but your OAuth grant does not yet include yt-analytics-monetary.readonly.'}
              </p>
            </div>
          </div>
          <a
            href={effectiveReconnectUrl}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-[#332C25] shrink-0"
          >
            <span>Reconnect YouTube</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={onSync} className="font-semibold underline shrink-0">
            Retry
          </button>
        </div>
      )}

      {notices.length > 0 && !showReconnectBanner && (
        <div className="space-y-1.5">
          {notices.map((msg, idx) => (
            <div
              key={idx}
              className="px-3.5 py-2 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4] text-[11px] text-[#57534E]"
            >
              {msg}
            </div>
          ))}
        </div>
      )}

      {/* ── KPI Grid ────────────────────────────────────────────────────────── */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {/* Subscribers */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#78716C]">
              Subscribers
            </span>
            <Users className="w-4 h-4 text-[#C8613D]" />
          </div>
          <div className="text-2xl font-bold text-[#1A1612] tabular-nums">
            {selectedChannel.hiddenSubscriberCount
              ? 'Hidden'
              : formatCompact(overview.subscribers)}
          </div>
          {overview.subscribersGained !== null && overview.subscribersLost !== null ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
              <span className="text-emerald-700 font-semibold">+{overview.subscribersGained}</span>
              <span className="text-[#78716C]">/</span>
              <span className="text-rose-700 font-semibold">-{overview.subscribersLost}</span>
              {netSubs !== null && (
                <span
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full font-bold text-[10px] ${
                    netSubs >= 0
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                  }`}
                >
                  {netSubs >= 0 ? (
                    <TrendingUp className="w-3 h-3" />
                  ) : (
                    <TrendingDown className="w-3 h-3" />
                  )}
                  {netSubs >= 0 ? `+${netSubs}` : netSubs} net
                </span>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-[#78716C]">Gains / losses require Analytics scope</p>
          )}
        </div>

        {/* Views */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#78716C]">
              Views
            </span>
            <Eye className="w-4 h-4 text-[#C8613D]" />
          </div>
          <div className="text-2xl font-bold text-[#1A1612] tabular-nums">
            {overview.views !== null
              ? formatCompact(overview.views)
              : formatCompact(selectedChannel.lifetimeViews)}
          </div>
          <p className="text-[11px] text-[#78716C]">
            {overview.views !== null
              ? `In selected ${data.range.toUpperCase()} window`
              : 'Lifetime total (Data API v3)'}
          </p>
        </div>

        {/* Watch Time & Avg View Duration */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#78716C]">
              Watch Time
            </span>
            <Clock className="w-4 h-4 text-[#C8613D]" />
          </div>
          <div className="text-2xl font-bold text-[#1A1612] tabular-nums">
            {formatWatchTime(overview.watchTimeMinutes)}
          </div>
          <div className="text-[11px] text-[#57534E] tabular-nums">
            Avg duration:{' '}
            <strong className="text-[#1A1612]">
              {formatDuration(overview.averageViewDurationSec)}
            </strong>
            {overview.averageViewPercentage !== null && (
              <span className="text-[#78716C]"> ({overview.averageViewPercentage}% viewed)</span>
            )}
          </div>
        </div>

        {/* Engagement (Likes, Dislikes, Comments, Shares) */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#78716C]">
              Engagement
            </span>
            <ThumbsUp className="w-4 h-4 text-[#C8613D]" />
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] tabular-nums pt-0.5">
            <div className="flex items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 text-[#78716C]">
                <ThumbsUp className="w-3 h-3" /> Likes
              </span>
              <span className="font-bold text-[#1A1612]">{formatCompact(overview.likes)}</span>
            </div>
            <div className="flex items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 text-[#78716C]">
                <ThumbsDown className="w-3 h-3" /> Dislikes
              </span>
              <span className="font-bold text-[#1A1612]">{formatCompact(overview.dislikes)}</span>
            </div>
            <div className="flex items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 text-[#78716C]">
                <MessageSquare className="w-3 h-3" /> Comments
              </span>
              <span className="font-bold text-[#1A1612]">{formatCompact(overview.comments)}</span>
            </div>
            <div className="flex items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 text-[#78716C]">
                <Share2 className="w-3 h-3" /> Shares
              </span>
              <span className="font-bold text-[#1A1612]">{formatCompact(overview.shares)}</span>
            </div>
          </div>
        </div>

        {/* Estimated Revenue */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#78716C]">
              Est. Revenue
            </span>
            <DollarSign className="w-4 h-4 text-[#C8613D]" />
          </div>
          {revenue.status === 'available' ? (
            <>
              <div className="text-2xl font-bold text-[#1A1612] tabular-nums">
                {formatCurrency(revenue.estimatedRevenue, revenue.currency)}
              </div>
              <div className="text-[11px] text-[#57534E] tabular-nums">
                CPM:{' '}
                <strong className="text-[#1A1612]">
                  {formatCurrency(revenue.cpm, revenue.currency)}
                </strong>{' '}
                · {formatCompact(revenue.monetizedPlaybacks)} playbacks
              </div>
            </>
          ) : (
            <>
              <div className="text-2xl font-bold text-[#78716C]">—</div>
              <p className="text-[11px] text-[#78716C]">
                {revenue.status === 'scope_missing'
                  ? 'Reconnect for revenue scope'
                  : revenue.status === 'not_monetized'
                  ? 'Partner Program required'
                  : 'Revenue unavailable'}
              </p>
            </>
          )}
        </div>
      </section>

      {/* ── Daily Performance Trend ─────────────────────────────────────────── */}
      <section className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#1A1612]">Daily Channel Performance</h3>
            <p className="text-xs text-[#78716C]">
              Daily trend from YouTube Analytics API v2 (note: YouTube typically lags ~48 hours)
            </p>
          </div>
          <div className="inline-flex flex-wrap rounded-xl bg-[#FAF7F2] p-1 border border-[#E8E0D4]">
            {(
              [
                { id: 'views', label: 'Views' },
                { id: 'watchTimeMinutes', label: 'Watch Time' },
                { id: 'netSubscribers', label: 'Net Subs' },
                { id: 'engagement', label: 'Engagement' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setTrendMetric(m.id)}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg transition-colors ${
                  trendMetric === m.id
                    ? 'bg-white text-[#1A1612] shadow-xs'
                    : 'text-[#78716C] hover:text-[#1A1612]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {trendSeries.length === 0 ? (
          <div className="py-10 px-4 text-center space-y-3 bg-[#FAF7F2] rounded-xl border border-dashed border-[#E8E0D4]">
            <p className="text-xs text-[#78716C]">
              {permissions.needsAnalyticsReconnect
                ? 'Reconnect YouTube with Analytics access to view daily performance trends.'
                : notices[0] || 'No daily YouTube Analytics data returned for this date range yet.'}
            </p>
            {permissions.needsAnalyticsReconnect && (
              <a
                href={effectiveReconnectUrl}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-[#332C25]"
              >
                <span>Reconnect YouTube for Analytics</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-end gap-1 h-40 pt-4 pb-1 px-1 overflow-x-auto">
              {trendSeries.map((pt) => {
                const heightPct =
                  maxAbsTrend > 0 ? Math.max(4, Math.round((Math.abs(pt.value) / maxAbsTrend) * 100)) : 4;
                const isNegative = trendMetric === 'netSubscribers' && pt.value < 0;
                const tooltipValue =
                  trendMetric === 'watchTimeMinutes'
                    ? formatWatchTime(pt.value)
                    : trendMetric === 'netSubscribers'
                    ? `${pt.value >= 0 ? '+' : ''}${pt.value} subs (+${pt.raw.subscribersGained}/-${pt.raw.subscribersLost})`
                    : formatCompact(pt.value);
                return (
                  <div
                    key={pt.date}
                    title={`${pt.date}: ${tooltipValue}`}
                    className="flex-1 min-w-[8px] flex flex-col items-center justify-end h-full group"
                  >
                    <div
                      style={{ height: `${heightPct}%` }}
                      className={`w-full rounded-t-md transition-colors ${
                        isNegative
                          ? 'bg-rose-400 group-hover:bg-rose-500'
                          : 'bg-[#C8613D]/80 group-hover:bg-[#C8613D]'
                      }`}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[10px] text-[#78716C] px-1">
              <span>{formatAxisDate(trendSeries[0].date)}</span>
              <span>{trendSeries.length} day(s)</span>
              <span>{formatAxisDate(trendSeries[trendSeries.length - 1].date)}</span>
            </div>
          </div>
        )}
      </section>

      {/* ── Video Performance Table ─────────────────────────────────────────── */}
      <section className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
              <Video className="w-4 h-4 text-[#C8613D]" />
              <span>Video Performance ({filteredVideos.length})</span>
            </h3>
            <p className="text-xs text-[#78716C]">
              Per-video views, watch time, retention, likes, dislikes, comments, shares, and
              subscriber movement
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {permissions.needsAnalyticsReconnect && (
              <a
                href={effectiveReconnectUrl}
                data-testid="youtube-video-reconnect-cta"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-[#332C25] shrink-0"
              >
                <span>Reconnect YouTube for Analytics</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#78716C] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                aria-label="Search YouTube videos"
                placeholder="Search videos…"
                value={videoSearch}
                onChange={(e) => setVideoSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4] text-xs text-[#1A1612] placeholder:text-[#78716C] focus:outline-none focus:ring-2 focus:ring-[#C8613D]"
              />
            </div>
            <UnoolSelect
              aria-label="Sort YouTube videos"
              value={videoSort}
              onValueChange={(next) => setVideoSort(next as VideoSortKey)}
              variant="pill"
              size="sm"
              align="end"
              searchable={false}
              options={[
                { value: 'views', label: 'Sort: Views' },
                { value: 'watchTimeMinutes', label: 'Sort: Watch Time' },
                { value: 'averageViewDurationSec', label: 'Sort: Avg Duration' },
                { value: 'likes', label: 'Sort: Likes' },
                { value: 'dislikes', label: 'Sort: Dislikes' },
                { value: 'comments', label: 'Sort: Comments' },
                { value: 'shares', label: 'Sort: Shares' },
                { value: 'newest', label: 'Sort: Newest' },
              ]}
            />
          </div>
        </div>

        {!permissions.needsAnalyticsReconnect &&
          notices.length > 0 &&
          filteredVideos.length > 0 &&
          filteredVideos.every((v) => v.dataSource === 'data_api') && (
            <div
              data-testid="youtube-video-diagnostic-notice"
              className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>{notices[0]}</span>
            </div>
          )}

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="border-b border-[#E8E0D4] text-[#78716C]">
              <tr>
                <th className="py-2 pr-3 font-medium">Video</th>
                <th className="py-2 px-2 font-medium text-right">Views</th>
                <th className="py-2 px-2 font-medium text-right">Watch Time</th>
                <th className="py-2 px-2 font-medium text-right">Avg Dur.</th>
                <th className="py-2 px-2 font-medium text-right">Likes</th>
                <th className="py-2 px-2 font-medium text-right">Dislikes</th>
                <th className="py-2 px-2 font-medium text-right">Comments</th>
                <th className="py-2 px-2 font-medium text-right">Shares</th>
                <th className="py-2 pl-2 font-medium text-right">Subs +/-</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F3EFE8]">
              {filteredVideos.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-[#78716C]">
                    No YouTube videos match this filter.
                  </td>
                </tr>
              ) : (
                filteredVideos.map((video) => (
                  <tr key={video.videoId} className="hover:bg-[#FAF7F2]/70">
                    <td className="py-2.5 pr-3">
                      <div className="flex items-center gap-2.5 min-w-[220px] max-w-[340px]">
                        {video.thumbnailUrl ? (
                          <img
                            src={video.thumbnailUrl}
                            alt={video.title}
                            className="w-16 h-9 rounded-lg object-cover border border-[#E8E0D4] shrink-0"
                          />
                        ) : (
                          <div className="w-16 h-9 rounded-lg bg-[#FAF7F2] border border-[#E8E0D4] flex items-center justify-center shrink-0">
                            <Video className="w-4 h-4 text-[#78716C]" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <a
                            href={video.url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-[#1A1612] hover:text-[#C8613D] line-clamp-1 flex items-center gap-1"
                          >
                            <span className="truncate">{video.title}</span>
                            <ExternalLink className="w-3 h-3 shrink-0 opacity-60" />
                          </a>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#78716C] mt-0.5">
                            <span
                              className={`px-1.5 py-0.5 rounded font-semibold ${
                                video.isShort
                                  ? 'bg-[#C8613D]/10 text-[#C8613D]'
                                  : 'bg-[#FAF7F2] text-[#57534E] border border-[#E8E0D4]'
                              }`}
                            >
                              {video.isShort ? 'Short' : 'Video'}
                            </span>
                            {video.metricWindow === 'lifetime' && (
                              <span
                                data-testid="youtube-video-lifetime-badge"
                                title="No views in selected range — showing lifetime YouTube Analytics metrics"
                                className="px-1.5 py-0.5 rounded font-semibold bg-amber-50 text-amber-800 border border-amber-200"
                              >
                                Lifetime
                              </span>
                            )}
                            {video.durationSec !== null && (
                              <span className="tabular-nums">{formatDuration(video.durationSec)}</span>
                            )}
                            <span>{formatShortDate(video.publishedAt)}</span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right font-semibold text-[#1A1612] tabular-nums">
                      {formatCompact(video.views)}
                    </td>
                    <td
                      className="py-2.5 px-2 text-right text-[#57534E] tabular-nums"
                      title={
                        video.watchTimeMinutes === null
                          ? permissions.needsAnalyticsReconnect
                            ? 'Reconnect YouTube with Analytics access to populate Watch Time'
                            : 'Waiting for YouTube Analytics (~24–48h reporting window) or 0 activity in selected range'
                          : undefined
                      }
                    >
                      {formatWatchTime(video.watchTimeMinutes)}
                    </td>
                    <td
                      className="py-2.5 px-2 text-right text-[#57534E] tabular-nums"
                      title={
                        video.averageViewDurationSec === null
                          ? permissions.needsAnalyticsReconnect
                            ? 'Reconnect YouTube with Analytics access to populate Avg Duration'
                            : 'Waiting for YouTube Analytics (~24–48h reporting window) or 0 activity in selected range'
                          : undefined
                      }
                    >
                      {formatDuration(video.averageViewDurationSec)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#57534E] tabular-nums">
                      {formatCompact(video.likes)}
                    </td>
                    <td
                      className="py-2.5 px-2 text-right text-[#57534E] tabular-nums"
                      title={
                        video.dislikes === null
                          ? permissions.needsAnalyticsReconnect
                            ? 'Reconnect YouTube with Analytics access to populate Dislikes'
                            : 'Waiting for YouTube Analytics (~24–48h reporting window) or 0 activity in selected range'
                          : undefined
                      }
                    >
                      {formatCompact(video.dislikes)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#57534E] tabular-nums">
                      {formatCompact(video.comments)}
                    </td>
                    <td
                      className="py-2.5 px-2 text-right text-[#57534E] tabular-nums"
                      title={
                        video.shares === null
                          ? permissions.needsAnalyticsReconnect
                            ? 'Reconnect YouTube with Analytics access to populate Shares'
                            : 'Waiting for YouTube Analytics (~24–48h reporting window) or 0 activity in selected range'
                          : undefined
                      }
                    >
                      {formatCompact(video.shares)}
                    </td>
                    <td
                      className="py-2.5 pl-2 text-right tabular-nums whitespace-nowrap"
                      title={
                        video.subscribersGained === null
                          ? permissions.needsAnalyticsReconnect
                            ? 'Reconnect YouTube with Analytics access to populate subscriber gains/losses'
                            : 'Waiting for YouTube Analytics (~24–48h reporting window) or 0 activity in selected range'
                          : undefined
                      }
                    >
                      {video.subscribersGained !== null && video.subscribersLost !== null ? (
                        <span>
                          <span className="text-emerald-700 font-semibold">
                            +{video.subscribersGained}
                          </span>
                          <span className="text-[#78716C] mx-0.5">/</span>
                          <span className="text-rose-700 font-semibold">
                            -{video.subscribersLost}
                          </span>
                        </span>
                      ) : (
                        <span className="text-[#78716C]">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Audience Demographics ───────────────────────────────────────────── */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Age & Gender */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
              <Users className="w-4 h-4 text-[#C8613D]" />
              <span>Audience Age &amp; Gender</span>
            </h3>
            <p className="text-xs text-[#78716C]">Viewer percentage share across demographics</p>
          </div>

          {!demographics.available ||
          (demographics.ageGroups.length === 0 && demographics.genders.length === 0) ? (
            <div className="p-5 rounded-xl bg-[#FAF7F2] border border-dashed border-[#E8E0D4] text-xs text-[#78716C]">
              {demographics.reason ||
                'YouTube requires sufficient viewer volume before exposing age and gender demographics.'}
            </div>
          ) : (
            <div className="space-y-4">
              {demographics.genders.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {demographics.genders.map((g) => (
                    <div
                      key={g.rawKey}
                      className="px-3 py-1.5 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4] text-xs"
                    >
                      <span className="text-[#57534E] font-medium">{g.label}: </span>
                      <span className="font-bold text-[#1A1612] tabular-nums">{g.percentage}%</span>
                    </div>
                  ))}
                </div>
              )}

              {demographics.ageGroups.length > 0 && (
                <div className="space-y-2.5">
                  {demographics.ageGroups.map((age) => (
                    <div key={age.rawKey} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-[#1A1612]">{age.label}</span>
                        <span className="text-[#57534E] tabular-nums">{age.percentage}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-[#FAF7F2] overflow-hidden border border-[#E8E0D4]/60">
                        <div
                          style={{ width: `${Math.min(100, Math.max(0, age.percentage))}%` }}
                          className="h-full rounded-full bg-[#C8613D]"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Top Countries */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
              <Globe className="w-4 h-4 text-[#C8613D]" />
              <span>Top Countries</span>
            </h3>
            <p className="text-xs text-[#78716C]">Views &amp; watch time by viewer geography</p>
          </div>

          {!demographics.available || demographics.topCountries.length === 0 ? (
            <div className="p-5 rounded-xl bg-[#FAF7F2] border border-dashed border-[#E8E0D4] text-xs text-[#78716C]">
              {demographics.reason ||
                'No country-level viewership data is available for this date range yet.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {demographics.topCountries.map((country) => (
                <div key={country.countryCode} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#1A1612]">{country.countryCode}</span>
                    <span className="text-[#57534E] tabular-nums">
                      {formatCompact(country.views)} views · {formatWatchTime(country.watchTimeMinutes)}{' '}
                      ({country.sharePct}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#FAF7F2] overflow-hidden border border-[#E8E0D4]/60">
                    <div
                      style={{ width: `${Math.min(100, Math.max(0, country.sharePct))}%` }}
                      className="h-full rounded-full bg-[#1A1612]"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ── Revenue & Monetization Breakdown ────────────────────────────────── */}
      <section className="bg-white border border-[#E8E0D4] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#1A1612] flex items-center gap-2">
              <DollarSign className="w-4 h-4 text-[#C8613D]" />
              <span>Revenue &amp; Monetization</span>
            </h3>
            <p className="text-xs text-[#78716C]">
              Estimated YouTube Partner Program revenue, CPM, and monetized playbacks where
              available
            </p>
          </div>
          {revenue.status === 'available' && (
            <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800">
              {revenue.currency} · Live Report
            </span>
          )}
        </div>

        {revenue.status === 'available' ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="p-3 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4]">
                <div className="text-[10px] font-semibold uppercase text-[#78716C]">
                  Est. Revenue
                </div>
                <div className="text-lg font-bold text-[#1A1612] tabular-nums mt-0.5">
                  {formatCurrency(revenue.estimatedRevenue, revenue.currency)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4]">
                <div className="text-[10px] font-semibold uppercase text-[#78716C]">Ad Revenue</div>
                <div className="text-lg font-bold text-[#1A1612] tabular-nums mt-0.5">
                  {formatCurrency(revenue.estimatedAdRevenue, revenue.currency)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4]">
                <div className="text-[10px] font-semibold uppercase text-[#78716C]">
                  YT Premium
                </div>
                <div className="text-lg font-bold text-[#1A1612] tabular-nums mt-0.5">
                  {formatCurrency(revenue.estimatedRedPartnerRevenue, revenue.currency)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4]">
                <div className="text-[10px] font-semibold uppercase text-[#78716C]">CPM</div>
                <div className="text-lg font-bold text-[#1A1612] tabular-nums mt-0.5">
                  {formatCurrency(revenue.cpm, revenue.currency)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4]">
                <div className="text-[10px] font-semibold uppercase text-[#78716C]">
                  Playback CPM
                </div>
                <div className="text-lg font-bold text-[#1A1612] tabular-nums mt-0.5">
                  {formatCurrency(revenue.playbackBasedCpm, revenue.currency)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#FAF7F2] border border-[#E8E0D4]">
                <div className="text-[10px] font-semibold uppercase text-[#78716C]">
                  Monetized Views
                </div>
                <div className="text-lg font-bold text-[#1A1612] tabular-nums mt-0.5">
                  {formatCompact(revenue.monetizedPlaybacks)}
                </div>
              </div>
            </div>

            {revenue.dailySeries.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-end gap-1 h-24 pt-2 px-1">
                  {revenue.dailySeries.map((pt) => {
                    const h =
                      maxRevenueDaily > 0
                        ? Math.max(4, Math.round((pt.estimatedRevenue / maxRevenueDaily) * 100))
                        : 4;
                    return (
                      <div
                        key={pt.date}
                        title={`${pt.date}: ${formatCurrency(pt.estimatedRevenue, revenue.currency)}`}
                        className="flex-1 min-w-[6px] flex items-end h-full"
                      >
                        <div
                          style={{ height: `${h}%` }}
                          className="w-full rounded-t bg-emerald-500/80 hover:bg-emerald-600 transition-colors"
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between text-[10px] text-[#78716C] px-1">
                  <span>{formatAxisDate(revenue.dailySeries[0].date)}</span>
                  <span>Daily estimated revenue</span>
                  <span>
                    {formatAxisDate(revenue.dailySeries[revenue.dailySeries.length - 1].date)}
                  </span>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-[#FAF7F2] border border-dashed border-[#E8E0D4] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <p className="text-xs text-[#57534E]">
              {revenue.reason ||
                'Revenue metrics are only available for monetized YouTube Partner Program channels.'}
            </p>
            {revenue.status === 'scope_missing' && (
              <a
                href={effectiveReconnectUrl}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-[#332C25] shrink-0"
              >
                <span>Reconnect YouTube</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
