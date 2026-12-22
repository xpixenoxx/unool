import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { YouTubePublishStatusCard } from '../YouTubePublishStatusCard';
import type { YouTubeExecutionState } from '@/lib/platforms/youtube/options';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('YouTubePublishStatusCard', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('renders one-click Open on YouTube to Pin link with ?lc=commentId when first comment completes', () => {
    const execution: YouTubeExecutionState = {
      videoId: 'abc123XYZ',
      videoUrl: 'https://www.youtube.com/watch?v=abc123XYZ',
      upload: { status: 'completed' },
      processing: { status: 'succeeded' },
      thumbnail: { status: 'skipped' },
      playlists: { status: 'skipped', items: [] },
      firstComment: { status: 'completed', commentId: 'Ugx_first_cmt_99' },
      updatedAt: '2026-12-22T04:00:00Z',
    };

    const root = createRoot(container);
    act(() => {
      root.render(
        <YouTubePublishStatusCard
          postVariantId="var_yt_1"
          initialExecution={execution}
        />
      );
    });

    const link = container.querySelector('[data-testid="youtube-open-to-pin-link"]') as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.getAttribute('href')).toBe(
      'https://www.youtube.com/watch?v=abc123XYZ&lc=Ugx_first_cmt_99'
    );
    expect(container.textContent).toContain('Open on YouTube to Pin');

    act(() => {
      root.unmount();
    });
  });
});
