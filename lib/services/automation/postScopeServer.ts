import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  normalizePostScopeConfig,
  type PostScopeConfig,
  type PostScopePlatform,
} from './postScope';

const WORKSPACE_SETTINGS_KEY: Record<PostScopePlatform, string> = {
  instagram: 'instagram_automation_post_scope',
  facebook: 'facebook_automation',
  threads: 'threads_automation',
};

function hasExplicitScopeColumns(row?: Record<string, unknown> | null): boolean {
  if (!row || typeof row !== 'object') return false;
  return (
    row.post_scope !== undefined ||
    row.postScope !== undefined ||
    row.selected_post_ids !== undefined ||
    row.selectedPostIds !== undefined
  );
}

/**
 * Resolves the effective post scope for a workspace & platform.
 * Reads native table columns (`post_scope`, `selected_post_ids`) first and falls back
 * to `workspaces.settings` when the additive migration columns aren't present on the row yet.
 */
export async function resolveEffectivePostScope(
  configRow: Record<string, unknown> | null | undefined,
  workspaceId: string,
  platform: PostScopePlatform
): Promise<PostScopeConfig> {
  if (hasExplicitScopeColumns(configRow)) {
    return normalizePostScopeConfig(configRow);
  }

  if (!workspaceId) {
    return { postScope: 'all', selectedPostIds: [] };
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
      return normalizePostScopeConfig(section as Record<string, unknown>);
    }
  } catch {
    // Non-fatal fallback; default safely to 'all'
  }

  return { postScope: 'all', selectedPostIds: [] };
}

/**
 * Persists post scope into `workspaces.settings` for zero-downtime compatibility
 * when table columns are not yet migrated.
 */
export async function mirrorPostScopeToWorkspaceSettings(
  workspaceId: string,
  platform: PostScopePlatform,
  scope: PostScopeConfig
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
          post_scope: scope.postScope,
          selected_post_ids: scope.selectedPostIds,
        },
      },
    })
    .eq('id', workspaceId);
}
