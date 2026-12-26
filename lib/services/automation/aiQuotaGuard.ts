import { supabaseAdmin } from '@/lib/supabase/admin';
import { logger } from '@/lib/logger';

export interface AiQuotaCheckResult {
  allowed: boolean;
  used: number;
  limit: number;
  unavailable?: boolean;
  reservationKey?: string;
  reason?: string;
}

// In-process atomic reservation counters so concurrent webhooks competing for the
// final remaining unit in the same worker isolate cannot both pass the pre-check.
const activeReservations = new Map<string, number>();

function reservationKey(workspaceId: string, kind: 'human_ai' | 'voice_note'): string {
  return `${kind}:${workspaceId}`;
}

function getCurrentMonthStartIso(now: Date = new Date()): string {
  const start = new Date(now.getTime());
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  return start.toISOString();
}

export function releaseQuotaReservation(key?: string): void {
  if (!key) return;
  const current = activeReservations.get(key) || 0;
  if (current <= 1) activeReservations.delete(key);
  else activeReservations.set(key, current - 1);
}

export function resetQuotaReservationsForTest(): void {
  activeReservations.clear();
}

function isLegitimateUnlimited(monthlyLimit: number | undefined | null): boolean {
  return monthlyLimit === -1;
}

function isMissingOrInvalidLimit(monthlyLimit: number | undefined | null): boolean {
  return typeof monthlyLimit !== 'number' || !Number.isFinite(monthlyLimit) || monthlyLimit < -1;
}

/**
 * Runtime quota enforcement for `human_ai_replies_per_month`.
 * Counts current-month AI-replied Instagram comments + DMs in the workspace.
 * - `limit === -1`: legitimate unlimited plan (allowed)
 * - `limit === undefined | null | NaN | < -1`: missing/corrupt plan data -> FAIL-CLOSED (preserved for review)
 * - `limit === 0`: disabled on plan -> denied
 * - DB `{ error }` OR thrown exception -> FAIL-CLOSED (`unavailable: true`), never defaults to 0 usage!
 */
export async function checkHumanAiReplyQuota(
  workspaceId: string,
  monthlyLimit: number | undefined | null,
  supabaseClient: typeof supabaseAdmin = supabaseAdmin,
  options?: { reserve?: boolean; now?: Date }
): Promise<AiQuotaCheckResult> {
  if (isLegitimateUnlimited(monthlyLimit)) {
    return { allowed: true, used: 0, limit: -1 };
  }
  if (isMissingOrInvalidLimit(monthlyLimit)) {
    return {
      allowed: false,
      used: 0,
      limit: 0,
      unavailable: true,
      reason: 'Plan quota data unavailable — enquiry preserved for human review.',
    };
  }
  const safeLimit = monthlyLimit as number;
  if (safeLimit === 0) {
    return {
      allowed: false,
      used: 0,
      limit: 0,
      reason: 'Human AI replies are not included on your current plan (0/0).',
    };
  }

  const monthStart = getCurrentMonthStartIso(options?.now);
  const rKey = reservationKey(workspaceId, 'human_ai');
  // Synchronously increment in-flight slot before awaiting I/O when reserving
  const reserve = Boolean(options?.reserve);
  if (reserve) {
    activeReservations.set(rKey, (activeReservations.get(rKey) || 0) + 1);
  }
  const myReservationOffset = reserve ? 1 : 0;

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

    if (commentRes?.error || dmRes?.error) {
      if (reserve) releaseQuotaReservation(rKey);
      const errMsg = commentRes?.error?.message || dmRes?.error?.message || 'Unknown DB error';
      logger.warn('human_ai_replies_per_month quota query returned error — failing closed', {
        workspaceId,
        error: errMsg,
      });
      return {
        allowed: false,
        used: 0,
        limit: safeLimit,
        unavailable: true,
        reason: 'Usage quota temporarily unavailable — enquiry preserved for human review.',
      };
    }

    const persistedUsed = (commentRes.count || 0) + (dmRes.count || 0);
    const otherInFlight = Math.max(0, (activeReservations.get(rKey) || 0) - myReservationOffset);
    const effectiveUsed = persistedUsed + otherInFlight;

    if (effectiveUsed >= safeLimit) {
      if (reserve) releaseQuotaReservation(rKey);
      return {
        allowed: false,
        used: persistedUsed,
        limit: safeLimit,
        reason: `Monthly Human AI reply quota reached (${persistedUsed}/${safeLimit}). Queued for human review.`,
      };
    }

    return {
      allowed: true,
      used: persistedUsed,
      limit: safeLimit,
      ...(reserve ? { reservationKey: rKey } : {}),
    };
  } catch (err) {
    if (reserve) releaseQuotaReservation(rKey);
    logger.warn('Failed to check human_ai_replies_per_month quota — failing closed', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      allowed: false,
      used: 0,
      limit: safeLimit,
      unavailable: true,
      reason: 'Usage quota temporarily unavailable — enquiry preserved for human review.',
    };
  }
}

/**
 * Runtime quota enforcement for `voice_notes_per_month`.
 * Counts current-month transcribed voice-note DMs (`[Voice Note]%`) in the workspace.
 * - `limit === -1`: legitimate unlimited plan (allowed)
 * - `limit === undefined | null | NaN | < -1`: missing plan data -> FAIL-CLOSED
 * - `limit === 0`: disabled on plan -> denied
 * - DB `{ error }` OR thrown exception -> FAIL-CLOSED (`unavailable: true`)
 */
export async function checkVoiceNoteQuota(
  workspaceId: string,
  monthlyLimit: number | undefined | null,
  supabaseClient: typeof supabaseAdmin = supabaseAdmin,
  options?: { reserve?: boolean; now?: Date }
): Promise<AiQuotaCheckResult> {
  if (isLegitimateUnlimited(monthlyLimit)) {
    return { allowed: true, used: 0, limit: -1 };
  }
  if (isMissingOrInvalidLimit(monthlyLimit)) {
    return {
      allowed: false,
      used: 0,
      limit: 0,
      unavailable: true,
      reason: 'Plan voice-note quota data unavailable — preserved for human review.',
    };
  }
  const safeLimit = monthlyLimit as number;
  if (safeLimit === 0) {
    return {
      allowed: false,
      used: 0,
      limit: 0,
      reason: 'Voice-note transcription is not included on your current plan (0/0).',
    };
  }

  const monthStart = getCurrentMonthStartIso(options?.now);
  const rKey = reservationKey(workspaceId, 'voice_note');
  const reserve = Boolean(options?.reserve);
  if (reserve) {
    activeReservations.set(rKey, (activeReservations.get(rKey) || 0) + 1);
  }
  const myReservationOffset = reserve ? 1 : 0;

  try {
    const res = await supabaseClient
      .from('instagram_dm_logs')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .ilike('message_text', '[Voice Note]%')
      .gte('created_at', monthStart);

    if (res?.error) {
      if (reserve) releaseQuotaReservation(rKey);
      logger.warn('voice_notes_per_month quota query returned error — failing closed', {
        workspaceId,
        error: res.error.message || 'Unknown DB error',
      });
      return {
        allowed: false,
        used: 0,
        limit: safeLimit,
        unavailable: true,
        reason: 'Voice-note quota temporarily unavailable — preserved for human review.',
      };
    }

    const persistedUsed = res.count || 0;
    const otherInFlight = Math.max(0, (activeReservations.get(rKey) || 0) - myReservationOffset);
    const effectiveUsed = persistedUsed + otherInFlight;

    if (effectiveUsed >= safeLimit) {
      if (reserve) releaseQuotaReservation(rKey);
      return {
        allowed: false,
        used: persistedUsed,
        limit: safeLimit,
        reason: `Monthly voice-note quota reached (${persistedUsed}/${safeLimit}). Queued for human review.`,
      };
    }

    return {
      allowed: true,
      used: persistedUsed,
      limit: safeLimit,
      ...(reserve ? { reservationKey: rKey } : {}),
    };
  } catch (err) {
    if (reserve) releaseQuotaReservation(rKey);
    logger.warn('Failed to check voice_notes_per_month quota — failing closed', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      allowed: false,
      used: 0,
      limit: safeLimit,
      unavailable: true,
      reason: 'Voice-note quota temporarily unavailable — preserved for human review.',
    };
  }
}

/**
 * Snapshot helper for UI quota meters (`GET /api/instagram/automation`).
 */
export async function getAutomationQuotaSnapshot(
  workspaceId: string,
  limits: { human_ai_replies_per_month?: number; voice_notes_per_month?: number } | undefined,
  supabaseClient: typeof supabaseAdmin = supabaseAdmin
): Promise<{
  humanAiRepliesUsed: number | null;
  humanAiRepliesLimit: number | null;
  voiceNotesUsed: number | null;
  voiceNotesLimit: number | null;
  unavailable: boolean;
}> {
  const monthStart = getCurrentMonthStartIso();
  try {
    const [commentRes, dmRes, voiceRes] = await Promise.all([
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
      supabaseClient
        .from('instagram_dm_logs')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .ilike('message_text', '[Voice Note]%')
        .gte('created_at', monthStart),
    ]);

    if (commentRes?.error || dmRes?.error || voiceRes?.error) {
      return {
        humanAiRepliesUsed: null,
        humanAiRepliesLimit: limits?.human_ai_replies_per_month ?? null,
        voiceNotesUsed: null,
        voiceNotesLimit: limits?.voice_notes_per_month ?? null,
        unavailable: true,
      };
    }

    return {
      humanAiRepliesUsed: (commentRes.count || 0) + (dmRes.count || 0),
      humanAiRepliesLimit: limits?.human_ai_replies_per_month ?? null,
      voiceNotesUsed: voiceRes.count || 0,
      voiceNotesLimit: limits?.voice_notes_per_month ?? null,
      unavailable: false,
    };
  } catch {
    return {
      humanAiRepliesUsed: null,
      humanAiRepliesLimit: limits?.human_ai_replies_per_month ?? null,
      voiceNotesUsed: null,
      voiceNotesLimit: limits?.voice_notes_per_month ?? null,
      unavailable: true,
    };
  }
}
