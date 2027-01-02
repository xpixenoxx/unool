import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PostContextPanel } from '../PostContextPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TWO_POSTS = [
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
];

function stubPostsAndContexts(posts: any[], contexts: any[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/instagram/posts')) {
        return { ok: true, json: async () => ({ posts }) };
      }
      if (url.startsWith('/api/instagram/post-contexts')) {
        return { ok: true, json: async () => ({ contexts }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    })
  );
}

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

  it('shows compact empty state with Publish a New Post CTA to studio when there are zero posts', async () => {
    const onToast = vi.fn();
    stubPostsAndContexts([], []);

    const root = createRoot(container);
    await act(async () => {
      root.render(<PostContextPanel workspaceId="ws-empty-1" onToast={onToast} />);
    });

    expect(container.querySelector('#ig-post-context-textarea')).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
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

  it('renders compact visual dock by default, opens split-pane drawer on Manage Contexts, switches posts, inserts chips, and closes on Escape', async () => {
    const onToast = vi.fn();
    stubPostsAndContexts(TWO_POSTS, [
      {
        id: 'ctx-1',
        workspace_id: 'ws-posts-1',
        platform_media_id: '18123901220136398',
        post_context: 'Cold-press juicer priced at ₹3,499.',
        automation_enabled: true,
        updated_at: '2026-12-22T12:00:00Z',
      },
    ]);

    const root = createRoot(container);
    await act(async () => {
      root.render(<PostContextPanel workspaceId="ws-posts-1" onToast={onToast} />);
    });

    // Collapsed dock by default — no inline textarea or dialog
    expect(container.textContent).toContain('1 post trained');
    expect(container.textContent).toContain('Manage Contexts');
    expect(container.querySelector('#ig-post-context-textarea')).toBeNull();
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // Open Context Studio Drawer
    const manageBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Manage Contexts')
    );
    expect(manageBtn).toBeTruthy();

    await act(async () => {
      manageBtn!.click();
    });

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain('ID: 18123901220136398');

    const textarea = container.querySelector('#ig-post-context-textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    expect(textarea.value).toBe('Cold-press juicer priced at ₹3,499.');

    // Switch to second post inside left rail
    const secondPostBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent?.includes('Second reel demo')
    );
    expect(secondPostBtn).toBeTruthy();

    await act(async () => {
      secondPostBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(container.textContent).toContain('ID: 18123901220136399');
    expect(textarea.value).toBe('');

    // Quick-insert chip populates textarea
    const chipBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent?.includes('+ Price & COD')
    );
    expect(chipBtn).toBeTruthy();
    await act(async () => {
      chipBtn!.click();
    });
    expect(textarea.value).toContain('Price: ₹___');

    // Escape closes drawer cleanly
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('opens the drawer directly on the clicked mini thumbnail from the dock filmstrip', async () => {
    const onToast = vi.fn();
    stubPostsAndContexts(TWO_POSTS, []);

    const root = createRoot(container);
    await act(async () => {
      root.render(<PostContextPanel workspaceId="ws-thumb-1" onToast={onToast} />);
    });

    const secondThumb = container.querySelector(
      'button[aria-label="Open context for Second reel demo"]'
    ) as HTMLButtonElement | null;
    expect(secondThumb).toBeTruthy();

    await act(async () => {
      secondThumb!.click();
    });

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain('ID: 18123901220136399');

    await act(async () => {
      root.unmount();
    });
  });

  it('shows first-time Post Context hint on the dock, opens drawer on Write, and dismisses as soon as user types', async () => {
    const onToast = vi.fn();
    stubPostsAndContexts(
      [
        {
          id: '18123901220136555',
          caption: 'Fresh launch post',
          media_type: 'IMAGE',
          permalink: 'https://www.instagram.com/p/fresh/',
          timestamp: '2026-12-29T08:00:00Z',
        },
      ],
      []
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(<PostContextPanel workspaceId="ws-first-time" onToast={onToast} />);
    });

    const hint = container.querySelector('[data-testid="hint-post-context"]');
    expect(hint).toBeTruthy();
    expect(hint?.textContent).toContain('Make AI Sound Like You');

    const writeBtn = Array.from(hint!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Write')
    );
    expect(writeBtn).toBeTruthy();

    await act(async () => {
      writeBtn!.click();
    });

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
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
