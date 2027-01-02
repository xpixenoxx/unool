export interface TriageRationaleContext {
  channel?: 'comment' | 'dm' | 'story' | 'threads';
  classification?: string | null;
}

const INTERNAL_TECHNICAL_PATTERNS: RegExp[] = [
  /classification\s+failed/i,
  /\bai\s+classification\b/i,
  /\bdm\s+classification\b/i,
  /\bcomment\s+classification\b/i,
  /\bmodel_not_found\b/i,
  /\bmodel\b[^.\n]{0,80}\b(?:does\s+not\s+exist|doesn'?t\s+exist|isn'?t\s+exist|not\s+found|decommissioned|deprecated|limit|unavailable|overloaded)\b/i,
  /\bdo\s+not\s+have\s+access\b/i,
  /\ball\b[^.\n]{0,40}\bfallback[s]?\s+failed\b/i,
  /\bfallback\b[^.\n]{0,40}\balso\s+failed\b/i,
  /\brate[_ ]?limit\b/i,
  /\btokens\s+per\s+(?:minute|day)\b/i,
  /\brequests\s+per\s+(?:minute|day)\b/i,
  /\b(?:tpm|tpd|rpm|rpd)\b/i,
  /\btoo\s+many\s+requests\b/i,
  /\brequest\s+too\s+large\b/i,
  /\b(?:groq|openai|anthropic|gemini|workers\s+ai|gpt-oss|qwen|llama-|allam-)\b/i,
  /\bgroq_api_key\b/i,
  /\bapi[_ ]?key\b/i,
  /\bapi\s+error\b/i,
  /\boauth(?:exception)?\b/i,
  /\bfailed\s+to\s+decrypt\b/i,
  /\btoken\s+expired\b/i,
  /\bgraph\s+api\b/i,
  /\bmeta\s+api\b/i,
  /\bpermission\s+denied\b/i,
  /\bhttp\s+\d{3}\b/i,
  /\b(?:401|403|404|429|500|502|503|504)\b/,
  /\boutbound\s+dispatch\s+failed\b/i,
  /\breply\s+delivery\s+failed\b/i,
  /\bsend\s+failed\b/i,
  /\bprivate\s+dm\s+failed\b/i,
  /\bfailed\s+to\s+post\s+reply\b/i,
  /\bparse_error\b/i,
  /\bfailed_generation\b/i,
  /\bjson_validate_failed\b/i,
  /\bno\s+valid\s+json\b/i,
  /\btime\s+budget\s+exceeded\b/i,
  /\btimeout\b/i,
  /\b(?:econnreset|etimedout|fetch\s+failed|network_error)\b/i,
  /\bexception:/i,
  /\b(?:typeerror|referenceerror)\b/i,
  /\bplan\s+quota\s+data\s+unavailable\b/i,
  /\busage\s+quota\s+temporarily\s+unavailable\b/i,
  /\bquota\s+temporarily\s+unavailable\b/i,
  /\bapplication\s+request\s+limit\b/i,
  /\buser\s+request\s+limit\b/i,
  /\b(?:quotaexceeded|dailylimitexceeded|ratelimitexceeded)\b/i,
  /\btrial\s+access\b/i,
  /\bapi[- ]sandbox\b/i,
  /\b(?:qstash|upstash|supabase|redis|postgres|pgrst\d+|encryption_key)\b/i,
];

/**
 * Detects whether a triage/log rationale string exposes internal AI provider,
 * model, rate-limit, API, auth, parse, or dispatch failure details.
 */
export function isInternalTechnicalRationale(raw?: string | null): boolean {
  const text = String(raw || '').trim();
  if (!text) return false;
  return INTERNAL_TECHNICAL_PATTERNS.some((pattern) => pattern.test(text));
}

function getBrandSafeFallbackRationale(context?: TriageRationaleContext): string {
  const cls = String(context?.classification || '').toLowerCase();
  const channel = context?.channel;

  if (cls === 'negative' || cls === 'harmful') {
    return 'Held for your personal attention so you can handle this message directly.';
  }
  if (cls === 'purchase_intent' || cls === 'question') {
    return 'Routed to your queue so you can share the most accurate, personalized reply.';
  }
  if (channel === 'dm') {
    return 'Routed to your inbox for a personal reply so this conversation gets the best touch.';
  }
  if (channel === 'story') {
    return 'Held for your personal review so you can reply to this story interaction directly.';
  }
  if (channel === 'threads') {
    return 'Held for your personal review so you can reply in your exact voice.';
  }
  return 'Held for your personal review so you can craft the exact reply you want.';
}

/**
 * Replaces any internal technical/AI/model/provider error message with a
 * creator-friendly, brand-safe explanation while preserving legitimate
 * business and moderation rationales untouched.
 */
export function sanitizeTriageRationale(
  raw?: string | null,
  context?: TriageRationaleContext
): string {
  const text = String(raw || '').trim();
  if (!text || isInternalTechnicalRationale(text)) {
    return getBrandSafeFallbackRationale(context);
  }
  return text;
}
