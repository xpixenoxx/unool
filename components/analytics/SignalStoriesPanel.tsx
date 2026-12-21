'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { format, formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  ExternalLink,
  Eye,
  Heart,
  Loader2,
  MessageCircle,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { SignalStoriesPayload, SignalStoryItem } from '@/lib/stories/storyAnalytics';
import type { StoryDraftStatus } from '@/lib/stories/schemas';

export interface SignalStoriesFilterState {
  status: string;
  destination: string;
  sort: string;
  search: string;
}

interface SignalStoriesPanelProps {
  data: SignalStoriesPayload | null;
  loading: boolean;
  error: string | null;
  isSyncing: boolean;
  filters: SignalStoriesFilterState;
  onSync: () => void;
  onRefresh: () => void;
  onFilterChange: (next: SignalStoriesFilterState) => void;
}

const STATUS_STYLE_MAP: Record<StoryDraftStatus, { label: string; className: string }> = {
  published: {
    label: 'Published',
    className: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  partially_published: {
    label: 'Partially Published',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  draft: {
    label: 'Draft',
    className: 'bg-[#FAF7F2] text-[#3D2B1F] border-[#E8E0D4]',
  },
  ready: {
    label: 'Ready',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  rendering: {
    label: 'Rendering',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  scheduled: {
    label: 'Scheduled',
    className: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  publishing: {
    label: 'Publishing',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  failed: {
    label: 'Failed',
    className: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  manual_required: {
    label: 'Manual Action',
    className: 'bg-purple-50 text-purple-800 border-purple-200',
  },
};

function getResumeLabel(status: StoryDraftStatus): string {
  if (status === 'scheduled') return 'Edit Scheduled';
  if (status === 'published' || status === 'partially_published') return 'Open in Studio';
  return 'Resume Draft';
}

function formatCompact(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

export function SignalStoriesPanel({
  data,
  loading,
  error,
  isSyncing,
  filters,
  onSync,
  onRefresh,
  onFilterChange,
}: SignalStoriesPanelProps) {
  const [expandedStoryId, setExpandedStoryId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleDuplicate = async (story: SignalStoryItem) => {
    setDuplicatingId(story.id);
    try {
      const res = await fetch(`/api/stories/${encodeURIComponent(story.id)}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ asTemplate: false }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Could not duplicate story');
      toast.success(`Duplicated "${story.title}" as a new draft`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Duplicate failed');
    } finally {
      setDuplicatingId(null);
    }
  };

  const handleDelete = async (story: SignalStoryItem) => {
    setDeletingId(story.id);
    try {
      const res = await fetch(`/api/stories/${encodeURIComponent(story.id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json?.error || 'Could not delete story');
      }
      toast.success(`Deleted "${story.title}"`);
      setConfirmDeleteId(null);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingId(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-2xl border border-[#E8E0D4] bg-white animate-pulse" />
          ))}
        </div>
        <div className="h-44 rounded-2xl border border-[#E8E0D4] bg-white animate-pulse" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center space-y-3">
        <AlertTriangle className="w-8 h-8 text-rose-600 mx-auto" />
        <p className="text-sm font-semibold text-rose-900">Could not load Stories history</p>
        <p className="text-xs text-rose-700">{error}</p>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-black cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const operational = data?.operational ?? {
    total: 0,
    published: 0,
    draft: 0,
    scheduled: 0,
    failed: 0,
    publishing: 0,
  };
  const totals = data?.totals ?? {
    replies: 0,
    reactions: 0,
    likes: 0,
    views: 0,
    reach: 0,
    shares: 0,
    aiRepliesSent: 0,
    flaggedCount: 0,
  };
  const stories = data?.stories ?? [];

  return (
    <div className="space-y-5" data-testid="signal-stories-panel">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-[#E8E0D4] bg-white p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#78716C]">
            <span className="font-medium">Story Replies</span>
            <MessageCircle className="w-4 h-4 text-[#C8613D]" />
          </div>
          <div
            className="text-2xl font-bold text-[#1A1612] tabular-nums"
            data-testid="stories-kpi-replies"
          >
            {formatCompact(totals.replies)}
          </div>
          <div className="text-[11px] text-[#78716C]">
            {totals.aiRepliesSent} AI sent
            {totals.flaggedCount > 0 ? ` · ${totals.flaggedCount} flagged` : ''}
          </div>
        </div>

        <div className="rounded-2xl border border-[#E8E0D4] bg-white p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#78716C]">
            <span className="font-medium">Story Reactions</span>
            <Sparkles className="w-4 h-4 text-amber-600" />
          </div>
          <div
            className="text-2xl font-bold text-[#1A1612] tabular-nums"
            data-testid="stories-kpi-reactions"
          >
            {formatCompact(totals.reactions)}
          </div>
          <div className="text-[11px] text-[#78716C]">Emoji reactions via Instagram webhook</div>
        </div>

        <div className="rounded-2xl border border-[#E8E0D4] bg-white p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#78716C]">
            <span className="font-medium">Story Likes</span>
            <Heart className="w-4 h-4 text-rose-500" />
          </div>
          <div
            className="text-2xl font-bold text-[#1A1612] tabular-nums"
            data-testid="stories-kpi-likes"
          >
            {formatCompact(totals.likes)}
          </div>
          <div className="text-[11px] text-[#78716C]">Hearts &amp; positive like reactions</div>
        </div>

        <div className="rounded-2xl border border-[#E8E0D4] bg-white p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#78716C]">
            <span className="font-medium">Views &amp; Reach</span>
            <Eye className="w-4 h-4 text-blue-600" />
          </div>
          <div
            className="text-2xl font-bold text-[#1A1612] tabular-nums"
            data-testid="stories-kpi-views"
          >
            {formatCompact(totals.views)}
          </div>
          <div className="text-[11px] text-[#78716C]">
            {formatCompact(totals.reach)} reach · {formatCompact(totals.shares)} shares
          </div>
        </div>
      </div>

      {/* Toolbar & Filters */}
      <div className="rounded-2xl border border-[#E8E0D4] bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Story status filter">
            {[
              { id: 'all', label: `All (${operational.total})` },
              { id: 'published', label: `Published (${operational.published})` },
              { id: 'draft', label: `Drafts (${operational.draft})` },
              { id: 'scheduled', label: `Scheduled (${operational.scheduled})` },
              { id: 'failed', label: `Failed (${operational.failed})` },
            ].map((pill) => {
              const active = filters.status === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  data-testid={`stories-filter-${pill.id}`}
                  onClick={() => onFilterChange({ ...filters, status: pill.id })}
                  className={`px-2.5 py-1 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#1A1612] text-white'
                      : 'bg-[#FAF7F2] border border-[#E8E0D4] text-[#57534E] hover:text-[#1A1612]'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onSync}
              disabled={isSyncing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E8E0D4] bg-[#FAF7F2] text-xs font-semibold text-[#1A1612] hover:border-[#C8613D] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#C8613D] ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Syncing…' : 'Sync Story Metrics'}</span>
            </button>
            <Link
              href="/dashboard/stories"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#C8613D] text-white text-xs font-semibold hover:bg-[#B25332]"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create Story</span>
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-[#78716C] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filters.search}
              onChange={(e) => onFilterChange({ ...filters, search: e.target.value })}
              placeholder="Search story titles or slide text..."
              aria-label="Search stories"
              className="w-full rounded-xl border border-[#E8E0D4] bg-[#FAF7F2] pl-8 pr-3 py-1.5 text-xs text-[#1A1612] placeholder:text-[#9A8C7E] focus:outline-none focus:border-[#C8613D] focus:bg-white"
            />
          </div>

          <select
            aria-label="Filter by story destination"
            value={filters.destination}
            onChange={(e) => onFilterChange({ ...filters, destination: e.target.value })}
            className="rounded-xl border border-[#E8E0D4] bg-[#FAF7F2] px-2.5 py-1.5 text-xs text-[#1A1612]"
          >
            <option value="all">All Destinations</option>
            <option value="instagram_story">Instagram Story</option>
            <option value="facebook_story">Facebook Story</option>
          </select>

          <select
            aria-label="Sort stories"
            value={filters.sort}
            onChange={(e) => onFilterChange({ ...filters, sort: e.target.value })}
            className="rounded-xl border border-[#E8E0D4] bg-[#FAF7F2] px-2.5 py-1.5 text-xs text-[#1A1612]"
          >
            <option value="newest">Newest First</option>
            <option value="most_replies">Most Replies</option>
            <option value="most_reactions">Most Reactions</option>
            <option value="most_likes">Most Likes</option>
            <option value="most_views">Most Views</option>
          </select>
        </div>

        {/* Meta 24h note */}
        {data?.syncHealth && (
          <p className="text-[11px] text-[#78716C]">
            Instagram Story views &amp; reach refresh inside Meta&apos;s 24-hour window and are
            preserved as snapshots afterward. Replies, reactions &amp; likes are captured live via
            webhooks.
            {data.syncHealth.lastSyncedAt
              ? ` Last synced ${formatDistanceToNow(new Date(data.syncHealth.lastSyncedAt), { addSuffix: true })}.`
              : ''}
          </p>
        )}
      </div>

      {/* Story History List */}
      {stories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#D6C7B4] bg-[#FFFDF9] p-10 text-center space-y-3">
          <Clapperboard className="w-8 h-8 text-[#C8613D] mx-auto" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-[#1A1612]">No stories found</p>
            <p className="text-xs text-[#78716C]">
              Create a Story in Stories Studio to track published history, resume drafts, and monitor
              replies, reactions &amp; likes here.
            </p>
          </div>
          <Link
            href="/dashboard/stories"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1A1612] text-white text-xs font-semibold hover:bg-black"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Your First Story</span>
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {stories.map((story) => {
            const st = STATUS_STYLE_MAP[story.status] ?? STATUS_STYLE_MAP.draft;
            const isExpanded = expandedStoryId === story.id;
            const displayDate = story.publishedAt || story.scheduledAt || story.updatedAt || story.createdAt;
            const datePrefix = story.publishedAt
              ? 'Published'
              : story.scheduledAt
                ? 'Scheduled'
                : 'Updated';
            const hasFbOnly =
              story.destinations.length > 0 &&
              story.destinations.every((d) => d === 'facebook_story');

            return (
              <article
                key={story.id}
                data-testid={`signal-story-card-${story.id}`}
                className="rounded-2xl border border-[#E8E0D4] bg-white p-4 space-y-3 hover:border-[#D6C7B4] transition-colors"
              >
                <div className="flex flex-col sm:flex-row gap-3.5">
                  {/* 9:16 Mini Thumbnail */}
                  <div className="relative w-16 h-[112px] sm:w-[70px] sm:h-[124px] rounded-xl overflow-hidden border border-[#E8E0D4] bg-[#231C16] shrink-0">
                    {story.thumbnailUrl ? (
                      story.thumbnailMediaType === 'video' ? (
                        <video
                          src={story.thumbnailUrl}
                          muted
                          playsInline
                          preload="metadata"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={story.thumbnailUrl}
                          alt={story.title}
                          className="w-full h-full object-cover"
                        />
                      )
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[#FAF7F2]/60">
                        <Clapperboard className="w-5 h-5" />
                      </div>
                    )}
                    {story.thumbnailMediaType === 'video' && (
                      <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-black/60 text-white flex items-center justify-center">
                        <Play className="w-2.5 h-2.5 fill-white" />
                      </span>
                    )}
                    <span className="absolute bottom-1 left-1 right-1 text-center text-[9px] font-bold bg-black/65 text-white rounded px-1 py-0.5">
                      {story.slideCount} {story.slideCount === 1 ? 'slide' : 'slides'}
                    </span>
                  </div>

                  {/* Main Details */}
                  <div className="flex-1 min-w-0 flex flex-col justify-between gap-2.5">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold text-[#1A1612] truncate max-w-md">
                              {story.title}
                            </h3>
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-semibold ${st.className}`}
                            >
                              {st.label}
                            </span>
                          </div>
                          {story.firstSlideHeadline && (
                            <p className="text-xs text-[#78716C] truncate max-w-xl mt-0.5">
                              {story.firstSlideHeadline}
                            </p>
                          )}
                        </div>
                        <span className="text-[11px] text-[#78716C] shrink-0">
                          {datePrefix} {format(new Date(displayDate), 'MMM d, h:mm a')}
                        </span>
                      </div>

                      {/* Destination Chips */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {story.jobs.length > 0 ? (
                          story.jobs.map((job) => {
                            const label =
                              job.destination === 'instagram_story'
                                ? `Instagram Story${job.accountUsername ? ` @${job.accountUsername.replace(/^@/, '')}` : ''}`
                                : `Facebook Story${job.accountDisplayName ? ` · ${job.accountDisplayName}` : ''}`;
                            const cls =
                              job.status === 'published'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : job.status === 'failed'
                                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                                  : 'bg-[#FAF7F2] border-[#E8E0D4] text-[#57534E]';
                            return job.platformPermalink ? (
                              <a
                                key={job.id}
                                href={job.platformPermalink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium hover:underline ${cls}`}
                              >
                                <span>{label}</span>
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            ) : (
                              <span
                                key={job.id}
                                title={job.errorMessage || job.status}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium ${cls}`}
                              >
                                <span>{label}</span>
                                {job.status === 'failed' && <AlertTriangle className="w-2.5 h-2.5" />}
                              </span>
                            );
                          })
                        ) : story.destinations.length > 0 ? (
                          story.destinations.map((d) => (
                            <span
                              key={d}
                              className="inline-flex items-center px-2 py-0.5 rounded-full border border-[#E8E0D4] bg-[#FAF7F2] text-[10px] font-medium text-[#57534E]"
                            >
                              {d === 'instagram_story' ? 'Instagram Story' : 'Facebook Story'}
                            </span>
                          ))
                        ) : (
                          <span className="text-[10px] text-[#9A8C7E]">No destination selected yet</span>
                        )}
                      </div>
                    </div>

                    {/* Metrics Strip + Actions */}
                    <div className="pt-2.5 border-t border-[#F3EFE8] flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[#57534E] tabular-nums">
                        <span className="inline-flex items-center gap-1" title="Replies">
                          <MessageCircle className="w-3.5 h-3.5 text-[#C8613D]" />
                          <strong className="text-[#1A1612]">{story.metrics.replies}</strong> replies
                        </span>
                        <span className="inline-flex items-center gap-1" title="Emoji reactions">
                          <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                          <strong className="text-[#1A1612]">{story.metrics.reactions}</strong> reactions
                        </span>
                        <span className="inline-flex items-center gap-1" title="Hearts & likes">
                          <Heart className="w-3.5 h-3.5 text-rose-500" />
                          <strong className="text-[#1A1612]">{story.metrics.likes}</strong> likes
                        </span>
                        <span
                          className="inline-flex items-center gap-1"
                          title={
                            hasFbOnly
                              ? 'Facebook Stories API does not expose insights metrics'
                              : story.metrics.hasMetaInsights
                                ? 'Meta Story Insights snapshot'
                                : 'No Meta Insights snapshot yet'
                          }
                        >
                          <Eye className="w-3.5 h-3.5 text-blue-600" />
                          <strong className="text-[#1A1612]">
                            {story.metrics.views !== null ? formatCompact(story.metrics.views) : '—'}
                          </strong>{' '}
                          views
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {story.recentEvents.length > 0 && (
                          <button
                            type="button"
                            data-testid={`story-activity-toggle-${story.id}`}
                            onClick={() => setExpandedStoryId(isExpanded ? null : story.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-[#E8E0D4] bg-[#FAF7F2] text-[11px] font-semibold text-[#3D2B1F] hover:bg-[#F3EAD9] cursor-pointer"
                          >
                            <span>Activity ({story.recentEvents.length})</span>
                            {isExpanded ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                          </button>
                        )}

                        <Link
                          href={story.resumeUrl}
                          data-testid={`story-resume-link-${story.id}`}
                          className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-[11px] font-semibold transition-colors ${
                            story.status === 'draft' ||
                            story.status === 'ready' ||
                            story.status === 'failed'
                              ? 'bg-[#C8613D] text-white hover:bg-[#B25332]'
                              : 'bg-[#1A1612] text-white hover:bg-black'
                          }`}
                        >
                          <span>{getResumeLabel(story.status)}</span>
                        </Link>

                        <button
                          type="button"
                          onClick={() => handleDuplicate(story)}
                          disabled={duplicatingId === story.id}
                          title="Duplicate as new draft"
                          aria-label={`Duplicate ${story.title}`}
                          className="p-1.5 rounded-xl border border-[#E8E0D4] bg-[#FAF7F2] text-[#57534E] hover:text-[#1A1612] disabled:opacity-50 cursor-pointer"
                        >
                          {duplicatingId === story.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>

                        {confirmDeleteId === story.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDelete(story)}
                              disabled={deletingId === story.id}
                              className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[10px] font-bold hover:bg-rose-700 cursor-pointer"
                            >
                              {deletingId === story.id ? 'Deleting…' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-1.5 py-1 rounded-lg border border-[#E8E0D4] text-[10px] text-[#57534E] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(story.id)}
                            title="Delete story"
                            aria-label={`Delete ${story.title}`}
                            className="p-1.5 rounded-xl border border-[#E8E0D4] bg-[#FAF7F2] text-[#57534E] hover:text-rose-700 hover:border-rose-200 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Expandable Recent Replies / Reactions / Likes Activity */}
                {isExpanded && story.recentEvents.length > 0 && (
                  <div
                    data-testid={`story-activity-drawer-${story.id}`}
                    className="rounded-xl border border-[#E8E0D4] bg-[#FAF7F2]/70 p-3 space-y-2"
                  >
                    <div className="text-[11px] font-bold text-[#3D2B1F]">
                      Recent Story Replies, Reactions &amp; Likes
                    </div>
                    <div className="divide-y divide-[#E8E0D4]/70">
                      {story.recentEvents.map((ev) => (
                        <div key={ev.id} className="py-2 first:pt-0 last:pb-0 text-xs space-y-0.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-[#1A1612]">
                                {ev.senderUsername ? `@${ev.senderUsername.replace(/^@/, '')}` : 'Viewer'}
                              </span>
                              <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-white border border-[#E8E0D4] text-[#6E5A48]">
                                {ev.type}
                              </span>
                              {ev.sentiment && (
                                <span
                                  className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                    ev.sentiment === 'negative' || ev.sentiment === 'harmful'
                                      ? 'bg-rose-100 text-rose-800'
                                      : ev.sentiment === 'positive'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : 'bg-stone-100 text-stone-700'
                                  }`}
                                >
                                  {ev.sentiment}
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] text-[#78716C]">
                              {formatDistanceToNow(new Date(ev.timestamp), { addSuffix: true })}
                            </span>
                          </div>
                          <p className="text-[#3D2B1F]">{ev.text}</p>
                          {ev.aiReply && (
                            <p className="text-[11px] text-[#6E5A48]">
                              <strong>Auto-reply:</strong> {ev.aiReply}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
