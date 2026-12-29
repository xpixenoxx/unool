import { describe, it, expect } from 'vitest';
import { runWithConcurrency } from '../PublishService';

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
});
