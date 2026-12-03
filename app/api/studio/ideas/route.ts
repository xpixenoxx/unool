import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { getPlanContext, enforcePlanLimit, trackAiUsage } from '@/lib/entitlements';
import { SupabaseProfileRepository } from '@/lib/repositories/supabase/SupabaseProfileRepository';
import { config } from '@/lib/config/schema';
import { GroqProvider } from '@/lib/ai/providers/GroqProvider';
import { getAIProvider } from '@/lib/ai/provider';
import { logger } from '@/lib/logger';
import { resolveAiPersonalization } from '@/lib/ai/resolvePersonalization';
import {
  buildIdeasPrompt,
  sanitizeAlreadyShown,
  parseRawIdeasResponse,
  validateSingleIdea,
  filterDuplicates,
  checkIdeasRateLimit,
  synthesizeFallbackIdeas,
  StudioIdea,
} from '@/lib/ai/studioIdeas';

const profileRepository = new SupabaseProfileRepository();

export const maxDuration = 60; // 60s max execution duration

/**
 * Executes a promise with an enforced timeout.
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number = 25000): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('AI idea generation timed out')), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timer!);
  });
}

/**
 * POST /api/studio/ideas
 * Generates 3 personalized, timely post ideas based on the creator's Studio profile.
 */
export async function POST(request: NextRequest) {
  const startTime = Date.now();
  const traceId = crypto.randomUUID();

  try {
    // 1. Authenticate user
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { userId, workspaceId } = auth;

    // 2. Rate limiting check (20 calls per hour per user)
    const rateCheck = checkIdeasRateLimit(userId, 20, 60 * 60 * 1000);
    if (!rateCheck.allowed) {
      logger.warn('Studio ideas rate limit hit', { workspaceId, traceId });
      return NextResponse.json(
        {
          error: 'Rate limit exceeded. You can generate up to 20 batches of ideas per hour.',
          code: 'RATE_LIMIT_EXCEEDED',
          resetTime: rateCheck.resetTime,
        },
        { status: 429 }
      );
    }

    // Enforce monthly AI credit quota (includes referral bonus credits)
    const planCtx = await getPlanContext(userId, workspaceId);
    if (planCtx) {
      const enforcement = await enforcePlanLimit(request, 'use_ai', planCtx);
      if (!enforcement.allowed) {
        return NextResponse.json(
          {
            error: enforcement.error?.message || 'AI credit limit exceeded. Upgrade or refer friends to earn more credits.',
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: enforcement.error?.plan,
            limit: enforcement.error?.limit,
            currentUsage: enforcement.error?.currentUsage,
          },
          { status: 403, headers: enforcement.headers }
        );
      }
    }

    // 3. Parse & sanitize request body
    const body = await request.json().catch(() => ({}));
    const rawAlreadyShown = body?.alreadyShown;
    const sanitizedAlreadyShown = sanitizeAlreadyShown(rawAlreadyShown);
    const clientStudioProfile = body?.studioProfile;

    // 4. Load profile strictly within the authenticated workspace (never cross workspaces via userId)
    let profile = null;
    try {
      profile = await profileRepository.findByWorkspaceId(workspaceId);
    } catch {
      // safe fallback
    }

    const personalization = await resolveAiPersonalization({
      userId,
      workspaceId,
      bodyStudioProfile: clientStudioProfile,
      profileStudioProfile: (profile?.studioProfile as Record<string, any> | null) ?? null,
      profileOnboardingAnswers: (profile?.onboardingAnswers as Record<string, any> | null) ?? null,
    });

    if (!personalization.enabled) {
      return NextResponse.json(
        {
          error: 'AI personalization is paused in Settings > AI & Brand Voice. Enable it to generate tailored ideas.',
          code: 'AI_PERSONALIZATION_PAUSED',
        },
        { status: 403 }
      );
    }

    const rawStudioProfile: any = personalization.studioProfile;
    const isCompleted = Boolean(
      (rawStudioProfile && (rawStudioProfile.role || rawStudioProfile.persona)) ||
      (profile && (profile.onboardingCompleted || (profile.studioProfile && profile.studioProfile.role)))
    );

    if (!isCompleted || !rawStudioProfile) {
      return NextResponse.json(
        {
          error: 'Studio profile not completed. Complete onboarding first.',
          code: 'PROFILE_INCOMPLETE',
        },
        { status: 400 }
      );
    }

    const legacyInterests =
      typeof rawStudioProfile?.custom?.interests === 'string'
        ? rawStudioProfile.custom.interests.split(',').map((s: string) => s.trim()).filter(Boolean)
        : [];

    const studioProfile = {
      role: rawStudioProfile?.role || rawStudioProfile?.persona || profile?.role || 'Founder & Creator',
      businessStage: rawStudioProfile?.businessStage || 'Growing & Scaling',
      businessDomain: rawStudioProfile?.businessDomain || rawStudioProfile?.doing || profile?.company || profile?.headline || 'Product & Growth',
      doing: rawStudioProfile?.doing || rawStudioProfile?.businessDomain || profile?.headline || 'Building software and sharing the journey',
      workInterests: rawStudioProfile?.workInterests || 'Product development, engineering, growth',
      audience: rawStudioProfile?.audience || 'Builders, founders, creators, and tech professionals',
      tone: rawStudioProfile?.tone || 'Authentic, concise, punchy',
      style: rawStudioProfile?.style || rawStudioProfile?.custom?.style || 'Short & punchy',
      interests: Array.isArray(rawStudioProfile?.interests) ? rawStudioProfile.interests : legacyInterests,
      completedAt: rawStudioProfile?.completedAt || new Date().toISOString(),
    };

    // 5. Initialize AI provider (Groq priority, fallback to configured provider)
    const aiProvider = config.GROQ_API_KEY
      ? new GroqProvider(config.GROQ_API_KEY, config.AI_GROQ_MODEL || 'openai/gpt-oss-120b')
      : getAIProvider();

    const collectedIdeas: StudioIdea[] = [];
    const avoidAccumulator = [...sanitizedAlreadyShown];

    // Helper to call LLM and extract ideas
    const fetchBatch = async (avoidList: string[]): Promise<StudioIdea[]> => {
      const { prompt, systemPrompt } = buildIdeasPrompt({
        profile: studioProfile,
        today: new Date(),
        alreadyShown: avoidList,
      });

      const result = await withTimeout(
        aiProvider.generateText(prompt, {
          systemPrompt,
          temperature: 0.95,
          maxTokens: 2000,
          responseFormatJson: true,
        } as any),
        25000
      );

      if (!result.ok) {
        throw new Error(result.error.message || 'LLM text generation failed');
      }

      const parsed = parseRawIdeasResponse(result.value.text);
      if (!Array.isArray(parsed)) {
        throw new Error('LLM did not return an array');
      }

      const validList: StudioIdea[] = [];
      for (const item of parsed) {
        const validated = validateSingleIdea(item);
        if (validated) {
          validList.push(validated);
        }
      }

      return filterDuplicates(validList, avoidList);
    };

    // Attempt 1: Initial Generation
    try {
      const batch1 = await fetchBatch(avoidAccumulator);
      for (const idea of batch1) {
        if (!collectedIdeas.some((i) => i.title.toLowerCase() === idea.title.toLowerCase())) {
          collectedIdeas.push(idea);
          avoidAccumulator.push(idea.title);
        }
      }
    } catch (attemptErr) {
      logger.warn('Studio ideas attempt 1 failed or invalid', {
        workspaceId,
        error: String(attemptErr),
      });
    }

    // Attempt 2: Retry once if we received fewer than 3 ideas
    if (collectedIdeas.length < 3) {
      try {
        const batch2 = await fetchBatch(avoidAccumulator);
        for (const idea of batch2) {
          if (!collectedIdeas.some((i) => i.title.toLowerCase() === idea.title.toLowerCase())) {
            collectedIdeas.push(idea);
            avoidAccumulator.push(idea.title);
          }
        }
      } catch (retryErr) {
        logger.warn('Studio ideas attempt 2 (retry) failed', {
          workspaceId,
          error: String(retryErr),
        });
      }
    }

    // Fail-safe: if still fewer than 3 ideas, synthesize contextual ideas so user is never blocked
    if (collectedIdeas.length < 3) {
      logger.info('Supplementing with contextual synthesized fallback ideas', {
        workspaceId,
        collectedCount: collectedIdeas.length,
      });
      const fallbacks = synthesizeFallbackIdeas(studioProfile, avoidAccumulator);
      for (const f of fallbacks) {
        if (collectedIdeas.length >= 3) break;
        if (!collectedIdeas.some((i) => i.title.toLowerCase() === f.title.toLowerCase())) {
          collectedIdeas.push(f);
          avoidAccumulator.push(f.title);
        }
      }
    }

    const finalIdeas = collectedIdeas.slice(0, 3);

    if (finalIdeas.length > 0) {
      await trackAiUsage(
        workspaceId,
        userId,
        180,
        320,
        'studio-ideas',
        config.AI_DEFAULT_MODEL
      ).catch(() => {});
    }

    // Server-side audit log
    logger.info('Studio ideas generated successfully', {
      workspaceId,
      traceId,
      ideasCount: finalIdeas.length,
      durationMs: Date.now() - startTime,
      hasAvoidList: sanitizedAlreadyShown.length > 0,
    });

    return NextResponse.json({
      ideas: finalIdeas,
      count: finalIdeas.length,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Studio ideas endpoint error, returning synthesized fallback', {
      traceId,
      error: err,
      durationMs: Date.now() - startTime,
    });

    const fallbackIdeas = synthesizeFallbackIdeas(null, []);
    return NextResponse.json({
      ideas: fallbackIdeas,
      count: fallbackIdeas.length,
    });
  }
}
