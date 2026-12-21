/**
 * Safe Meta Graph API error sanitization and retry classification.
 *
 * Ensures raw tokens, internal stack traces, and unfiltered Meta payloads are never
 * shown to users or logged. Matches Section 9.4 & Section 14 of the Stories & Audio spec.
 */

export type MetaErrorCategory =
  | 'token_expired'
  | 'permission_denied'
  | 'account_ineligible'
  | 'media_fetch_failed'
  | 'media_format_invalid'
  | 'rate_limited'
  | 'processing_failed'
  | 'network_transient'
  | 'unknown';

export interface SanitizedMetaError {
  code: string;
  category: MetaErrorCategory;
  message: string;
  retryable: boolean;
  metaCode?: number;
}

const TOKEN_REDACT_REGEX =
  /(access_token=)[^&\s"']+|(Bearer\s+)[A-Za-z0-9._\-]+|(OAuth\s+)[A-Za-z0-9._\-]+|\b(IG|EAA)[A-Za-z0-9_\-]{18,}\b/gi;

export function redactSecrets(input: string): string {
  return input
    .replace(TOKEN_REDACT_REGEX, (_match, p1, p2, p3) => {
      if (p1) return `${p1}[REDACTED]`;
      if (p2) return `${p2}[REDACTED]`;
      if (p3) return `${p3}[REDACTED]`;
      return '[REDACTED_TOKEN]';
    })
    .slice(0, 500);
}

interface ParsedMetaPayload {
  code?: number;
  subcode?: number;
  message?: string;
}

function parseMetaErrorPayload(raw: string): ParsedMetaPayload {
  const trimmed = raw.trim();
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
        error?: { code?: number; error_subcode?: number; message?: string };
      };
      if (parsed?.error) {
        return {
          code: typeof parsed.error.code === 'number' ? parsed.error.code : undefined,
          subcode: typeof parsed.error.error_subcode === 'number' ? parsed.error.error_subcode : undefined,
          message: typeof parsed.error.message === 'string' ? parsed.error.message : undefined,
        };
      }
    } catch {
      // fall through to text heuristics
    }
  }
  return { message: trimmed };
}

export function sanitizeMetaError(
  rawError: unknown,
  context: { destination?: 'instagram_story' | 'facebook_story' | 'instagram_reel' } = {}
): SanitizedMetaError {
  const rawMessage = rawError instanceof Error ? rawError.message : String(rawError ?? 'Unknown error');
  const parsed = parseMetaErrorPayload(rawMessage);
  const lower = `${parsed.message ?? ''} ${rawMessage}`.toLowerCase();
  const metaCode = parsed.code;

  // Token expired / invalid OAuth session
  if (
    metaCode === 190 ||
    metaCode === 102 ||
    /token.*expired|session has expired|oauthexception.*190|invalid oauth access token/i.test(lower)
  ) {
    return {
      code: 'TOKEN_EXPIRED',
      category: 'token_expired',
      message: 'Your connected Meta account session has expired. Please reconnect it in Channels and retry.',
      retryable: false,
      metaCode,
    };
  }

  // Rate limits (transient)
  if (
    metaCode === 4 ||
    metaCode === 17 ||
    metaCode === 32 ||
    metaCode === 613 ||
    /rate limit|too many calls|publishing limit|request limit reached/i.test(lower)
  ) {
    return {
      code: 'META_RATE_LIMITED',
      category: 'rate_limited',
      message: 'Meta rate limit reached for this account. Unool will retry automatically when capacity resets.',
      retryable: true,
      metaCode,
    };
  }

  // Missing permissions / roles / App Review
  if (
    metaCode === 10 ||
    metaCode === 200 ||
    metaCode === 299 ||
    /permission|requires.*pages_manage_posts|not authorized|unauthorized|app review|create_content/i.test(lower)
  ) {
    return {
      code: 'PERMISSION_DENIED',
      category: 'permission_denied',
      message: 'This feature requires a permission that has not been granted to the connected account.',
      retryable: false,
      metaCode,
    };
  }

  // Media fetch failures from Meta servers
  if (
    /could not fetch|unable to download|media uri|invalid image url|image_url|video_url.*not accessible|curl/i.test(
      lower
    )
  ) {
    return {
      code: 'MEDIA_FETCH_FAILED',
      category: 'media_fetch_failed',
      message: 'Meta could not access the media file. Check the asset URL and retry.',
      retryable: false,
      metaCode,
    };
  }

  // Unsupported format / duration / aspect ratio
  if (
    /aspect ratio|duration|unsupported format|codec|video format|file size|too large|too short|too long/i.test(lower)
  ) {
    return {
      code: 'MEDIA_FORMAT_INVALID',
      category: 'media_format_invalid',
      message: 'The video or image is outside the supported duration or format limits.',
      retryable: false,
      metaCode,
    };
  }

  // Account eligibility (e.g., Personal IG account or unlinked Page)
  if (
    metaCode === 100 &&
    /unsupported request|stories|professional|business|account.*not eligible|linked page/i.test(lower)
  ) {
    return {
      code: 'ACCOUNT_INELIGIBLE',
      category: 'account_ineligible',
      message:
        context.destination === 'facebook_story'
          ? 'This Facebook Page is not eligible for Story publishing.'
          : 'This Instagram account is not eligible for Story publishing.',
      retryable: false,
      metaCode,
    };
  }

  // Async container processing failure
  if (/processing failed|container.*error|expired|video_status.*error/i.test(lower)) {
    return {
      code: 'MEDIA_PROCESSING_FAILED',
      category: 'processing_failed',
      message: 'Meta could not finish processing this Story media. Re-export as a 9:16 MP4 or JPEG and retry.',
      retryable: false,
      metaCode,
    };
  }

  // Transient network / 5xx
  if (/timeout|timed out|econnreset|fetch failed|502|503|504|500|temporarily unavailable/i.test(lower)) {
    return {
      code: 'TRANSIENT_ERROR',
      category: 'network_transient',
      message: 'A temporary connection error occurred while talking to Meta. Please retry.',
      retryable: true,
      metaCode,
    };
  }

  return {
    code: 'META_PUBLISH_FAILED',
    category: 'unknown',
    message:
      redactSecrets(parsed.message || 'Meta could not complete this request. Please verify your connection and media.'),
    retryable: false,
    metaCode,
  };
}

export function isPermanentStoryErrorCode(code?: string | null): boolean {
  if (!code) return false;
  return new Set([
    'TOKEN_EXPIRED',
    'PERMISSION_DENIED',
    'ACCOUNT_INELIGIBLE',
    'MEDIA_FETCH_FAILED',
    'MEDIA_FORMAT_INVALID',
    'MEDIA_PROCESSING_FAILED',
    'NO_CONNECTION',
    'UNSUPPORTED_LOGIN_METHOD',
    'FEATURE_DISABLED',
    'AUDIO_RIGHTS_UNCONFIRMED',
    'MANUAL_REQUIRED',
  ]).has(code);
}
