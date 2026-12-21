import { youtubeAdapter } from '@/lib/platforms/YoutubeAdapter';
import {
  createInitialYouTubeExecution,
  type YouTubeExecutionState,
  type YouTubePlaylistTaskResult,
  type YouTubePublishOptions,
} from '@/lib/platforms/youtube/options';
import { logger } from '@/lib/logger';

export type YouTubePostAction =
  | 'all'
  | 'refresh_processing'
  | 'retry_thumbnail'
  | 'retry_playlists'
  | 'retry_first_comment';

/**
 * Runs YouTube post-upload operations independently (processing check, custom thumbnail,
 * playlist assignments, and first comment). Never throws on individual post-upload failures
 * so a successfully uploaded video is never marked failed or re-uploaded.
 */
export async function runYouTubePostUploadTasks(params: {
  accessToken: string;
  videoId: string;
  youtubeOptions?: YouTubePublishOptions;
  existingExecution?: YouTubeExecutionState;
  onlyAction?: YouTubePostAction;
  waitAttempts?: number;
}): Promise<YouTubeExecutionState> {
  const { accessToken, videoId, youtubeOptions, existingExecution, onlyAction = 'all' } = params;
  const now = new Date().toISOString();

  const videoUrl =
    existingExecution?.videoUrl ||
    (youtubeOptions?.videoType === 'shorts'
      ? `https://www.youtube.com/shorts/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`);

  const exec: YouTubeExecutionState = existingExecution
    ? {
        ...existingExecution,
        videoId,
        videoUrl,
        upload: { ...existingExecution.upload, status: 'completed' },
        processing: { ...existingExecution.processing },
        thumbnail: { ...existingExecution.thumbnail },
        playlists: {
          ...existingExecution.playlists,
          items: existingExecution.playlists.items.map((item) => ({ ...item })),
        },
        firstComment: { ...existingExecution.firstComment },
        updatedAt: now,
      }
    : {
        ...createInitialYouTubeExecution(youtubeOptions),
        videoId,
        videoUrl,
        upload: { status: 'completed', completedAt: now },
        updatedAt: now,
      };

  const runProcessing = onlyAction === 'all' || onlyAction === 'refresh_processing' || onlyAction === 'retry_thumbnail';
  const runThumbnail =
    Boolean(youtubeOptions?.thumbnailUrl) && (onlyAction === 'all' || onlyAction === 'retry_thumbnail');
  const runPlaylists =
    Boolean(youtubeOptions?.playlistIds?.length) && (onlyAction === 'all' || onlyAction === 'retry_playlists');
  const runComment =
    Boolean(youtubeOptions?.firstComment?.trim()) &&
    (onlyAction === 'all' || onlyAction === 'retry_first_comment');

  // 1. Check / poll video processing status
  if (runProcessing) {
    try {
      const shouldPoll =
        Boolean(youtubeOptions?.thumbnailUrl) &&
        (onlyAction === 'all' || onlyAction === 'retry_thumbnail') &&
        youtubeOptions?.videoType === 'shorts';

      const info = shouldPoll
        ? await youtubeAdapter.waitForVideoProcessing(accessToken, videoId, params.waitAttempts ?? 5)
        : await youtubeAdapter.getVideoProcessingStatus(accessToken, videoId);

      exec.processing = {
        status: info.processingStatus,
        progress: info.progress,
        failureReason: info.failureReason,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      logger.warn('YouTube processing check failed (non-fatal)', {
        videoId,
        error: err instanceof Error ? err.message : String(err),
      });
      exec.processing = {
        ...exec.processing,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  // 2. Upload custom thumbnail independently (for Shorts, wait until processing completes)
  if (runThumbnail && youtubeOptions?.thumbnailUrl) {
    const isShortsStillProcessing =
      youtubeOptions.videoType === 'shorts' &&
      exec.processing.status !== 'succeeded' &&
      exec.processing.status !== 'failed' &&
      exec.processing.status !== 'terminated';

    if (isShortsStillProcessing) {
      exec.thumbnail = {
        status: 'pending',
        error:
          'Waiting for YouTube Shorts processing to finish before setting custom thumbnail. Click Retry Thumbnail shortly.',
        updatedAt: new Date().toISOString(),
      };
    } else if (exec.processing.status === 'failed' || exec.processing.status === 'terminated') {
      exec.thumbnail = {
        status: 'failed',
        error: 'YouTube video processing failed; custom thumbnail cannot be applied.',
        updatedAt: new Date().toISOString(),
      };
    } else {
      try {
        await youtubeAdapter.setCustomThumbnail(accessToken, videoId, youtubeOptions.thumbnailUrl);
        exec.thumbnail = {
          status: 'completed',
          updatedAt: new Date().toISOString(),
        };
      } catch (err) {
        exec.thumbnail = {
          status: 'failed',
          error: err instanceof Error ? err.message : 'Custom thumbnail upload failed.',
          updatedAt: new Date().toISOString(),
        };
      }
    }
  }

  // 3. Assign video to selected playlists independently (only retry failed/pending items)
  if (runPlaylists && youtubeOptions?.playlistIds) {
    const prevById = new Map(exec.playlists.items.map((item) => [item.playlistId, item]));
    const nextItems: YouTubePlaylistTaskResult[] = [];

    for (const playlistId of youtubeOptions.playlistIds) {
      const prev = prevById.get(playlistId);
      if (prev?.status === 'completed' && onlyAction !== 'all') {
        nextItems.push(prev);
        continue;
      }
      if (prev?.status === 'completed') {
        nextItems.push(prev);
        continue;
      }
      try {
        const res = await youtubeAdapter.addVideoToPlaylist(accessToken, videoId, playlistId);
        nextItems.push({
          playlistId,
          status: 'completed',
          itemId: res.id,
        });
      } catch (err) {
        nextItems.push({
          playlistId,
          status: 'failed',
          error: err instanceof Error ? err.message : 'Failed to add video to playlist.',
        });
      }
    }

    const failedItems = nextItems.filter((i) => i.status === 'failed');
    const completedItems = nextItems.filter((i) => i.status === 'completed');
    exec.playlists = {
      status:
        failedItems.length === 0
          ? completedItems.length > 0
            ? 'completed'
            : 'skipped'
          : 'failed',
      items: nextItems,
      error:
        failedItems.length > 0
          ? `${failedItems.length} of ${nextItems.length} playlist assignment(s) failed.`
          : undefined,
      updatedAt: new Date().toISOString(),
    };
  }

  // 4. Post top-level first comment via `commentThreads.insert` independently
  if (runComment && youtubeOptions?.firstComment?.trim()) {
    if (exec.firstComment.status !== 'completed') {
      try {
        const res = await youtubeAdapter.postTopLevelComment(
          accessToken,
          videoId,
          youtubeOptions.firstComment
        );
        exec.firstComment = {
          status: 'completed',
          commentId: res.id,
          updatedAt: new Date().toISOString(),
        };
      } catch (err) {
        exec.firstComment = {
          status: 'failed',
          error: err instanceof Error ? err.message : 'Failed to post YouTube first comment.',
          updatedAt: new Date().toISOString(),
        };
      }
    }
  }

  exec.updatedAt = new Date().toISOString();
  return exec;
}
