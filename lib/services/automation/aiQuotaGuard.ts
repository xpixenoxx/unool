import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';

export interface AiQuotaCheckResult {
  allowed: boolean;
  used: number;
  limit: number;
  reason?: string;
}

function getCurrentMonthStartIso(): string {
  const start = new Date();
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  return start.toISOString();
}

/**
 * Runtime quota enforcement for `human_ai_replies_per_month`.
 * Counts current-month AI-replied Instagram comments + DMs in the workspace.
 * - `limit === undefined` or `limit < 0`: unlimited (allowed)
 * - `limit === 0`: disabled (denied)
 */
export async function checkHumanAiReplyQuota(
  workspaceId: string,
  monthlyLimit: number | undefined,
  supabaseClient: typeof supabaseAdmin = supabaseAdmin
): Promise<AiQuotaCheckResult> {
  if (typeof monthlyLimit !== 'number' || monthlyLimit < 0) {
    return { allowed: true, used: 0, limit: monthlyLimit ?? -1 };
  }
  if (monthlyLimit === 0) {
    return {
      allowed: false,
      used: 0,
      limit: 0,
      reason: 'Human AI replies are not included on your current plan (0/0).',
    };
  }

  const monthStart = getCurrentMonthStartIso();
  try {
    const [commentRes, dmRes] = await Promise.all([
      supabaseClient
        .from('instagram_comment_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('auto_replied', true)
        .gte('created_at', monthStart),
      supabaseClient
        .from('instagram_dm_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .eq('auto_replied', true)
        .gte('created_at', monthStart),
    ]);

    const used = (commentRes.count || 0) + (dmRes.count || 0);
    if (used >= monthlyLimit) {
      return {
        allowed: false,
        used,
        limit: monthlyLimit,
        reason: `Monthly Human AI reply quota reached (${used}/${monthlyLimit}). Queued for human review.`,
      };
    }

    return { allowed: true, used, limit: monthlyLimit };
  } catch (err) {
    logger.warn('Failed to check human_ai_replies_per_month quota — allowing fail-open with warning', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { allowed: true, used: 0, limit: monthlyLimit };
  }
}

/**
 * Runtime quota enforcement for `voice_notes_per_month`.
 * Counts current-month transcribed voice-note DMs (`[Voice Note]%`) in the workspace.
 * - `limit === undefined` or `limit < 0`: unlimited (allowed)
 * - `limit === 0`: disabled (denied)
 */
export async function checkVoiceNoteQuota(
  workspaceId: string,
  monthlyLimit: number | undefined,
  supabaseClient: typeof supabaseAdmin = supabaseAdmin
): Promise<AiQuotaCheckResult> {
  if (typeof monthlyLimit !== 'number' || monthlyLimit < 0) {
    return { allowed: true, used: 0, limit: monthlyLimit ?? -1 };
  }
  if (monthlyLimit === 0) {
    return {
      allowed: false,
      used: 0,
      limit: 0,
      reason: 'Voice-note transcription is not included on your current plan (0/0).',
    };
  }

  const monthStart = getCurrentMonthStartIso();
  try {
    const res = await supabaseClient
      .from('instagram_dm_logs')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .ilike('message_text', '[Voice Note]%')
      .gte('created_at', monthStart);

    const used = res.count || 0;
    if (used >= monthlyLimit) {
      return {
        allowed: false,
        used,
        limit: monthlyLimit,
        reason: `Monthly voice-note quota reached (${used}/${monthlyLimit}). Queued for human review.`,
      };
    }

    return { allowed: true, used, limit: monthlyLimit };
  } catch (err) {
    logger.warn('Failed to check voice_notes_per_month quota — allowing fail-open with warning', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { allowed: true, used: 0, limit: monthlyLimit };
  }
}
