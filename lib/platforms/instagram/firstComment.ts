export const INSTAGRAM_FIRST_COMMENT_MAX_CHARS = 2200;

/**
 * Sanitizes an Instagram first-comment payload value.
 * Returns `undefined` when blank/non-string; trims and caps at Instagram's 2,200-char limit.
 */
export function sanitizeInstagramFirstComment(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, INSTAGRAM_FIRST_COMMENT_MAX_CHARS);
}

/**
 * Returns a human-readable validation error when the comment exceeds Instagram's limit, or `null`.
 */
export function validateInstagramFirstComment(value: string): string | null {
  const length = value.trim().length;
  if (length > INSTAGRAM_FIRST_COMMENT_MAX_CHARS) {
    return `Instagram first comment must be ${INSTAGRAM_FIRST_COMMENT_MAX_CHARS.toLocaleString()} characters or fewer (currently ${length.toLocaleString()}).`;
  }
  return null;
}
