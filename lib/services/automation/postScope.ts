/**
 * Shared post-scope normalization & matching for Instagram, Facebook, and Threads automation.
 * Pure, dependency-free module safe for both server workers and React client components.
 */

export type AutomationPostScope = 'all' | 'selected';
export type PostScopePlatform = 'instagram' | 'facebook' | 'threads';

export interface PostScopeConfig {
  postScope: AutomationPostScope;
  selectedPostIds: string[];
}

export type PostScopeLike =
  | Partial<PostScopeConfig>
  | {
      post_scope?: unknown;
      selected_post_ids?: unknown;
      postScope?: unknown;
      selectedPostIds?: unknown;
    }
  | Record<string, unknown>
  | null
  | undefined;

const MAX_SELECTED_POST_IDS = 200;
const MAX_POST_ID_LENGTH = 128;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

export function normalizeSelectedPostIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    const cleaned = String(item).trim();
    if (!cleaned || cleaned.length > MAX_POST_ID_LENGTH || CONTROL_CHARS_RE.test(cleaned)) {
      continue;
    }
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_SELECTED_POST_IDS) break;
  }

  return out;
}

export function normalizePostScope(raw: unknown): AutomationPostScope {
  return raw === 'selected' ? 'selected' : 'all';
}

export function normalizePostScopeConfig(raw?: PostScopeLike): PostScopeConfig {
  if (!raw || typeof raw !== 'object') {
    return { postScope: 'all', selectedPostIds: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawScope = obj.post_scope ?? obj.postScope;
  const rawIds = obj.selected_post_ids ?? obj.selectedPostIds;
  return {
    postScope: normalizePostScope(rawScope),
    selectedPostIds: normalizeSelectedPostIds(rawIds),
  };
}

/**
 * Expands a post ID to include both the exact ID and, for Facebook compound IDs
 * (`{pageId}_{postId}`), the trailing post ID suffix (>= 6 chars) so webhooks
 * and Graph API `/{pageId}/posts` IDs match regardless of prefixing.
 */
function expandPostIdVariants(id: string): string[] {
  const trimmed = id.trim();
  if (!trimmed) return [];
  const variants = [trimmed];
  const underscoreIdx = trimmed.lastIndexOf('_');
  if (underscoreIdx > 0 && underscoreIdx < trimmed.length - 1) {
    const suffix = trimmed.slice(underscoreIdx + 1).trim();
    if (suffix.length >= 6) {
      variants.push(suffix);
    }
  }
  return variants;
}

/**
 * Returns true if an inbound comment/reply on one of `candidatePostIds` is allowed
 * under the creator's automation post scope.
 * - When `postScope === 'all'` (default): always returns true.
 * - When `postScope === 'selected'`: returns true ONLY when at least one non-empty
 *   candidate ID matches an ID in `selectedPostIds` (exact or Facebook suffix match).
 *   Fails closed (returns false) when `selectedPostIds` is empty or candidate IDs are missing.
 */
export function isPostAllowedByAutomationScope(
  config: PostScopeLike,
  candidatePostIds: Array<string | null | undefined>
): boolean {
  const { postScope, selectedPostIds } = normalizePostScopeConfig(config);
  if (postScope !== 'selected') {
    return true;
  }
  if (selectedPostIds.length === 0) {
    return false;
  }

  const allowedSet = new Set<string>();
  for (const id of selectedPostIds) {
    for (const variant of expandPostIdVariants(id)) {
      allowedSet.add(variant);
    }
  }

  for (const candidate of candidatePostIds) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    for (const variant of expandPostIdVariants(candidate)) {
      if (allowedSet.has(variant)) {
        return true;
      }
    }
  }

  return false;
}
