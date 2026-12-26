import { Redis } from '@upstash/redis';
import { config as envConfig } from '@/lib/config/schema';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { normalizeTemplateId } from '@/lib/profile/templateNormalization';
import { logger } from '@/lib/logger';
import {
  getDefaultTemplateVisibilityConfig,
  normalizeTemplateVisibilityConfig,
  validateTemplateVisibilityPayload,
  type TemplateVisibilityConfig,
} from '@/lib/profile/templateVisibilityShared';

export {
  ALL_CANONICAL_TEMPLATE_IDS,
  filterEnabledTemplates,
  getDefaultTemplateVisibilityConfig,
  isTemplateEnabled,
  normalizeTemplateVisibilityConfig,
  resolveEffectiveTemplateId,
  validateTemplateVisibilityPayload,
  type TemplateVisibilityConfig,
  type TemplateVisibilityValidationResult,
} from '@/lib/profile/templateVisibilityShared';

const CACHE_KEY = 'admin:template_visibility:v1';
const MEMORY_TTL_MS = 15_000;
const REDIS_TTL_SECONDS = 60;
const REDIS_TIMEOUT_MS = 250;

let redisClient: Redis | null = null;
let memoryCache: { value: TemplateVisibilityConfig; expiresAt: number } | null = null;
let inFlightRead: Promise<TemplateVisibilityConfig> | null = null;

function getRedis(): Redis | null {
  if (!envConfig.UPSTASH_REDIS_REST_URL || !envConfig.UPSTASH_REDIS_REST_TOKEN) return null;
  if (!redisClient) {
    try {
      redisClient = new Redis({
        url: envConfig.UPSTASH_REDIS_REST_URL,
        token: envConfig.UPSTASH_REDIS_REST_TOKEN,
      });
    } catch {
      return null;
    }
  }
  return redisClient;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('Redis timeout')), ms)),
  ]);
}

export function clearTemplateVisibilityCache(): void {
  memoryCache = null;
  inFlightRead = null;
}

async function writeCache(value: TemplateVisibilityConfig): Promise<void> {
  memoryCache = { value, expiresAt: Date.now() + MEMORY_TTL_MS };
  const r = getRedis();
  if (!r) return;
  try {
    await withTimeout(r.set(CACHE_KEY, JSON.stringify(value), { ex: REDIS_TTL_SECONDS }), REDIS_TIMEOUT_MS);
  } catch {
    // Non-fatal: DB remains source of truth
  }
}

export async function getTemplateVisibilityConfig(options?: {
  bypassCache?: boolean;
}): Promise<TemplateVisibilityConfig> {
  const bypassCache = Boolean(options?.bypassCache);
  if (!bypassCache && memoryCache && memoryCache.expiresAt > Date.now()) {
    return memoryCache.value;
  }

  if (!bypassCache && inFlightRead) {
    return inFlightRead;
  }

  const run = async (): Promise<TemplateVisibilityConfig> => {
    // 1. Check cross-isolate Redis cache
    if (!bypassCache) {
      const r = getRedis();
      if (r) {
        try {
          const raw = await withTimeout(r.get(CACHE_KEY), REDIS_TIMEOUT_MS);
          if (raw) {
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            const normalized = normalizeTemplateVisibilityConfig(parsed);
            memoryCache = { value: normalized, expiresAt: Date.now() + MEMORY_TTL_MS };
            return normalized;
          }
        } catch {
          // Fall through to DB
        }
      }
    }

    // 2. Primary table: public.admin_template_settings
    try {
      const { data, error } = await supabaseAdmin
        .from('admin_template_settings')
        .select('enabled_template_ids, fallback_template_id, updated_by, updated_at')
        .eq('id', 'default')
        .maybeSingle();

      if (!error && data) {
        const normalized = normalizeTemplateVisibilityConfig({
          enabledTemplateIds: data.enabled_template_ids,
          fallbackTemplateId: data.fallback_template_id,
          updatedBy: data.updated_by ?? null,
          updatedAt: data.updated_at ?? null,
        });
        await writeCache(normalized);
        return normalized;
      }
    } catch {
      // Table may not exist yet or supabaseAdmin may be mocked in tests — try audit fallback
    }

    // 3. Resilient fallback: latest template_visibility_update in public.admin_audit_log
    try {
      const { data: auditRow, error: auditErr } = await supabaseAdmin
        .from('admin_audit_log')
        .select('metadata, created_at')
        .eq('action', 'template_visibility_update')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!auditErr && auditRow?.metadata) {
        const meta = auditRow.metadata as Record<string, unknown>;
        if (Array.isArray(meta.enabled_template_ids)) {
          const normalized = normalizeTemplateVisibilityConfig({
            enabledTemplateIds: meta.enabled_template_ids,
            fallbackTemplateId: meta.fallback_template_id,
            updatedBy: typeof meta.updated_by === 'string' ? meta.updated_by : null,
            updatedAt: (auditRow.created_at as string) ?? null,
          });
          await writeCache(normalized);
          return normalized;
        }
      }
    } catch {
      // Non-fatal fallback to all-enabled defaults
    }

    const defaults = getDefaultTemplateVisibilityConfig();
    memoryCache = { value: defaults, expiresAt: Date.now() + MEMORY_TTL_MS };
    return defaults;
  };

  if (bypassCache) {
    return run();
  }

  inFlightRead = run();
  try {
    return await inFlightRead;
  } finally {
    inFlightRead = null;
  }
}

export async function saveTemplateVisibilityConfig(
  input: { enabledTemplateIds: unknown; fallbackTemplateId: unknown },
  adminIdentifier: string
): Promise<TemplateVisibilityConfig> {
  const validation = validateTemplateVisibilityPayload(input);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const nowIso = new Date().toISOString();
  const saved: TemplateVisibilityConfig = {
    enabledTemplateIds: validation.normalized.enabledTemplateIds,
    fallbackTemplateId: validation.normalized.fallbackTemplateId,
    updatedBy: adminIdentifier,
    updatedAt: nowIso,
  };

  let persisted = false;

  // 1. Upsert into primary table public.admin_template_settings
  try {
    const { error: upsertErr } = await supabaseAdmin
      .from('admin_template_settings')
      .upsert(
        {
          id: 'default',
          enabled_template_ids: saved.enabledTemplateIds,
          fallback_template_id: saved.fallbackTemplateId,
          updated_by: adminIdentifier,
          updated_at: nowIso,
        },
        { onConflict: 'id' }
      );
    if (!upsertErr) {
      persisted = true;
    } else {
      logger.warn('admin_template_settings upsert skipped', { message: upsertErr.message });
    }
  } catch (err) {
    logger.warn('admin_template_settings table unavailable, using audit log fallback', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Always record in admin_audit_log (permanent table in production Supabase)
  try {
    let adminUserId: string | null = null;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (isUuid.test(adminIdentifier)) {
      adminUserId = adminIdentifier;
    } else {
      const { data: firstAdmin } = await supabaseAdmin
        .from('admin_users')
        .select('id')
        .limit(1)
        .maybeSingle();
      if (firstAdmin?.id) {
        adminUserId = firstAdmin.id;
      }
    }

    if (adminUserId) {
      const { error: auditErr } = await supabaseAdmin.from('admin_audit_log').insert({
        admin_user_id: adminUserId,
        action: 'template_visibility_update',
        target_type: 'template_settings',
        target_id: null,
        metadata: {
          enabled_template_ids: saved.enabledTemplateIds,
          fallback_template_id: saved.fallbackTemplateId,
          updated_by: adminIdentifier,
        },
      });
      if (!auditErr) {
        persisted = true;
      } else {
        logger.warn('admin_audit_log insert skipped for template visibility', {
          message: auditErr.message,
        });
      }
    }
  } catch (err) {
    logger.warn('Failed to write template visibility audit log', {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  clearTemplateVisibilityCache();
  await writeCache(saved);

  if (!persisted) {
    logger.warn('Template visibility config cached in memory/Redis only (no DB table accepted write)');
  }

  return saved;
}

export interface TemplateUsageCounts {
  counts: Record<string, number>;
  subdomainsByTemplate: Record<string, string[]>;
}

export async function getTemplateUsageCounts(): Promise<TemplateUsageCounts> {
  const counts: Record<string, number> = {};
  const subdomainsByTemplate: Record<string, string[]> = {};

  try {
    const { data, error } = await supabaseAdmin
      .from('profiles')
      .select('subdomain, theme')
      .is('deleted_at', null);

    if (error || !Array.isArray(data)) {
      return { counts, subdomainsByTemplate };
    }

    for (const row of data) {
      const theme = (row?.theme as Record<string, unknown> | null) || {};
      const templateId = normalizeTemplateId(
        typeof theme.template === 'string'
          ? theme.template
          : typeof theme.preset === 'string'
            ? theme.preset
            : 'lone'
      );
      counts[templateId] = (counts[templateId] || 0) + 1;
      if (typeof row?.subdomain === 'string' && row.subdomain.trim()) {
        if (!subdomainsByTemplate[templateId]) {
          subdomainsByTemplate[templateId] = [];
        }
        subdomainsByTemplate[templateId].push(row.subdomain.trim().toLowerCase());
      }
    }
  } catch {
    // Non-fatal usage stats lookup
  }

  return { counts, subdomainsByTemplate };
}
