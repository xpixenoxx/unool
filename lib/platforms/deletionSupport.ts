import { canonicalPlatformId } from '@/lib/analytics/platformCapabilities';
import { isRedditRemoteDeleteEnabled } from '@/lib/platforms/reddit/capabilities';

/**
 * Platforms whose adapters implement real remote post deletion via official APIs.
 * Excludes platforms that forbid or lack public post deletion (e.g., Instagram) and
 * webhook-only/no-op adapters. Reddit is dynamically gated by REDDIT_REMOTE_DELETE_ENABLED
 * because POST /api/del requires the optional `edit` OAuth scope.
 */
const REMOTE_DELETE_SUPPORTED_PLATFORMS = new Set<string>([
  'threads',
  'facebook',
  'x',
  'linkedin',
  'bluesky',
  'youtube',
  'pinterest',
  'discord',
  'hashnode',
  'mastodon',
  'telegram',
  'devto',
]);

/**
 * Returns true when Unool supports deleting a published post remotely on the given platform.
 */
export function supportsRemotePostDeletion(platform: string): boolean {
  const canonical = canonicalPlatformId(platform);
  if (canonical === 'reddit') {
    return isRedditRemoteDeleteEnabled();
  }
  return REMOTE_DELETE_SUPPORTED_PLATFORMS.has(canonical);
}
