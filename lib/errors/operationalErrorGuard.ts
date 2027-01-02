/**
 * Shared client + server operational error classifier & user-facing error sanitizer.
 *
 * Separates Unool app-side / provider / infrastructure issues (AI model unavailable,
 * Groq/LLM rate limits, platform app-level rate limits, API token / decryption / config
 * errors, upstream 5xx / network / raw JSON errors) from actionable user-side issues.
 *
 * - App-side issues are logged to `/admin/audit` (`admin_audit_log`) on the server
 *   and NEVER exposed raw to end users in the UI.
 * - User-side issues (media format/aspect ratio, duplicate post, missing caption/board,
 *   plan limits, or user-side account reconnect) are presented cleanly without raw JSON.
 */

export type SystemAuditAction =
  | 'system_ai_rate_limit'
  | 'system_ai_model_unavailable'
  | 'system_ai_config_error'
  | 'system_platform_rate_limit'
  | 'system_platform_token_error'
  | 'system_dispatch_failure';

export type OperationalErrorSurface = 'publish' | 'automation' | 'ai' | 'sync' | 'general';

export interface OperationalErrorClassification {
  isAppSide: boolean;
  action: SystemAuditAction | null;
  category:
    | 'ai_rate_limit'
    | 'ai_model'
    | 'ai_config'
    | 'platform_rate_limit'
    | 'platform_token'
    | 'infrastructure'
    | 'user_side';
  severity: 'critical' | 'warning' | 'info';
  requiresUserReconnect: boolean;
  detectedProvider?: string;
  sanitizedTechnicalReason: string;
}

const SECRET_REDACTION_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [REDACTED]'],
  [/\bgsk_[A-Za-z0-9]{12,}/g, 'gsk_[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]'],
  [/\b(?:EA[A-Za-z0-9]{16,}|IGQ[A-Za-z0-9._-]{16,})/g, '[META_TOKEN_REDACTED]'],
  [/([?&]access_token=)[^&\s"']+/gi, '$1[REDACTED]'],
  [/\b([A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|PASSWORD|ENCRYPTION_KEY))\s*[:=]\s*[^\s,"']+/gi, '$1=[REDACTED]'],
];

/**
 * Redacts raw tokens, API keys, and Bearer headers before writing diagnostic strings
 * to `admin_audit_log` or application logs.
 */
export function redactSecretsFromDiagnostic(raw?: string | null): string {
  let out = String(raw || '').trim();
  if (!out) return '';
  for (const [pattern, replacement] of SECRET_REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.slice(0, 1200);
}

const AI_CONFIG_PATTERNS: RegExp[] = [
  /\b(?:groq_api_key|openai_api_key|anthropic_api_key|gemini_api_key)\b/i,
  /\binvalid\s+api\s+key\b/i,
  /\bincorrect\s+api\s+key\b/i,
  /\bapi\s+key\s+(?:not\s+configured|missing|invalid|expired)\b/i,
];

const AI_RATE_LIMIT_PATTERNS: RegExp[] = [
  /\bgroq\b[\s\S]{0,80}\b(?:rate[_ ]?limit|429|limit\s+reached|quota)\b/i,
  /\b(?:openai|anthropic|gemini|claude)\b[\s\S]{0,80}\b(?:rate[_ ]?limit|429|insufficient_quota|quota)\b/i,
  /\btokens\s+per\s+(?:minute|day)\b/i,
  /\brequests\s+per\s+(?:minute|day)\b/i,
  /\brequest\s+too\s+large\b[\s\S]{0,60}\b(?:tpm|tokens)\b/i,
  /\b(?:rate_limit_exceeded|insufficient_quota)\b/i,
];

const AI_MODEL_PATTERNS: RegExp[] = [
  /\bmodel_not_found\b/i,
  /\bmodel\b[^.\n]{0,90}\b(?:does\s+not\s+exist|doesn'?t\s+exist|isn'?t\s+exist|not\s+found|decommissioned|deprecated|unavailable|overloaded|not\s+accessible|do\s+not\s+have\s+access)\b/i,
  /\ball\s+groq\s+fallback\s+models\s+failed\b/i,
  /\ball_fallbacks_failed\b/i,
  /\bno\s+accessible\s+claude\s+models\b/i,
  /\b(?:gpt-oss|qwen3|allam-2-7b|llama-3|workers\s+ai)\b/i,
  /\b(?:ai|dm|comment)\s+classification\s+(?:failed|exception)\b/i,
  /\bllm\s+text\s+generation\s+failed\b/i,
  /\b(?:failed_generation|json_validate_failed|no\s+valid\s+json\s+object\s+found)\b/i,
  /\bgroq\s+(?:api\s+error|provider|request\s+time\s+budget\s+exceeded)\b/i,
];

const PLATFORM_RATE_LIMIT_PATTERNS: RegExp[] = [
  /\bapplication\s+request\s+limit\s+reached\b/i,
  /\buser\s+request\s+limit\s+reached\b/i,
  /\bcalls\s+to\s+this\s+api\s+have\s+exceeded\b/i,
  /"code"\s*:\s*(?:4|17|32|613)\b/,
  /\b(?:quotaexceeded|dailylimitexceeded|ratelimitexceeded)\b/i,
  /\brate\s+limited\s*:/i,
  /\btoo\s+many\s+requests\b/i,
  /\bhttp\s+429\b|\bstatus(?:\s+code)?\s*[:=]?\s*429\b/i,
  /\bapps\s+with\s+trial\s+access\s+may\s+not\b/i,
  /\bapi[- ]sandbox\.pinterest\.com\b/i,
  /\bx\s+api\b[\s\S]{0,60}\b(?:cap|credits?|overage|limit)\b/i,
];

const APP_TOKEN_OR_DECRYPT_PATTERNS: RegExp[] = [
  /\bfailed\s+to\s+decrypt\b/i,
  /\bencryption_key\b/i,
  /\b(?:qstash_token|supabase_service_role_key|cron_secret|discord_bot_token)\b/i,
  /\bapp\s+not\s+installed\b|\binvalid\s+client_id\b|\binvalid\s+client\s+secret\b/i,
];

const USER_OAUTH_TOKEN_EXPIRED_PATTERNS: RegExp[] = [
  /\btoken\s+expired\b/i,
  /\binvalid\s+(?:oauth\s+)?access\s+token\b/i,
  /\berror\s+validating\s+access\s+token\b/i,
  /\bsession\s+has\s+expired\b/i,
  /"code"\s*:\s*190\b/,
  /\boauthexception\b/i,
  /\bunauthorized\s*\(401\)|\bstatus\s*[:=]?\s*401\b/i,
];

const INFRA_PATTERNS: RegExp[] = [
  /\bserver\s+error:\s*5\d\d\b/i,
  /\bhttp\s+5\d\d\b|\bstatus(?:\s+code)?\s*[:=]?\s*5\d\d\b/i,
  /\b(?:econnreset|etimedout|enotfound|fetch\s+failed|network_error|socket\s+hang\s+up)\b/i,
  /\b(?:pgrst\d+|postgres|supabase|upstash|qstash|redis|r2\s+bucket)\b/i,
  /\b(?:typeerror|referenceerror|syntaxerror)\s*:/i,
  /\b(?:plan|usage)\s+quota\s+(?:data\s+)?temporarily\s+unavailable\b/i,
  /\bplan\s+quota\s+data\s+unavailable\b/i,
];

function detectProviderName(text: string, explicitProvider?: string | null): string | undefined {
  if (explicitProvider && explicitProvider.trim()) {
    return explicitProvider.trim().toLowerCase();
  }
  const lower = text.toLowerCase();
  if (/\bgroq\b|\bgpt-oss\b|\bqwen\b|\ballam\b/.test(lower)) return 'groq';
  if (/\bopenai\b|\bgpt-4o\b/.test(lower)) return 'openai';
  if (/\banthropic\b|\bclaude\b/.test(lower)) return 'anthropic';
  if (/\bgemini\b/.test(lower)) return 'gemini';
  if (/\bworkers\s+ai\b/.test(lower)) return 'cloudflare-workers-ai';
  if (/\binstagram\b|\big\s+graph\b/.test(lower)) return 'instagram';
  if (/\bfacebook\b/.test(lower)) return 'facebook';
  if (/\bthreads\b/.test(lower)) return 'threads';
  if (/\blinkedin\b|\burn:li:/i.test(lower)) return 'linkedin';
  if (/\bpinterest\b/.test(lower)) return 'pinterest';
  if (/\byoutube\b/.test(lower)) return 'youtube';
  if (/\bdiscord\b/.test(lower)) return 'discord';
  if (/\bqstash\b|\bupstash\b/.test(lower)) return 'qstash';
  return undefined;
}

/**
 * Classifies an operational error string into Unool app-side vs user-side.
 */
export function classifyOperationalError(
  rawError?: unknown,
  hint?: { provider?: string | null; statusCode?: number | null }
): OperationalErrorClassification {
  const rawText =
    rawError instanceof Error
      ? rawError.message
      : typeof rawError === 'string'
        ? rawError
        : rawError && typeof rawError === 'object' && 'message' in rawError
          ? String((rawError as { message?: unknown }).message || '')
          : String(rawError || '');
  const redacted = redactSecretsFromDiagnostic(rawText);
  const detectedProvider = detectProviderName(redacted, hint?.provider);
  const code = hint?.statusCode ?? null;

  if (!redacted) {
    return {
      isAppSide: false,
      action: null,
      category: 'user_side',
      severity: 'info',
      requiresUserReconnect: false,
      detectedProvider,
      sanitizedTechnicalReason: '',
    };
  }

  const isAiProviderHint =
    detectedProvider === 'groq' ||
    detectedProvider === 'openai' ||
    detectedProvider === 'anthropic' ||
    detectedProvider === 'gemini' ||
    detectedProvider === 'cloudflare-workers-ai';

  if (AI_CONFIG_PATTERNS.some((p) => p.test(redacted)) || (isAiProviderHint && (code === 401 || code === 403))) {
    return {
      isAppSide: true,
      action: 'system_ai_config_error',
      category: 'ai_config',
      severity: 'critical',
      requiresUserReconnect: false,
      detectedProvider: detectedProvider || 'groq',
      sanitizedTechnicalReason: redacted,
    };
  }

  if (AI_RATE_LIMIT_PATTERNS.some((p) => p.test(redacted)) || (isAiProviderHint && code === 429)) {
    return {
      isAppSide: true,
      action: 'system_ai_rate_limit',
      category: 'ai_rate_limit',
      severity: 'warning',
      requiresUserReconnect: false,
      detectedProvider: detectedProvider || 'groq',
      sanitizedTechnicalReason: redacted,
    };
  }

  if (AI_MODEL_PATTERNS.some((p) => p.test(redacted))) {
    return {
      isAppSide: true,
      action: 'system_ai_model_unavailable',
      category: 'ai_model',
      severity: 'critical',
      requiresUserReconnect: false,
      detectedProvider: detectedProvider || 'groq',
      sanitizedTechnicalReason: redacted,
    };
  }

  if (APP_TOKEN_OR_DECRYPT_PATTERNS.some((p) => p.test(redacted))) {
    return {
      isAppSide: true,
      action: 'system_platform_token_error',
      category: 'platform_token',
      severity: 'critical',
      requiresUserReconnect: false,
      detectedProvider,
      sanitizedTechnicalReason: redacted,
    };
  }

  if (PLATFORM_RATE_LIMIT_PATTERNS.some((p) => p.test(redacted)) || (!isAiProviderHint && code === 429)) {
    return {
      isAppSide: true,
      action: 'system_platform_rate_limit',
      category: 'platform_rate_limit',
      severity: 'warning',
      requiresUserReconnect: false,
      detectedProvider,
      sanitizedTechnicalReason: redacted,
    };
  }

  if (USER_OAUTH_TOKEN_EXPIRED_PATTERNS.some((p) => p.test(redacted)) || (!isAiProviderHint && code === 401)) {
    return {
      isAppSide: true,
      action: 'system_platform_token_error',
      category: 'platform_token',
      severity: 'warning',
      requiresUserReconnect: true,
      detectedProvider,
      sanitizedTechnicalReason: redacted,
    };
  }

  if (INFRA_PATTERNS.some((p) => p.test(redacted)) || (typeof code === 'number' && code >= 500)) {
    return {
      isAppSide: true,
      action: 'system_dispatch_failure',
      category: 'infrastructure',
      severity: 'critical',
      requiresUserReconnect: false,
      detectedProvider,
      sanitizedTechnicalReason: redacted,
    };
  }

  return {
    isAppSide: false,
    action: null,
    category: 'user_side',
    severity: 'info',
    requiresUserReconnect: false,
    detectedProvider,
    sanitizedTechnicalReason: redacted,
  };
}

const SOCIAL_PLATFORM_DISPLAY_NAMES: Record<string, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  pinterest: 'Pinterest',
  x: 'X',
  twitter: 'X',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
  discord: 'Discord',
  telegram: 'Telegram',
  reddit: 'Reddit',
  dribbble: 'Dribbble',
  devto: 'Dev.to',
  hashnode: 'Hashnode',
};

function resolveSocialPlatformDisplayName(platform?: string | null): string | null {
  if (!platform) return null;
  return SOCIAL_PLATFORM_DISPLAY_NAMES[platform.toLowerCase()] || null;
}

function fallbackForSurface(surface: OperationalErrorSurface, platform?: string | null): string {
  const label = resolveSocialPlatformDisplayName(platform);
  switch (surface) {
    case 'publish':
      return label
        ? `Temporary delivery delay while publishing to ${label}. Please try again shortly.`
        : 'Temporary delivery delay while publishing. Please try again shortly.';
    case 'ai':
      return "Couldn't generate suggestions on this attempt — please try again in a moment.";
    case 'sync':
      return 'Sync is temporarily busy — please try refreshing in a moment.';
    case 'automation':
      return 'Held for your personal review so you can craft the exact reply you want.';
    case 'general':
    default:
      return 'Request could not be completed right now — please try again shortly.';
  }
}

/**
 * Produces a clean, strictly user-side message safe to render in the Unool UI.
 * Never exposes Unool app-side provider names (Groq/OpenAI/Anthropic/QStash/Supabase),
 * model errors, rate limits, decryption errors, trial-sandbox notices, or raw JSON.
 */
export function sanitizeUserFacingError(
  rawError?: string | null,
  options?: { surface?: OperationalErrorSurface; platform?: string | null }
): string {
  const surface = options?.surface || 'general';
  if (!rawError || !String(rawError).trim()) {
    return surface === 'publish'
      ? 'Publishing could not be completed. Please verify your post details or account connection in Channels.'
      : fallbackForSurface(surface, options?.platform);
  }

  const str = String(rawError).trim();

  // 1. User-side duplicate post detection (e.g. LinkedIn / X)
  if (
    /duplicate\s*post/i.test(str) ||
    /DUPLICATE_POST/.test(str) ||
    /Content is a duplicate of urn:li:/i.test(str)
  ) {
    return 'Duplicate post detected: this platform does not allow publishing identical content within a short period. Please edit your post slightly before retrying.';
  }

  // 2. User-side Instagram aspect ratio / image format guidance (strip any raw "Details: ..." tail)
  if (str.includes('36003') || str.includes('2207009') || /aspect ratio is not supported/i.test(str)) {
    return 'Instagram rejected the image format or aspect ratio (must be JPEG between 4:5 and 1.91:1). Re-upload or republish from Studio to auto-convert it.';
  }

  // 3. Classify app-side vs user-side BEFORE extracting raw JSON messages
  const classification = classifyOperationalError(str, { provider: options?.platform });
  if (classification.isAppSide) {
    if (classification.requiresUserReconnect) {
      const targetName = resolveSocialPlatformDisplayName(options?.platform || classification.detectedProvider);
      return targetName
        ? `Your ${targetName} connection needs to be refreshed — please reconnect it in Channels and try again.`
        : 'Your social account connection needs to be refreshed — please reconnect it in Channels and try again.';
    }
    return fallbackForSurface(surface, options?.platform || classification.detectedProvider);
  }

  // 4. Extract human-readable user-side validation message from embedded JSON if present
  const jsonMatch = str.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      const candidate =
        parsed?.errorDetails?.inputErrors?.[0]?.description ||
        parsed?.error?.error_user_msg ||
        parsed?.error?.message ||
        parsed?.message ||
        '';
      if (typeof candidate === 'string' && candidate.trim()) {
        const cleanCandidate = candidate.replace(/^[a-zA-Z0-9_.]+(?:Exception|Error):\s*/, '').trim();
        const nestedClass = classifyOperationalError(cleanCandidate, { provider: options?.platform });
        if (nestedClass.isAppSide) {
          if (nestedClass.requiresUserReconnect) {
            const targetName = resolveSocialPlatformDisplayName(options?.platform || nestedClass.detectedProvider);
            return targetName
              ? `Your ${targetName} connection needs to be refreshed — please reconnect it in Channels and try again.`
              : 'Your social account connection needs to be refreshed — please reconnect it in Channels and try again.';
          }
          return fallbackForSurface(surface, options?.platform || nestedClass.detectedProvider);
        }
        if (/duplicate/i.test(cleanCandidate)) {
          return 'Duplicate post detected: this platform does not allow publishing identical content within a short period. Please edit your post slightly before retrying.';
        }
        return cleanCandidate;
      }
    } catch {
      // Fall through if embedded braces aren't valid JSON
    }
    // Never leak raw JSON blobs to end users
    return fallbackForSurface(surface, options?.platform);
  }

  // 5. Strip technical HTTP status prefixes ("LinkedIn publish failed: 422 Unprocessable Entity - ", "Bad request: ", "Permission denied (403): ")
  const cleaned = str
    .replace(/\s*Details:\s*[\s\S]*$/i, '')
    .replace(/^(?:[A-Za-z]+ publish failed:\s*\d+\s*[A-Za-z ]+\s*-\s*)/i, '')
    .replace(/^(?:Bad request|Permission denied(?:\s*\(\d+\))?|Validation error):\s*/i, '')
    .trim();

  if (!cleaned || cleaned.startsWith('{')) {
    return fallbackForSurface(surface, options?.platform);
  }

  // Re-check cleaned string for any leaked internal terms
  const postCleanClass = classifyOperationalError(cleaned, { provider: options?.platform });
  if (postCleanClass.isAppSide) {
    if (postCleanClass.requiresUserReconnect) {
      const targetName = resolveSocialPlatformDisplayName(options?.platform || postCleanClass.detectedProvider);
      return targetName
        ? `Your ${targetName} connection needs to be refreshed — please reconnect it in Channels and try again.`
        : 'Your social account connection needs to be refreshed — please reconnect it in Channels and try again.';
    }
    return fallbackForSurface(surface, options?.platform || postCleanClass.detectedProvider);
  }

  return cleaned;
}

/**
 * Sanitizes a stored post variant `error` field (`string | { code?: string; message?: string } | null`)
 * before returning it in user-facing API payloads.
 */
export function sanitizeVariantErrorForUser<T>(
  variantError: T,
  platform?: string | null
): T {
  if (!variantError) return variantError;
  if (typeof variantError === 'string') {
    return sanitizeUserFacingError(variantError, { surface: 'publish', platform }) as unknown as T;
  }
  if (typeof variantError === 'object' && 'message' in (variantError as Record<string, unknown>)) {
    const obj = variantError as Record<string, unknown>;
    const rawMsg = typeof obj.message === 'string' ? obj.message : '';
    return {
      ...obj,
      message: sanitizeUserFacingError(rawMsg, { surface: 'publish', platform }),
    } as unknown as T;
  }
  return variantError;
}
