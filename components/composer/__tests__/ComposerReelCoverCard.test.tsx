import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ComposerReelCoverCard } from '../ComposerReelCoverCard';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('ComposerReelCoverCard', () => {
  let container: HTMLDivElement;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    container.remove();
    globalThis.fetch = originalFetch;
  });

  it('renders platform pills, upload/frame tabs, and removes active cover', () => {
    const onChange = vi.fn();
    const root = createRoot(container);

    act(() => {
      root.render(
        <ComposerReelCoverCard
          videoUrl="https://cdn.example.com/video.mp4"
          value={{ mode: 'custom', coverImageUrl: 'https://cdn.example.com/cover.jpg' }}
          onChange={onChange}
          targetPlatforms={['instagram', 'facebook']}
        />
      );
    });

    expect(container.textContent).toContain('Instagram Reel');
    expect(container.textContent).toContain('Facebook Video');
    expect(container.textContent).toContain('Upload Image');
    expect(container.textContent).toContain('Pick Frame from Video');
    expect(container.textContent).toContain('1:1 grid safe');

    const removeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Remove Cover')
    );
    expect(removeBtn).toBeDefined();
    act(() => {
      removeBtn?.click();
    });

    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it('uploads a custom JPEG cover image via /api/composer/upload and emits custom mode', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s === '/api/composer/upload') {
        return new Response(
          JSON.stringify({
            signedUrl: 'https://r2.example.com/upload-cover',
            url: 'https://cdn.example.com/uploaded-cover.jpg',
          }),
          { status: 200 }
        );
      }
      if (s === 'https://r2.example.com/upload-cover') {
        return new Response('', { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as any;

    const onChange = vi.fn();
    const root = createRoot(container);

    act(() => {
      root.render(
        <ComposerReelCoverCard
          videoUrl="https://cdn.example.com/video.mp4"
          value={undefined}
          onChange={onChange}
          targetPlatforms={['instagram']}
        />
      );
    });

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'cover.jpg', {
      type: 'image/jpeg',
    });

    Object.defineProperty(input, 'files', {
      value: [file],
      configurable: true,
    });

    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(onChange).toHaveBeenCalledWith({
      mode: 'custom',
      coverImageUrl: 'https://cdn.example.com/uploaded-cover.jpg',
    });
  });
});
