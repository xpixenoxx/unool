import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { isAutomationEnabledServer } from '@/lib/feature-flags-server';
import { resolveCreatorDeliveryLink } from '@/lib/services/automation/linkResolver';
import { normalizePostScope, normalizeSelectedPostIds } from '@/lib/services/automation/postScope';
import { resolveEffectivePostScope } from '@/lib/services/automation/postScopeServer';
import { normalizeCustomCommentTemplates } from '@/lib/services/automation/customCommentTemplates';
import { resolveEffectiveCustomCommentTemplates } from '@/lib/services/automation/customCommentTemplatesServer';

export const dynamic = 'force-dynamic';

const DEFAULT_FACEBOOK_CONFIG = {
  enabled: false,
  autoReplyComments: true,
  autoReplyPositive: true,
  autoReplyQuestions: true,
  autoReplyLinkRequests: true,
  autoReplyPurchaseIntent: true,
  autoHideSpam: true,
  autoReplyDm: true,
  linkUrl: null as string | null,
  customInstructions: 'Never mention competitor platforms. Keep replies under 2 sentences. Direct technical queries to our documentation.',
  brandPersona: 'Thoughtful, consultative founder tone. Direct, insightful, and authoritative. Never corporate jargon or sycophantic. Reflects high standards.',
  flagNegative: true,
  flagSpam: true,
  maxRepliesPerHour: 20,
  dmMaxRepliesPerHour: 20,
  jitterMinSeconds: 20,
  jitterMaxSeconds: 90,
  postScope: 'all' as 'all' | 'selected',
  selectedPostIds: [] as string[],
  customCommentRepliesEnabled: false,
  customCommentReplyTemplates: [] as string[],
};

// GET /api/facebook/automation?workspaceId=xxx
export async function GET(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const workspaceId = request.nextUrl.searchParams.get('workspaceId');
    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const globalAutomationEnabled = await isAutomationEnabledServer();
    if (!globalAutomationEnabled) {
      return NextResponse.json({
        ...DEFAULT_FACEBOOK_CONFIG,
        enabled: false,
        disabledByAdmin: true,
      });
    }

    // Resolve default canonical link
    const resolvedDefaultLink = await resolveCreatorDeliveryLink(workspaceId, { userId: user.id });

    let configRow: Record<string, any> | null = null;
    try {
      const { data, error } = await supabaseAdmin
        .from('facebook_automation_config')
        .select('*')
        .eq('workspace_id', workspaceId)
        .limit(1)
        .maybeSingle();

      if (!error && data) {
        configRow = data;
      }
    } catch {
      configRow = null;
    }

    // Fallback: check workspaces.settings if dedicated table not populated or not created yet
    if (!configRow) {
      try {
        const { data: ws } = await supabaseAdmin
          .from('workspaces')
          .select('settings')
          .eq('id', workspaceId)
          .maybeSingle();

        const wsSettings = (ws?.settings as Record<string, any>) || {};
        if (wsSettings.facebook_automation) {
          configRow = wsSettings.facebook_automation;
        }
      } catch {
        // Ignore fallback error
      }
    }

    // Resolve connected Facebook Page metadata (page_name / page_id) for UI clarity
    let connectedPageName: string | undefined;
    let connectedPageId: string | undefined;
    const activePageIds: string[] = [];
    try {
      const { data: fbConnMeta } = await supabaseAdmin
        .from('platform_connections')
        .select('metadata, scopes')
        .eq('workspace_id', workspaceId)
        .eq('platform', 'facebook')
        .eq('status', 'connected')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const meta = (fbConnMeta?.metadata as Record<string, unknown> | null) || {};
      if (typeof meta.page_name === 'string' && meta.page_name.length > 0) {
        connectedPageName = meta.page_name;
      }
      if (typeof meta.page_id === 'string' && meta.page_id.length > 0) {
        activePageIds.push(meta.page_id);
      }
      if (Array.isArray(meta.page_ids)) {
        for (const pid of meta.page_ids) {
          if (typeof pid === 'string' && pid.length > 0 && !activePageIds.includes(pid)) {
            activePageIds.push(pid);
          }
        }
      }
      if (Array.isArray(fbConnMeta?.scopes)) {
        for (const s of fbConnMeta.scopes as string[]) {
          if (typeof s === 'string' && s.startsWith('fb_page_id:')) {
            const pid = s.slice('fb_page_id:'.length);
            if (pid.length > 0 && !activePageIds.includes(pid)) {
              activePageIds.push(pid);
            }
          }
        }
      }
      connectedPageId = activePageIds[0];
    } catch {
      // Non-fatal metadata lookup
    }

    if (!configRow) {
      return NextResponse.json({
        ...DEFAULT_FACEBOOK_CONFIG,
        linkUrl: resolvedDefaultLink || null,
        pageId: connectedPageId,
        pageName: connectedPageName,
      });
    }

    const storedPageId =
      (configRow.page_id && configRow.page_id !== 'default_page' ? configRow.page_id : undefined) ||
      configRow.pageId;
    const effectivePageId =
      connectedPageId && (!storedPageId || !activePageIds.includes(String(storedPageId)))
        ? connectedPageId
        : storedPageId || connectedPageId;

    const [effectivePostScope, effectiveCustomTemplates] = await Promise.all([
      resolveEffectivePostScope(configRow, workspaceId, 'facebook'),
      resolveEffectiveCustomCommentTemplates(configRow, workspaceId, 'facebook'),
    ]);

    return NextResponse.json({
      ...DEFAULT_FACEBOOK_CONFIG,
      enabled: configRow.enabled ?? false,
      autoReplyComments: configRow.auto_reply_comments ?? configRow.autoReplyComments ?? true,
      autoReplyPositive: true,
      autoReplyQuestions: true,
      autoReplyLinkRequests: true,
      autoReplyPurchaseIntent: true,
      autoHideSpam: configRow.auto_hide_spam ?? configRow.autoHideSpam ?? true,
      autoReplyDm: configRow.auto_reply_dm ?? configRow.autoReplyDm ?? true,
      linkUrl: configRow.link_url || configRow.linkUrl || resolvedDefaultLink || null,
      customInstructions: configRow.custom_instructions || configRow.customInstructions || DEFAULT_FACEBOOK_CONFIG.customInstructions,
      brandPersona: configRow.brand_persona || configRow.brandPersona || DEFAULT_FACEBOOK_CONFIG.brandPersona,
      flagNegative: configRow.flag_negative ?? configRow.flagNegative ?? true,
      flagSpam: configRow.flag_spam ?? configRow.flagSpam ?? true,
      maxRepliesPerHour: configRow.max_replies_per_hour ?? configRow.maxRepliesPerHour ?? 20,
      dmMaxRepliesPerHour: configRow.dm_max_replies_per_hour ?? configRow.dmMaxRepliesPerHour ?? 20,
      jitterMinSeconds: configRow.jitter_min_seconds ?? configRow.jitterMinSeconds ?? 20,
      jitterMaxSeconds: configRow.jitter_max_seconds ?? configRow.jitterMaxSeconds ?? 90,
      postScope: effectivePostScope.postScope,
      selectedPostIds: effectivePostScope.selectedPostIds,
      customCommentRepliesEnabled: effectiveCustomTemplates.enabled,
      customCommentReplyTemplates: effectiveCustomTemplates.templates,
      pageId: effectivePageId,
      pageName: connectedPageName,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('GET /api/facebook/automation error', { error: err });
    return NextResponse.json(DEFAULT_FACEBOOK_CONFIG);
  }
}

// PUT /api/facebook/automation
export async function PUT(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await request.json();
    const { workspaceId, ...rest } = body;

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const globalAutomationEnabled = await isAutomationEnabledServer();
    if (!globalAutomationEnabled) {
      return NextResponse.json({ error: 'Automation features are currently disabled by administrator' }, { status: 403 });
    }

    // Resolve real Facebook Page ID (platform_user_id is the FB User ID, not Page ID)
    let pageId: string | undefined = rest.pageId && rest.pageId !== 'default_page' ? String(rest.pageId) : undefined;
    const { data: fbConn } = await supabaseAdmin
      .from('platform_connections')
      .select('id, platform_user_id, access_token_encrypted, scopes, metadata')
      .eq('workspace_id', workspaceId)
      .eq('platform', 'facebook')
      .eq('status', 'connected')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const existingScopes = Array.isArray(fbConn?.scopes) ? (fbConn.scopes as string[]) : [];
    const connMeta = (fbConn?.metadata as Record<string, unknown> | null) || {};
    const activePageIds: string[] = [];
    if (typeof connMeta.page_id === 'string' && connMeta.page_id.length > 0) {
      activePageIds.push(connMeta.page_id);
    }
    if (Array.isArray(connMeta.page_ids)) {
      for (const pid of connMeta.page_ids) {
        if (typeof pid === 'string' && pid.length > 0 && !activePageIds.includes(pid)) {
          activePageIds.push(pid);
        }
      }
    }
    for (const s of existingScopes) {
      if (typeof s === 'string' && s.startsWith('fb_page_id:')) {
        const pid = s.slice('fb_page_id:'.length);
        if (pid.length > 0 && !activePageIds.includes(pid)) {
          activePageIds.push(pid);
        }
      }
    }

    const isStaleOrUnboundPageId =
      !pageId ||
      (Boolean(fbConn?.platform_user_id) && pageId === fbConn?.platform_user_id) ||
      (activePageIds.length > 0 && !activePageIds.includes(pageId));

    if (isStaleOrUnboundPageId) {
      if (activePageIds.length > 0) {
        pageId = activePageIds[0];
      } else if (fbConn?.access_token_encrypted) {
        try {
          const { decryptToken } = await import('@/lib/crypto/encryption');
          const { facebookAdapter } = await import('@/lib/platforms/FacebookAdapter');
          const userToken = await decryptToken(fbConn.access_token_encrypted);
          const pages = await facebookAdapter.getUserPages(userToken);
          if (pages.length > 0) {
            pageId = pages[0].id;
            const updatedScopes = [...existingScopes];
            for (const p of pages) {
              const tag = `fb_page_id:${p.id}`;
              if (!updatedScopes.includes(tag)) updatedScopes.push(tag);
              if (p.accessToken) {
                try {
                  await facebookAdapter.subscribePageWebhook(p.accessToken, p.id);
                } catch {
                  // non-fatal if page webhook subscription lacks permission
                }
              }
            }
            await supabaseAdmin
              .from('platform_connections')
              .update({ scopes: updatedScopes })
              .eq('id', fbConn.id);
          }
        } catch (resolveErr) {
          logger.warn('Failed to resolve Facebook Page ID via getUserPages', { error: resolveErr, workspaceId });
        }
      }
    }
    if (!pageId) {
      pageId = fbConn?.platform_user_id || 'default_page';
    }

    const fullPayload: Record<string, any> = {
      workspace_id: workspaceId,
      page_id: String(pageId),
      enabled: rest.enabled ?? true,
      auto_reply_comments: rest.autoReplyComments ?? true,
      auto_reply_positive: true,
      auto_reply_questions: true,
      auto_reply_link_requests: true,
      auto_reply_purchase_intent: true,
      auto_hide_spam: rest.autoHideSpam ?? true,
      auto_reply_dm: rest.autoReplyDm ?? true,
      flag_negative: rest.flagNegative ?? true,
      flag_spam: rest.flagSpam ?? true,
      custom_instructions: rest.customInstructions || null,
      brand_persona: rest.brandPersona || null,
      link_url: rest.linkUrl || null,
      max_replies_per_hour: rest.maxRepliesPerHour ?? 20,
      dm_max_replies_per_hour: rest.dmMaxRepliesPerHour ?? 20,
      jitter_min_seconds: rest.jitterMinSeconds ?? 20,
      jitter_max_seconds: rest.jitterMaxSeconds ?? 90,
      post_scope: normalizePostScope(rest.postScope),
      selected_post_ids: normalizeSelectedPostIds(rest.selectedPostIds),
      custom_comment_replies_enabled: Boolean(rest.customCommentRepliesEnabled),
      custom_comment_reply_templates: normalizeCustomCommentTemplates(rest.customCommentReplyTemplates),
      updated_at: new Date().toISOString(),
    };

    const corePayload: Record<string, any> = {
      workspace_id: workspaceId,
      page_id: String(pageId),
      enabled: rest.enabled ?? true,
      auto_reply_comments: rest.autoReplyComments ?? true,
      auto_hide_spam: rest.autoHideSpam ?? true,
      custom_instructions: rest.customInstructions || null,
      brand_persona: rest.brandPersona || null,
      link_url: rest.linkUrl || null,
      max_replies_per_hour: rest.maxRepliesPerHour ?? 20,
      jitter_min_seconds: rest.jitterMinSeconds ?? 20,
      jitter_max_seconds: rest.jitterMaxSeconds ?? 90,
      updated_at: new Date().toISOString(),
    };

    let tableSaveSuccess = false;
    let tableError: any = null;

    try {
      const { data: existingRow, error: checkError } = await supabaseAdmin
        .from('facebook_automation_config')
        .select('id, page_id')
        .eq('workspace_id', workspaceId)
        .limit(1)
        .maybeSingle();

      const tableExists = !checkError || (checkError.code !== '42P01' && checkError.code !== 'PGRST205');

      if (tableExists) {
        let attempt = existingRow?.id
          ? await supabaseAdmin.from('facebook_automation_config').update(fullPayload).eq('id', existingRow.id).select().maybeSingle()
          : await supabaseAdmin.from('facebook_automation_config').insert(fullPayload).select().maybeSingle();

        if (attempt.error && attempt.error.code === '23505') {
          attempt = await supabaseAdmin.from('facebook_automation_config').update(fullPayload).eq('workspace_id', workspaceId).select().maybeSingle();
        }

        if (attempt.error && (attempt.error.code === 'PGRST204' || attempt.error.message?.includes('column'))) {
          logger.warn('facebook_automation_config column mismatch, retrying with core columns', { error: attempt.error });
          attempt = existingRow?.id
            ? await supabaseAdmin.from('facebook_automation_config').update(corePayload).eq('id', existingRow.id).select().maybeSingle()
            : await supabaseAdmin.from('facebook_automation_config').insert(corePayload).select().maybeSingle();

          if (attempt.error && attempt.error.code === '23505') {
            attempt = await supabaseAdmin.from('facebook_automation_config').update(corePayload).eq('workspace_id', workspaceId).select().maybeSingle();
          }
        }

        if (!attempt.error) {
          tableSaveSuccess = true;
        } else {
          tableError = attempt.error;
        }
      } else {
        tableError = checkError;
      }
    } catch (err: any) {
      tableError = err;
    }

    // Always mirror to workspaces.settings as backup
    try {
      const { data: ws } = await supabaseAdmin
        .from('workspaces')
        .select('settings')
        .eq('id', workspaceId)
        .maybeSingle();

      const currentSettings = (ws?.settings as Record<string, any>) || {};
      const updatedSettings = {
        ...currentSettings,
        facebook_automation: fullPayload,
      };

      await supabaseAdmin
        .from('workspaces')
        .update({ settings: updatedSettings })
        .eq('id', workspaceId);
    } catch (wsErr) {
      logger.warn('Failed to mirror facebook_automation in workspaces.settings', { error: wsErr });
      if (!tableSaveSuccess && tableError) {
        return NextResponse.json({ error: tableError.message || 'Failed to save settings' }, { status: 500 });
      }
    }

    // Ensure Facebook page webhook(s) are subscribed on Meta's servers when enabled
    let webhookSubscribed = false;
    let webhookError: string | undefined;
    if (fullPayload.enabled) {
      try {
        const { data: conn } = await supabaseAdmin
          .from('platform_connections')
          .select('access_token_encrypted, platform_user_id, scopes')
          .eq('workspace_id', workspaceId)
          .eq('platform', 'facebook')
          .eq('status', 'connected')
          .limit(1)
          .maybeSingle();

        if (conn?.access_token_encrypted) {
          const { decryptToken } = await import('@/lib/crypto/encryption');
          const userToken = await decryptToken(conn.access_token_encrypted);
          const { facebookAdapter } = await import('@/lib/platforms/FacebookAdapter');

          const connScopes = Array.isArray(conn.scopes) ? (conn.scopes as string[]) : [];
          const taggedPageIds = connScopes
            .filter((s) => typeof s === 'string' && s.startsWith('fb_page_id:'))
            .map((s) => s.slice('fb_page_id:'.length))
            .filter(Boolean);

          const targetPageId = String(pageId || '');
          const pageIdsToSubscribe = Array.from(
            new Set([
              ...taggedPageIds,
              ...(targetPageId && targetPageId !== 'default_page' && targetPageId !== conn.platform_user_id ? [targetPageId] : []),
            ])
          );

          for (const pid of pageIdsToSubscribe) {
            try {
              const pageToken = await facebookAdapter.getPageAccessToken(userToken, pid);
              await facebookAdapter.subscribePageWebhook(pageToken, pid);
              webhookSubscribed = true;
              logger.info('Facebook page webhook subscribed on config save', { pageId: pid });
            } catch (pageSubErr) {
              webhookError = pageSubErr instanceof Error ? pageSubErr.message : String(pageSubErr);
              logger.warn('Failed to subscribe Facebook page webhook on config save', { error: webhookError, pageId: pid });
            }
          }
        }
      } catch (subErr) {
        webhookError = subErr instanceof Error ? subErr.message : String(subErr);
        logger.warn('Failed to ensure Facebook page webhook subscription on config save', { error: subErr, pageId });
      }
    }

    logger.info('Facebook automation config saved successfully', {
      workspaceId,
      enabled: fullPayload.enabled,
      tableSaveSuccess,
      webhookSubscribed,
    });
    return NextResponse.json({
      success: true,
      data: fullPayload,
      savedToTable: tableSaveSuccess,
      webhookSubscribed,
      ...(webhookError ? { webhookError } : {}),
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('PUT /api/facebook/automation error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

