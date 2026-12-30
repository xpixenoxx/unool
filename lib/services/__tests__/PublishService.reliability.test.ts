import { describe, it, expect } from 'vitest';
import {
  buildPublishContentAndMetadata,
  extractValidPendingMedia,
  runWithConcurrency,
  withoutPendingMedia,
} from '../PublishService';

describe('PublishService reliability helpers', () => {
  it('bounds concurrent executions to the configured limit and preserves output order', async () => {
    const inputs = [1, 2, 3, 4, 5, 6];
    let inFlight = 0;
    let maxInFlight = 0;

    const results = await runWithConcurrency(inputs, 2, async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, (7 - item) * 4));
      inFlight -= 1;
      return item * 10;
    });

    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(maxInFlight).toBe(2);
    expect(results).toEqual([10, 20, 30, 40, 50, 60]);
  });

  it('returns an empty array for empty input', async () => {
    const results = await runWithConcurrency([], 2, async (x: number) => x);
    expect(results).toEqual([]);
  });

  it('extracts valid pendingMedia only when platform matches and state is fresh', () => {
    const freshCreatedAt = new Date().toISOString();
    expect(
      extractValidPendingMedia(
        {
          pendingMedia: {
            mediaId: 'med_123',
            platform: 'pinterest',
            boardId: 'board_1',
            attempt: 2,
            createdAt: freshCreatedAt,
          },
        },
        'pinterest'
      )
    ).toEqual({
      mediaId: 'med_123',
      platform: 'pinterest',
      boardId: 'board_1',
      attempt: 2,
      createdAt: freshCreatedAt,
    });

    expect(
      extractValidPendingMedia(
        {
          pendingMedia: {
            mediaId: 'med_123',
            platform: 'instagram',
            createdAt: freshCreatedAt,
          },
        },
        'pinterest'
      )
    ).toBeUndefined();

    expect(
      extractValidPendingMedia(
        {
          pendingMedia: {
            mediaId: 'med_stale',
            platform: 'pinterest',
            createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
          },
        },
        'pinterest'
      )
    ).toBeUndefined();
  });

  it('strips pendingMedia without mutating unrelated metadata fields', () => {
    const original = {
      pinterest: { boardId: 'board_1' },
      pendingMedia: { mediaId: 'med_123', platform: 'pinterest', createdAt: new Date().toISOString() },
    };
    expect(withoutPendingMedia(original)).toEqual({ pinterest: { boardId: 'board_1' } });
    expect(original.pendingMedia).toBeDefined();
  });

  describe('buildPublishContentAndMetadata', () => {
    it('appends hashtags for Instagram and Facebook and deduplicates Instagram autoFirstComment tags', () => {
      const ig = buildPublishContentAndMetadata({
        platform: 'instagram',
        adaptedContent: 'Behind the scenes',
        hashtagStrategy: ['#bts', 'reels', '#commenttag'],
        hasMedia: true,
        autoFirstComment: 'Grab the link #commenttag',
      });
      expect(ig.content).toBe('Behind the scenes\n\n#bts #reels');
      expect(ig.hashtags).toEqual(['#bts', '#reels', '#commenttag']);

      const fb = buildPublishContentAndMetadata({
        platform: 'facebook',
        adaptedContent: 'Launch announcement',
        hashtagStrategy: ['marketing', '#launch'],
      });
      expect(fb.content).toBe('Launch announcement\n\n#marketing #launch');
    });

    it('merges YouTube hashtags into description and snippet.tags without polluting fallback title', () => {
      const ytNoOpts = buildPublishContentAndMetadata({
        platform: 'youtube',
        adaptedContent: 'My Video Title\nDetails line',
        hashtagStrategy: ['#shorts', 'creator'],
      });
      expect(ytNoOpts.content).toBe('My Video Title\nDetails line');
      expect(ytNoOpts.youtubeOptions?.title).toBe('My Video Title');
      expect(ytNoOpts.youtubeOptions?.description).toBe('My Video Title\nDetails line\n\n#shorts #creator');
      expect(ytNoOpts.youtubeOptions?.tags).toEqual(['shorts', 'creator']);

      const ytWithOpts = buildPublishContentAndMetadata({
        platform: 'youtube',
        adaptedContent: 'Fallback text',
        hashtagStrategy: ['#ai', 'coding'],
        youtubeOptions: {
          title: 'Custom Title',
          description: 'Custom Description',
          tags: ['existing'],
        },
      });
      expect(ytWithOpts.youtubeOptions?.title).toBe('Custom Title');
      expect(ytWithOpts.youtubeOptions?.description).toBe('Custom Description\n\n#ai #coding');
      expect(ytWithOpts.youtubeOptions?.tags).toEqual(['existing', 'ai', 'coding']);

      const ytEmpty = buildPublishContentAndMetadata({
        platform: 'youtube',
        adaptedContent: 'No tags here',
        hashtagStrategy: [],
      });
      expect(ytEmpty.youtubeOptions).toBeUndefined();
    });

    it('keeps Dev.to and Hashnode bodies clean while forwarding normalized hashtags', () => {
      const devto = buildPublishContentAndMetadata({
        platform: 'devto',
        adaptedContent: '# Guide\n\nContent',
        hashtagStrategy: ['webdev', '#ts'],
      });
      expect(devto.content).toBe('# Guide\n\nContent');
      expect(devto.hashtags).toEqual(['#webdev', '#ts']);

      const hashnode = buildPublishContentAndMetadata({
        platform: 'hashnode',
        adaptedContent: '# Guide\n\nContent',
        hashtagStrategy: ['nextjs'],
      });
      expect(hashnode.content).toBe('# Guide\n\nContent');
      expect(hashnode.hashtags).toEqual(['#nextjs']);
    });

    it('respects X 280-char limit when appending hashtags', () => {
      const base = 'x'.repeat(276); // 276 + 2 + 3 = 281 (>280), so 276 + 1 + 3 = 280 uses space
      const res = buildPublishContentAndMetadata({
        platform: 'x',
        adaptedContent: base,
        hashtagStrategy: ['#ai', '#longer'],
      });
      expect(res.content).toBe(`${base} #ai`);
      expect(res.content.length).toBeLessThanOrEqual(280);
    });
  });
});
