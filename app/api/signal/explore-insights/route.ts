import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentAuth } from '@/lib/auth/server';
import { verifyWorkspaceAccess } from '@/lib/auth/workspaceAccess';
import { enforcePlanLimits } from '@/lib/entitlements';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  loadWorkspaceSignalAnalytics,
  parseSignalFilterSearchParams,
} from '@/lib/analytics/signalDataLoader';
import {
  answerSignalQuestion,
  computeAnalyticsDataHash,
  generateExploreInsights,
} from '@/lib/analytics/exploreInsights';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const AskSignalBodySchema = z.object({
  question: z.string().trim().min(3, 'Please ask at least 3 characters').max(400),
  range: z.string().optional(),
  platform: z.string().optional(),
  tz: z.string().optional(),
  workspaceId: z.string().uuid().optional(),
});

function isMissingTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string | null; message?: string | null };
  return (
    e.code === '42P01' ||
    e.code === 'PGRST205' ||
    Boolean(e.message && /does not exist|schema cache/i.test(e.message))
  );
}

export async function GET(request: NextRequest) {
  const auth = await getCurrentAuth(request);
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const requestedWorkspaceId = request.nextUrl.searchParams.get('workspaceId');
  let workspaceId = auth.workspaceId;
  if (requestedWorkspaceId && requestedWorkspaceId !== auth.workspaceId) {
    const allowed = await verifyWorkspaceAccess(auth.userId, requestedWorkspaceId);
    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    workspaceId = requestedWorkspaceId;
  }

  const forceRefresh = request.nextUrl.searchParams.get('refresh') === '1';

  try {
    const filters = parseSignalFilterSearchParams(request.nextUrl.searchParams);
    const { analytics } = await loadWorkspaceSignalAnalytics(workspaceId, filters);
    const dataHash = computeAnalyticsDataHash(analytics);
    const cacheKey = `explore:${analytics.meta.effectiveRange}:${filters.platform || 'all'}:${analytics.meta.timezone}`;

    if (!forceRefresh) {
      try {
        const { data: cached, error: cacheErr } = await supabaseAdmin
          .from('signal_ai_insights_cache')
          .select('analysis, model, data_hash, generated_at, expires_at')
          .eq('workspace_id', workspaceId)
          .eq('cache_key', cacheKey)
          .maybeSingle();

        if (
          !cacheErr &&
          cached &&
          cached.data_hash === dataHash &&
          cached.expires_at &&
          Date.parse(String(cached.expires_at)) > Date.now()
        ) {
          return NextResponse.json({
            ...(cached.analysis as Record<string, unknown>),
            cached: true,
            source: cached.model ? 'ai' : 'deterministic',
            generatedAt: cached.generated_at,
            dataHash,
          });
        }
      } catch {
        // Cache table missing or unreachable — proceed to fresh generation
      }
    }

    const generated = await generateExploreInsights(analytics);
    const generatedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + CACHE_TTL_MS).toISOString();

    try {
      const { error: upsertErr } = await supabaseAdmin
        .from('signal_ai_insights_cache')
        .upsert(
          {
            workspace_id: workspaceId,
            cache_key: cacheKey,
            range: analytics.meta.effectiveRange,
            platform: filters.platform || 'all',
            data_hash: dataHash,
            analysis: generated.analysis,
            model: generated.model,
            generated_at: generatedAt,
            expires_at: expiresAt,
            updated_at: generatedAt,
          },
          { onConflict: 'workspace_id,cache_key' }
        );
      if (upsertErr && !isMissingTableError(upsertErr)) {
        logger.debug('Explore Insights cache write skipped', { error: upsertErr.message });
      }
    } catch {
      // Non-blocking cache write
    }

    return NextResponse.json(
      {
        ...generated.analysis,
        cached: false,
        source: generated.source,
        generatedAt,
        dataHash,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    logger.error('Explore Insights GET failed', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: 'Failed to generate Explore Insights' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await getCurrentAuth(request);
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = AskSignalBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid question payload' },
      { status: 400 }
    );
  }

  const body = parsed.data;
  let workspaceId = auth.workspaceId;
  if (body.workspaceId && body.workspaceId !== auth.workspaceId) {
    const allowed = await verifyWorkspaceAccess(auth.userId, body.workspaceId);
    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    workspaceId = body.workspaceId;
  }

  // Meter custom AI analyst Q&A on workspace ai_credits (graceful 402 if exhausted)
  try {
    const limitCheck = await enforcePlanLimits(workspaceId, 'use_ai');
    if (limitCheck && !limitCheck.allowed) {
      const failedCheck = Object.values(limitCheck.checks || {}).find((c) => !c.allowed);
      return NextResponse.json(
        {
          error:
            failedCheck?.message ||
            'Monthly AI credits reached. Upgrade your plan for unlimited Ask Signal Q&A.',
          upgradeRequired: true,
        },
        { status: 402 }
      );
    }
  } catch {
    // Allow read-only analyst fallback if plan lookup has transient issues
  }

  try {
    const sp = new URLSearchParams();
    if (body.range) sp.set('range', body.range);
    if (body.platform) sp.set('platform', body.platform);
    if (body.tz) sp.set('tz', body.tz);
    const filters = parseSignalFilterSearchParams(sp);

    const { analytics } = await loadWorkspaceSignalAnalytics(workspaceId, filters);
    const { answer, source } = await answerSignalQuestion(analytics, body.question);

    return NextResponse.json(
      {
        ...answer,
        source,
        answeredAt: new Date().toISOString(),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    logger.error('Ask Signal POST failed', {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: 'Failed to answer question' }, { status: 500 });
  }
}
