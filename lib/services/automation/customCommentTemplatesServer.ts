import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  normalizeCustomCommentTemplatesConfig,
  type CustomCommentTemplatesConfig,
  type CustomCommentTemplatesPlatform,
} from './customCommentTemplates';

const WORKSPACE_SETTINGS_KEY: Record<CustomCommentTemplatesPlatform, string> = {
  instagram: 'instagram_automation_custom_comment_replies',
  facebook: 'facebook_automation',
  threads: 'threads_automation',
};

function hasExplicitTemplateColumns(row?: Record<string, unknown> | null): boolean {
  if (!row || typeof row !== 'object') return false;
  return (
    row.custom_comment_replies_enabled !== undefined ||
    row.customCommentRepliesEnabled !== undefined ||
    row.custom_comment_reply_templates !== undefined ||
    row.customCommentReplyTemplates !== undefined
  );
}

/**
 * Resolves the effective Custom Comment Reply Templates configuration for a workspace & platform.
 * Reads native table columns first and falls back to `workspaces.settings` when the additive
 * migration columns are not present on the row yet.
 */
export async function resolveEffectiveCustomCommentTemplates(
  configRow: Record<string, unknown> | null | undefined,
  workspaceId: string,
  platform: CustomCommentTemplatesPlatform
): Promise<CustomCommentTemplatesConfig> {
  if (hasExplicitTemplateColumns(configRow)) {
    return normalizeCustomCommentTemplatesConfig(configRow);
  }

  if (!workspaceId) {
    return { enabled: false, templates: [] };
  }

  try {
    const { data: ws } = await supabaseAdmin
      .from('workspaces')
      .select('settings')
      .eq('id', workspaceId)
      .maybeSingle();

    const wsSettings = (ws?.settings as Record<string, unknown> | null) || null;
    const section = wsSettings?.[WORKSPACE_SETTINGS_KEY[platform]];
    if (section && typeof section === 'object') {
      return normalizeCustomCommentTemplatesConfig(section as Record<string, unknown>);
    }
  } catch {
    // Non-fatal fallback; default safely to disabled
  }

  return { enabled: false, templates: [] };
}

/**
 * Persists custom comment reply templates into `workspaces.settings` for zero-downtime
 * compatibility before the additive SQL migration is applied.
 */
export async function mirrorCustomCommentTemplatesToWorkspaceSettings(
  workspaceId: string,
  platform: CustomCommentTemplatesPlatform,
  cfg: CustomCommentTemplatesConfig
): Promise<void> {
  const key = WORKSPACE_SETTINGS_KEY[platform];
  const { data: ws } = await supabaseAdmin
    .from('workspaces')
    .select('settings')
    .eq('id', workspaceId)
    .maybeSingle();

  const currentSettings = (ws?.settings as Record<string, unknown> | null) || {};
  const existingSection =
    currentSettings[key] && typeof currentSettings[key] === 'object'
      ? (currentSettings[key] as Record<string, unknown>)
      : {};

  await supabaseAdmin
    .from('workspaces')
    .update({
      settings: {
        ...currentSettings,
        [key]: {
          ...existingSection,
          custom_comment_replies_enabled: Boolean(cfg.enabled),
          custom_comment_reply_templates: cfg.templates,
        },
      },
    })
    .eq('id', workspaceId);
}
