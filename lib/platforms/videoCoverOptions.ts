import type { VideoCoverOptions } from './adapter';

export type { VideoCoverOptions };

const MAX_URL_LENGTH = 2048;
const MAX_THUMB_OFFSET_MS = 3_600_000; // 1 hour

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Normalizes and validates optional Instagram Reel / Facebook Video cover page metadata
 * from client requests or persisted `post_variants.platform_metadata`.
 * Returns `undefined` when no valid cover image URL or frame offset is present.
 */
export function sanitizeVideoCoverOptions(raw: unknown): VideoCoverOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const input = raw as Record<string, unknown>;
  const out: VideoCoverOptions = {};

  if (typeof input.coverImageUrl === 'string' && input.coverImageUrl.trim()) {
    const trimmed = input.coverImageUrl.trim().slice(0, MAX_URL_LENGTH);
    if (isValidHttpUrl(trimmed)) {
      out.coverImageUrl = trimmed;
    }
  }

  if (
    typeof input.thumbOffsetMs === 'number' &&
    Number.isFinite(input.thumbOffsetMs) &&
    input.thumbOffsetMs >= 0 &&
    input.thumbOffsetMs <= MAX_THUMB_OFFSET_MS
  ) {
    out.thumbOffsetMs = Math.round(input.thumbOffsetMs);
  }

  if (!out.coverImageUrl && typeof out.thumbOffsetMs !== 'number') {
    return undefined;
  }

  if (input.mode === 'custom' || input.mode === 'frame') {
    out.mode = input.mode;
  } else if (out.coverImageUrl) {
    out.mode = 'custom';
  } else {
    out.mode = 'frame';
  }

  return out;
}
