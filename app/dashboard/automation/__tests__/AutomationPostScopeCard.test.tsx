import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AutomationPostScopeCard } from '../AutomationPostScopeCard';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_POSTS = [
  { id: 'p1', caption: 'Silk saree drop', media_type: 'IMAGE', timestamp: '2026-12-30T10:00:00Z' },
  { id: 'p2', caption: 'New year reel', media_type: 'VIDEO', timestamp: '2026-12-29T10:00:00Z' },
  { id: 'p3', caption: 'Jhumka collection', media_type: 'CAROUSEL_ALBUM', timestamp: '2026-12-28T10:00:00Z' },
];

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.trim().includes(text)
  ) as HTMLButtonElement | undefined;
}

describe('AutomationPostScopeCard', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders compact info banner in all-posts mode without showing radio cards or post list', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const onChange = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AutomationPostScopeCard
          platform="instagram"
          workspaceId="ws_1"
          postScope="all"
          selectedPostIds={[]}
          onChange={onChange}
        />
      );
    });

    expect(container.textContent).toContain('Currently automation is applied to all Instagram posts.');
    expect(container.textContent).toContain('Click here to select only specific posts');
    expect(container.textContent).not.toContain('Selected Posts Only');
    expect(container.querySelector('[role="region"]')).toBeNull();
    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
  });

  it('opens picker lazily, fetches posts, and does not call onChange before clicking Apply', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ posts: SAMPLE_POSTS }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const onChange = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AutomationPostScopeCard
          platform="instagram"
          workspaceId="ws_1"
          postScope="all"
          selectedPostIds={[]}
          onChange={onChange}
        />
      );
    });

    const trigger = findButtonByText(container, 'Click here to select only specific posts');
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger!.click();
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/instagram/posts?workspaceId=ws_1');
    expect(container.querySelector('[role="region"]')).not.toBeNull();
    expect(container.textContent).toContain('Silk saree drop');
    expect(container.textContent).toContain('New year reel');
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
  });

  it('selects 2 posts, applies once with normalized IDs, and collapses picker', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ posts: SAMPLE_POSTS }),
      }))
    );
    const onChange = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AutomationPostScopeCard
          platform="instagram"
          workspaceId="ws_1"
          postScope="all"
          selectedPostIds={[]}
          onChange={onChange}
        />
      );
    });

    await act(async () => {
      findButtonByText(container, 'Click here to select only specific posts')!.click();
    });

    await act(async () => {
      findButtonByText(container, 'Silk saree drop')!.click();
      findButtonByText(container, 'New year reel')!.click();
    });

    const applyBtn = findButtonByText(container, 'Apply to 2 posts');
    expect(applyBtn).toBeTruthy();
    expect(applyBtn!.disabled).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      applyBtn!.click();
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      postScope: 'selected',
      selectedPostIds: ['p1', 'p2'],
    });
    expect(container.querySelector('[role="region"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('discards draft toggles and closes without calling onChange when Cancel is clicked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ posts: SAMPLE_POSTS }),
      }))
    );
    const onChange = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AutomationPostScopeCard
          platform="instagram"
          workspaceId="ws_1"
          postScope="all"
          selectedPostIds={[]}
          onChange={onChange}
        />
      );
    });

    await act(async () => {
      findButtonByText(container, 'Select posts')!.click();
    });
    await act(async () => {
      findButtonByText(container, 'Silk saree drop')!.click();
    });
    expect(container.textContent).toContain('1 post selected');

    await act(async () => {
      findButtonByText(container, 'Cancel')!.click();
    });

    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector('[role="region"]')).toBeNull();

    // Reopen and verify draft selection was discarded
    await act(async () => {
      findButtonByText(container, 'Select posts')!.click();
    });
    expect(container.textContent).toContain('Select at least 1 post to apply');

    await act(async () => {
      root.unmount();
    });
  });

  it('shows compact selected summary and switches back to all posts via Apply to all posts', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const onChange = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AutomationPostScopeCard
          platform="instagram"
          workspaceId="ws_1"
          postScope="selected"
          selectedPostIds={['p1', 'p2']}
          onChange={onChange}
        />
      );
    });

    expect(container.textContent).toContain('2 selected Instagram posts');
    expect(container.textContent).toContain('Change posts');
    expect(container.querySelector('[role="region"]')).toBeNull();

    const allBtn = findButtonByText(container, 'Apply to all posts');
    expect(allBtn).toBeTruthy();

    await act(async () => {
      allBtn!.click();
    });

    expect(onChange).toHaveBeenCalledWith({
      postScope: 'all',
      selectedPostIds: ['p1', 'p2'],
    });

    await act(async () => {
      root.unmount();
    });
  });

  it('uses platform-specific copy for Facebook and Threads', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const onChange = vi.fn();

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <AutomationPostScopeCard
          platform="facebook"
          workspaceId="ws_fb"
          postScope="all"
          selectedPostIds={[]}
          onChange={onChange}
        />
      );
    });
    expect(container.textContent).toContain('Currently automation is applied to all Facebook posts.');

    await act(async () => {
      root.render(
        <AutomationPostScopeCard
          platform="threads"
          workspaceId="ws_th"
          postScope="selected"
          selectedPostIds={[]}
          onChange={onChange}
        />
      );
    });
    expect(container.textContent).toContain('No Threads posts selected yet — replies automation is paused.');

    await act(async () => {
      root.unmount();
    });
  });
});
