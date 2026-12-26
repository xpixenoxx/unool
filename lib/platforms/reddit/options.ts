export interface RedditPublishOptions {
  targetType?: 'profile' | 'subreddit';
  subreddit?: string;
  title?: string;
  postKind?: 'self' | 'link';
  linkUrl?: string;
  nsfw?: boolean;
  spoiler?: boolean;
}

export const DEFAULT_REDDIT_PUBLISH_OPTIONS: RedditPublishOptions = {
  targetType: 'profile',
  subreddit: '',
  title: '',
  postKind: 'self',
  nsfw: false,
  spoiler: false,
};

const SUBREDDIT_NAME_PATTERN = /^[A-Za-z0-9_]{2,21}$/;

function sanitizeSubredditName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/^\/?r\//i, '').replace(/\/+$/, '');
  if (!cleaned) return undefined;
  return SUBREDDIT_NAME_PATTERN.test(cleaned) ? cleaned : undefined;
}

function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

/**
 * Sanitizes untrusted Reddit publish options received from client/API payloads.
 */
export function sanitizeRedditOptions(raw: unknown): RedditPublishOptions | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;

  const targetType: 'profile' | 'subreddit' =
    input.targetType === 'subreddit' ? 'subreddit' : 'profile';
  const postKind: 'self' | 'link' = input.postKind === 'link' ? 'link' : 'self';
  const subreddit = sanitizeSubredditName(input.subreddit);
  const title =
    typeof input.title === 'string' && input.title.trim().length > 0
      ? input.title.trim().slice(0, 300)
      : undefined;
  const linkUrl = sanitizeHttpUrl(input.linkUrl);
  const nsfw = input.nsfw === true;
  const spoiler = input.spoiler === true;

  return {
    targetType,
    ...(subreddit ? { subreddit } : {}),
    ...(title ? { title } : {}),
    postKind,
    ...(linkUrl ? { linkUrl } : {}),
    ...(nsfw ? { nsfw: true } : {}),
    ...(spoiler ? { spoiler: true } : {}),
  };
}

/**
 * Derives clean Reddit title (<= 300 chars) and markdown body text without
 * duplicating single-line titles unnecessarily.
 */
export function deriveRedditTitleAndBody(
  content: string,
  explicitTitle?: string
): { title: string; body: string } {
  const normalizedContent = (content || '').replace(/\r\n/g, '\n').trim();
  const cleanExplicitTitle = (explicitTitle || '').trim();

  if (cleanExplicitTitle) {
    return {
      title: cleanExplicitTitle.slice(0, 300),
      body: normalizedContent,
    };
  }

  if (!normalizedContent) {
    return { title: 'Post', body: '' };
  }

  const lines = normalizedContent.split('\n');
  const firstNonEmptyIdx = lines.findIndex((line) => line.trim().length > 0);
  if (firstNonEmptyIdx === -1) {
    return { title: 'Post', body: '' };
  }

  const firstLine = lines[firstNonEmptyIdx].trim();
  const remaining = lines.slice(firstNonEmptyIdx + 1).join('\n').trim();

  if (remaining.length > 0) {
    if (firstLine.length <= 300) {
      return { title: firstLine, body: remaining };
    }
    return {
      title: `${firstLine.slice(0, 297)}...`,
      body: normalizedContent,
    };
  }

  if (firstLine.length <= 300) {
    return { title: firstLine, body: '' };
  }

  return {
    title: `${firstLine.slice(0, 297)}...`,
    body: normalizedContent,
  };
}
