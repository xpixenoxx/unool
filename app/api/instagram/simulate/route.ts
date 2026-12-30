import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  InstagramCommentAutomation,
  DEFAULT_AUTOMATION_CONFIG,
  type CommentEvent,
  type AutomationConfig,
} from '@/lib/services/InstagramCommentAutomation';
import {
  resolveCreatorDeliveryLink,
  resolveWorkspaceSubdomainUrl,
} from '@/lib/services/automation/linkResolver';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { logger } from '@/lib/logger';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { loadAdaptiveAiContext } from '@/lib/services/automation/voiceContextLoader';
import {
  loadActiveWorkspaceCampaigns,
  matchCampaignWaterfall,
} from '@/lib/services/automation/campaignMatcher';
import { detectConversationStopSignal } from '@/lib/services/automation/aiReplyQuality';
import { getPostAutomationContext } from '@/lib/services/automation/postContextService';
import { trackServerFunnelEvent } from '@/lib/analytics/posthog';



// POST /api/instagram/simulate
// Body: { workspaceId, commentText, postCaption?, isDmSimulation?, dmText? }
// Runs the full classification pipeline WITHOUT posting anything.
// This is the "Live Simulator" feature — creators test AI behavior before going live.
export async function POST(request: NextRequest) {
  try {
    const userClient = await createSupabaseServerClient();
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await request.json();
    const { workspaceId, commentText, postCaption, postContext, mediaId, isDmSimulation, dmText, conversationHistory, conversationTurn } = body as {
      workspaceId: string;
      commentText?: string;
      postCaption?: string;
      postContext?: string;
      mediaId?: string;
      isDmSimulation?: boolean;
      dmText?: string;
      conversationHistory?: Array<{ role: 'user' | 'assistant'; text: string }>;
      conversationTurn?: number;
    };

    if (!workspaceId) return NextResponse.json({ error: 'workspaceId required' }, { status: 400 });

    const inputText = isDmSimulation ? dmText : commentText;
    if (!inputText) {
      return NextResponse.json({ error: isDmSimulation ? 'dmText required' : 'commentText required' }, { status: 400 });
    }

    // Verify user has access to this workspace
    const hasAccess = await verifyWorkspaceAccess(user.id, workspaceId);
    if (!hasAccess) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const groqApiKey = process.env.GROQ_API_KEY;
    if (!groqApiKey) {
      return NextResponse.json({ error: 'AI not configured' }, { status: 503 });
    }

    // ContentGuard check first
    const guardResult = ContentGuard.validateComment(inputText);
    if (!guardResult.safe && guardResult.violation.level === 'blocked') {
      return NextResponse.json({
        blocked: true,
        reason: guardResult.violation.message,
        code: guardResult.violation.code,
      });
    }

    // Load actual automation config for this workspace
    let automationConfig: AutomationConfig = DEFAULT_AUTOMATION_CONFIG;
    try {
      const { data } = await supabaseAdmin
        .from('instagram_automation_config')
        .select('*')
        .eq('workspace_id', workspaceId)
        .single();

      // Never pass the logged-in admin session user.id into subdomain resolution
      const [resolvedLinkUrl, promotionalSubdomainUrl] = await Promise.all([
        resolveCreatorDeliveryLink(workspaceId, {
          configuredLinkUrl: data?.link_url || undefined,
          mediaId: typeof mediaId === 'string' ? mediaId.trim() || undefined : undefined,
        }),
        resolveWorkspaceSubdomainUrl(workspaceId),
      ]);

      if (data) {
        automationConfig = {
          enabled: true, // Force enabled for simulation
          autoReplyPositive: data.auto_reply_positive ?? true,
          autoReplyQuestions: data.auto_reply_questions ?? true,
          autoReplyLinkRequests: data.auto_reply_link_requests ?? true,
          autoReplyPurchaseIntent: data.auto_reply_purchase_intent ?? true,
          linkUrl: resolvedLinkUrl,
          promotionalSubdomainUrl: promotionalSubdomainUrl || null,
          customInstructions: data.custom_instructions || undefined,
          brandPersona: data.brand_persona || undefined,
          flagNegative: data.flag_negative ?? true,
          flagSpam: data.flag_spam ?? true,
          maxRepliesPerHour: data.max_replies_per_hour ?? 30,
          threadChainingEnabled: data.thread_chaining_enabled ?? true,
          dmAutoReplyEnabled: true,
          dmWelcomeMessage: data.dm_welcome_message || undefined,
          dmKnowledgeBase: data.dm_knowledge_base || undefined,
          dmEscalationEnabled: data.dm_escalation_enabled ?? true,
          requireFollowForDm: data.require_follow_for_dm ?? false,
          followAskMessage: data.follow_ask_message || undefined,
          followVerifiedMessage: data.follow_verified_message || undefined,
          aiConfidenceThreshold: data.ai_confidence_threshold ?? 0,
          adaptiveVoiceEnabled: data.adaptive_voice_enabled ?? false,
          autoStopOnLowQuality: data.auto_stop_on_low_quality ?? false,
          responseLanguage: data.response_language || 'auto',
          responseStyle: data.response_style || 'natural_code_mixed',
          writingScript: data.writing_script || 'match_customer',
        };
      } else {
        automationConfig = {
          ...DEFAULT_AUTOMATION_CONFIG,
          enabled: true,
          dmAutoReplyEnabled: true,
          linkUrl: resolvedLinkUrl,
          promotionalSubdomainUrl: promotionalSubdomainUrl || null,
        };
      }
    } catch {
      // Use defaults
    }

    // Load Adaptive Creator Voice & Learned Exemplars context only when enabled (mirrors real-time webhook)
    const adaptiveCtx = automationConfig.adaptiveVoiceEnabled
      ? await loadAdaptiveAiContext(workspaceId, isDmSimulation ? 'dm' : 'comment')
      : {
          voiceFingerprintBlock: '',
          brandMaterialsFacts: '',
          learnedExemplarsBlock: '',
          combinedPromptBlock: '',
          allowedFactsText: '',
          exemplarCount: 0,
        };
    if (adaptiveCtx.combinedPromptBlock) {
      automationConfig.creatorVoiceContext = adaptiveCtx.combinedPromptBlock;
      automationConfig.allowedFactsText = adaptiveCtx.allowedFactsText;
    }

    // Check deterministic campaign waterfall match first
    const activeCampaigns = await loadActiveWorkspaceCampaigns(
      workspaceId,
      isDmSimulation ? 'dm_keyword' : 'comment'
    );
    const matchedCampaign = matchCampaignWaterfall(activeCampaigns, {
      surface: isDmSimulation ? 'dm_keyword' : 'comment',
      text: inputText,
    });

    const automation = new InstagramCommentAutomation(groqApiKey);

    if (isDmSimulation) {
      const stopSignal = detectConversationStopSignal(dmText!, {
        channel: 'dm',
        priorAssistantTurns: (conversationHistory || []).filter((m) => m.role === 'assistant').length,
      });
      if (stopSignal.shouldStop && (stopSignal.optOut || automationConfig.autoStopOnLowQuality)) {
        return NextResponse.json({
          type: 'dm',
          classification: stopSignal.escalate ? 'negative' : 'unrelated',
          confidence: 1,
          suggestedReply: 'SKIP',
          leadScore: 0,
          wouldAutoReply: false,
          wouldEscalate: stopSignal.escalate,
          stoppedByQualityGate: true,
          stopReason: stopSignal.explanation,
          qualityScore: 100,
          reasoning: stopSignal.explanation || 'Stopped by intelligent conversation stopper',
          adaptiveExemplarsUsed: adaptiveCtx.exemplarCount,
          matchedCampaign: matchedCampaign ? { id: matchedCampaign.campaign.id, name: matchedCampaign.campaign.name, matchType: matchedCampaign.matchType } : null,
          _simulated: true,
        });
      }

      // Simulate inbound DM classification
      const dmEvent = {
        messageId: 'sim_' + Date.now(),
        senderId: 'simulated_user',
        senderUsername: 'simulated_user',
        text: dmText!,
        timestamp: new Date().toISOString(),
      };

      const result = await automation.classifyAndReplyDM(
        dmEvent,
        {
          ...automationConfig,
          dmAutoReplyEnabled: true,
        },
        conversationHistory || [],
        conversationTurn || 1
      );

      void trackServerFunnelEvent(user.id, 'intent_lab_previewed', {
        workspaceId,
        mode: 'dm',
      });

      return NextResponse.json({
        type: 'dm',
        classification: result.classification,
        confidence: result.confidence,
        suggestedReply: result.suggestedReply,
        leadScore: result.leadScore,
        wouldAutoReply: result.shouldAutoReply,
        wouldEscalate: result.shouldEscalate,
        qualityScore: result.qualityScore,
        qualityIssues: result.qualityIssues,
        stoppedByQualityGate: result.stoppedByQualityGate,
        stopReason: result.stopReason,
        detectedLanguage: result.detectedLanguage,
        detectedScript: result.detectedScript,
        isCodeMixed: result.isCodeMixed,
        intent: result.intent,
        secondaryIntent: result.secondaryIntent,
        sentiment: result.sentiment,
        isSarcastic: result.isSarcastic,
        sarcasmConfidence: result.sarcasmConfidence,
        interpretation: result.interpretation,
        deSlopApplied: result.deSlopApplied,
        deSlopReasons: result.deSlopReasons,
        adaptiveExemplarsUsed: adaptiveCtx.exemplarCount,
        matchedCampaign: matchedCampaign ? { id: matchedCampaign.campaign.id, name: matchedCampaign.campaign.name, matchType: matchedCampaign.matchType } : null,
        reasoning: result.reasoning,
        _simulated: true,
      });
    }

    // Simulate comment classification (use explicit postContext or load saved post-specific context by mediaId)
    if (typeof postContext === 'string' && postContext.trim()) {
      automationConfig.postContext = postContext.trim();
    } else if (typeof mediaId === 'string' && mediaId.trim()) {
      const savedCtx = await getPostAutomationContext({ workspaceId, mediaId: mediaId.trim() });
      if (savedCtx.ok) {
        automationConfig.postContext = savedCtx.postContext;
      }
    }

    const mockComment: CommentEvent = {
      commentId: 'sim_' + Date.now(),
      mediaId: (typeof mediaId === 'string' && mediaId.trim()) || 'sim_media',
      text: commentText!,
      username: 'simulated_user',
      timestamp: new Date().toISOString(),
    };

    const result = await automation.classifyAndGenerateReply(
      mockComment,
      postCaption || '',
      automationConfig,
      [], // No recent replies in simulation
      conversationHistory || []
    );

    void trackServerFunnelEvent(user.id, 'intent_lab_previewed', {
      workspaceId,
      mode: 'comment',
    });

    return NextResponse.json({
      type: 'comment',
      classification: result.classification,
      confidence: result.confidence,
      suggestedReply: result.suggestedReply !== 'SKIP' ? result.suggestedReply : null,
      suggestedDM: result.suggestedDM,
      threadHook: result.threadHook,
      leadScore: result.leadScore,
      wouldAutoReply: result.shouldAutoReply,
      wouldSendDM: result.shouldSendDM,
      wouldFlag: result.shouldFlagForReview,
      qualityScore: result.qualityScore,
      qualityIssues: result.qualityIssues,
      stoppedByQualityGate: result.stoppedByQualityGate,
      stopReason: result.stopReason,
      detectedLanguage: result.detectedLanguage,
      detectedScript: result.detectedScript,
      isCodeMixed: result.isCodeMixed,
      intent: result.intent,
      secondaryIntent: result.secondaryIntent,
      interpretation: result.interpretation,
      emotion: result.emotion,
      humorDetected: result.humorDetected,
      humorType: result.humorType,
      sarcasmMeaning: result.sarcasmMeaning,
      customerExpectation: result.customerExpectation,
      recommendedTone: result.recommendedTone,
      sentiment: result.sentiment,
      isSarcastic: result.isSarcastic,
      sarcasmConfidence: result.sarcasmConfidence,
      responseStrategy: result.responseStrategy,
      action: result.action,
      requiresHumanReview: result.requiresHumanReview,
      reviewReason: result.reviewReason,
      deSlopApplied: result.deSlopApplied,
      deSlopReasons: result.deSlopReasons,
      regenerationCount: result.regenerationCount,
      apiLatencyMs: result.apiLatencyMs,
      rootCauseCategory: result.rootCauseCategory,
      structuredOutput: result.structuredOutput,
      promotionalLink: result.promotionalLink,
      adaptiveExemplarsUsed: adaptiveCtx.exemplarCount,
      matchedCampaign: matchedCampaign ? { id: matchedCampaign.campaign.id, name: matchedCampaign.campaign.name, matchType: matchedCampaign.matchType } : null,
      reasoning: result.reasoning,
      _simulated: true,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('POST /api/instagram/simulate error', { error: err });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
