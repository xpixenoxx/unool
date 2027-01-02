import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { planEnforcement, enforcePlanLimit } from '@/lib/middleware/plan-enforcement-middleware';
import { scheduleService } from '@/lib/services/ScheduleService';
import { SupabaseProfileRepository } from '@/lib/repositories/supabase/SupabaseProfileRepository';
import { logger } from '@/lib/logger';
import type { ScheduleStrategy } from '@/lib/repositories/interfaces/IPostRepository';
import { PlatformType, PLATFORM_SPECS } from '@/lib/ai/PostAdapter';
import { ContentGuard } from '@/lib/ai/ContentGuard';
import { sanitizePinterestOptions } from '@/lib/platforms/pinterest/options';
import { sanitizeVideoCoverOptions } from '@/lib/platforms/videoCoverOptions';
import { sanitizeYouTubeOptions } from '@/lib/platforms/youtube/options';
import { sanitizeRedditOptions } from '@/lib/platforms/reddit/options';
import { sanitizeInstagramFirstComment } from '@/lib/platforms/instagram/firstComment';
import { normalizeHashtags } from '@/lib/platforms/hashtags';

const profileRepository = new SupabaseProfileRepository();

export const maxDuration = 120;

/**
 * POST /api/composer/schedule
 * Accepts the reviewed/approved arc and creates all scheduled posts + QStash tasks.
 */
export async function POST(request: NextRequest) {
  return planEnforcement.scheduling(request, async (request, planCtx) => {
    try {
      const auth = await getCurrentAuth(request);
      if (!auth) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      const { workspaceId } = auth;

    const body = await request.json();
    const {
      arcTitle,
      coreStory,
      storyType,
      weekStartDate,       // ISO string "2026-10-12"
      userTimezone,        // e.g. "Asia/Kolkata"
      posts,               // Array of posts from the arc review screen
      scheduleMode,        // 'arc' | 'single'
      idempotencyKey,      // Optional client-supplied idempotency key
    } = body;

    if (!posts || !Array.isArray(posts) || posts.length === 0) {
      return NextResponse.json({ error: 'No posts provided to schedule' }, { status: 400 });
    }

    // Reject inline Base64 data: URLs to prevent multi-MB database/queue bloat (BUG-09)
    const hasDataUri = posts.some((p: any) => {
      if (typeof p.imageUrl === 'string' && p.imageUrl.trim().toLowerCase().startsWith('data:')) {
        return true;
      }
      if (Array.isArray(p.imageUrls) && p.imageUrls.some((u: any) => typeof u === 'string' && u.trim().toLowerCase().startsWith('data:'))) {
        return true;
      }
      if (Array.isArray(p.platforms)) {
        return p.platforms.some((pf: any) =>
          Array.isArray(pf.mediaUrls) &&
          pf.mediaUrls.some((m: any) => {
            const url = typeof m === 'string' ? m : m?.url;
            return typeof url === 'string' && url.trim().toLowerCase().startsWith('data:');
          })
        );
      }
      return false;
    });
    if (hasDataUri) {
      return NextResponse.json(
        { error: 'Inline Base64 data: URLs are not allowed. Please upload media files before scheduling.' },
        { status: 400 }
      );
    }

    // Enforce batch post quota: ensure scheduling `posts.length` posts does not exceed `posts_per_month`
    const postsPerMonthLimit = planCtx.limits.posts_per_month;
    if (typeof postsPerMonthLimit === 'number' && postsPerMonthLimit > 0) {
      const currentUsage = Number(request.headers.get('X-Quota-Usage') || 0);
      const { supabaseAdmin } = await import('@/lib/supabase/admin');
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);
      const { count } = await supabaseAdmin
        .from('posts')
        .select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId)
        .in('status', ['published', 'scheduled'])
        .gte('created_at', monthStart.toISOString());
      const effectiveUsed = typeof count === 'number' ? count : currentUsage;
      if (effectiveUsed + posts.length > postsPerMonthLimit) {
        return NextResponse.json(
          {
            error: `Scheduling ${posts.length} post(s) would exceed your monthly limit of ${postsPerMonthLimit} posts (${effectiveUsed} already used). Upgrade to Creator or Pro for unlimited posts.`,
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: planCtx.plan,
            limit: postsPerMonthLimit,
            currentUsage: effectiveUsed,
          },
          { status: 403 }
        );
      }
    }

    // Enforce first_comment feature gate if any post explicitly requests autoFirstComment (boolean or non-empty string)
    const requestsFirstComment = posts.some((p: any) =>
      Array.isArray(p.platforms) &&
      p.platforms.some(
        (pf: any) =>
          (pf.autoFirstComment === true && Boolean(pf.firstCommentHint)) ||
          (typeof pf.autoFirstComment === 'string' && pf.autoFirstComment.trim().length > 0)
      )
    );
    if (requestsFirstComment) {
      const firstCommentGate = await enforcePlanLimit(request, 'first_comment', planCtx);
      if (!firstCommentGate.allowed) {
        return NextResponse.json(
          {
            error: firstCommentGate.error?.message || 'Auto First Comment requires Pro or Studio plan',
            code: 'PLAN_LIMIT_EXCEEDED',
            plan: planCtx.plan,
          },
          { status: 403, headers: firstCommentGate.headers }
        );
      }
    }

    const profile = await profileRepository.findByWorkspaceId(workspaceId);
    if (!profile) {
      return NextResponse.json(
        { error: 'Profile not found. Please create a profile first.' },
        { status: 400 }
      );
    }

    if (scheduleMode === 'arc' || (arcTitle && coreStory && weekStartDate)) {
      // ── Full Arc Scheduling ──────────────────────────────────────────────
      if (!weekStartDate) {
        return NextResponse.json({ error: 'weekStartDate required for arc scheduling' }, { status: 400 });
      }

      const weekStart = new Date(weekStartDate);
      if (isNaN(weekStart.getTime())) {
        return NextResponse.json({ error: 'Invalid weekStartDate' }, { status: 400 });
      }

      // Validate all post times are within 7 days and guard post content
      for (const post of posts) {
        if (typeof post.day !== 'number' || post.day < 0 || post.day > 6) {
          return NextResponse.json({ error: `Invalid day value: ${post.day}` }, { status: 400 });
        }
        for (const pf of (post.platforms ?? [])) {
          if (!pf.content) continue;
          const validation = ContentGuard.validateForBroadcast(pf.content, { route: 'composer/schedule/arc' });
          if (!validation.safe) {
            return NextResponse.json(ContentGuard.blockedResponse(validation.violation), { status: 400 });
          }
        }
      }

      const result = await scheduleService.scheduleArc({
        workspaceId,
        profileId: profile.id,
        arcTitle: arcTitle || 'My Weekly Arc',
        coreStory: coreStory || '',
        storyType: storyType || 'shipped',
        weekStartDate: weekStart,
        userTimezone: userTimezone || 'UTC',
        idempotencyKey: typeof idempotencyKey === 'string' && idempotencyKey.trim() ? idempotencyKey.trim() : undefined,
        posts: posts.map((p: any) => ({
          day: p.day,
          scheduledHour: p.scheduledHour ?? 9,
          scheduledMinute: p.scheduledMinute ?? 0,
          strategy: (p.strategy ?? 'cascading') as ScheduleStrategy,
          platforms: (p.platforms ?? []).map((pf: any) => {
            const rawContent = pf.content || '';
            const validation = ContentGuard.validateForBroadcast(rawContent, { route: 'composer/schedule/arc' });
            let sanitized = ContentGuard.sanitizeOutput(validation.safe ? validation.sanitizedContent : rawContent);
            const spec = PLATFORM_SPECS[pf.platform as PlatformType];
            const maxChars = spec?.maxChars ?? 3000;
            if (sanitized.length > maxChars) {
              sanitized = sanitized.slice(0, maxChars);
            }
            return {
              platform: pf.platform as PlatformType,
              platformConnectionId: pf.platformConnectionId,
              content: sanitized,
              hashtags: normalizeHashtags(pf.hashtags ?? [], { includeHash: true }),
              firstCommentHint: pf.firstCommentHint,
              autoFirstComment:
                pf.platform === 'instagram'
                  ? sanitizeInstagramFirstComment(pf.autoFirstComment ?? pf.instagramFirstComment ?? p.instagramFirstComment)
                  : pf.autoFirstComment,
              mediaUrls: (pf.mediaUrls && pf.mediaUrls.length > 0)
                ? pf.mediaUrls.map((m: any) => typeof m === 'string' ? { url: m, type: 'image' } : { url: m.url, type: m.type || (/\.(mp4|mov|webm)$/i.test(m.url) ? 'video' : /\.(pdf|ppt|pptx)$/i.test(m.url) ? 'document' : 'image') })
                : (p.imageUrls && p.imageUrls.length > 0
                    ? p.imageUrls.map((u: string) => ({
                        url: u,
                        type: /\.(mp4|mov|webm)$/i.test(u) ? 'video' : /\.(pdf|ppt|pptx)$/i.test(u) ? 'document' : 'image',
                      }))
                    : (p.imageUrl ? [{
                        url: p.imageUrl,
                        type: /\.(mp4|mov|webm)$/i.test(p.imageUrl) ? 'video' : /\.(pdf|ppt|pptx)$/i.test(p.imageUrl) ? 'document' : 'image',
                      }] : [])),
              schedulingOffsetMinutes: pf.schedulingOffsetMinutes ?? 0,
              pinterestOptions:
                pf.platform === 'pinterest'
                  ? sanitizePinterestOptions(pf.pinterestOptions ?? p.pinterestOptions)
                  : undefined,
              videoCover:
                pf.platform === 'instagram' || pf.platform === 'facebook'
                  ? sanitizeVideoCoverOptions(pf.videoCover ?? p.videoCover)
                  : undefined,
              brandMaterialsSlug:
                pf.platform === 'instagram' || pf.platform === 'facebook' || pf.platform === 'threads'
                  ? (typeof (pf.brandMaterialsSlug ?? p.brandMaterialsSlug) === 'string'
                      ? String(pf.brandMaterialsSlug ?? p.brandMaterialsSlug).trim().toLowerCase().replace(/[^a-z0-9-_]/g, '') || undefined
                      : undefined)
                  : undefined,
              youtubeOptions:
                pf.platform === 'youtube'
                  ? sanitizeYouTubeOptions(pf.youtubeOptions ?? p.youtubeOptions)
                  : undefined,
              redditOptions:
                pf.platform === 'reddit'
                  ? sanitizeRedditOptions(pf.redditOptions ?? p.redditOptions)
                  : undefined,
            };
          }),
          arcBeat: p.arcBeat ?? '',
        })),
      });

      logger.info('Arc scheduled successfully', {
        arcId: result.arc.id,
        postCount: result.posts.length,
        workspaceId,
      });

      return NextResponse.json({
        success: true,
        arcId: result.arc.id,
        scheduledPosts: result.posts.map(p => ({
          postId: p.postId,
          scheduledAt: p.scheduledAt.toISOString(),
          platforms: p.variantResults.map(v => ({
            variantId: v.variantId,
            platform: v.platform,
            platformConnectionId: v.platformConnectionId ?? null,
            scheduledAt: v.scheduledAt.toISOString(),
          })),
        })),
      });
    }

    // ── Single Post Scheduling ─────────────────────────────────────────────
    const singlePost = posts[0];
    if (!singlePost.scheduledAt) {
      return NextResponse.json({ error: 'scheduledAt is required for single post scheduling' }, { status: 400 });
    }

    const scheduledAt = new Date(singlePost.scheduledAt);
    if (isNaN(scheduledAt.getTime())) {
      return NextResponse.json({ error: 'Invalid scheduledAt timestamp' }, { status: 400 });
    }

    if (scheduledAt.getTime() <= Date.now()) {
      return NextResponse.json({ error: 'scheduledAt must be in the future' }, { status: 400 });
    }

    for (const p of (singlePost.platforms ?? [])) {
      if (!p.content) continue;
      const validation = ContentGuard.validateForBroadcast(p.content, { route: 'composer/schedule/single' });
      if (!validation.safe) {
        return NextResponse.json(ContentGuard.blockedResponse(validation.violation), { status: 400 });
      }
    }

    const result = await scheduleService.schedulePost({
      workspaceId,
      profileId: profile.id,
      baseScheduledAt: scheduledAt,
      strategy: (singlePost.strategy ?? 'simultaneous') as ScheduleStrategy,
      postId: singlePost.postId,
      arcBeat: singlePost.arcBeat,
      platforms: (singlePost.platforms ?? []).map((p: any) => {
        const rawContent = typeof p.content === 'string' ? p.content : '';
        const hasPlatformMedia = Array.isArray(p.mediaUrls) && p.mediaUrls.length > 0;
        const validation = ContentGuard.validateForBroadcast(rawContent, {
          route: 'composer/schedule/single',
          allowEmpty: hasPlatformMedia,
        });
        let sanitized = ContentGuard.sanitizeOutput(validation.safe ? validation.sanitizedContent : rawContent);
        const spec = PLATFORM_SPECS[p.platform as PlatformType];
        const maxChars = spec?.maxChars ?? 3000;
        if (sanitized.length > maxChars) {
          sanitized = sanitized.slice(0, maxChars);
        }
        return {
          platform: p.platform as PlatformType,
          platformConnectionId: p.platformConnectionId,
          content: sanitized,
          hashtags: normalizeHashtags(p.hashtags ?? [], { includeHash: true }),
          firstCommentHint: p.firstCommentHint,
          autoFirstComment:
            p.platform === 'instagram'
              ? sanitizeInstagramFirstComment(p.autoFirstComment ?? p.instagramFirstComment ?? singlePost.instagramFirstComment)
              : p.autoFirstComment,
          mediaUrls: p.mediaUrls,
          schedulingOffsetMinutes: p.schedulingOffsetMinutes ?? 0,
          pinterestOptions:
            p.platform === 'pinterest'
              ? sanitizePinterestOptions(p.pinterestOptions ?? singlePost.pinterestOptions)
              : undefined,
          videoCover:
            p.platform === 'instagram' || p.platform === 'facebook'
              ? sanitizeVideoCoverOptions(p.videoCover ?? singlePost.videoCover)
              : undefined,
          brandMaterialsSlug:
            p.platform === 'instagram' || p.platform === 'facebook' || p.platform === 'threads'
              ? (typeof (p.brandMaterialsSlug ?? singlePost.brandMaterialsSlug) === 'string'
                  ? String(p.brandMaterialsSlug ?? singlePost.brandMaterialsSlug).trim().toLowerCase().replace(/[^a-z0-9-_]/g, '') || undefined
                  : undefined)
              : undefined,
          youtubeOptions:
            p.platform === 'youtube'
              ? sanitizeYouTubeOptions(p.youtubeOptions ?? singlePost.youtubeOptions)
              : undefined,
          redditOptions:
            p.platform === 'reddit'
              ? sanitizeRedditOptions(p.redditOptions ?? singlePost.redditOptions)
              : undefined,
        };
      }),
    });

      return NextResponse.json({
        success: true,
        postId: result.postId,
        scheduledAt: result.scheduledAt.toISOString(),
        platforms: result.variantResults.map(v => ({
          variantId: v.variantId,
          platform: v.platform,
          platformConnectionId: v.platformConnectionId ?? null,
          scheduledAt: v.scheduledAt.toISOString(),
        })),
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('Failed to schedule post or flight plan', { error: err });
      return NextResponse.json(
        { error: err.message || 'Failed to schedule flight plan.' },
        { status: 500 }
      );
    }
  });
}
