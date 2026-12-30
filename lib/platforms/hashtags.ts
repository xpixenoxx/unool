import { calculateYouTubeTagsLength, YOUTUBE_LIMITS } from './youtube/options';

const MAX_TAG_LENGTH = 60;
const DEFAULT_MAX_HASHTAGS = 30;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const UNICODE_ALNUM_RE = /[\p{L}\p{N}]/u;
const PURE_DIGITS_RE = /^\d+$/;
const INLINE_HASHTAG_RE = /(?:^|[\s([{"'“‘])#([\p{L}\p{M}\p{N}_]+)/gu;

export interface NormalizeHashtagsOptions {
  maxCount?: number;
  includeHash?: boolean;
}

export interface MergeHashtagsOptions {
  platform: string;
  excludeTexts?: Array<string | null | undefined>;
  hasMedia?: boolean;
  maxChars?: number;
}

export interface MergeHashtagsResult {
  content: string;
  appendedHashtags: string[];
  normalizedHashtags: string[];
}

/**
 * Normalizes user-supplied or AI-generated hashtags WITHOUT applying any
 * generic-filler blacklist. Deduplicates case-insensitively and preserves
 * Unicode letters/numbers.
 */
export function normalizeHashtags(
  rawHashtags: unknown,
  options?: NormalizeHashtagsOptions
): string[] {
  if (!Array.isArray(rawHashtags)) return [];

  const maxCount = options?.maxCount ?? DEFAULT_MAX_HASHTAGS;
  const includeHash = options?.includeHash !== false;
  if (maxCount <= 0) return [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawHashtags) {
    if (typeof item !== 'string') continue;

    // Split accidental comma/whitespace-separated entries in a single array item
    const parts = item.split(/[\s,]+/);
    for (const part of parts) {
      if (!part || CONTROL_CHARS_RE.test(part)) continue;

      const cleaned = part
        .replace(/^#+/, '')
        .replace(/[,.;:!?]+$/, '')
        .replace(/\s+/g, '')
        .trim();

      if (!cleaned) continue;
      if (cleaned.length > MAX_TAG_LENGTH) continue;
      if (PURE_DIGITS_RE.test(cleaned)) continue;
      if (!UNICODE_ALNUM_RE.test(cleaned)) continue;

      const dedupeKey = cleaned.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      result.push(includeHash ? `#${cleaned}` : cleaned);
      if (result.length >= maxCount) return result;
    }
  }

  return result;
}

/**
 * Extracts inline #hashtags already present in text while ignoring URL fragments
 * such as https://example.com/page#section.
 */
export function extractInlineHashtags(text: string): Set<string> {
  const found = new Set<string>();
  if (!text) return found;

  INLINE_HASHTAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_HASHTAG_RE.exec(text)) !== null) {
    const tag = match[1]?.toLowerCase();
    if (tag) found.add(tag);
  }
  return found;
}

export function getPlatformPublishMaxChars(
  platform: string,
  options?: { hasMedia?: boolean }
): number {
  const normalized = (platform || '').toLowerCase();
  switch (normalized) {
    case 'x':
    case 'twitter':
      return 280;
    case 'bluesky':
      return 300;
    case 'threads':
      return 500;
    case 'mastodon':
      return 500;
    case 'pinterest':
      return 800;
    case 'telegram':
      return options?.hasMedia ? 1024 : 4096;
    case 'discord':
      return 2000;
    case 'instagram':
      return 2200;
    case 'linkedin':
      return 3000;
    case 'youtube':
      return 5000;
    case 'reddit':
      return 40000;
    case 'facebook':
      return 63206;
    case 'devto':
    case 'hashnode':
      return 100000;
    default:
      return 5000;
  }
}

export function getPlatformMaxHashtags(platform: string): number {
  const normalized = (platform || '').toLowerCase();
  switch (normalized) {
    case 'instagram':
      return 30;
    case 'devto':
      return 4;
    case 'hashnode':
      return 5;
    default:
      return DEFAULT_MAX_HASHTAGS;
  }
}

/**
 * Safely appends missing hashtags to post content while honoring:
 * - Deduplication against hashtags already in `content` or `excludeTexts`
 * - Platform character caps (never truncates mid-hashtag)
 * - Instagram's 30-hashtag-per-caption limit
 * - Dev.to / Hashnode native article tags (does not pollute Markdown body)
 */
export function mergeHashtagsIntoContent(
  content: string,
  hashtags: unknown,
  options: MergeHashtagsOptions
): MergeHashtagsResult {
  const normalizedPlatform = (options.platform || '').toLowerCase();
  const maxHashtags = getPlatformMaxHashtags(normalizedPlatform);
  const normalizedHashtags = normalizeHashtags(hashtags, {
    maxCount: maxHashtags,
    includeHash: true,
  });

  const safeContent = content || '';
  if (normalizedHashtags.length === 0) {
    return {
      content: safeContent,
      appendedHashtags: [],
      normalizedHashtags,
    };
  }

  // Dev.to and Hashnode publish tags via native API tag fields, not Markdown footer blocks.
  if (normalizedPlatform === 'devto' || normalizedPlatform === 'hashnode') {
    return {
      content: safeContent,
      appendedHashtags: [],
      normalizedHashtags,
    };
  }

  const inlineTags = extractInlineHashtags(safeContent);
  const excludedTags = new Set<string>(inlineTags);
  if (Array.isArray(options.excludeTexts)) {
    for (const extra of options.excludeTexts) {
      if (typeof extra === 'string' && extra.trim()) {
        for (const tag of extractInlineHashtags(extra)) {
          excludedTags.add(tag);
        }
      }
    }
  }

  let missingTags = normalizedHashtags.filter((tag) => {
    const bare = tag.replace(/^#+/, '').toLowerCase();
    return !excludedTags.has(bare);
  });

  if (normalizedPlatform === 'instagram') {
    const remainingSlots = Math.max(0, 30 - inlineTags.size);
    missingTags = missingTags.slice(0, remainingSlots);
  }

  if (missingTags.length === 0) {
    return {
      content: safeContent,
      appendedHashtags: [],
      normalizedHashtags,
    };
  }

  const maxChars =
    options.maxChars ??
    getPlatformPublishMaxChars(normalizedPlatform, { hasMedia: options.hasMedia });

  const trimmedBase = safeContent.trimEnd();
  if (trimmedBase.length === 0) {
    const appended: string[] = [];
    let current = '';
    for (const tag of missingTags) {
      const candidate = current ? `${current} ${tag}` : tag;
      if (candidate.length > maxChars) break;
      current = candidate;
      appended.push(tag);
    }
    return {
      content: current,
      appendedHashtags: appended,
      normalizedHashtags,
    };
  }

  if (trimmedBase.length >= maxChars) {
    return {
      content: safeContent,
      appendedHashtags: [],
      normalizedHashtags,
    };
  }

  const firstTag = missingTags[0];
  let separator: string | null = null;
  if (trimmedBase.length + 2 + firstTag.length <= maxChars) {
    separator = '\n\n';
  } else if (trimmedBase.length + 1 + firstTag.length <= maxChars) {
    separator = ' ';
  }

  if (!separator) {
    return {
      content: safeContent,
      appendedHashtags: [],
      normalizedHashtags,
    };
  }

  const appended: string[] = [firstTag];
  let result = `${trimmedBase}${separator}${firstTag}`;

  for (let i = 1; i < missingTags.length; i += 1) {
    const tag = missingTags[i];
    const candidate = `${result} ${tag}`;
    if (candidate.length > maxChars) break;
    result = candidate;
    appended.push(tag);
  }

  return {
    content: result,
    appendedHashtags: appended,
    normalizedHashtags,
  };
}

/**
 * Merges bare hashtag strings into YouTube snippet.tags while respecting
 * YouTube's documented 500-character quoted-comma counting rule.
 */
export function mergeHashtagsIntoYouTubeTags(
  existingTags: string[] | undefined,
  hashtags: unknown
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  if (Array.isArray(existingTags)) {
    for (const raw of existingTags) {
      if (typeof raw !== 'string') continue;
      const cleaned = raw.replace(/[<>]/g, '').trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(cleaned);
    }
  }

  const bareHashtags = normalizeHashtags(hashtags, {
    includeHash: false,
    maxCount: DEFAULT_MAX_HASHTAGS,
  });

  for (const tag of bareHashtags) {
    const cleaned = tag.replace(/[<>]/g, '').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    const next = [...result, cleaned];
    if (calculateYouTubeTagsLength(next) > YOUTUBE_LIMITS.maxTagsChars) {
      break;
    }
    seen.add(key);
    result.push(cleaned);
  }

  return result;
}
