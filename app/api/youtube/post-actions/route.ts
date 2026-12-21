import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { SupabasePostRepository } from '@/lib/repositories/supabase/SupabasePostRepository';
import {
  sanitizeYouTubeOptions,
  type YouTubeExecutionState,
} from '@/lib/platforms/youtube/options';
import {
  withYouTubeConnection,
  hasYouTubeForceSslScope,
  YouTubeConnectionNotFoundError,
  YouTubeTokenDecryptError,
} from '@/lib/platforms/youtube/connectionHelper';
import {
  runYouTubePostUploadTasks,
  type YouTubePostAction,
} from '@/lib/platforms/youtube/postUploadOrchestrator';
import { TokenExpiredError } from '@/lib/utils/retry';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

const postRepository = new SupabasePostRepository();

const PostActionSchema = z.object({
  postVariantId: z.string().uuid(),
  action: z.enum([
    'refresh_processing',
    'retry_thumbnail',
    'retry_playlists',
    'retry_first_comment',
  ]),
});

function mapError(err: unknown): NextResponse {
  if (err instanceof YouTubeConnectionNotFoundError) {
    return NextResponse.json({ error: err.message, code: 'NO_CONNECTION' }, { status: 404 });
  }
  if (err instanceof YouTubeTokenDecryptError || err instanceof TokenExpiredError) {
    return NextResponse.json({ error: err.message, code: 'TOKEN_EXPIRED' }, { status: 401 });
  }
  return NextResponse.json(
    { error: err instanceof Error ? err.message : 'YouTube post action failed' },
    { status: 500 }
  );
}

async function loadAuthorizedYouTubeVariant(userId: string, postVariantId: string) {
  const variant = await postRepository.findVariantById(postVariantId);
  if (!variant || variant.platform !== 'youtube') {
    return { error: NextResponse.json({ error: 'YouTube variant not found' }, { status: 404 }) };
  }
  const post = await postRepository.findById(variant.postId);
  if (!post?.workspaceId) {
    return { error: NextResponse.json({ error: 'Parent post not found' }, { status: 404 }) };
  }
  return { variant, post };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const postVariantId = request.nextUrl.searchParams.get('postVariantId') || '';
    if (!postVariantId) {
      return NextResponse.json({ error: 'postVariantId is required' }, { status: 400 });
    }

    const loaded = await loadAuthorizedYouTubeVariant(auth.userId, postVariantId);
    if ('error' in loaded) return loaded.error;
    const { variant, post } = loaded;

    const roleCheck = await requireWorkspaceRole(auth.userId, post.workspaceId, [
      'owner',
      'admin',
      'editor',
      'viewer',
    ]);
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const meta = (variant.platformMetadata as Record<string, unknown> | null) || {};
    const ytOptions = sanitizeYouTubeOptions(meta.youtube);
    const existingExec = meta.youtubeExecution as YouTubeExecutionState | undefined;

    if (!variant.platformPostId) {
      return NextResponse.json({
        videoId: null,
        videoUrl: null,
        options: ytOptions ?? null,
        execution: existingExec ?? null,
      });
    }

    const updatedExec = await withYouTubeConnection(
      { workspaceId: post.workspaceId, connectionId: variant.platformConnectionId },
      (accessToken) =>
        runYouTubePostUploadTasks({
          accessToken,
          videoId: variant.platformPostId!,
          youtubeOptions: ytOptions,
          existingExecution: existingExec,
          onlyAction: 'refresh_processing',
        })
    );

    await postRepository.updateVariant(variant.id, {
      platformMetadata: {
        ...meta,
        youtubeExecution: updatedExec,
      },
    });

    return NextResponse.json({
      videoId: variant.platformPostId,
      videoUrl: updatedExec.videoUrl ?? `https://www.youtube.com/watch?v=${variant.platformPostId}`,
      options: ytOptions ?? null,
      execution: updatedExec,
    });
  } catch (err) {
    logger.warn('GET /api/youtube/post-actions failed', { error: err });
    return mapError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth?.userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = PostActionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid YouTube post action request', details: parsed.error.issues.slice(0, 3) },
        { status: 400 }
      );
    }

    const loaded = await loadAuthorizedYouTubeVariant(auth.userId, parsed.data.postVariantId);
    if ('error' in loaded) return loaded.error;
    const { variant, post } = loaded;

    const roleCheck = await requireWorkspaceRole(auth.userId, post.workspaceId, [
      'owner',
      'admin',
      'editor',
    ]);
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: 'Editor permission required' }, { status: 403 });
    }

    if (!variant.platformPostId) {
      return NextResponse.json(
        { error: 'Video has not been uploaded to YouTube yet.' },
        { status: 400 }
      );
    }

    const meta = (variant.platformMetadata as Record<string, unknown> | null) || {};
    const ytOptions = sanitizeYouTubeOptions(meta.youtube);
    const existingExec = meta.youtubeExecution as YouTubeExecutionState | undefined;

    const action = parsed.data.action as YouTubePostAction;
    const updatedExec = await withYouTubeConnection(
      { workspaceId: post.workspaceId, connectionId: variant.platformConnectionId },
      async (accessToken, connection) => {
        if (
          (action === 'retry_playlists' || action === 'retry_first_comment') &&
          !hasYouTubeForceSslScope(connection.scopes)
        ) {
          throw new Error(
            'Reconnect your YouTube account in Channels to grant permission for playlists and comments (youtube.force-ssl).'
          );
        }
        return runYouTubePostUploadTasks({
          accessToken,
          videoId: variant.platformPostId!,
          youtubeOptions: ytOptions,
          existingExecution: existingExec,
          onlyAction: action,
        });
      }
    );

    await postRepository.updateVariant(variant.id, {
      platformMetadata: {
        ...meta,
        youtubeExecution: updatedExec,
      },
    });

    return NextResponse.json({
      success: true,
      videoId: variant.platformPostId,
      videoUrl: updatedExec.videoUrl ?? `https://www.youtube.com/watch?v=${variant.platformPostId}`,
      execution: updatedExec,
    });
  } catch (err) {
    logger.warn('POST /api/youtube/post-actions failed', { error: err });
    return mapError(err);
  }
}
