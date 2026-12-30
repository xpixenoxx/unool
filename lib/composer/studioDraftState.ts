import type { VideoCoverOptions } from '@/lib/platforms/adapter';
import { sanitizeVideoCoverOptions } from '@/lib/platforms/videoCoverOptions';
import {
  sanitizeYouTubeOptions,
  type YouTubePublishOptions,
} from '@/lib/platforms/youtube/options';
import {
  sanitizeRedditOptions,
  type RedditPublishOptions,
} from '@/lib/platforms/reddit/options';
import { sanitizeInstagramFirstComment } from '@/lib/platforms/instagram/firstComment';

export interface StudioDraftPinterestState {
  boardId: string;
  title: string;
  link: string;
  altText: string;
}

export interface StudioDraftAutoDmState {
  enabled: boolean;
  keywords: string;
  dmMessage: string;
  dmCtaUrl: string;
  requireFollow: boolean;
  captureEmail: boolean;
  capturePhone: boolean;
}

export interface StudioDraftSnapshot {
  version: 1;
  mode: 'ai' | 'quick';
  sourceContent?: string;
  quickContent?: string;
  selectedConnectionIds: string[];
  activeTab?: string;
  previewPlatform?: string;
  personalizeWithProfile?: boolean;
  instagramFirstComment?: string;
  pinterestOptions?: StudioDraftPinterestState;
  youtubeOptions?: YouTubePublishOptions;
  redditOptions?: RedditPublishOptions;
  videoCover?: VideoCoverOptions;
  studioAutoDmRule?: StudioDraftAutoDmState;
  attachedBrandSlug?: string | null;
  attachedBrandUrl?: string | null;
  scheduleDate?: string;
  scheduleStrategy?: 'cascading' | 'simultaneous';
}

const LOCAL_STORAGE_PREFIX = 'unool_studio_draft_state_v1:';

function clampString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.slice(0, maxLen);
}

/**
 * Preserves partially typed draft Pinterest fields (including incomplete URLs while editing).
 */
function sanitizeDraftPinterestOptions(raw: unknown): StudioDraftPinterestState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  const boardId = typeof input.boardId === 'string' ? input.boardId.trim().slice(0, 128) : '';
  const title = typeof input.title === 'string' ? input.title.slice(0, 100) : '';
  const link = typeof input.link === 'string' ? input.link.trim().slice(0, 2048) : '';
  const altText = typeof input.altText === 'string' ? input.altText.slice(0, 500) : '';
  if (!boardId && !title && !link && !altText) return undefined;
  return { boardId, title, link, altText };
}

function sanitizeDraftAutoDmRule(raw: unknown): StudioDraftAutoDmState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  return {
    enabled: input.enabled === true,
    keywords: typeof input.keywords === 'string' ? input.keywords.slice(0, 500) : '',
    dmMessage: typeof input.dmMessage === 'string' ? input.dmMessage.slice(0, 1000) : '',
    dmCtaUrl: typeof input.dmCtaUrl === 'string' ? input.dmCtaUrl.trim().slice(0, 2048) : '',
    requireFollow: input.requireFollow === true,
    captureEmail: input.captureEmail === true,
    capturePhone: input.capturePhone === true,
  };
}

/**
 * Validates and bounds a Studio draft UI state snapshot before storing or restoring.
 */
export function sanitizeStudioDraftSnapshot(raw: unknown): StudioDraftSnapshot | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;

  const mode: 'ai' | 'quick' = input.mode === 'quick' ? 'quick' : 'ai';
  const sourceContent = clampString(input.sourceContent, 25000);
  const quickContent = clampString(input.quickContent, 25000);
  const selectedConnectionIds = Array.isArray(input.selectedConnectionIds)
    ? Array.from(
        new Set(
          input.selectedConnectionIds
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim().slice(0, 128))
        )
      ).slice(0, 50)
    : [];

  const activeTab = clampString(input.activeTab, 128);
  const previewPlatform = clampString(input.previewPlatform, 64);
  const personalizeWithProfile =
    typeof input.personalizeWithProfile === 'boolean' ? input.personalizeWithProfile : undefined;

  const instagramFirstComment =
    typeof input.instagramFirstComment === 'string'
      ? (sanitizeInstagramFirstComment(input.instagramFirstComment) ?? input.instagramFirstComment.slice(0, 2200))
      : undefined;

  const pinterestOptions = sanitizeDraftPinterestOptions(input.pinterestOptions);
  const youtubeOptions = sanitizeYouTubeOptions(input.youtubeOptions);
  const redditOptions = sanitizeRedditOptions(input.redditOptions);
  const videoCover = sanitizeVideoCoverOptions(input.videoCover);
  const studioAutoDmRule = sanitizeDraftAutoDmRule(input.studioAutoDmRule);

  const attachedBrandSlug =
    input.attachedBrandSlug === null
      ? null
      : typeof input.attachedBrandSlug === 'string' && input.attachedBrandSlug.trim()
        ? input.attachedBrandSlug.trim().slice(0, 120)
        : undefined;
  const attachedBrandUrl =
    input.attachedBrandUrl === null
      ? null
      : typeof input.attachedBrandUrl === 'string' && input.attachedBrandUrl.trim()
        ? input.attachedBrandUrl.trim().slice(0, 2048)
        : undefined;

  const scheduleDate = clampString(input.scheduleDate, 32);
  const scheduleStrategy =
    input.scheduleStrategy === 'cascading' || input.scheduleStrategy === 'simultaneous'
      ? input.scheduleStrategy
      : undefined;

  return {
    version: 1,
    mode,
    ...(sourceContent !== undefined ? { sourceContent } : {}),
    ...(quickContent !== undefined ? { quickContent } : {}),
    selectedConnectionIds,
    ...(activeTab ? { activeTab } : {}),
    ...(previewPlatform ? { previewPlatform } : {}),
    ...(personalizeWithProfile !== undefined ? { personalizeWithProfile } : {}),
    ...(instagramFirstComment !== undefined ? { instagramFirstComment } : {}),
    ...(pinterestOptions ? { pinterestOptions } : {}),
    ...(youtubeOptions ? { youtubeOptions } : {}),
    ...(redditOptions ? { redditOptions } : {}),
    ...(videoCover ? { videoCover } : {}),
    ...(studioAutoDmRule ? { studioAutoDmRule } : {}),
    ...(attachedBrandSlug !== undefined ? { attachedBrandSlug } : {}),
    ...(attachedBrandUrl !== undefined ? { attachedBrandUrl } : {}),
    ...(scheduleDate ? { scheduleDate } : {}),
    ...(scheduleStrategy ? { scheduleStrategy } : {}),
  };
}

export interface VariantForStudioRestore {
  platform?: string;
  platformConnectionId?: string | null;
  autoFirstComment?: string | null;
  platformMetadata?: Record<string, unknown> | null;
}

/**
 * Extracts a unified StudioDraftSnapshot from persisted post variants.
 * Uses `platformMetadata.studioState` when present and merges per-platform metadata
 * (`pinterest`, `youtube`, `reddit`, `videoCover`, Instagram `autoFirstComment`)
 * so older drafts also restore their fields seamlessly.
 */
export function extractStudioDraftSnapshotFromVariants(
  variants: VariantForStudioRestore[]
): StudioDraftSnapshot | null {
  if (!Array.isArray(variants) || variants.length === 0) return null;

  let base: StudioDraftSnapshot | undefined;
  let fallbackPinterest: StudioDraftPinterestState | undefined;
  let fallbackYoutube: YouTubePublishOptions | undefined;
  let fallbackReddit: RedditPublishOptions | undefined;
  let fallbackVideoCover: VideoCoverOptions | undefined;
  let fallbackIgComment: string | undefined;

  for (const v of variants) {
    const meta = v?.platformMetadata;
    if (meta && typeof meta === 'object') {
      if (!base && meta.studioState) {
        base = sanitizeStudioDraftSnapshot(meta.studioState);
      }
      if (!fallbackPinterest && meta.pinterest) {
        fallbackPinterest = sanitizeDraftPinterestOptions(meta.pinterest);
      }
      if (!fallbackYoutube && meta.youtube) {
        fallbackYoutube = sanitizeYouTubeOptions(meta.youtube);
      }
      if (!fallbackReddit && meta.reddit) {
        fallbackReddit = sanitizeRedditOptions(meta.reddit);
      }
      if (!fallbackVideoCover && meta.videoCover) {
        fallbackVideoCover = sanitizeVideoCoverOptions(meta.videoCover);
      }
    }
    if (!fallbackIgComment && v?.platform === 'instagram' && typeof v.autoFirstComment === 'string' && v.autoFirstComment.trim()) {
      fallbackIgComment = v.autoFirstComment.trim();
    }
  }

  const hasAnyFallback = Boolean(
    fallbackPinterest || fallbackYoutube || fallbackReddit || fallbackVideoCover || fallbackIgComment
  );

  if (!base && !hasAnyFallback) return null;

  const variantConnIds = Array.from(
    new Set(
      variants
        .map((v) => v.platformConnectionId || v.platform)
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    )
  );

  return {
    version: 1,
    mode: base?.mode ?? 'ai',
    ...(base?.sourceContent !== undefined ? { sourceContent: base.sourceContent } : {}),
    ...(base?.quickContent !== undefined ? { quickContent: base.quickContent } : {}),
    selectedConnectionIds:
      base?.selectedConnectionIds && base.selectedConnectionIds.length > 0
        ? base.selectedConnectionIds
        : variantConnIds,
    ...(base?.activeTab ? { activeTab: base.activeTab } : {}),
    ...(base?.previewPlatform ? { previewPlatform: base.previewPlatform } : {}),
    ...(base?.personalizeWithProfile !== undefined
      ? { personalizeWithProfile: base.personalizeWithProfile }
      : {}),
    ...(base?.instagramFirstComment !== undefined
      ? { instagramFirstComment: base.instagramFirstComment }
      : fallbackIgComment !== undefined
        ? { instagramFirstComment: fallbackIgComment }
        : {}),
    ...(base?.pinterestOptions || fallbackPinterest
      ? { pinterestOptions: base?.pinterestOptions ?? fallbackPinterest }
      : {}),
    ...(base?.youtubeOptions || fallbackYoutube
      ? { youtubeOptions: base?.youtubeOptions ?? fallbackYoutube }
      : {}),
    ...(base?.redditOptions || fallbackReddit
      ? { redditOptions: base?.redditOptions ?? fallbackReddit }
      : {}),
    ...(base?.videoCover || fallbackVideoCover
      ? { videoCover: base?.videoCover ?? fallbackVideoCover }
      : {}),
    ...(base?.studioAutoDmRule ? { studioAutoDmRule: base.studioAutoDmRule } : {}),
    ...(base?.attachedBrandSlug !== undefined ? { attachedBrandSlug: base.attachedBrandSlug } : {}),
    ...(base?.attachedBrandUrl !== undefined ? { attachedBrandUrl: base.attachedBrandUrl } : {}),
    ...(base?.scheduleDate ? { scheduleDate: base.scheduleDate } : {}),
    ...(base?.scheduleStrategy ? { scheduleStrategy: base.scheduleStrategy } : {}),
  };
}

export function saveLocalStudioDraftSnapshot(postId: string, snapshot: StudioDraftSnapshot): void {
  if (!postId || typeof window === 'undefined') return;
  try {
    const clean = sanitizeStudioDraftSnapshot(snapshot);
    if (!clean) return;
    window.localStorage.setItem(`${LOCAL_STORAGE_PREFIX}${postId}`, JSON.stringify(clean));
  } catch {
    // ignore quota / private mode storage errors
  }
}

export function loadLocalStudioDraftSnapshot(postId: string): StudioDraftSnapshot | null {
  if (!postId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`${LOCAL_STORAGE_PREFIX}${postId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return sanitizeStudioDraftSnapshot(parsed) ?? null;
  } catch {
    return null;
  }
}

export function clearLocalStudioDraftSnapshot(postId: string): void {
  if (!postId || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${LOCAL_STORAGE_PREFIX}${postId}`);
  } catch {
    // ignore
  }
}

const UNOOL_BRAND_LINK_RE = /https?:\/\/[a-z0-9-]+\.unool\.co(?:\/[^\s)]*)?/gi;

/**
 * Appends a URL to post copy separated by a blank line unless it is already present (case-insensitive).
 */
export function appendLinkIfMissing(text: string, url: string): string {
  const cleanUrl = (url || '').trim();
  if (!cleanUrl) return text;
  const current = text || '';
  if (current.toLowerCase().includes(cleanUrl.toLowerCase())) {
    return current;
  }
  return current.trim() ? `${current.trimEnd()}\n\n${cleanUrl}` : cleanUrl;
}

/**
 * Ensures Brand Materials URLs present in source copy (or explicitly required)
 * remain present in AI-adapted platform drafts.
 */
export function ensureBrandLinksInText(
  text: string,
  sourceContent: string,
  explicitBrandUrl?: string | null
): string {
  const required = new Set<string>();
  const matches = (sourceContent || '').match(UNOOL_BRAND_LINK_RE) || [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '').trim();
    if (cleaned) required.add(cleaned);
  }
  if (typeof explicitBrandUrl === 'string' && explicitBrandUrl.trim()) {
    required.add(explicitBrandUrl.trim());
  }

  let out = text || '';
  for (const link of required) {
    out = appendLinkIfMissing(out, link);
  }
  return out;
}
