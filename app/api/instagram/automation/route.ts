import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { isAutomationEnabledServer } from '@/lib/feature-flags-server';
import { resolveCreatorDeliveryLink } from '@/lib/services/automation/linkResolver';
import { getPlanContext } from '@/lib/middleware/plan-enforcement-middleware';
import { normalizeMultilingualPreferences } from '@/lib/services/automation/multilingualEngine';
import { normalizePostScope, normalizeSelectedPostIds } from '@/lib/services/automation/postScope';
import {
  mirrorPostScopeToWorkspaceSettings,
  resolveEffectivePostScope,
} from '@/lib/services/automation/postScopeServer';
import {
  mirrorFollowReminderToWorkspaceSettings,
  resolveEffectiveFollowReminder,
} from '@/lib/services/automation/followReminder';
import { normalizeCustomCommentTemplates } from '@/lib/services/automation/customCommentTemplates';
import {
  mirrorCustomCommentTemplatesToWorkspaceSettings,
  resolveEffectiveCustomCommentTemplates,
} from '@/lib/services/automation/customCommentTemplatesServer';


// GET /api/instagram/automation?workspaceId=xxx
export async function GET(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const workspaceId = request.nextUrl.searchParams.get('workspaceId');
    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    // Verify user has access to this workspace
    const hasAccess =
      workspaceId === auth.workspaceId || (await verifyWorkspaceAccess(auth.userId, workspaceId));
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const [globalAutomationEnabled, configResult] = await Promise.all([
      isAutomationEnabledServer(),
      supabaseAdmin
        .from('instagram_automation_config')
        .select('*')
        .eq('workspace_id', workspaceId)
        .maybeSingle(),
    ]);

    if (!globalAutomationEnabled) {
      return NextResponse.json({
        enabled: false,
        disabledByAdmin: true,
        autoReplyPositive: false,
        autoReplyQuestions: false,
        autoReplyLinkRequests: false,
        autoReplyPurchaseIntent: false,
        linkUrl: null,
        customInstructions: null,
        brandPersona: null,
        flagNegative: false,
        flagSpam: false,
        maxRepliesPerHour: 0,
        jitterMinSeconds: 0,
        jitterMaxSeconds: 0,
        threadChainingEnabled: false,
        dmTemplate: null,
        autoHideSpam: false,
        dmAutoReplyEnabled: false,
        dmWelcomeMessage: null,
        dmKnowledgeBase: null,
        dmEscalationEnabled: false,
        dmMaxRepliesPerHour: 0,
        requireFollowForDm: false,
        followAskMessage: null,
        followVerifiedMessage: null,
        followReminderEnabled: false,
        followReminderMessage: null,
        customCommentRepliesEnabled: false,
        customCommentReplyTemplates: [],
      });
    }

    const data = configResult.data;

    // ── Phase 12.3: Bio-link / Brand Materials Subdomain+Slug default ────────
    // Resolve canonical linkUrl from creator's active UNOOL subdomain (rewriting any
    // stale *.unool.co subdomain stored in link_url) or falling back to subdomain/slug.
    const defaultLinkUrl: string | null =
      (await resolveCreatorDeliveryLink(workspaceId, {
        configuredLinkUrl: data?.link_url,
        userId: auth.userId,
      })) || null;

    // Return defaults if not configured yet
    if (!data) {
      let quotaSnapshot = null;
      try {
        const [{ getAutomationQuotaSnapshot }, planCtx] = await Promise.all([
          import('@/lib/services/automation/aiQuotaGuard'),
          getPlanContext(auth.userId, workspaceId),
        ]);
        quotaSnapshot = await getAutomationQuotaSnapshot(workspaceId, planCtx?.limits);
      } catch {
        quotaSnapshot = null;
      }

      return NextResponse.json({
        enabled: false,
        autoReplyPositive: true,
        autoReplyQuestions: true,
        autoReplyLinkRequests: true,
        autoReplyPurchaseIntent: true,
        linkUrl: defaultLinkUrl,
        customInstructions: null,
        brandPersona: null,
        flagNegative: true,
        flagSpam: true,
        maxRepliesPerHour: 30,
        jitterMinSeconds: 25,
        jitterMaxSeconds: 120,
        threadChainingEnabled: true,
        dmTemplate: null,
        autoHideSpam: false,
        dmAutoReplyEnabled: false,
        dmWelcomeMessage: null,
        dmKnowledgeBase: null,
        dmEscalationEnabled: true,
        dmMaxRepliesPerHour: 20,
        requireFollowForDm: false,
        followAskMessage: null,
        followVerifiedMessage: null,
        followReminderEnabled: false,
        followReminderMessage: null,
        customCommentRepliesEnabled: false,
        customCommentReplyTemplates: [],
        aiConfidenceThreshold: 0,
        adaptiveVoiceEnabled: false,
        autoStopOnLowQuality: true,
        activeHoursEnabled: false,
        activeHoursStart: '09:00',
        activeHoursEnd: '22:00',
        activeHoursTimezone: 'UTC',
        humanTakeoverHours: 24,
        humanAgentTagApproved: false,
        dmDebounceSeconds: 0,
        voiceNoteTranscriptionEnabled: false,
        vipFollowerThreshold: 10000,
        responseLanguage: 'auto',
        responseStyle: 'natural_code_mixed',
        writingScript: 'match_customer',
        dailyDigestEnabled: false,
        dailyDigestHour: 8,
        quietHoursStart: '22:00',
        quietHoursEnd: '08:00',
        postScope: 'all',
        selectedPostIds: [],
        usageQuota: quotaSnapshot,
      });
    }

    let usageQuota = null;
    try {
      const [{ getAutomationQuotaSnapshot }, planCtx] = await Promise.all([
        import('@/lib/services/automation/aiQuotaGuard'),
        getPlanContext(auth.userId, workspaceId),
      ]);
      usageQuota = await getAutomationQuotaSnapshot(workspaceId, planCtx?.limits);
    } catch {
      usageQuota = null;
    }

    const [effectivePostScope, effectiveFollowReminder, effectiveCustomTemplates] = await Promise.all([
      resolveEffectivePostScope(data, workspaceId, 'instagram'),
      resolveEffectiveFollowReminder(data, workspaceId),
      resolveEffectiveCustomCommentTemplates(data, workspaceId, 'instagram'),
    ]);

    return NextResponse.json({
      enabled: data.enabled ?? false,
      autoReplyPositive: true,
      autoReplyQuestions: true,
      autoReplyLinkRequests: true,
      autoReplyPurchaseIntent: true,
      // Always reflect canonical subdomain-rewritten linkUrl or fallback default
      linkUrl: defaultLinkUrl,
      customInstructions: data.custom_instructions,
      brandPersona: data.brand_persona,
      flagNegative: data.flag_negative ?? true,
      flagSpam: data.flag_spam ?? true,
      maxRepliesPerHour: data.max_replies_per_hour ?? 30,
      jitterMinSeconds: data.jitter_min_seconds ?? 25,
      jitterMaxSeconds: data.jitter_max_seconds ?? 120,
      threadChainingEnabled: data.thread_chaining_enabled ?? true,
      dmTemplate: data.dm_template,
      autoHideSpam: data.auto_hide_spam ?? false,
      dmAutoReplyEnabled: data.dm_auto_reply_enabled ?? false,
      dmWelcomeMessage: data.dm_welcome_message,
      dmKnowledgeBase: data.dm_knowledge_base,
      dmEscalationEnabled: data.dm_escalation_enabled ?? true,
      dmMaxRepliesPerHour: data.dm_max_replies_per_hour ?? 20,
      requireFollowForDm: data.require_follow_for_dm ?? false,
      followAskMessage: data.follow_ask_message || null,
      followVerifiedMessage: data.follow_verified_message || null,
      followReminderEnabled: effectiveFollowReminder.enabled,
      followReminderMessage: effectiveFollowReminder.message,
      aiConfidenceThreshold: data.ai_confidence_threshold ?? 0,
      adaptiveVoiceEnabled: data.adaptive_voice_enabled ?? false,
      autoStopOnLowQuality: data.auto_stop_on_low_quality ?? true,
      activeHoursEnabled: data.active_hours_enabled ?? false,
      activeHoursStart: data.active_hours_start || '09:00',
      activeHoursEnd: data.active_hours_end || '22:00',
      activeHoursTimezone: data.active_hours_timezone || 'UTC',
      humanTakeoverHours: data.human_takeover_hours ?? 24,
      humanAgentTagApproved: data.human_agent_tag_approved ?? false,
      dmDebounceSeconds: data.dm_debounce_seconds ?? 0,
      voiceNoteTranscriptionEnabled: data.voice_note_transcription_enabled ?? false,
      vipFollowerThreshold: data.vip_follower_threshold ?? 10000,
      responseLanguage: data.response_language || 'auto',
      responseStyle: data.response_style || 'natural_code_mixed',
      writingScript: data.writing_script || 'match_customer',
      dailyDigestEnabled: data.daily_digest_enabled ?? false,
      dailyDigestHour: data.daily_digest_hour ?? 8,
      quietHoursStart: data.quiet_hours_start || '22:00',
      quietHoursEnd: data.quiet_hours_end || '08:00',
      postScope: effectivePostScope.postScope,
      selectedPostIds: effectivePostScope.selectedPostIds,
      customCommentRepliesEnabled: effectiveCustomTemplates.enabled,
      customCommentReplyTemplates: effectiveCustomTemplates.templates,
      usageQuota,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/instagram/automation error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PUT /api/instagram/automation
export async function PUT(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await request.json();
    const { workspaceId, ...rest } = body;

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    // Verify user has access to this workspace
    const hasAccess =
      workspaceId === auth.workspaceId || (await verifyWorkspaceAccess(auth.userId, workspaceId));
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    // Enforce subscription feature entitlements for paid-only automation capabilities
    const planCtx = await getPlanContext(auth.userId, workspaceId);
    if (planCtx) {
      if (rest.dmAutoReplyEnabled === true && !planCtx.features.dm_concierge) {
        return NextResponse.json(
          {
            error: 'Instagram DM Concierge requires Creator, Pro, or Studio plan.',
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: planCtx.plan,
            feature: 'dm_concierge',
          },
          { status: 403 }
        );
      }

      if (
        typeof rest.dmKnowledgeBase === 'string' &&
        rest.dmKnowledgeBase.trim().length > 0 &&
        !planCtx.features.dm_concierge_full
      ) {
        return NextResponse.json(
          {
            error: 'Full DM Concierge with Knowledge Base requires Pro or Studio plan.',
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: planCtx.plan,
            feature: 'dm_concierge_full',
          },
          { status: 403 }
        );
      }

      if (rest.autoHideSpam === true && !planCtx.features.auto_hide_spam) {
        return NextResponse.json(
          {
            error: 'Auto-Hide Spam requires Creator, Pro, or Studio plan.',
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: planCtx.plan,
            feature: 'auto_hide_spam',
          },
          { status: 403 }
        );
      }
    }

    const globalAutomationEnabled = await isAutomationEnabledServer();
    if (!globalAutomationEnabled) {
      return NextResponse.json({
        enabled: false,
        disabledByAdmin: true,
        autoReplyPositive: false,
        autoReplyQuestions: false,
        autoReplyLinkRequests: false,
        autoReplyPurchaseIntent: false,
        linkUrl: null,
        customInstructions: null,
        brandPersona: null,
        flagNegative: false,
        flagSpam: false,
        maxRepliesPerHour: 0,
        jitterMinSeconds: 0,
        jitterMaxSeconds: 0,
        threadChainingEnabled: false,
        dmTemplate: null,
        autoHideSpam: false,
        dmAutoReplyEnabled: false,
        dmWelcomeMessage: null,
        dmKnowledgeBase: null,
        dmEscalationEnabled: false,
        dmMaxRepliesPerHour: 0,
        requireFollowForDm: false,
        followAskMessage: null,
        followVerifiedMessage: null,
        followReminderEnabled: false,
        followReminderMessage: null,
        customCommentRepliesEnabled: false,
        customCommentReplyTemplates: [],
      });
    }

    const normalizedRequireFollow = Boolean(rest.requireFollowForDm ?? false);
    const normalizedFollowReminderEnabled =
      !normalizedRequireFollow && Boolean(rest.followReminderEnabled ?? false);
    const normalizedFollowReminderMessage =
      typeof rest.followReminderMessage === 'string'
        ? rest.followReminderMessage.trim() || null
        : null;

    const upsertData = {
      workspace_id: workspaceId,
      enabled: rest.enabled ?? false,
      auto_reply_positive: true,
      auto_reply_questions: true,
      auto_reply_link_requests: true,
      auto_reply_purchase_intent: true,
      link_url: typeof rest.linkUrl === 'string' ? rest.linkUrl.trim() || null : null,
      custom_instructions:
        typeof rest.customInstructions === 'string' ? rest.customInstructions.trim() || null : null,
      brand_persona:
        typeof rest.brandPersona === 'string' ? rest.brandPersona.trim() || null : null,
      flag_negative: rest.flagNegative ?? true,
      flag_spam: rest.flagSpam ?? true,
      max_replies_per_hour: rest.maxRepliesPerHour ?? 30,
      jitter_min_seconds: Math.max(0, Math.min(300, Number(rest.jitterMinSeconds ?? 25) || 0)),
      jitter_max_seconds: Math.max(
        Math.max(0, Math.min(300, Number(rest.jitterMinSeconds ?? 25) || 0)),
        Math.min(300, Number(rest.jitterMaxSeconds ?? 120) || 0)
      ),
      thread_chaining_enabled: rest.threadChainingEnabled ?? true,
      dm_template: rest.dmTemplate || null,
      auto_hide_spam: rest.autoHideSpam ?? false,
      dm_auto_reply_enabled: rest.dmAutoReplyEnabled ?? false,
      dm_welcome_message: rest.dmWelcomeMessage || null,
      dm_knowledge_base: rest.dmKnowledgeBase || null,
      dm_escalation_enabled: rest.dmEscalationEnabled ?? true,
      dm_max_replies_per_hour: rest.dmMaxRepliesPerHour ?? 20,
      require_follow_for_dm: normalizedRequireFollow,
      follow_ask_message:
        typeof rest.followAskMessage === 'string' ? rest.followAskMessage.trim() || null : null,
      follow_verified_message:
        typeof rest.followVerifiedMessage === 'string' ? rest.followVerifiedMessage.trim() || null : null,
      follow_reminder_enabled: normalizedFollowReminderEnabled,
      follow_reminder_message: normalizedFollowReminderMessage,
      ...(rest.aiConfidenceThreshold !== undefined
        ? (() => {
            const rawConf = Number(rest.aiConfidenceThreshold) || 0;
            const pct = rawConf > 0 && rawConf <= 1 ? Math.round(rawConf * 100) : Math.round(rawConf);
            return { ai_confidence_threshold: Math.max(0, Math.min(95, pct)) };
          })()
        : {}),
      ...(rest.adaptiveVoiceEnabled !== undefined ? { adaptive_voice_enabled: Boolean(rest.adaptiveVoiceEnabled) } : {}),
      ...(rest.autoStopOnLowQuality !== undefined ? { auto_stop_on_low_quality: Boolean(rest.autoStopOnLowQuality) } : {}),
      ...(rest.activeHoursEnabled !== undefined ? { active_hours_enabled: Boolean(rest.activeHoursEnabled) } : {}),
      ...(typeof rest.activeHoursStart === 'string' ? { active_hours_start: rest.activeHoursStart } : {}),
      ...(typeof rest.activeHoursEnd === 'string' ? { active_hours_end: rest.activeHoursEnd } : {}),
      ...(typeof rest.activeHoursTimezone === 'string' ? { active_hours_timezone: rest.activeHoursTimezone } : {}),
      ...(rest.humanTakeoverHours !== undefined ? { human_takeover_hours: Math.max(1, Math.min(168, Number(rest.humanTakeoverHours) || 24)) } : {}),
      ...(rest.humanAgentTagApproved !== undefined ? { human_agent_tag_approved: Boolean(rest.humanAgentTagApproved) } : {}),
      ...(rest.dmDebounceSeconds !== undefined ? { dm_debounce_seconds: Math.max(0, Math.min(15, Number(rest.dmDebounceSeconds) || 0)) } : {}),
      ...(rest.voiceNoteTranscriptionEnabled !== undefined ? { voice_note_transcription_enabled: Boolean(rest.voiceNoteTranscriptionEnabled) } : {}),
      ...(rest.vipFollowerThreshold !== undefined ? { vip_follower_threshold: Math.max(100, Number(rest.vipFollowerThreshold) || 10000) } : {}),
      ...(rest.responseLanguage !== undefined || rest.responseStyle !== undefined || rest.writingScript !== undefined
        ? (() => {
          const prefs = normalizeMultilingualPreferences({
            responseLanguage: rest.responseLanguage,
            responseStyle: rest.responseStyle,
            writingScript: rest.writingScript,
          });
          return {
            ...(rest.responseLanguage !== undefined ? { response_language: prefs.responseLanguage } : {}),
            ...(rest.responseStyle !== undefined ? { response_style: prefs.responseStyle } : {}),
            ...(rest.writingScript !== undefined ? { writing_script: prefs.writingScript } : {}),
          };
        })()
        : {}),
      ...(rest.dailyDigestEnabled !== undefined ? { daily_digest_enabled: Boolean(rest.dailyDigestEnabled) } : {}),
      ...(rest.dailyDigestHour !== undefined
        ? (() => {
            const parsedHour = Number(rest.dailyDigestHour);
            return {
              daily_digest_hour: Number.isFinite(parsedHour)
                ? Math.max(0, Math.min(23, Math.floor(parsedHour)))
                : 8,
            };
          })()
        : {}),
      ...(typeof rest.quietHoursStart === 'string' ? { quiet_hours_start: rest.quietHoursStart } : {}),
      ...(typeof rest.quietHoursEnd === 'string' ? { quiet_hours_end: rest.quietHoursEnd } : {}),
      ...(rest.postScope !== undefined ? { post_scope: normalizePostScope(rest.postScope) } : {}),
      ...(rest.selectedPostIds !== undefined
        ? { selected_post_ids: normalizeSelectedPostIds(rest.selectedPostIds) }
        : {}),
      ...(rest.customCommentRepliesEnabled !== undefined
        ? { custom_comment_replies_enabled: Boolean(rest.customCommentRepliesEnabled) }
        : {}),
      ...(rest.customCommentReplyTemplates !== undefined
        ? { custom_comment_reply_templates: normalizeCustomCommentTemplates(rest.customCommentReplyTemplates) }
        : {}),
      updated_at: new Date().toISOString(),
    };

    let { data, error } = await supabaseAdmin
      .from('instagram_automation_config')
      .upsert(upsertData, { onConflict: 'workspace_id' })
      .select()
      .single();

    // Backward-compatible retry if additive columns (multilingual, post_scope, follow_reminder, or custom_comment_replies) haven't been migrated yet
    if (
      error &&
      (error.code === '42703' ||
        error.code === 'PGRST204' ||
        /response_language|response_style|writing_script|post_scope|selected_post_ids|follow_reminder_enabled|follow_reminder_message|custom_comment_replies_enabled|custom_comment_reply_templates/.test(String(error.message || '')))
    ) {
      const safeUpsert: Record<string, unknown> = { ...upsertData };
      delete safeUpsert.response_language;
      delete safeUpsert.response_style;
      delete safeUpsert.writing_script;
      delete safeUpsert.post_scope;
      delete safeUpsert.selected_post_ids;
      delete safeUpsert.follow_reminder_enabled;
      delete safeUpsert.follow_reminder_message;
      delete safeUpsert.custom_comment_replies_enabled;
      delete safeUpsert.custom_comment_reply_templates;
      const retry = await supabaseAdmin
        .from('instagram_automation_config')
        .upsert(safeUpsert, { onConflict: 'workspace_id' })
        .select()
        .single();
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      logger.error('Failed to upsert automation config', { error, workspaceId });
      return NextResponse.json({ error: 'Failed to save config' }, { status: 500 });
    }

    // Mirror post scope to workspaces.settings so post filtering works immediately even before DB migration
    if (rest.postScope !== undefined || rest.selectedPostIds !== undefined) {
      try {
        await mirrorPostScopeToWorkspaceSettings(workspaceId, 'instagram', {
          postScope: normalizePostScope(rest.postScope ?? data?.post_scope),
          selectedPostIds: normalizeSelectedPostIds(rest.selectedPostIds ?? data?.selected_post_ids),
        });
      } catch (mirrorErr) {
        logger.warn('Failed to mirror instagram post scope in workspaces.settings', {
          workspaceId,
          error: mirrorErr,
        });
      }
    }

    // Mirror Soft Follow Reminder to workspaces.settings so it works immediately even before DB migration
    if (
      rest.followReminderEnabled !== undefined ||
      rest.followReminderMessage !== undefined ||
      rest.requireFollowForDm !== undefined
    ) {
      try {
        await mirrorFollowReminderToWorkspaceSettings(workspaceId, {
          enabled: normalizedFollowReminderEnabled,
          message: normalizedFollowReminderMessage,
        });
      } catch (mirrorErr) {
        logger.warn('Failed to mirror instagram follow reminder in workspaces.settings', {
          workspaceId,
          error: mirrorErr,
        });
      }
    }

    // Mirror Custom Comment Reply Templates to workspaces.settings so it works immediately even before DB migration
    if (
      rest.customCommentRepliesEnabled !== undefined ||
      rest.customCommentReplyTemplates !== undefined
    ) {
      try {
        const existingTemplates = await resolveEffectiveCustomCommentTemplates(
          data,
          workspaceId,
          'instagram'
        );
        await mirrorCustomCommentTemplatesToWorkspaceSettings(workspaceId, 'instagram', {
          enabled:
            rest.customCommentRepliesEnabled !== undefined
              ? Boolean(rest.customCommentRepliesEnabled)
              : existingTemplates.enabled,
          templates:
            rest.customCommentReplyTemplates !== undefined
              ? normalizeCustomCommentTemplates(rest.customCommentReplyTemplates)
              : existingTemplates.templates,
        });
      } catch (mirrorErr) {
        logger.warn('Failed to mirror instagram custom comment replies in workspaces.settings', {
          workspaceId,
          error: mirrorErr,
        });
      }
    }

    logger.info('Automation config updated', { workspaceId, enabled: rest.enabled });
    return NextResponse.json({ success: true, data });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('PUT /api/instagram/automation error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
