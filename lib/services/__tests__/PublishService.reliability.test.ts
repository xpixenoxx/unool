import { describe, it, expect } from 'vitest';
import {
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
});
