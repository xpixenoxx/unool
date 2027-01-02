/**
 * @deprecated LEGACY ROUTE — DO NOT USE IN NEW FEATURES.
 *
 * This endpoint (`POST /api/flightplan/generate`) is an older code path that uses
 * PostAdapter.generateFlightPlan with simple day-indexed posts. It is superseded by:
 *   POST /api/composer/arc/generate  — uses WeekArcGenerator with AI quality engines,
 *                                       content humanisation, hook scoring, and arc beats.
 *
 * This file is intentionally preserved for backward compatibility with any clients that
 * may still reference it. Remove it only after confirming no external callers remain.
 * Audit: BUG-EC-02 — identified as orphaned; kept pending caller confirmation.
 */
import { NextRequest, NextResponse } from 'next/server';
import { PostAdapter, PlatformType, PostSequence, AdaptationContext, buildOnboardingPrompt } from '@/lib/ai/PostAdapter';
import { logger } from '@/lib/logger';
import { trackAiUsage, planEnforcement, enforcePlanLimit } from '@/lib/entitlements';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import { SupabaseProfileRepository } from '@/lib/repositories/supabase/SupabaseProfileRepository';
import { getCurrentAuth } from '@/lib/auth/server';
import { optimizeMediaForPlatform } from '@/lib/media/ImageOptimizer';
import { config } from '@/lib/config/schema';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { resolveAiPersonalization } from '@/lib/ai/resolvePersonalization';
import { sanitizeUserFacingError } from '@/lib/errors/operationalErrorGuard';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';

const postRepository = new SupabasePostRepository();
const profileRepository = new SupabaseProfileRepository();

export const maxDuration = 300; // 5 mins for multi-post generation

export async function POST(request: NextRequest) {
  return planEnforcement.useAI(request, async (request, planCtx) => {
    const traceId = crypto.randomUUID();
    logger.warn('[DEPRECATED] POST /api/flightplan/generate called — migrate to POST /api/composer/arc/generate', { traceId });

    try {
      const flightplanGate = await enforcePlanLimit(request, 'flightplan_ai', planCtx);
      if (!flightplanGate.allowed) {
        return NextResponse.json(
          {
            error: flightplanGate.error?.message || 'FlightPlan AI requires Pro or Studio plan',
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: planCtx.plan,
          },
          { status: 403, headers: flightplanGate.headers }
        );
      }

      const auth = await getCurrentAuth(request);
      if (!auth) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      const { userId, workspaceId } = auth;
      const body = await request.json();
      const { content, profileId, numberOfDays, selectedPlatforms, scheduleDates, mediaItemsByDay } = body;

      if (!content || typeof content !== 'string' || !content.trim()) {
        return NextResponse.json({ error: 'Content is required' }, { status: 400 });
      }

      // ─── ContentGuard: validate input before Flight Plan generation ─────
      const guard = ContentGuard.validateInput(content, { route: 'flightplan/generate' });
      if (!guard.safe) {
        logger.warn('ContentGuard blocked flight plan input', {
          code: guard.violation.code,
          internal: guard.violation.internal,
          workspaceId,
          traceId,
        });
        return NextResponse.json(ContentGuard.blockedResponse(guard.violation), { status: 400 });
      }
      const safeContent = guard.sanitizedContent;

      const numDays = Math.min(Math.max(numberOfDays || 3, 1), 14);

      // Resolve profile
      const profileContext: AdaptationContext = {};
      let resolvedProfileId = profileId;
      let targetProfile = null;

      if (!resolvedProfileId) {
        targetProfile = await profileRepository.findByWorkspaceId(workspaceId);
        if (targetProfile) {
          resolvedProfileId = targetProfile.id;
        }
      } else {
        targetProfile = await profileRepository.findById(profileId);
        if (!targetProfile) {
          targetProfile = await profileRepository.findByWorkspaceId(workspaceId);
        }
      }

      if (targetProfile) {
        profileContext.profileName = targetProfile.name || undefined;
        profileContext.profileHeadline = targetProfile.headline || undefined;
      }

      const personalization = await resolveAiPersonalization({
        userId,
        workspaceId,
        disablePersonalization: Boolean(body.disablePersonalization),
        bodyStudioProfile: body.onboardingAnswers || body.studioProfile,
        profileStudioProfile: (targetProfile?.studioProfile as Record<string, any> | null) ?? null,
        profileOnboardingAnswers: (targetProfile?.onboardingAnswers as Record<string, any> | null) ?? null,
      });

      // Check for onboarding profile only when AI personalization is enabled
      const effectiveAnswers = personalization.enabled ? personalization.studioProfile : null;
      if (effectiveAnswers) {
        const onboardingPrompt = buildOnboardingPrompt(effectiveAnswers);
        if (onboardingPrompt) {
          profileContext.onboardingPrompt = onboardingPrompt;
          profileContext.onboardingAnswers = effectiveAnswers;
          logger.info('Flight Plan generation using user onboarding profile', {
            workspaceId,
            persona: effectiveAnswers.persona,
            focus: effectiveAnswers.focus,
          });
        }
      }

      if (!resolvedProfileId) {
        return NextResponse.json(
          { error: 'No profile found for workspace. Create a profile first.' },
          { status: 400 }
        );
      }

      // Resolve platforms
      let activePlatforms: PlatformType[] = [];
      if (selectedPlatforms && Array.isArray(selectedPlatforms) && selectedPlatforms.length > 0) {
        activePlatforms = selectedPlatforms as PlatformType[];
      } else {
        const { SupabasePlatformRepository } = await import('@/lib/repositories/supabase/SupabasePlatformRepository');
        const platformRepo = new SupabasePlatformRepository();
        const connections = await platformRepo.findByWorkspaceId(workspaceId);
        activePlatforms = connections
          .filter(c => c.status === 'connected')
          .map(c => c.platform as PlatformType);
      }

      // Strip platforms that have no AI adaptation spec (e.g. 'manual') to avoid crashes
      const { PLATFORM_SPECS } = await import('@/lib/ai/PostAdapter');
      activePlatforms = activePlatforms.filter(p => p in PLATFORM_SPECS);

      if (activePlatforms.length === 0) {
        return NextResponse.json(
          { error: 'None of the connected platforms support AI sequence generation' },
          { status: 400 }
        );
      }

      logger.info('Flight Plan generation requested', {
        traceId, workspaceId, contentLength: content.length, numDays, activePlatforms,
      });

      // Generate sequences for all platforms
      const sequenceResults = await PostAdapter.generateFlightPlan(
        safeContent,
        activePlatforms,
        numDays,
        profileContext
      );

      // Check for failures
      const failedPlatforms: string[] = [];
      const successfulPlatforms: PlatformType[] = [];
      for (const platform of activePlatforms) {
        const result = sequenceResults[platform];
        if (!result || !result.ok) {
          logger.error('Flight Plan generation failed for platform', { platform, error: result?.error });
          failedPlatforms.push(platform);
        } else {
          successfulPlatforms.push(platform);
        }
      }

      if (successfulPlatforms.length === 0) {
        return NextResponse.json(
          { error: `Failed to generate for all platforms: ${failedPlatforms.join(', ')}`, code: 'GENERATION_FAILED' },
          { status: 400 }
        );
      }

      // Create posts in the database — one post per day
      const createdPosts: Array<{
        dayIndex: number;
        postId: string;
        scheduledAt: string | null;
        variants: Record<string, { content: string; characterCount: number; hashtags: string[]; hookSummary: string; angle: string; firstCommentHint?: string | null }>;
      }> = [];

      for (let day = 0; day < numDays; day++) {
        // Determine scheduled date for this day
        const scheduledAt = scheduleDates?.[day]
          ? new Date(scheduleDates[day])
          : null;

        // Get the first platform's content for the base post content
        const firstPlatform = activePlatforms[0];
        const dayContent = sequenceResults[firstPlatform].ok
          ? (sequenceResults[firstPlatform] as { ok: true; value: PostSequence }).value.posts[day]?.content || content.trim()
          : content.trim();

        // Create the post (explicitly tagged as Flight Plan origin)
        const post = await postRepository.create({
          profileId: resolvedProfileId || '',
          workspaceId,
          content: dayContent,
          adaptationPromptVersion: 'flightplan-legacy-v1',
          mediaUrls: mediaItemsByDay?.[day] || [],
          platforms: activePlatforms,
        });

        // If scheduled, update status and enqueue via QStash
        if (scheduledAt) {
          let qstashMessageId: string | null = null;
          if (config.QSTASH_TOKEN) {
            try {
              const { queueService } = await import('@/lib/services/QueueService');
              qstashMessageId = await queueService.enqueueScheduledPublishTask({
                postId: post.id,
                workspaceId,
                scheduledAt,
              });
            } catch (qErr) {
              logger.warn('Failed to enqueue flight plan post in QStash', { postId: post.id, error: qErr });
            }
          }

          await postRepository.update(post.id, {
            status: 'scheduled',
            scheduledAt,
            qstashMessageId,
            scheduleStrategy: 'simultaneous',
          });
        }

        // Create variants for each platform
        const dayVariants: Record<string, { content: string; characterCount: number; hashtags: string[]; hookSummary: string; angle: string; firstCommentHint?: string | null }> = {};

        for (const platform of activePlatforms) {
          const seq = sequenceResults[platform];
          if (!seq.ok) continue;

          const dayPost = (seq as { ok: true; value: PostSequence }).value.posts[day];
          if (!dayPost) continue;

          // Get media for this day
          const dayMedia = mediaItemsByDay?.[day] || [];
          const normalizedMedia = dayMedia.map((m: any) => {
            if (typeof m === 'string') {
              return { url: m, type: 'image' as const };
            }
            return { url: m.url as string, type: (m.type || 'image') as 'image' | 'video' };
          }).filter((m: any) => Boolean(m.url));

          const finalMedia = await optimizeMediaForPlatform(normalizedMedia, platform);

          const cleanedHashtags = ContentGuard.filterHashtags(
            dayPost.hashtags || [],
            { maxCount: 10 }
          );
          let sanitizedContent = ContentGuard.sanitizeOutput(dayPost.content);
          const spec = PLATFORM_SPECS[platform];
          if (spec?.maxChars && sanitizedContent.length > spec.maxChars) {
            const trimmed = sanitizedContent.slice(0, spec.maxChars - 3);
            const lastSpace = trimmed.lastIndexOf(' ');
            sanitizedContent = (lastSpace > spec.maxChars * 0.8 ? trimmed.slice(0, lastSpace) : trimmed) + '...';
          }

          await postRepository.createVariant({
            postId: post.id,
            platform,
            adaptedContent: sanitizedContent,
            mediaUrls: finalMedia,
            characterCount: sanitizedContent.length,
            hashtagStrategy: cleanedHashtags,
            firstCommentHint: dayPost.firstCommentHint || undefined,
            status: scheduledAt ? 'scheduled' : 'draft',
            scheduledAt: scheduledAt || undefined,
          });

          dayVariants[platform] = {
            content: sanitizedContent,
            characterCount: sanitizedContent.length,
            hashtags: cleanedHashtags,
            hookSummary: dayPost.hookSummary,
            angle: dayPost.angle,
            firstCommentHint: dayPost.firstCommentHint,
          };
        }

        createdPosts.push({
          dayIndex: day,
          postId: post.id,
          scheduledAt: scheduledAt?.toISOString() || null,
          variants: dayVariants,
        });
      }

      // Track AI usage
      const totalTokensIn = content.length * activePlatforms.length;
      const totalTokensOut = createdPosts.reduce(
        (sum, p) => sum + Object.values(p.variants).reduce((vs, v) => vs + v.characterCount, 0),
        0
      );

      await trackAiUsage(
        workspaceId,
        userId,
        Math.ceil(totalTokensIn / 4),
        Math.ceil(totalTokensOut / 4),
        'flight-plan-generation',
        config.AI_DEFAULT_MODEL
      );

      logger.info('Flight Plan generation completed', {
        traceId,
        totalPosts: createdPosts.length,
        platforms: activePlatforms,
      });

      return NextResponse.json({
        success: true,
        posts: createdPosts,
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Flight Plan API error', { traceId, error: err, errorString: error });
      void reportOperationalErrorToAdminAudit({
        service: 'flightplan_generate',
        rawError: err,
      });
      return NextResponse.json(
        {
          error: 'Flight Plan generation failed',
          details: sanitizeUserFacingError(err.message, { surface: 'ai' }),
        },
        { status: 500 }
      );
    }
  });
}
