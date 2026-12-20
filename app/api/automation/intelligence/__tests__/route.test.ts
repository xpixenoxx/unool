import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetCurrentAuth = vi.fn();
const mockVerifyWorkspaceAccess = vi.fn();
const mockEnqueueInstagramOutboundTask = vi.fn();
const mockSupabaseFrom = vi.fn();

vi.mock('@/lib/auth/server', () => ({
  getCurrentAuth: (...args: unknown[]) => mockGetCurrentAuth(...args),
}));

vi.mock('@/lib/auth/workspaceAccess', () => ({
  verifyWorkspaceAccess: (...args: unknown[]) => mockVerifyWorkspaceAccess(...args),
}));

vi.mock('@/lib/services/QueueService', () => ({
  queueService: {
    isAvailable: () => true,
    enqueueInstagramOutboundTask: (...args: unknown[]) => mockEnqueueInstagramOutboundTask(...args),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
  },
}));

function makeChain(result: { data?: unknown; count?: number | null; error?: unknown }) {
  const chain: Record<string, any> = {};
  for (const method of ['select', 'eq', 'gte', 'order', 'limit', 'update', 'in', 'not']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.then = (resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

describe('Watchdog intelligence API & loader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentAuth.mockResolvedValue({ userId: 'u-1', workspaceId: 'ws-1' });
    mockVerifyWorkspaceAccess.mockResolvedValue(true);
    mockEnqueueInstagramOutboundTask.mockResolvedValue('qstash-msg-1');
  });

  it('POST dismiss_dead_letters marks needs_review jobs as dismissed and returns count', async () => {
    const updateChain = makeChain({ data: [{ id: 'j-1' }, { id: 'j-2' }], error: null });
    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'instagram_outbound_jobs') return updateChain;
      return makeChain({ data: [] });
    });

    const { POST } = await import('../route');
    const req = new NextRequest('http://localhost:3000/api/automation/intelligence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', action: 'dismiss_dead_letters' }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ success: true, dismissed: 2 });
    expect(updateChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'dismissed' })
    );
    expect(updateChain.eq).toHaveBeenCalledWith('workspace_id', 'ws-1');
    expect(updateChain.eq).toHaveBeenCalledWith('status', 'needs_review');
  });

  it('POST replay_dead_letters filters to last 7 days and re-queues matched jobs', async () => {
    const now = Date.now();
    const selectChain = makeChain({
      data: [
        {
          id: 'job-recent',
          job_type: 'comment_reply',
          target_id: 'cmt-123',
          connection_id: 'conn-1',
          payload: { mediaId: 'media-1', commentText: 'send link' },
        },
      ],
      error: null,
    });
    const updateChain = makeChain({ data: null, error: null });

    let callIdx = 0;
    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'instagram_outbound_jobs') {
        callIdx += 1;
        return callIdx === 1 ? selectChain : updateChain;
      }
      return makeChain({ data: [] });
    });

    const { POST } = await import('../route');
    const req = new NextRequest('http://localhost:3000/api/automation/intelligence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', action: 'replay_dead_letters' }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ success: true, totalFound: 1, replayed: 1 });

    expect(selectChain.eq).toHaveBeenCalledWith('status', 'needs_review');
    expect(selectChain.gte).toHaveBeenCalledWith('created_at', expect.any(String));
    const cutoffArg = selectChain.gte.mock.calls[0][1] as string;
    const cutoffMs = Date.parse(cutoffArg);
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    expect(Math.abs(now - sevenDaysMs - cutoffMs)).toBeLessThan(5000);

    expect(mockEnqueueInstagramOutboundTask).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: 'comment_reply',
        workspaceId: 'ws-1',
        connectionId: 'conn-1',
        commentId: 'cmt-123',
      })
    );
  });

  it('POST rejects unsupported actions with 400', async () => {
    const { POST } = await import('../route');
    const req = new NextRequest('http://localhost:3000/api/automation/intelligence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: 'ws-1', action: 'unknown_action' }),
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('loadTodayIntelligence counts only needs_review jobs from the last 7 days', async () => {
    const now = Date.now();
    const deadLetterChain = makeChain({ data: null, count: 1, error: null });

    mockSupabaseFrom.mockImplementation((table: string) => {
      if (table === 'instagram_outbound_jobs') return deadLetterChain;
      return makeChain({ data: [], count: 0, error: null });
    });

    const { loadTodayIntelligence } = await import('@/lib/services/automation/todayIntelligence');
    const intel = await loadTodayIntelligence('ws-1');

    expect(intel.watchdog.deadLetterCount).toBe(1);
    expect(intel.watchdog.warnings).toContain(
      '1 failed outbound job(s) in the last 7 days waiting for 1-click Replay.'
    );
    expect(deadLetterChain.eq).toHaveBeenCalledWith('workspace_id', 'ws-1');
    expect(deadLetterChain.eq).toHaveBeenCalledWith('status', 'needs_review');
    expect(deadLetterChain.gte).toHaveBeenCalledWith('created_at', expect.any(String));
    const cutoffArg = deadLetterChain.gte.mock.calls[0][1] as string;
    const cutoffMs = Date.parse(cutoffArg);
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    expect(Math.abs(now - sevenDaysMs - cutoffMs)).toBeLessThan(5000);
  });
});
