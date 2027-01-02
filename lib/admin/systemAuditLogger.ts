import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';
import {
  classifyOperationalError,
  redactSecretsFromDiagnostic,
  type SystemAuditAction,
} from '@/lib/errors/operationalErrorGuard';

export interface LogSystemIncidentInput {
  action?: SystemAuditAction;
  rawError: unknown;
  service: string;
  provider?: string | null;
  model?: string | null;
  platform?: string | null;
  statusCode?: number | null;
  workspaceId?: string | null;
  connectionId?: string | null;
  extraMetadata?: Record<string, unknown>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_ID_CACHE_TTL_MS = 10 * 60 * 1000;
const INCIDENT_DEDUP_WINDOW_MS = 5 * 60 * 1000;
const MAX_DEDUP_ENTRIES = 500;

let cachedPrimaryAdminId: { id: string; expiresAt: number } | null = null;
const recentIncidentDedup = new Map<string, number>();
let forceEnableInTests = false;

export function resetSystemAuditLoggerCacheForTests(): void {
  cachedPrimaryAdminId = null;
  recentIncidentDedup.clear();
}

export function setSystemAuditLoggerEnabledInTests(enabled: boolean): void {
  forceEnableInTests = enabled;
}

async function resolvePrimaryAdminUserId(): Promise<string | null> {
  const now = Date.now();
  if (cachedPrimaryAdminId && cachedPrimaryAdminId.expiresAt > now) {
    return cachedPrimaryAdminId.id;
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('admin_users')
      .select('id, role')
      .order('created_at', { ascending: true })
      .limit(5);

    if (error || !Array.isArray(data) || data.length === 0) {
      return null;
    }

    const superAdmin = data.find((row: { id?: string; role?: string }) => row.role === 'super_admin' && row.id);
    const chosenId = superAdmin?.id || data[0]?.id || null;
    if (chosenId && UUID_REGEX.test(chosenId)) {
      cachedPrimaryAdminId = { id: chosenId, expiresAt: now + ADMIN_ID_CACHE_TTL_MS };
      return chosenId;
    }
    return null;
  } catch {
    return null;
  }
}

function buildDedupSignature(
  action: SystemAuditAction,
  provider: string,
  service: string,
  workspaceKey: string,
  reason: string
): string {
  const normalizedReason = reason
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
    .replace(/\d+/g, '#')
    .slice(0, 120);
  return `${action}|${provider}|${service}|${workspaceKey}|${normalizedReason}`;
}

function shouldSkipAsDuplicate(signature: string, now: number): boolean {
  const existingExpiry = recentIncidentDedup.get(signature);
  if (existingExpiry && existingExpiry > now) {
    return true;
  }

  if (recentIncidentDedup.size >= MAX_DEDUP_ENTRIES) {
    for (const [k, exp] of recentIncidentDedup.entries()) {
      if (exp <= now || recentIncidentDedup.size >= MAX_DEDUP_ENTRIES) {
        recentIncidentDedup.delete(k);
      }
      if (recentIncidentDedup.size < MAX_DEDUP_ENTRIES - 50) break;
    }
  }

  recentIncidentDedup.set(signature, now + INCIDENT_DEDUP_WINDOW_MS);
  return false;
}

/**
 * Records Unool app-side / provider / API-token / rate-limit / AI-model incidents into
 * `public.admin_audit_log` so admins see full diagnostics in `/admin/audit` while end
 * users only ever see clean user-side messages in the product UI.
 *
 * Non-blocking, secret-redacted, and deduplicated per 5-minute window.
 */
export async function reportOperationalErrorToAdminAudit(
  input: LogSystemIncidentInput
): Promise<boolean> {
  if ((process.env.NODE_ENV === 'test' || process.env.VITEST) && !forceEnableInTests) {
    return false;
  }
  try {
    const providerHint = input.provider || input.platform || null;
    const classified = classifyOperationalError(input.rawError, {
      provider: providerHint,
      statusCode: input.statusCode,
    });

    const effectiveAction = input.action || classified.action;
    if (!effectiveAction) {
      // Pure user-side validation issue — does not belong in Security/System Audit Log
      return false;
    }

    const provider =
      (input.provider || input.platform || classified.detectedProvider || 'unool').toLowerCase();
    const redactedError =
      classified.sanitizedTechnicalReason ||
      redactSecretsFromDiagnostic(
        input.rawError instanceof Error ? input.rawError.message : String(input.rawError || '')
      );
    if (!redactedError) return false;

    const workspaceId = input.workspaceId && UUID_REGEX.test(input.workspaceId) ? input.workspaceId : null;
    const now = Date.now();
    const signature = buildDedupSignature(
      effectiveAction,
      provider,
      input.service,
      workspaceId || 'global',
      redactedError
    );
    if (shouldSkipAsDuplicate(signature, now)) {
      return false;
    }

    const adminUserId = await resolvePrimaryAdminUserId();
    if (!adminUserId) {
      logger.warn('reportOperationalErrorToAdminAudit skipped: no admin_users row available', {
        action: effectiveAction,
        service: input.service,
        provider,
      });
      return false;
    }

    const summaryParts = [
      provider.toUpperCase(),
      input.model ? `model=${input.model}` : null,
      input.statusCode ? `HTTP ${input.statusCode}` : null,
      `[${input.service}]`,
    ].filter(Boolean);
    const reasonSummary = `${summaryParts.join(' • ')} — ${redactedError.slice(0, 320)}`;

    const { error } = await supabaseAdmin.from('admin_audit_log').insert({
      admin_user_id: adminUserId,
      action: effectiveAction,
      target_type: workspaceId ? 'workspace' : 'system',
      target_id: workspaceId,
      metadata: {
        systemGenerated: true,
        source: 'Unool System Monitor',
        severity: classified.severity === 'info' ? 'warning' : classified.severity,
        category: classified.category,
        provider,
        ...(input.platform ? { platform: input.platform } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(typeof input.statusCode === 'number' ? { statusCode: input.statusCode } : {}),
        service: input.service,
        ...(workspaceId ? { workspaceId } : {}),
        ...(input.connectionId ? { connectionId: input.connectionId } : {}),
        reason: reasonSummary,
        rawError: redactedError,
        ...(input.extraMetadata ? input.extraMetadata : {}),
      },
      user_agent: 'Unool-System-Monitor/1.0',
    });

    if (error) {
      logger.warn('Failed to write system incident to admin_audit_log', {
        action: effectiveAction,
        service: input.service,
        error: error.message,
      });
      return false;
    }

    return true;
  } catch (err) {
    logger.debug('reportOperationalErrorToAdminAudit non-fatal error', {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
