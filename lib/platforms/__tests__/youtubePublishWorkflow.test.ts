import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  calculateYouTubeTagsLength,
  sanitizeYouTubeOptions,
  validateYouTubeOptions,
} from '../youtube/options';
import { YoutubeAdapter } from '../YoutubeAdapter';
import { runYouTubePostUploadTasks } from '../youtube/postUploadOrchestrator';
import { TokenExpiredError } from '@/lib/utils/retry';

describe('YouTube Video & Shorts Publishing Workflow', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe('options, tag counting, and validation', () => {
    it('counts tags using YouTube quoted-whitespace comma rule', () => {
      // "hello world",ai  =>  13 + 1 + 2 = 16
      expect(calculateYouTubeTagsLength(['hello world', 'ai'])).toBe(16);
      expect(calculateYouTubeTagsLength([])).toBe(0);
    });

    it('preserves explicit false booleans during sanitization', () => {
      const sanitized = sanitizeYouTubeOptions({
        videoType: 'shorts',
        title: 'Launch Short',
        description: 'Line 1\nLine 2',
        selfDeclaredMadeForKids: false,
        privacyStatus: 'unlisted',
        categoryId: '28',
        tags: ['unool', 'creator tools'],
        playlistIds: ['PL123'],
        thumbnailUrl: 'https://cdn.example.com/thumb.png',
        notifySubscribers: false,
        containsSyntheticMedia: false,
        firstComment: 'Check the pinned link!',
      });

      expect(sanitized).toEqual({
        videoType: 'shorts',
        title: 'Launch Short',
        description: 'Line 1\nLine 2',
        selfDeclaredMadeForKids: false,
        privacyStatus: 'unlisted',
        categoryId: '28',
        tags: ['unool', 'creator tools'],
        playlistIds: ['PL123'],
        thumbnailUrl: 'https://cdn.example.com/thumb.png',
        notifySubscribers: false,
        containsSyntheticMedia: false,
        firstComment: 'Check the pinned link!',
      });
    });

    it('validates title, description, explicit audience, tags limit, future publishAt, and comment', () => {
      const missingAudience = validateYouTubeOptions(
        { title: 'Good title', selfDeclaredMadeForKids: null },
        { requireExplicitAudience: true }
      );
      expect(missingAudience.valid).toBe(false);
      expect(missingAudience.errors.selfDeclaredMadeForKids).toBeDefined();

      const tooLong = validateYouTubeOptions({
        title: 'a'.repeat(101),
        description: 'b'.repeat(5001),
        tags: ['c'.repeat(501)],
        publishAt: new Date(Date.now() - 60_000).toISOString(),
        firstComment: 'd'.repeat(10001),
      });
      expect(tooLong.valid).toBe(false);
      expect(tooLong.errors.title).toBeDefined();
      expect(tooLong.errors.description).toBeDefined();
      expect(tooLong.errors.tags).toBeDefined();
      expect(tooLong.errors.publishAt).toBeDefined();
      expect(tooLong.errors.firstComment).toBeDefined();
    });
  });

  describe('YoutubeAdapter metadata, scheduling & API methods', () => {
    it('sends full metadata and explicit notifySubscribers=false on videos.insert', async () => {
      let initUrl = '';
      let initBody: any = null;
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
        const s = String(url);
        if (s === 'https://cdn.example.com/video.mp4') {
          return new Response(new Uint8Array([0, 0, 0, 1]), {
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-length': '4' },
          });
        }
        if (s.includes('/upload/youtube/v3/videos')) {
          initUrl = s;
          initBody = JSON.parse(String(init?.body));
          return new Response(null, {
            status: 200,
            headers: { location: 'https://upload.example.com/session-1' },
          });
        }
        if (s === 'https://upload.example.com/session-1') {
          return new Response(JSON.stringify({ id: 'yt_vid_1' }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as any;

      const adapter = new YoutubeAdapter();
      const res = await adapter.publish('yt_tok', {
        content: 'fallback',
        mediaUrls: ['https://cdn.example.com/video.mp4'],
        youtubeOptions: {
          videoType: 'standard',
          title: 'My Full Video',
          description: 'Desc line 1\nDesc line 2',
          categoryId: '28',
          tags: ['tech', 'ai video'],
          privacyStatus: 'unlisted',
          selfDeclaredMadeForKids: false,
          containsSyntheticMedia: true,
          notifySubscribers: false,
        },
      });

      expect(res.platformPostId).toBe('yt_vid_1');
      expect(res.platformUrl).toBe('https://www.youtube.com/watch?v=yt_vid_1');
      expect(initUrl).toContain('notifySubscribers=false');
      expect(initBody.snippet).toEqual({
        title: 'My Full Video',
        description: 'Desc line 1\nDesc line 2',
        categoryId: '28',
        tags: ['tech', 'ai video'],
      });
      expect(initBody.status).toEqual({
        privacyStatus: 'unlisted',
        selfDeclaredMadeForKids: false,
        containsSyntheticMedia: true,
      });
    });

    it('forces privacyStatus=private when native publishAt schedule is set', async () => {
      let initBody: any = null;
      const futureIso = new Date(Date.now() + 86_400_000).toISOString();
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
        const s = String(url);
        if (s === 'https://cdn.example.com/short.mp4') {
          return new Response(new Uint8Array([0, 0, 0, 1]), {
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-length': '4' },
          });
        }
        if (s.includes('/upload/youtube/v3/videos')) {
          initBody = JSON.parse(String(init?.body));
          return new Response(null, {
            status: 200,
            headers: { location: 'https://upload.example.com/session-2' },
          });
        }
        if (s === 'https://upload.example.com/session-2') {
          return new Response(JSON.stringify({ id: 'yt_short_1' }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as any;

      const adapter = new YoutubeAdapter();
      const res = await adapter.publish('yt_tok', {
        content: 'fallback',
        mediaUrls: ['https://cdn.example.com/short.mp4'],
        youtubeOptions: {
          videoType: 'shorts',
          title: 'Scheduled Short',
          privacyStatus: 'public', // must be forced to private by publishAt rule
          publishAt: futureIso,
          selfDeclaredMadeForKids: false,
        },
      });

      expect(res.platformUrl).toBe('https://www.youtube.com/shorts/yt_short_1');
      expect(initBody.status.privacyStatus).toBe('private');
      expect(initBody.status.publishAt).toBe(futureIso);
    });

    it('posts top-level comments via commentThreads.insert (not comments.insert)', async () => {
      let calledUrl = '';
      let calledBody: any = null;
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
        calledUrl = String(url);
        calledBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ id: 'thread_1' }), { status: 200 });
      }) as any;

      const adapter = new YoutubeAdapter();
      const out = await adapter.postTopLevelComment('yt_tok', 'vid_9', 'First comment!');
      expect(out.id).toBe('thread_1');
      expect(calledUrl).toContain('/commentThreads?part=snippet');
      expect(calledUrl).not.toContain('/comments?');
      expect(calledBody.snippet.videoId).toBe('vid_9');
      expect(calledBody.snippet.topLevelComment.snippet.textOriginal).toBe('First comment!');
    });

    it('maps 401 to TokenExpiredError and 403 quotaExceeded to readable error', async () => {
      const adapter = new YoutubeAdapter();
      globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('Unauthorized', { status: 401 })) as any;
      await expect(adapter.listPlaylists('expired_tok')).rejects.toThrow(TokenExpiredError);

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { errors: [{ reason: 'quotaExceeded', message: 'Quota hit' }] } }),
          { status: 403 }
        )
      ) as any;
      await expect(adapter.listVideoCategories('yt_tok')).rejects.toThrow(/quota exceeded/i);
    });
  });

  describe('runYouTubePostUploadTasks independent resilience', () => {
    it('keeps thumbnail pending for Shorts when still processing, isolates playlist/comment failures, and retries only the requested action', async () => {
      const adapter = new YoutubeAdapter();
      vi.spyOn(adapter, 'waitForVideoProcessing'); // ensure we mock globalThis.fetch cleanly below

      const calls: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        const s = String(url);
        calls.push(s);
        if (s.includes('/videos?part=processingDetails')) {
          return new Response(
            JSON.stringify({ items: [{ processingDetails: { processingStatus: 'processing' } }] }),
            { status: 200 }
          );
        }
        if (s.includes('/playlistItems')) {
          return new Response(JSON.stringify({ id: 'pl_item_1' }), { status: 200 });
        }
        if (s.includes('/commentThreads')) {
          return new Response(
            JSON.stringify({ error: { errors: [{ reason: 'commentsDisabled' }] } }),
            { status: 403 }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as any;

      const exec = await runYouTubePostUploadTasks({
        accessToken: 'yt_tok',
        videoId: 'yt_short_99',
        waitAttempts: 1,
        youtubeOptions: {
          videoType: 'shorts',
          thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
          playlistIds: ['PL_1'],
          firstComment: 'Hello YouTube!',
        },
      });

      expect(exec.upload.status).toBe('completed');
      expect(exec.processing.status).toBe('processing');
      expect(exec.thumbnail.status).toBe('pending');
      expect(exec.playlists.status).toBe('completed');
      expect(exec.firstComment.status).toBe('failed');
      expect(exec.firstComment.error).toMatch(/disabled/i);

      // Retry ONLY first comment — must NOT call playlists or video upload
      calls.length = 0;
      globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
        calls.push(String(url));
        if (String(url).includes('/commentThreads')) {
          return new Response(JSON.stringify({ id: 'comment_ok' }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as any;

      const retried = await runYouTubePostUploadTasks({
        accessToken: 'yt_tok',
        videoId: 'yt_short_99',
        existingExecution: exec,
        onlyAction: 'retry_first_comment',
        youtubeOptions: {
          videoType: 'shorts',
          thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
          playlistIds: ['PL_1'],
          firstComment: 'Hello YouTube!',
        },
      });

      expect(retried.firstComment.status).toBe('completed');
      expect(retried.firstComment.commentId).toBe('comment_ok');
      expect(calls.every((u) => u.includes('/commentThreads'))).toBe(true);
    });
  });
});
