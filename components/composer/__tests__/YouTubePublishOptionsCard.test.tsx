import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  YouTubePublishOptionsCard,
  DEFAULT_YOUTUBE_PUBLISH_OPTIONS,
} from '../YouTubePublishOptionsCard';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('YouTubePublishOptionsCard', () => {
  let container: HTMLDivElement;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.restoreAllMocks();

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          categories: [{ id: '28', title: 'Science & Technology' }],
          playlists: [{ id: 'PL_1', title: 'Product Launches', itemCount: 5 }],
          capabilities: {
            hasForceSslScope: false,
            canUploadCustomThumbnails: true,
            channelTitle: 'Unool Demo',
          },
          warnings: [
            'Reconnect your YouTube account in Channels to grant permission for adding videos to playlists and posting first comments.',
          ],
        }),
        { status: 200 }
      )
    ) as any;
  });

  afterEach(() => {
    container.remove();
    globalThis.fetch = originalFetch;
  });

  it('loads categories & playlists from /api/youtube/metadata, renders all 6 sections, and shows scope reconnect warning', async () => {
    const onChange = vi.fn();
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <YouTubePublishOptionsCard
          workspaceId="ws_1"
          connectionId="conn_yt_1"
          value={DEFAULT_YOUTUBE_PUBLISH_OPTIONS}
          onChange={onChange}
        />
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const text = container.textContent || '';
    expect(text).toContain('1. Video Details');
    expect(text).toContain('2. Audience & Visibility');
    expect(text).toContain('3. Tags, Playlists & Disclosures');
    expect(text).toContain('4. Custom Thumbnail');
    expect(text).toContain('5. Scheduling (Native YouTube)');
    expect(text).toContain('6. First Comment (Optional)');
    expect(
      container.querySelector('[data-testid="youtube-pin-limitation-note"]')?.textContent
    ).toContain('Open on YouTube to Pin');
    expect(text).toContain('Product Launches');
    expect(text).toContain('Reconnect your YouTube account in Channels');
    expect(text).toContain('Does this video contain realistic altered or synthetic content?');

    // Open the custom UnoolSelect Category dropdown and verify loaded categories appear
    const categoryTrigger = container.querySelector('[id$="-category"]') as HTMLButtonElement | null;
    expect(categoryTrigger).not.toBeNull();
    act(() => {
      categoryTrigger?.click();
    });
    expect(document.body.textContent || '').toContain('Science & Technology');
    // Close the dropdown before clicking the next control
    act(() => {
      categoryTrigger?.click();
    });

    // Click "YouTube Shorts" mode toggle
    const shortsBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'YouTube Shorts'
    );
    expect(shortsBtn).toBeDefined();
    act(() => {
      shortsBtn?.click();
    });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ videoType: 'shorts' })
    );
  });
});
