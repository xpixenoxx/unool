import type { PinterestPublishOptions } from '../adapter';

const MAX_TITLE_LENGTH = 100;
const MAX_ALT_TEXT_LENGTH = 500;
const MAX_LINK_LENGTH = 2048;

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Normalizes and validates optional Pinterest Pin metadata from client requests or DB records.
 * Returns undefined when no valid fields are present.
 */
export function sanitizePinterestOptions(raw: unknown): PinterestPublishOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const input = raw as Record<string, unknown>;
  const out: PinterestPublishOptions = {};

  if (typeof input.boardId === 'string' && input.boardId.trim()) {
    out.boardId = input.boardId.trim();
  }
  if (typeof input.boardSectionId === 'string' && input.boardSectionId.trim()) {
    out.boardSectionId = input.boardSectionId.trim();
  }
  if (typeof input.title === 'string' && input.title.trim()) {
    out.title = input.title.trim().slice(0, MAX_TITLE_LENGTH);
  }
  if (typeof input.link === 'string' && input.link.trim()) {
    const trimmedLink = input.link.trim().slice(0, MAX_LINK_LENGTH);
    if (isValidHttpUrl(trimmedLink)) {
      out.link = trimmedLink;
    }
  }
  if (typeof input.altText === 'string' && input.altText.trim()) {
    out.altText = input.altText.trim().slice(0, MAX_ALT_TEXT_LENGTH);
  }
  if (typeof input.coverImageUrl === 'string' && input.coverImageUrl.trim()) {
    const trimmedCover = input.coverImageUrl.trim().slice(0, MAX_LINK_LENGTH);
    if (isValidHttpUrl(trimmedCover)) {
      out.coverImageUrl = trimmedCover;
    }
  }
  if (
    typeof input.coverImageKeyFrameTime === 'number' &&
    Number.isFinite(input.coverImageKeyFrameTime) &&
    input.coverImageKeyFrameTime >= 0
  ) {
    out.coverImageKeyFrameTime = input.coverImageKeyFrameTime;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}
