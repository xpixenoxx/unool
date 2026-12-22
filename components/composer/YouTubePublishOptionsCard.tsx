'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  YOUTUBE_LIMITS,
  calculateYouTubeTagsLength,
  validateYouTubeOptions,
  type YouTubePrivacyStatus,
  type YouTubePublishOptions,
  type YouTubeVideoType,
} from '@/lib/platforms/youtube/options';

export interface YouTubeCategoryItem {
  id: string;
  title: string;
}

export interface YouTubePlaylistItem {
  id: string;
  title: string;
  itemCount: number;
  privacyStatus?: string;
}

export interface YouTubeCapabilitiesState {
  hasForceSslScope: boolean;
  canUploadCustomThumbnails: boolean | null;
  longUploadsStatus?: string | null;
  channelTitle?: string;
  channelId?: string;
}

export const DEFAULT_YOUTUBE_PUBLISH_OPTIONS: YouTubePublishOptions = {
  videoType: 'standard',
  title: '',
  description: '',
  selfDeclaredMadeForKids: null,
  privacyStatus: 'public',
  categoryId: '',
  tags: [],
  playlistIds: [],
  thumbnailUrl: undefined,
  notifySubscribers: true,
  containsSyntheticMedia: null,
  publishAt: undefined,
  firstComment: '',
};

interface YouTubePublishOptionsCardProps {
  workspaceId: string;
  connectionId?: string;
  value: YouTubePublishOptions;
  onChange: (next: YouTubePublishOptions) => void;
  fallbackText?: string;
}

function isoToLocalInputValue(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function YouTubePublishOptionsCard({
  workspaceId,
  connectionId,
  value,
  onChange,
  fallbackText,
}: YouTubePublishOptionsCardProps) {
  const uid = useId();
  const thumbInputRef = useRef<HTMLInputElement | null>(null);

  const [expanded, setExpanded] = useState(true);
  const [categories, setCategories] = useState<YouTubeCategoryItem[]>([]);
  const [playlists, setPlaylists] = useState<YouTubePlaylistItem[]>([]);
  const [capabilities, setCapabilities] = useState<YouTubeCapabilitiesState | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  const [tagInput, setTagInput] = useState('');
  const [playlistSearch, setPlaylistSearch] = useState('');
  const [uploadingThumb, setUploadingThumb] = useState(false);
  const [thumbPreviewAspect, setThumbPreviewAspect] = useState<'16:9' | '9:16'>(
    value.videoType === 'shorts' ? '9:16' : '16:9'
  );
  const [scheduleMode, setScheduleMode] = useState<'now' | 'later'>(
    value.publishAt ? 'later' : 'now'
  );
  const [localScheduleInput, setLocalScheduleInput] = useState(
    isoToLocalInputValue(value.publishAt)
  );

  const localTimezone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
    } catch {
      return 'Local';
    }
  }, []);

  const fetchMetadata = useCallback(async () => {
    if (!workspaceId) return;
    setLoadingMeta(true);
    setMetaError(null);
    try {
      const params = new URLSearchParams({ workspaceId });
      if (connectionId) params.set('connectionId', connectionId);
      const res = await fetch(`/api/youtube/metadata?${params.toString()}`, {
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMetaError(
          data?.code === 'TOKEN_EXPIRED'
            ? 'YouTube session expired. Please reconnect your channel in Channels.'
            : data?.error || 'Could not load YouTube categories and playlists.'
        );
        return;
      }
      setCategories(Array.isArray(data.categories) ? data.categories : []);
      setPlaylists(Array.isArray(data.playlists) ? data.playlists : []);
      setCapabilities(data.capabilities || null);
      setWarnings(Array.isArray(data.warnings) ? data.warnings : []);
    } catch {
      setMetaError('Could not load YouTube metadata.');
    } finally {
      setLoadingMeta(false);
    }
  }, [workspaceId, connectionId]);

  useEffect(() => {
    fetchMetadata();
  }, [fetchMetadata]);

  useEffect(() => {
    setThumbPreviewAspect(value.videoType === 'shorts' ? '9:16' : '16:9');
  }, [value.videoType]);

  const tags = value.tags || [];
  const tagsLength = calculateYouTubeTagsLength(tags);
  const titleText = value.title ?? '';
  const descText = value.description ?? '';
  const commentText = value.firstComment ?? '';
  const selectedPlaylistIds = value.playlistIds || [];

  const filteredPlaylists = useMemo(() => {
    const q = playlistSearch.trim().toLowerCase();
    if (!q) return playlists;
    return playlists.filter((p) => p.title.toLowerCase().includes(q));
  }, [playlists, playlistSearch]);

  const validation = useMemo(
    () =>
      validateYouTubeOptions(value, {
        requireExplicitAudience: true,
        fallbackText,
      }),
    [value, fallbackText]
  );

  const patch = (partial: Partial<YouTubePublishOptions>) => {
    onChange({ ...value, ...partial });
  };

  const handleAddTags = () => {
    const rawParts = tagInput
      .split(',')
      .map((s) => s.replace(/[<>]/g, '').trim())
      .filter(Boolean);
    if (rawParts.length === 0) return;

    const existingKeys = new Set(tags.map((t) => t.toLowerCase()));
    const next = [...tags];
    for (const part of rawParts) {
      if (existingKeys.has(part.toLowerCase())) continue;
      const candidate = [...next, part];
      if (calculateYouTubeTagsLength(candidate) > YOUTUBE_LIMITS.maxTagsChars) {
        toast.error(`Adding "${part}" exceeds YouTube's ${YOUTUBE_LIMITS.maxTagsChars}-character tag limit.`);
        break;
      }
      existingKeys.add(part.toLowerCase());
      next.push(part);
    }
    patch({ tags: next });
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    patch({ tags: tags.filter((t) => t !== tagToRemove) });
  };

  const togglePlaylist = (id: string) => {
    const next = selectedPlaylistIds.includes(id)
      ? selectedPlaylistIds.filter((x) => x !== id)
      : [...selectedPlaylistIds, id].slice(0, YOUTUBE_LIMITS.maxPlaylists);
    patch({ playlistIds: next });
  };

  const handleThumbnailUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const mime = file.type.toLowerCase();
    if (mime !== 'image/jpeg' && mime !== 'image/png') {
      toast.error('YouTube thumbnails must be JPEG or PNG images.');
      return;
    }
    if (file.size > YOUTUBE_LIMITS.maxThumbnailBytes) {
      toast.error('Thumbnail exceeds YouTube\'s 50 MB size limit.');
      return;
    }

    setUploadingThumb(true);
    try {
      const res = await fetch('/api/composer/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          filename: file.name,
          contentType: mime,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.signedUrl || !data.url) {
        throw new Error(data?.error || 'Failed to prepare thumbnail upload.');
      }

      const putRes = await fetch(data.signedUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mime },
        body: file,
      });
      if (!putRes.ok) {
        throw new Error('Failed to upload thumbnail image to storage.');
      }

      patch({ thumbnailUrl: String(data.url) });
      toast.success('YouTube thumbnail ready!');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Thumbnail upload failed.');
    } finally {
      setUploadingThumb(false);
    }
  };

  const effectivePrivacy: YouTubePrivacyStatus =
    scheduleMode === 'later' ? 'private' : value.privacyStatus || 'public';

  return (
    <div className="rounded-2xl border border-[#E4D9C8] bg-[#FFFDF9] p-4 space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 text-left cursor-pointer"
        >
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[#FF0000]/10 text-[#CC0000] text-xs font-black">
            ▶
          </span>
          <div>
            <div className="text-xs font-bold text-[#231C16]">
              YouTube Video &amp; Shorts Settings
              {capabilities?.channelTitle ? ` · ${capabilities.channelTitle}` : ''}
            </div>
            <p className="text-[11px] text-[#6E5A48]">
              Metadata, audience, privacy, playlists, thumbnail, scheduling &amp; first comment.
            </p>
          </div>
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-[#7A6B60]" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#7A6B60]" />
          )}
        </button>

        <button
          type="button"
          onClick={fetchMetadata}
          disabled={loadingMeta}
          className="inline-flex items-center gap-1 rounded-lg border border-[#DDD2C0] bg-white px-2 py-1 text-[11px] font-semibold text-[#3D2B1F] hover:bg-[#F3ECE2] disabled:opacity-50 cursor-pointer"
          title="Refresh YouTube categories and playlists"
        >
          {loadingMeta ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
          <span>Refresh</span>
        </button>
      </div>

      {metaError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-800">
          {metaError}
        </div>
      )}

      {warnings.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 space-y-1">
          {warnings.map((w, i) => (
            <p key={i} className="flex items-start gap-1.5 leading-snug">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
              <span>{w}</span>
            </p>
          ))}
        </div>
      )}

      {expanded && (
        <div className="space-y-4 pt-2 border-t border-[#EFE8DC]">
          {/* Section 1 — Video */}
          <div className="space-y-2.5">
            <h5 className="text-[11px] font-bold uppercase tracking-wider text-[#6B5744]">
              1. Video Details
            </h5>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-[#E5DFD5] bg-[#FAF6F0] p-0.5">
                {(['standard', 'shorts'] as YouTubeVideoType[]).map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => patch({ videoType: type })}
                    className={`rounded-lg px-3 py-1 text-[11px] font-semibold transition cursor-pointer ${
                      (value.videoType || 'standard') === type
                        ? 'bg-white text-[#231C16] shadow-2xs'
                        : 'text-[#6E5A48] hover:text-[#231C16]'
                    }`}
                  >
                    {type === 'standard' ? 'Standard Video' : 'YouTube Shorts'}
                  </button>
                ))}
              </div>
              {value.videoType === 'shorts' && (
                <span className="text-[10px] text-[#7A6B60]">
                  Same upload API — YouTube classifies Shorts automatically (vertical/square video, ≤3 min).
                </span>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor={`${uid}-title`} className="text-[11px] font-semibold text-[#3D2B1F]">
                  Video Title
                </label>
                <span
                  className={`text-[10px] font-mono ${
                    titleText.length > YOUTUBE_LIMITS.maxTitleChars ? 'text-red-600 font-bold' : 'text-[#7A6B60]'
                  }`}
                >
                  {titleText.length}/{YOUTUBE_LIMITS.maxTitleChars}
                </span>
              </div>
              <input
                id={`${uid}-title`}
                type="text"
                value={titleText}
                onChange={(e) => patch({ title: e.target.value })}
                placeholder="Enter a compelling YouTube video title"
                className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
              />
              {validation.errors.title && titleText.length > 0 && (
                <p className="mt-0.5 text-[10px] text-red-600">{validation.errors.title}</p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor={`${uid}-desc`} className="text-[11px] font-semibold text-[#3D2B1F]">
                  Description
                </label>
                <span
                  className={`text-[10px] font-mono ${
                    descText.length > YOUTUBE_LIMITS.maxDescriptionChars ? 'text-red-600 font-bold' : 'text-[#7A6B60]'
                  }`}
                >
                  {descText.length}/{YOUTUBE_LIMITS.maxDescriptionChars}
                </span>
              </div>
              <textarea
                id={`${uid}-desc`}
                rows={3}
                value={descText}
                onChange={(e) => patch({ description: e.target.value })}
                placeholder="Describe your video (line breaks and URLs are preserved)"
                className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
              />
            </div>
          </div>

          {/* Section 2 — Audience & Visibility */}
          <div className="space-y-2.5 pt-3 border-t border-[#EFE8DC]">
            <h5 className="text-[11px] font-bold uppercase tracking-wider text-[#6B5744]">
              2. Audience &amp; Visibility
            </h5>

            {/* Made for Kids (explicit choice required) */}
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-[#3D2B1F]">
                  Audience (COPPA) — Made for Kids?
                </span>
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-900">
                  Required
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-[11px] cursor-pointer">
                  <input
                    type="radio"
                    name={`${uid}-kids`}
                    checked={value.selfDeclaredMadeForKids === true}
                    onChange={() => patch({ selfDeclaredMadeForKids: true })}
                    className="accent-[#CC0000]"
                  />
                  <span>Yes, it&apos;s Made for Kids</span>
                </label>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-[11px] cursor-pointer">
                  <input
                    type="radio"
                    name={`${uid}-kids`}
                    checked={value.selfDeclaredMadeForKids === false}
                    onChange={() => patch({ selfDeclaredMadeForKids: false })}
                    className="accent-[#CC0000]"
                  />
                  <span>No, it&apos;s Not Made for Kids</span>
                </label>
              </div>
              {validation.errors.selfDeclaredMadeForKids && (
                <p className="text-[10px] text-amber-800">{validation.errors.selfDeclaredMadeForKids}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Privacy */}
              <div>
                <label htmlFor={`${uid}-privacy`} className="block text-[11px] font-semibold text-[#3D2B1F] mb-1">
                  Privacy Status
                </label>
                <select
                  id={`${uid}-privacy`}
                  value={effectivePrivacy}
                  disabled={scheduleMode === 'later'}
                  onChange={(e) => patch({ privacyStatus: e.target.value as YouTubePrivacyStatus })}
                  className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16] disabled:bg-[#F5F1EB]"
                >
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="private">Private</option>
                </select>
                {scheduleMode === 'later' && (
                  <p className="mt-0.5 text-[10px] text-[#7A6B60]">
                    YouTube requires Private status when scheduling via <code>publishAt</code>.
                  </p>
                )}
              </div>

              {/* Category */}
              <div>
                <label htmlFor={`${uid}-category`} className="block text-[11px] font-semibold text-[#3D2B1F] mb-1">
                  Category
                </label>
                <select
                  id={`${uid}-category`}
                  value={value.categoryId || ''}
                  onChange={(e) => patch({ categoryId: e.target.value || undefined })}
                  className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
                >
                  <option value="">
                    {loadingMeta ? 'Loading categories…' : 'Default (Channel choice)'}
                  </option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Section 3 — Additional Metadata */}
          <div className="space-y-3 pt-3 border-t border-[#EFE8DC]">
            <h5 className="text-[11px] font-bold uppercase tracking-wider text-[#6B5744]">
              3. Tags, Playlists &amp; Disclosures
            </h5>

            {/* Tags */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor={`${uid}-tags`} className="text-[11px] font-semibold text-[#3D2B1F]">
                  Video Tags
                </label>
                <span
                  className={`text-[10px] font-mono ${
                    tagsLength > YOUTUBE_LIMITS.maxTagsChars ? 'text-red-600 font-bold' : 'text-[#7A6B60]'
                  }`}
                >
                  {tagsLength}/{YOUTUBE_LIMITS.maxTagsChars}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  id={`${uid}-tags`}
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      handleAddTags();
                    }
                  }}
                  placeholder="Type tag(s) separated by commas and press Enter"
                  className="flex-1 min-w-0 rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
                />
                <button
                  type="button"
                  onClick={handleAddTags}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#231C16] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-black cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  Add
                </button>
              </div>
              {tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {tags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full border border-[#DDD2C0] bg-white px-2.5 py-0.5 text-[11px] text-[#231C16]"
                    >
                      {tag}
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(tag)}
                        aria-label={`Remove tag ${tag}`}
                        className="text-[#7A6B60] hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Playlists */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#3D2B1F]">
                  Add to Playlists ({selectedPlaylistIds.length} selected)
                </span>
                {capabilities && !capabilities.hasForceSslScope && (
                  <span className="text-[10px] font-semibold text-amber-800">
                    Reconnect required for writes
                  </span>
                )}
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#7A6B60] absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={playlistSearch}
                  onChange={(e) => setPlaylistSearch(e.target.value)}
                  placeholder="Search your YouTube playlists…"
                  className="w-full rounded-lg border border-[#DDD2C0] bg-white pl-8 pr-2.5 py-1.5 text-xs text-[#231C16]"
                />
              </div>
              <div className="max-h-32 overflow-y-auto rounded-lg border border-[#E8E0D4] bg-white divide-y divide-[#F3EDE4]">
                {filteredPlaylists.length === 0 ? (
                  <p className="p-2 text-[11px] text-[#7A6B60]">
                    {loadingMeta ? 'Loading playlists…' : 'No playlists found on this channel.'}
                  </p>
                ) : (
                  filteredPlaylists.map((pl) => {
                    const checked = selectedPlaylistIds.includes(pl.id);
                    return (
                      <label
                        key={pl.id}
                        className="flex items-center gap-2 px-2.5 py-1.5 text-[11px] hover:bg-[#FAF7F2] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePlaylist(pl.id)}
                          className="accent-[#CC0000]"
                        />
                        <span className="flex-1 truncate font-medium text-[#231C16]">{pl.title}</span>
                        <span className="text-[10px] text-[#7A6B60]">{pl.itemCount} videos</span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            {/* Notify Subscribers */}
            <label className="flex items-center gap-2 rounded-lg border border-[#E8E0D4] bg-white px-3 py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={value.notifySubscribers !== false}
                onChange={(e) => patch({ notifySubscribers: e.target.checked })}
                className="accent-[#CC0000] h-3.5 w-3.5"
              />
              <Bell className="w-3.5 h-3.5 text-[#6E5A48]" />
              <span className="text-[11px] font-semibold text-[#231C16]">
                Notify subscribers when published
              </span>
            </label>

            {/* AI / Altered or Synthetic Content Disclosure */}
            <div className="rounded-lg border border-[#E8E0D4] bg-[#FAF6F0] p-2.5 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#231C16]">
                <Sparkles className="w-3.5 h-3.5 text-[#C8613D]" />
                <span>Does this video contain realistic altered or synthetic content?</span>
              </div>
              <p className="text-[10px] text-[#6E5A48] leading-snug">
                Declare realistic fabricated scenes or altered depictions of real people, places, or events (never auto-enabled for ordinary editing or AI captions).
              </p>
              <div className="flex flex-wrap gap-2">
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1 text-[11px] cursor-pointer">
                  <input
                    type="radio"
                    name={`${uid}-synthetic`}
                    checked={value.containsSyntheticMedia === true}
                    onChange={() => patch({ containsSyntheticMedia: true })}
                    className="accent-[#CC0000]"
                  />
                  <span>Yes</span>
                </label>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1 text-[11px] cursor-pointer">
                  <input
                    type="radio"
                    name={`${uid}-synthetic`}
                    checked={value.containsSyntheticMedia === false}
                    onChange={() => patch({ containsSyntheticMedia: false })}
                    className="accent-[#CC0000]"
                  />
                  <span>No</span>
                </label>
              </div>
            </div>
          </div>

          {/* Section 4 — Custom Thumbnail */}
          <div className="space-y-2.5 pt-3 border-t border-[#EFE8DC]">
            <div className="flex items-center justify-between gap-2">
              <h5 className="text-[11px] font-bold uppercase tracking-wider text-[#6B5744]">
                4. Custom Thumbnail
              </h5>
              <div className="inline-flex rounded-lg border border-[#E5DFD5] bg-[#FAF6F0] p-0.5 text-[10px]">
                {(['16:9', '9:16'] as const).map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() => setThumbPreviewAspect(ratio)}
                    className={`rounded px-2 py-0.5 font-semibold cursor-pointer ${
                      thumbPreviewAspect === ratio ? 'bg-white text-[#231C16] shadow-2xs' : 'text-[#6E5A48]'
                    }`}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            {capabilities?.canUploadCustomThumbnails === false && (
              <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                Your YouTube channel may need phone verification in YouTube Studio before custom thumbnails are accepted.
              </p>
            )}

            <input
              ref={thumbInputRef}
              type="file"
              accept="image/jpeg,image/png"
              onChange={handleThumbnailUpload}
              className="hidden"
              aria-label="Upload YouTube custom thumbnail"
            />

            <div className="flex flex-wrap items-start gap-3">
              <div className="flex-1 min-w-[200px] space-y-1.5">
                <button
                  type="button"
                  disabled={uploadingThumb}
                  onClick={() => thumbInputRef.current?.click()}
                  className="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-[#D3C3AA] bg-white px-3 py-3 text-xs font-semibold text-[#3D2B1F] hover:border-[#CC0000] cursor-pointer disabled:opacity-60"
                >
                  {uploadingThumb ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#CC0000]" />
                  ) : (
                    <Upload className="w-4 h-4 text-[#CC0000]" />
                  )}
                  <span>{value.thumbnailUrl ? 'Replace Thumbnail' : 'Upload Thumbnail (JPEG/PNG)'}</span>
                </button>
                {value.thumbnailUrl && (
                  <button
                    type="button"
                    onClick={() => patch({ thumbnailUrl: undefined })}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 hover:underline cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    Remove Thumbnail
                  </button>
                )}
                <p className="text-[10px] text-[#7A6B60]">
                  Applied via <code>thumbnails.set</code> after upload (for Shorts, waits until processing finishes). Max 50 MB.
                </p>
              </div>

              {value.thumbnailUrl && (
                <div
                  className={`rounded-xl overflow-hidden border border-[#DDD2C0] bg-black shrink-0 ${
                    thumbPreviewAspect === '9:16' ? 'w-20 aspect-[9/16]' : 'w-36 aspect-video'
                  }`}
                >
                  <img
                    src={value.thumbnailUrl}
                    alt="YouTube custom thumbnail preview"
                    className="w-full h-full object-cover"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Section 5 — Native YouTube Scheduling */}
          <div className="space-y-2 pt-3 border-t border-[#EFE8DC]">
            <h5 className="text-[11px] font-bold uppercase tracking-wider text-[#6B5744] flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5" />
              5. Scheduling (Native YouTube)
            </h5>
            <div className="inline-flex rounded-xl border border-[#E5DFD5] bg-[#FAF6F0] p-0.5">
              <button
                type="button"
                onClick={() => {
                  setScheduleMode('now');
                  setLocalScheduleInput('');
                  patch({ publishAt: undefined });
                }}
                className={`rounded-lg px-3 py-1 text-[11px] font-semibold cursor-pointer ${
                  scheduleMode === 'now' ? 'bg-white text-[#231C16] shadow-2xs' : 'text-[#6E5A48]'
                }`}
              >
                Publish Immediately
              </button>
              <button
                type="button"
                onClick={() => {
                  setScheduleMode('later');
                  patch({ privacyStatus: 'private' });
                }}
                className={`rounded-lg px-3 py-1 text-[11px] font-semibold cursor-pointer ${
                  scheduleMode === 'later' ? 'bg-white text-[#231C16] shadow-2xs' : 'text-[#6E5A48]'
                }`}
              >
                Schedule on YouTube
              </button>
            </div>

            {scheduleMode === 'later' && (
              <div className="space-y-1">
                <input
                  type="datetime-local"
                  value={localScheduleInput}
                  onChange={(e) => {
                    setLocalScheduleInput(e.target.value);
                    const parsed = e.target.value ? new Date(e.target.value) : null;
                    patch({
                      privacyStatus: 'private',
                      publishAt:
                        parsed && !Number.isNaN(parsed.getTime())
                          ? parsed.toISOString()
                          : undefined,
                    });
                  }}
                  aria-label="YouTube scheduled publish date and time"
                  className="rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
                />
                <p className="text-[10px] text-[#7A6B60]">
                  Timezone: {localTimezone}. Uploaded as <code>private</code> with native <code>status.publishAt</code>.
                </p>
                {validation.errors.publishAt && (
                  <p className="text-[10px] text-red-600">{validation.errors.publishAt}</p>
                )}
              </div>
            )}
          </div>

          {/* Section 6 — First Comment */}
          <div className="space-y-1.5 pt-3 border-t border-[#EFE8DC]">
            <div className="flex items-center justify-between">
              <label
                htmlFor={`${uid}-comment`}
                className="text-[11px] font-bold uppercase tracking-wider text-[#6B5744] flex items-center gap-1.5"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                6. First Comment (Optional)
              </label>
              <span
                className={`text-[10px] font-mono ${
                  commentText.length > YOUTUBE_LIMITS.maxFirstCommentChars
                    ? 'text-red-600 font-bold'
                    : 'text-[#7A6B60]'
                }`}
              >
                {commentText.length}/{YOUTUBE_LIMITS.maxFirstCommentChars}
              </span>
            </div>
            <textarea
              id={`${uid}-comment`}
              rows={2}
              value={commentText}
              onChange={(e) => patch({ firstComment: e.target.value })}
              placeholder="Automatically posted as a top-level comment after upload via commentThreads.insert"
              className="w-full rounded-lg border border-[#DDD2C0] bg-white px-2.5 py-1.5 text-xs text-[#231C16]"
            />
            <p
              data-testid="youtube-pin-limitation-note"
              className="text-[10px] leading-snug text-[#8A6D4B]"
            >
              Posted automatically after upload via YouTube&apos;s comment API. Pinning isn&apos;t
              supported by YouTube Data API v3 — use the{' '}
              <strong className="font-semibold">Open on YouTube to Pin</strong> link after
              publishing to pin it in one tap.
            </p>
          </div>

          {/* Pre-publish Summary */}
          <div className="rounded-xl border border-[#E8E0D4] bg-[#FAF6F0] px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#5C4B3E]">
            <span><strong>Type:</strong> {value.videoType === 'shorts' ? 'Shorts' : 'Standard'}</span>
            <span><strong>Privacy:</strong> {effectivePrivacy}</span>
            <span>
              <strong>Kids:</strong>{' '}
              {value.selfDeclaredMadeForKids === true
                ? 'Yes'
                : value.selfDeclaredMadeForKids === false
                  ? 'No'
                  : 'Unset (required)'}
            </span>
            <span><strong>Notify:</strong> {value.notifySubscribers !== false ? 'On' : 'Off'}</span>
            <span><strong>Tags:</strong> {tags.length}</span>
            <span><strong>Playlists:</strong> {selectedPlaylistIds.length}</span>
            <span><strong>Thumbnail:</strong> {value.thumbnailUrl ? 'Custom' : 'Auto'}</span>
            {value.firstComment?.trim() && <span><strong>First comment:</strong> Ready</span>}
          </div>
        </div>
      )}
    </div>
  );
}
