export type YouTubeVideoType = 'standard' | 'shorts';
export type YouTubePrivacyStatus = 'public' | 'unlisted' | 'private';

export interface YouTubePublishOptions {
  /** UI/routing hint only — YouTube itself decides Shorts eligibility */
  videoType?: YouTubeVideoType;
  /** Video title (max 100 chars) */
  title?: string;
  /** Video description (max 5,000 chars, preserves line breaks) */
  description?: string;
  /** Explicit audience choice mapped to `status.selfDeclaredMadeForKids` */
  selfDeclaredMadeForKids?: boolean | null;
  /** Explicit privacy mapped to `status.privacyStatus` */
  privacyStatus?: YouTubePrivacyStatus;
  /** YouTube category ID returned by `videoCategories.list` */
  categoryId?: string;
  /** Video tags mapped to `snippet.tags` (max 500 total chars per YouTube rules) */
  tags?: string[];
  /** Existing YouTube playlist IDs to assign via `playlistItems.insert` */
  playlistIds?: string[];
  /** Public HTTP(S) URL of JPEG/PNG custom thumbnail (uploaded via `thumbnails.set`) */
  thumbnailUrl?: string;
  /** Mapped to `notifySubscribers` query parameter on `videos.insert` */
  notifySubscribers?: boolean;
  /** Explicit altered/synthetic content choice mapped to `status.containsSyntheticMedia` */
  containsSyntheticMedia?: boolean | null;
  /** ISO-8601 future timestamp for native YouTube `status.publishAt` (requires `private`) */
  publishAt?: string;
  /** Optional top-level comment posted via `commentThreads.insert` after upload */
  firstComment?: string;
}

export type YouTubeTaskState = 'pending' | 'processing' | 'completed' | 'failed' | 'skipped';

export interface YouTubePlaylistTaskResult {
  playlistId: string;
  status: YouTubeTaskState;
  itemId?: string;
  error?: string;
}

export interface YouTubeExecutionState {
  videoId?: string;
  videoUrl?: string;
  upload: {
    status: YouTubeTaskState;
    error?: string;
    completedAt?: string;
  };
  processing: {
    status: 'unknown' | 'processing' | 'succeeded' | 'failed' | 'terminated';
    progress?: number;
    failureReason?: string;
    checkedAt?: string;
  };
  thumbnail: {
    status: YouTubeTaskState;
    error?: string;
    updatedAt?: string;
  };
  playlists: {
    status: YouTubeTaskState;
    items: YouTubePlaylistTaskResult[];
    error?: string;
    updatedAt?: string;
  };
  firstComment: {
    status: YouTubeTaskState;
    commentId?: string;
    error?: string;
    updatedAt?: string;
  };
  updatedAt: string;
}

export const YOUTUBE_LIMITS = {
  maxTitleChars: 100,
  maxDescriptionChars: 5000,
  maxTagsChars: 500,
  maxPlaylists: 20,
  maxFirstCommentChars: 10000,
  maxThumbnailBytes: 50 * 1024 * 1024, // 50 MB per official YouTube Data API docs
} as const;

const MAX_URL_LENGTH = 2048;

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Calculates total tag length using YouTube's documented counting rule:
 * tags containing whitespace are wrapped in quotes, and all tags are joined by commas.
 */
export function calculateYouTubeTagsLength(tags: string[]): number {
  const cleaned = tags.map((t) => t.trim()).filter(Boolean);
  if (cleaned.length === 0) return 0;
  return cleaned
    .map((t) => (/\s/.test(t) ? `"${t}"` : t))
    .join(',')
    .length;
}

/**
 * Normalizes a tag list: trims, removes angle brackets, deduplicates case-insensitively.
 */
export function normalizeYouTubeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/[<>]/g, '').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

/**
 * Sanitizes optional YouTube publish options from client requests or DB records.
 * Preserves explicit `false` booleans (`selfDeclaredMadeForKids`, `notifySubscribers`,
 * `containsSyntheticMedia`) and strips invalid URLs or malformed timestamps.
 */
export function sanitizeYouTubeOptions(raw: unknown): YouTubePublishOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const input = raw as Record<string, unknown>;
  const out: YouTubePublishOptions = {};

  if (input.videoType === 'standard' || input.videoType === 'shorts') {
    out.videoType = input.videoType;
  }

  if (typeof input.title === 'string') {
    const trimmed = input.title.trim();
    if (trimmed) out.title = trimmed.slice(0, YOUTUBE_LIMITS.maxTitleChars);
  }

  if (typeof input.description === 'string') {
    // Preserve line breaks inside description; trim only trailing spaces/CR artifacts
    const normalized = input.description.replace(/\r\n/g, '\n');
    if (normalized.trim().length > 0) {
      out.description = normalized.slice(0, YOUTUBE_LIMITS.maxDescriptionChars);
    }
  }

  if (typeof input.selfDeclaredMadeForKids === 'boolean') {
    out.selfDeclaredMadeForKids = input.selfDeclaredMadeForKids;
  } else if (input.selfDeclaredMadeForKids === null) {
    out.selfDeclaredMadeForKids = null;
  }

  if (
    input.privacyStatus === 'public' ||
    input.privacyStatus === 'unlisted' ||
    input.privacyStatus === 'private'
  ) {
    out.privacyStatus = input.privacyStatus;
  }

  if (typeof input.categoryId === 'string' && /^[0-9]+$/.test(input.categoryId.trim())) {
    out.categoryId = input.categoryId.trim();
  }

  const tags = normalizeYouTubeTags(input.tags);
  if (tags.length > 0) {
    out.tags = tags;
  }

  if (Array.isArray(input.playlistIds)) {
    const ids = Array.from(
      new Set(
        input.playlistIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim())
      )
    ).slice(0, YOUTUBE_LIMITS.maxPlaylists);
    if (ids.length > 0) out.playlistIds = ids;
  }

  if (typeof input.thumbnailUrl === 'string' && input.thumbnailUrl.trim()) {
    const trimmedUrl = input.thumbnailUrl.trim().slice(0, MAX_URL_LENGTH);
    if (isValidHttpUrl(trimmedUrl)) {
      out.thumbnailUrl = trimmedUrl;
    }
  }

  if (typeof input.notifySubscribers === 'boolean') {
    out.notifySubscribers = input.notifySubscribers;
  }

  if (typeof input.containsSyntheticMedia === 'boolean') {
    out.containsSyntheticMedia = input.containsSyntheticMedia;
  } else if (input.containsSyntheticMedia === null) {
    out.containsSyntheticMedia = null;
  }

  if (typeof input.publishAt === 'string' && input.publishAt.trim()) {
    const parsedMs = Date.parse(input.publishAt.trim());
    if (Number.isFinite(parsedMs)) {
      out.publishAt = new Date(parsedMs).toISOString();
    }
  }

  if (typeof input.firstComment === 'string') {
    const normalized = input.firstComment.replace(/\r\n/g, '\n');
    if (normalized.trim().length > 0) {
      out.firstComment = normalized.slice(0, YOUTUBE_LIMITS.maxFirstCommentChars);
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Validates YouTube publishing options prior to upload or scheduling.
 */
export function validateYouTubeOptions(
  raw: YouTubePublishOptions | undefined,
  config?: { requireExplicitAudience?: boolean; fallbackText?: string }
): { valid: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const opts = raw || {};

  const effectiveTitle = (opts.title ?? '').trim() || (config?.fallbackText ?? '').trim();
  if (opts.title && opts.title.length > YOUTUBE_LIMITS.maxTitleChars) {
    errors.title = `Title must be ${YOUTUBE_LIMITS.maxTitleChars} characters or fewer (${opts.title.length}/${YOUTUBE_LIMITS.maxTitleChars}).`;
  } else if (!effectiveTitle) {
    errors.title = 'Enter a video title before publishing to YouTube.';
  }

  if (opts.description && opts.description.length > YOUTUBE_LIMITS.maxDescriptionChars) {
    errors.description = `Description must be ${YOUTUBE_LIMITS.maxDescriptionChars} characters or fewer.`;
  }

  if (config?.requireExplicitAudience && typeof opts.selfDeclaredMadeForKids !== 'boolean') {
    errors.selfDeclaredMadeForKids =
      'Select whether this video is Made for Kids or Not Made for Kids.';
  }

  if (opts.tags && opts.tags.length > 0) {
    const tagsLen = calculateYouTubeTagsLength(opts.tags);
    if (tagsLen > YOUTUBE_LIMITS.maxTagsChars) {
      errors.tags = `Combined tag length (${tagsLen}) exceeds YouTube's ${YOUTUBE_LIMITS.maxTagsChars}-character limit.`;
    }
  }

  if (opts.publishAt) {
    const ms = Date.parse(opts.publishAt);
    if (!Number.isFinite(ms)) {
      errors.publishAt = 'Enter a valid scheduled date and time.';
    } else if (ms <= Date.now()) {
      errors.publishAt = 'Scheduled publish time must be in the future.';
    }
  }

  if (opts.thumbnailUrl && !isValidHttpUrl(opts.thumbnailUrl)) {
    errors.thumbnailUrl = 'Custom thumbnail URL must be a valid HTTP(S) address.';
  }

  if (opts.firstComment && opts.firstComment.length > YOUTUBE_LIMITS.maxFirstCommentChars) {
    errors.firstComment = `First comment must be ${YOUTUBE_LIMITS.maxFirstCommentChars} characters or fewer.`;
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export function createInitialYouTubeExecution(
  options?: YouTubePublishOptions
): YouTubeExecutionState {
  const now = new Date().toISOString();
  const hasThumbnail = Boolean(options?.thumbnailUrl);
  const playlistIds = options?.playlistIds || [];
  const hasComment = Boolean(options?.firstComment?.trim());

  return {
    upload: { status: 'pending' },
    processing: { status: 'unknown' },
    thumbnail: { status: hasThumbnail ? 'pending' : 'skipped' },
    playlists: {
      status: playlistIds.length > 0 ? 'pending' : 'skipped',
      items: playlistIds.map((playlistId) => ({ playlistId, status: 'pending' })),
    },
    firstComment: { status: hasComment ? 'pending' : 'skipped' },
    updatedAt: now,
  };
}
