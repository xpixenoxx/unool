/**
 * Pure, client-safe helpers for Custom Comment Reply Templates.
 *
 * Allows creators to configure up to 3 custom public comment reply templates
 * that are picked randomly (rotating away from the immediately preceding reply)
 * for `positive` and `link_request` comments instead of AI-generated public text.
 */

export const MAX_CUSTOM_COMMENT_TEMPLATES = 3;
export const MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH = 300;

export type CustomCommentTemplatesPlatform = 'instagram' | 'facebook' | 'threads';

export interface CustomCommentTemplatesConfig {
  enabled: boolean;
  templates: string[];
}

const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function sanitizeTemplateValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(CONTROL_CHARS_REGEX, '')
    .trim()
    .slice(0, MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH);
}

/**
 * Normalizes an arbitrary value into at most 3 non-empty, control-char-stripped,
 * trimmed template strings capped at 300 characters each.
 */
export function normalizeCustomCommentTemplates(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: string[] = [];
  for (const item of raw) {
    const val = sanitizeTemplateValue(item);
    if (!val) continue;
    cleaned.push(val);
    if (cleaned.length >= MAX_CUSTOM_COMMENT_TEMPLATES) break;
  }
  return cleaned;
}

/**
 * Pads an array of templates to exactly 3 slots while preserving slot positions
 * so UI inputs 1/2/3 never shift while editing.
 */
export function padCustomCommentTemplates(raw: unknown): [string, string, string] {
  const source = Array.isArray(raw) ? raw : [];
  return [
    sanitizeTemplateValue(source[0]),
    sanitizeTemplateValue(source[1]),
    sanitizeTemplateValue(source[2]),
  ];
}

/**
 * Normalizes a config object supporting both snake_case DB columns and camelCase API fields.
 */
export function normalizeCustomCommentTemplatesConfig(
  raw?: Record<string, unknown> | null
): CustomCommentTemplatesConfig {
  if (!raw || typeof raw !== 'object') {
    return { enabled: false, templates: [] };
  }
  const enabled = Boolean(
    raw.custom_comment_replies_enabled ?? raw.customCommentRepliesEnabled ?? false
  );
  const templates = normalizeCustomCommentTemplates(
    raw.custom_comment_reply_templates ?? raw.customCommentReplyTemplates
  );
  return { enabled, templates };
}

/**
 * Determines whether a classified comment is eligible to use the user's custom
 * reply templates instead of an AI-generated public reply.
 *
 * Eligible ONLY for `positive` and `link_request` classifications when:
 * - the custom template toggle is enabled,
 * - at least 1 non-empty template is configured, and
 * - the corresponding intent toggle (`autoReplyPositive` / `autoReplyLinkRequests`) is not disabled.
 */
export function shouldUseCustomCommentTemplate(params: {
  classification?: string | null;
  customCommentRepliesEnabled?: boolean;
  customCommentReplyTemplates?: string[];
  autoReplyPositive?: boolean;
  autoReplyLinkRequests?: boolean;
}): boolean {
  if (params.customCommentRepliesEnabled !== true) return false;
  if (normalizeCustomCommentTemplates(params.customCommentReplyTemplates).length === 0) {
    return false;
  }
  if (params.classification === 'positive') {
    return params.autoReplyPositive !== false;
  }
  if (params.classification === 'link_request') {
    return params.autoReplyLinkRequests !== false;
  }
  return false;
}

function normalizeForComparison(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function pickRandomIndex(length: number): number {
  if (length <= 1) return 0;
  try {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % length;
  } catch {
    return Math.floor(Math.random() * length);
  }
}

/**
 * Picks one custom comment reply template uniformly at random.
 * When 2+ distinct templates are configured, avoids repeating the immediately
 * preceding reply (`recentReplies[0]`).
 */
export function pickRandomCustomCommentTemplate(
  templates: string[],
  recentReplies?: string[]
): string | null {
  const pool = normalizeCustomCommentTemplates(templates);
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];

  const lastReply = recentReplies?.[0] ? normalizeForComparison(recentReplies[0]) : '';
  const candidates = lastReply
    ? pool.filter((tpl) => normalizeForComparison(tpl) !== lastReply)
    : pool;
  const finalPool = candidates.length > 0 ? candidates : pool;
  return finalPool[pickRandomIndex(finalPool.length)];
}
