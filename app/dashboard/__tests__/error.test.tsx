import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import DashboardError, { isChunkLoadError } from '../error';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('DashboardError chunk recovery', () => {
  let container: HTMLDivElement;
  let originalLocation: Location;
  let reloadMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    window.sessionStorage.clear();
    originalLocation = window.location;
    reloadMock = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        href: originalLocation.href,
        reload: reloadMock,
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    container.remove();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('detects dynamic import and chunk load errors accurately', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://unool.co/_next/static/chunks/CCcArNG4.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('error loading dynamically imported module'))).toBe(true);
    const chunkErr = new Error('Loading chunk 42 failed.');
    chunkErr.name = 'ChunkLoadError';
    expect(isChunkLoadError(chunkErr)).toBe(true);
    expect(isChunkLoadError(new Error('Loading CSS chunk main failed'))).toBe(true);

    expect(isChunkLoadError(new Error('Unexpected database timeout'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });

  it('auto-reloads once on a chunk error and respects the 15s cooldown window', async () => {
    const chunkErr = new TypeError('Failed to fetch dynamically imported module: https://unool.co/_next/static/chunks/CCcArNG4.js');
    const reset = vi.fn();

    const root1 = createRoot(container);
    await act(async () => {
      root1.render(<DashboardError error={chunkErr} reset={reset} />);
    });
    expect(reloadMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('A new update was just deployed or a page module failed to load.');
    expect(container.textContent).toContain('Reload Page');
    act(() => {
      root1.unmount();
    });

    // Second render within 15s cooldown must NOT auto-reload again
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<DashboardError error={chunkErr} reset={reset} />);
    });
    expect(reloadMock).toHaveBeenCalledTimes(1);

    // Manual button click still triggers reload rather than reset()
    const reloadBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Reload Page')
    )!;
    await act(async () => {
      reloadBtn.click();
    });
    expect(reloadMock).toHaveBeenCalledTimes(2);
    expect(reset).not.toHaveBeenCalled();

    act(() => {
      root2.unmount();
    });
  });

  it('renders the original message and calls reset() for non-chunk runtime errors', async () => {
    const err = new Error('Something exploded in state');
    const reset = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(<DashboardError error={err} reset={reset} />);
    });

    expect(reloadMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Something exploded in state');

    const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Retry')
    )!;
    await act(async () => {
      retryBtn.click();
    });
    expect(reset).toHaveBeenCalledTimes(1);
    expect(reloadMock).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
  });
});
