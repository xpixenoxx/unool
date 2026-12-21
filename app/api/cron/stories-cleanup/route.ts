import { NextRequest, NextResponse } from 'next/server';
import { Receiver } from '@upstash/qstash';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { cleanupExpiredRenderAssets } from '@/lib/stories/storyService';

export const dynamic = 'force-dynamic';

async function isAuthorized(request: NextRequest): Promise<boolean> {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) return true;

  const qstashSig = request.headers.get('upstash-signature');
  if (qstashSig && config.QSTASH_CURRENT_SIGNING_KEY && config.QSTASH_NEXT_SIGNING_KEY) {
    try {
      const receiver = new Receiver({
        currentSigningKey: config.QSTASH_CURRENT_SIGNING_KEY,
        nextSigningKey: config.QSTASH_NEXT_SIGNING_KEY,
      });
      const rawBody = await request.clone().text();
      const url = `${config.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '')}/api/cron/stories-cleanup`;
      return await receiver.verify({ signature: qstashSig, body: rawBody, url, clockTolerance: 300 });
    } catch {
      return false;
    }
  }
  return false;
}

async function handleCleanup(request: NextRequest) {
  if (!(await isAuthorized(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const result = await cleanupExpiredRenderAssets();
    logger.info('Story expired render cleanup finished', result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    logger.error('Story cleanup cron failed', {
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return NextResponse.json({ ok: false, error: 'Cleanup failed' }, { status: 500 });
  }
}

export const GET = handleCleanup;
export const POST = handleCleanup;
