import { NextRequest, NextResponse } from 'next/server';
import { Receiver } from '@upstash/qstash';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { publishStoryDraft, getStoryDraftById } from '@/lib/stories/storyService';
import type { StoryDestination } from '@/lib/stories/schemas';

export const maxDuration = 300;

function getReceiver(): Receiver | null {
  if (!config.QSTASH_CURRENT_SIGNING_KEY || !config.QSTASH_NEXT_SIGNING_KEY) {
    return null;
  }
  return new Receiver({
    currentSigningKey: config.QSTASH_CURRENT_SIGNING_KEY,
    nextSigningKey: config.QSTASH_NEXT_SIGNING_KEY,
  });
}

export async function POST(request: NextRequest) {
  try {
    let body: {
      storyDraftId?: string;
      workspaceId?: string;
      destinationFilter?: StoryDestination[] | null;
      isScheduled?: boolean;
    };

    const receiver = getReceiver();
    if (!receiver) {
      const isProd = config.NODE_ENV === 'production' || process.env.NODE_ENV === 'production';
      if (isProd) {
        logger.error('QStash story webhook: signing keys missing in production — fail-closed');
        return NextResponse.json({ error: 'Webhook signing keys not configured' }, { status: 503 });
      }
      body = await request.json();
    } else {
      const signature = request.headers.get('upstash-signature');
      if (!signature) {
        return NextResponse.json({ error: 'Missing signature' }, { status: 401 });
      }
      const rawBody = await request.text();
      const configuredUrl = `${config.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '')}/api/webhooks/qstash/story-publish`;
      let isValid = false;
      try {
        isValid = await receiver.verify({
          signature,
          body: rawBody,
          url: configuredUrl,
          clockTolerance: 300,
        });
      } catch {
        isValid = false;
      }
      if (!isValid && request.url && request.url !== configuredUrl) {
        try {
          isValid = await receiver.verify({
            signature,
            body: rawBody,
            url: request.url,
            clockTolerance: 300,
          });
        } catch {
          isValid = false;
        }
      }
      if (!isValid) {
        return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
      }
      body = JSON.parse(rawBody);
    }

    const { storyDraftId, workspaceId, destinationFilter, isScheduled } = body;
    if (!storyDraftId || !workspaceId) {
      return NextResponse.json({ error: 'Missing storyDraftId or workspaceId' }, { status: 400 });
    }

    const draft = await getStoryDraftById(workspaceId, storyDraftId);
    if (!draft) {
      return NextResponse.json({ skipped: true, reason: 'draft_not_found' });
    }
    if (isScheduled && draft.status === 'draft') {
      return NextResponse.json({ skipped: true, reason: 'cancelled' });
    }
    if (isScheduled && draft.status === 'published') {
      return NextResponse.json({ skipped: true, reason: 'already_published' });
    }

    const outcome = await publishStoryDraft({
      workspaceId,
      draftId: storyDraftId,
      destinationFilter: Array.isArray(destinationFilter) && destinationFilter.length > 0 ? destinationFilter : undefined,
    });

    // Retry ONLY on transient failures; never retry permanent permission/validation errors
    if (outcome.status === 'failed' && outcome.hasTransientFailure) {
      return NextResponse.json(
        { success: false, retryable: true, status: outcome.status },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: outcome.status === 'published' || outcome.status === 'partially_published',
      status: outcome.status,
      jobs: outcome.jobs.map((j) => ({
        id: j.id,
        destination: j.destination,
        status: j.status,
        errorCode: j.errorCode,
      })),
    });
  } catch (err) {
    logger.error('QStash story-publish webhook failed', {
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return NextResponse.json({ error: 'Story webhook processing failed' }, { status: 500 });
  }
}
