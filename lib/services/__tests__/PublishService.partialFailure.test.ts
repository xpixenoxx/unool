import { describe, expect, it } from 'vitest';
import { summarizePublishOutcomes } from '../PublishService';

describe('PublishService.summarizePublishOutcomes (CQ-08)', () => {
  it('marks parent published ONLY when every destination succeeds', () => {
    const res = summarizePublishOutcomes({
      instagram: { success: true, platformPostId: 'ig_1' },
      threads: { success: true, platformPostId: 'th_1' },
    });
    expect(res).toEqual({
      overallStatus: 'published',
      partialFailure: false,
      succeededPlatforms: ['instagram', 'threads'],
      failedPlatforms: [],
    });
  });

  it('marks parent failed (not falsely published) on partial failure while separating receipts', () => {
    const res = summarizePublishOutcomes({
      instagram: { success: true, platformPostId: 'ig_1' },
      linkedin: { success: false, error: 'Token expired' },
    });
    expect(res.overallStatus).toBe('failed');
    expect(res.partialFailure).toBe(true);
    expect(res.succeededPlatforms).toEqual(['instagram']);
    expect(res.failedPlatforms).toEqual(['linkedin']);
  });

  it('marks parent failed when all destinations fail', () => {
    const res = summarizePublishOutcomes({
      instagram: { success: false, error: 'Rate limit' },
      facebook: { success: false, error: 'Network error' },
    });
    expect(res.overallStatus).toBe('failed');
    expect(res.partialFailure).toBe(false);
    expect(res.failedPlatforms).toEqual(['instagram', 'facebook']);
  });
});
