import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PostContextPanel } from '../PostContextPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('PostContextPanel', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('shows empty state with Publish a New Post CTA to studio when there are zero posts', async () => {
    const onToast = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/instagram/posts')) {
          return {
            ok: true,
            json: async () => ({ posts: [] }),
          };
        }
        if (url.startsWith('/api/instagram/post-contexts')) {
          return {
            ok: true,
            json: async () => ({ contexts: [] }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(<PostContextPanel workspaceId="ws-empty-1" onToast={onToast} />);
    });

    expect(container.querySelector('#post-context-media-id')).toBeNull();
    expect(container.querySelector('#ig-post-context-textarea')).toBeNull();
    expect(container.textContent).toContain('No posts to attach a post context');

    const ctaLink = Array.from(container.querySelectorAll('a')).find(
      (a) => a.textContent?.trim() === 'Publish a New Post'
    );
    expect(ctaLink).toBeTruthy();
    expect(ctaLink?.getAttribute('href')).toBe('/dashboard/studio');

    await act(async () => {
      root.unmount();
    });
  });

  it('renders post selector, banner, textarea, and Save button when posts exist and switches selection', async () => {
    const onToast = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/instagram/posts')) {
          return {
            ok: true,
            json: async () => ({
              posts: [
                {
                  id: '18123901220136398',
                  caption: 'First test post',
                  media_type: 'IMAGE',
                  permalink: 'https://www.instagram.com/p/first/',
                  timestamp: '2026-12-22T10:15:00Z',
                },
                {
                  id: '18123901220136399',
                  caption: 'Second reel demo',
                  media_type: 'VIDEO',
                  permalink: 'https://www.instagram.com/reel/second/',
                  timestamp: '2026-12-23T11:30:00Z',
                },
              ],
            }),
          };
        }
        if (url.startsWith('/api/instagram/post-contexts')) {
          return {
            ok: true,
            json: async () => ({
              contexts: [
                {
                  id: 'ctx-1',
                  workspace_id: 'ws-posts-1',
                  platform_media_id: '18123901220136398',
                  post_context: 'Cold-press juicer priced at ₹3,499.',
                  automation_enabled: true,
                  updated_at: '2026-12-22T12:00:00Z',
                },
              ],
            }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(<PostContextPanel workspaceId="ws-posts-1" onToast={onToast} />);
    });

    expect(container.textContent).toContain('Select Instagram Post or Reel');
    expect(container.textContent).toContain('Configuring Post');
    expect(container.textContent).toContain('ID: 18123901220136398');
    expect(container.textContent).not.toContain('No posts to attach a post context');
    expect(container.textContent).not.toContain('Publish a New Post');

    const textarea = container.querySelector('#ig-post-context-textarea') as HTMLTextAreaElement | null;
    expect(textarea).toBeTruthy();
    expect(textarea?.value).toBe('Cold-press juicer priced at ₹3,499.');

    const saveBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Save Post Context'
    );
    expect(saveBtn).toBeTruthy();

    const secondPostBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Second reel demo')
    );
    expect(secondPostBtn).toBeTruthy();

    await act(async () => {
      secondPostBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(container.textContent).toContain('ID: 18123901220136399');
    expect(textarea?.value).toBe('');

    await act(async () => {
      root.unmount();
    });
  });

  it('shows first-time Post Context hint when no contexts exist and dismisses as soon as user types', async () => {
    const onToast = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/instagram/posts')) {
          return {
            ok: true,
            json: async () => ({
              posts: [
                {
                  id: '18123901220136555',
                  caption: 'Fresh launch post',
                  media_type: 'IMAGE',
                  permalink: 'https://www.instagram.com/p/fresh/',
                  timestamp: '2026-12-29T08:00:00Z',
                },
              ],
            }),
          };
        }
        if (url.startsWith('/api/instagram/post-contexts')) {
          return {
            ok: true,
            json: async () => ({ contexts: [] }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(<PostContextPanel workspaceId="ws-first-time" onToast={onToast} />);
    });

    const hint = container.querySelector('[data-testid="hint-post-context"]');
    expect(hint).toBeTruthy();
    expect(hint?.textContent).toContain('Make AI Sound Like You');

    const textarea = container.querySelector('#ig-post-context-textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(textarea, 'Price is ₹999');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="hint-post-context"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });
});
