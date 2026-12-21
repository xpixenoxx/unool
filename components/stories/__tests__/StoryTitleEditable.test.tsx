import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StoryStudioClient } from '../StoryStudioClient';
import { createDefaultStoryEngagementConfig, createEmptyStorySlide } from '@/lib/stories/schemas';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('StoryStudioClient editable title & draft resumption', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('loads the draft matching initialStoryId, allows editing the title with Save-on-blur, and links to Signal Stories', async () => {
    const draftA = {
      id: '11111111-1111-1111-1111-111111111111',
      workspaceId: 'ws-1',
      title: 'First Story',
      status: 'published',
      isTemplate: false,
      templateName: null,
      selectedDestinations: [],
      engagementConfig: createDefaultStoryEngagementConfig(),
      slides: [createEmptyStorySlide(0)],
      publishJobs: [],
      scheduledAt: null,
      createdAt: '2026-12-20T09:00:00Z',
      updatedAt: '2026-12-20T10:00:00Z',
    };
    const draftB = {
      ...draftA,
      id: '22222222-2222-2222-2222-222222222222',
      title: 'Untitled Story',
      status: 'draft',
    };

    const patchBodies: any[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/stories' && (!init || !init.method || init.method === 'GET')) {
          return { ok: true, json: async () => ({ drafts: [draftA, draftB] }) };
        }
        if (url === '/api/platform/connections') {
          return { ok: true, json: async () => ({ accounts: [] }) };
        }
        if (url === `/api/stories/${draftB.id}` && init?.method === 'PATCH') {
          const parsed = JSON.parse(String(init.body));
          patchBodies.push(parsed);
          return { ok: true, json: async () => ({ draft: { ...draftB, title: parsed.title } }) };
        }
        return { ok: true, json: async () => ({}) };
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(<StoryStudioClient workspaceId="ws-1" initialStoryId={draftB.id} />);
    });

    // Wait one tick for initial fetch resolution
    await act(async () => {
      await Promise.resolve();
    });

    const input = container.querySelector('[data-testid="story-title-input"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe('Untitled Story');
    expect(input.placeholder).toBe('Add a story title...');

    // History in Signal link is visible
    const signalLink = container.querySelector('[data-testid="story-history-signal-link"]') as HTMLAnchorElement;
    expect(signalLink).not.toBeNull();
    expect(signalLink.getAttribute('href')).toBe('/dashboard/signal?view=stories');

    // Edit title and blur -> immediately PATCHes with new title
    await act(async () => {
      input.focus();
      setNativeInputValue(input, 'Holiday Drop Announcement');
    });
    await act(async () => {
      input.blur();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(patchBodies.length).toBeGreaterThanOrEqual(1);
    expect(patchBodies[0].title).toBe('Holiday Drop Announcement');

    act(() => {
      root.unmount();
    });
  });
});
