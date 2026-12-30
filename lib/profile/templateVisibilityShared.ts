import {
  CANONICAL_TEMPLATE_NAMES,
  DEFAULT_TEMPLATE_ID,
  VALID_TEMPLATE_IDS,
  normalizeTemplateId,
} from '@/lib/profile/templateNormalization';

export const ALL_CANONICAL_TEMPLATE_IDS: string[] = Object.keys(CANONICAL_TEMPLATE_NAMES);

export interface TemplateVisibilityConfig {
  enabledTemplateIds: string[];
  fallbackTemplateId: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

export function getDefaultTemplateVisibilityConfig(): TemplateVisibilityConfig {
  return {
    enabledTemplateIds: [...ALL_CANONICAL_TEMPLATE_IDS],
    fallbackTemplateId: DEFAULT_TEMPLATE_ID,
    updatedBy: null,
    updatedAt: null,
  };
}

export function normalizeTemplateVisibilityConfig(
  input?: Partial<{
    enabledTemplateIds: unknown;
    fallbackTemplateId: unknown;
    updatedBy: string | null;
    updatedAt: string | null;
  }> | null
): TemplateVisibilityConfig {
  const seen = new Set<string>();
  const rawList = Array.isArray(input?.enabledTemplateIds) ? input!.enabledTemplateIds : [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const raw = item.trim().toLowerCase();
    if (!raw) continue;
    const canonical = normalizeTemplateId(raw);
    if (VALID_TEMPLATE_IDS.has(canonical)) {
      seen.add(canonical);
    }
  }

  // Preserve canonical registry order; default to all if empty
  const enabledTemplateIds =
    seen.size > 0
      ? ALL_CANONICAL_TEMPLATE_IDS.filter((id) => seen.has(id))
      : [...ALL_CANONICAL_TEMPLATE_IDS];

  const enabledSet = new Set(enabledTemplateIds);
  const rawFallback =
    typeof input?.fallbackTemplateId === 'string' && input.fallbackTemplateId.trim()
      ? normalizeTemplateId(input.fallbackTemplateId)
      : DEFAULT_TEMPLATE_ID;

  let fallbackTemplateId = rawFallback;
  if (!enabledSet.has(fallbackTemplateId)) {
    fallbackTemplateId = enabledSet.has(DEFAULT_TEMPLATE_ID)
      ? DEFAULT_TEMPLATE_ID
      : enabledTemplateIds[0];
  }

  return {
    enabledTemplateIds,
    fallbackTemplateId,
    updatedBy: input?.updatedBy ?? null,
    updatedAt: input?.updatedAt ?? null,
  };
}

export type TemplateVisibilityValidationResult =
  | {
      valid: true;
      normalized: {
        enabledTemplateIds: string[];
        fallbackTemplateId: string;
      };
    }
  | {
      valid: false;
      error: string;
    };

export function validateTemplateVisibilityPayload(input: {
  enabledTemplateIds: unknown;
  fallbackTemplateId: unknown;
}): TemplateVisibilityValidationResult {
  if (!Array.isArray(input.enabledTemplateIds)) {
    return { valid: false, error: 'enabledTemplateIds must be an array of template IDs.' };
  }

  const seen = new Set<string>();
  for (const raw of input.enabledTemplateIds) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const trimmed = raw.trim().toLowerCase();
    if (!VALID_TEMPLATE_IDS.has(trimmed)) {
      const normalized = normalizeTemplateId(trimmed);
      // Reject truly unknown IDs instead of silently mapping to 'lone'
      if (normalized === DEFAULT_TEMPLATE_ID && trimmed !== 'lone' && trimmed !== 'minimal' && trimmed !== 'minimalist' && trimmed !== 'default') {
        return { valid: false, error: `Unknown template ID: "${raw}".` };
      }
      seen.add(normalized);
    } else {
      seen.add(trimmed);
    }
  }

  if (seen.size === 0) {
    return { valid: false, error: 'At least one template must remain enabled.' };
  }

  if (typeof input.fallbackTemplateId !== 'string' || !input.fallbackTemplateId.trim()) {
    return { valid: false, error: 'Please select a fallback template.' };
  }

  const rawFallback = input.fallbackTemplateId.trim().toLowerCase();
  const canonicalFallback = VALID_TEMPLATE_IDS.has(rawFallback)
    ? rawFallback
    : normalizeTemplateId(rawFallback);

  if (
    !VALID_TEMPLATE_IDS.has(canonicalFallback) ||
    (canonicalFallback === DEFAULT_TEMPLATE_ID &&
      rawFallback !== 'lone' &&
      rawFallback !== 'minimal' &&
      rawFallback !== 'minimalist' &&
      rawFallback !== 'default')
  ) {
    return { valid: false, error: `Unknown fallback template ID: "${input.fallbackTemplateId}".` };
  }

  if (!seen.has(canonicalFallback)) {
    return {
      valid: false,
      error: 'The fallback template must be one of the enabled templates.',
    };
  }

  const enabledTemplateIds = ALL_CANONICAL_TEMPLATE_IDS.filter((id) => seen.has(id));
  return {
    valid: true,
    normalized: {
      enabledTemplateIds,
      fallbackTemplateId: canonicalFallback,
    },
  };
}

export function isTemplateEnabled(
  templateId: string | null | undefined,
  config: Pick<TemplateVisibilityConfig, 'enabledTemplateIds'>
): boolean {
  const canonical = normalizeTemplateId(templateId);
  return config.enabledTemplateIds.includes(canonical);
}

export function resolveEffectiveTemplateId(
  templateId: string | null | undefined,
  config: Pick<TemplateVisibilityConfig, 'enabledTemplateIds' | 'fallbackTemplateId'>
): string {
  const canonical = normalizeTemplateId(templateId);
  if (config.enabledTemplateIds.includes(canonical)) {
    return canonical;
  }
  const normalizedFallback = normalizeTemplateId(config.fallbackTemplateId);
  if (config.enabledTemplateIds.includes(normalizedFallback)) {
    return normalizedFallback;
  }
  return config.enabledTemplateIds[0] || DEFAULT_TEMPLATE_ID;
}

export function filterEnabledTemplates<T extends { id: string }>(
  templates: T[],
  config: Pick<TemplateVisibilityConfig, 'enabledTemplateIds'>
): T[] {
  const enabledSet = new Set(config.enabledTemplateIds);
  return templates.filter((t) => enabledSet.has(normalizeTemplateId(t.id)));
}
