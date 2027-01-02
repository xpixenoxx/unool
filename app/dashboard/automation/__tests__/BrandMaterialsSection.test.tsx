import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import BrandMaterialsSection from '../BrandMaterialsSection';

async function flushEffects() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

function findButtonByText(rootEl: HTMLElement, text: string | RegExp): HTMLButtonElement | undefined {
  const buttons = Array.from(rootEl.querySelectorAll('button'));
  return buttons.find((b) =>
    typeof text === 'string' ? b.textContent?.includes(text) : text.test(b.textContent || '')
  );
}

describe('BrandMaterialsSection (Facebook Brand & Materials)', () => {
  const originalFetch = global.fetch;
  const originalAlert = global.alert;
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    global.alert = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    global.fetch = originalFetch;
    global.alert = originalAlert;
  });

  function setupBaseFetch(putImpl: () => Promise<any>) {
    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/api/brand-materials') && (!init?.method || init.method === 'GET')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            subdomain: 'usha',
            liveTemplate: 'the-voice',
            pages: [
              {
                id: 'p1',
                slug: 'showcase',
                title: 'Main Showcase',
                materials: [],
                linked_posts: [],
                theme: { linked_posts: [] },
              },
            ],
            page: {
              id: 'p1',
              slug: 'showcase',
              title: 'Main Showcase',
              materials: [],
              linked_posts: [],
              theme: { linked_posts: [] },
            },
          }),
        });
      }
      if (url.includes('/api/facebook/posts')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            connected: true,
            username: 'Usha Page',
            posts: [
              {
                id: 'fb_post_1',
                caption: 'New horror series',
                media_type: 'PHOTO',
              },
            ],
          }),
        });
      }
      if (url.includes('/api/brand-materials/upload')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            url: '/api/media/materials/test-photo.jpg',
            type: 'image',
            size: '120 KB',
          }),
        });
      }
      if (url.includes('/api/brand-materials') && init?.method === 'PUT') {
        return putImpl();
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
  }

  it('displays the actual server error message (e.g. plan limit) instead of generic Facebook post connections failure', async () => {
    setupBaseFetch(async () => ({
      ok: false,
      status: 403,
      json: async () => ({
        error: 'Limit reached: Brand voices (1/1)',
        code: 'PLAN_LIMIT_EXCEEDED',
      }),
    }));

    await act(async () => {
      root.render(<BrandMaterialsSection workspaceId="ws-1" userId="u-1" platform="facebook" />);
    });
    await flushEffects();

    const saveConnBtn = findButtonByText(host, 'Save Post Connections');
    expect(saveConnBtn).toBeDefined();

    await act(async () => {
      saveConnBtn!.click();
    });
    await flushEffects();

    expect(global.alert).toHaveBeenCalledWith('Limit reached: Brand voices (1/1)');
    const alertEl = host.querySelector('[role="alert"]');
    expect(alertEl?.textContent).toContain('Limit reached: Brand voices (1/1)');
    expect(alertEl?.textContent).toContain('Upgrade Plan');
  });

  it('auto-commits an uploaded photo from the inline form and preserves draft slug on Save Post Connections', async () => {
    let capturedPutBody: any = null;

    setupBaseFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        slug: capturedPutBody.slug,
        pageUrl: `https://usha.unool.co/${capturedPutBody.slug}`,
        pages: [
          {
            id: 'p1',
            slug: 'showcase',
            title: 'Main Showcase',
            materials: [],
            linked_posts: [],
          },
          {
            id: 'p2',
            slug: capturedPutBody.slug,
            title: capturedPutBody.title,
            materials: capturedPutBody.materials,
            linked_posts: capturedPutBody.linked_posts,
          },
        ],
      }),
    }));

    const baseFetch = global.fetch as any;
    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/api/brand-materials') && init?.method === 'PUT') {
        capturedPutBody = JSON.parse(String(init.body));
      }
      return baseFetch(url, init);
    });

    await act(async () => {
      root.render(<BrandMaterialsSection workspaceId="ws-1" userId="u-1" platform="facebook" />);
    });
    await flushEffects();

    const newPageBtn = findButtonByText(host, '+ Create Page for New Post');
    expect(newPageBtn).toBeDefined();

    await act(async () => {
      newPageBtn!.click();
    });

    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], 'lookbook-shot.jpg', { type: 'image/jpeg' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushEffects();

    expect(host.textContent).toContain('Add New Showcase Material');

    const linkBtn = findButtonByText(host, 'Link to this Page');
    expect(linkBtn).toBeDefined();
    await act(async () => {
      linkBtn!.click();
    });

    const saveConnBtn = findButtonByText(host, 'Save Post Connections');
    expect(saveConnBtn).toBeDefined();
    await act(async () => {
      saveConnBtn!.click();
    });
    await flushEffects();

    expect(capturedPutBody).not.toBeNull();
    expect(capturedPutBody.platform).toBe('facebook');
    expect(capturedPutBody.slug).toMatch(/^post-/);
    expect(capturedPutBody.materials).toHaveLength(1);
    expect(capturedPutBody.materials[0].type).toBe('image');
    expect(capturedPutBody.materials[0].title).toBe('lookbook-shot');
    expect(capturedPutBody.materials[0].url).toBe('/api/media/materials/test-photo.jpg');
    expect(capturedPutBody.linked_posts).toEqual(['fb_post_1']);
    expect(host.textContent).toContain('Saved: 1 Facebook post(s) linked to this page!');
  });

  it('filters pages in the rail by search and linked status, distinguishing duplicate titles by slug', async () => {
    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/api/brand-materials')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            subdomain: 'usha',
            liveTemplate: 'the-voice',
            pages: [
              {
                id: 'p1',
                slug: 'brand-alpha',
                title: 'Brand Materials',
                materials: [{ id: 'm1', type: 'pdf', title: 'Alpha Lookbook', url: 'https://example.com/a.pdf' }],
                linked_posts: ['ig_1'],
              },
              {
                id: 'p2',
                slug: 'brand-beta',
                title: 'Brand Materials',
                materials: [],
                linked_posts: [],
              },
            ],
            page: {
              id: 'p1',
              slug: 'brand-alpha',
              title: 'Brand Materials',
              materials: [{ id: 'm1', type: 'pdf', title: 'Alpha Lookbook', url: 'https://example.com/a.pdf' }],
              linked_posts: ['ig_1'],
            },
          }),
        });
      }
      if (url.includes('/api/instagram/posts')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ connected: true, username: 'dino_saur2926', posts: [] }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    await act(async () => {
      root.render(<BrandMaterialsSection workspaceId="ws-1" userId="u-1" platform="instagram" />);
    });
    await flushEffects();

    const searchInput = host.querySelector('input[aria-label="Filter pages by title or slug"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(searchInput, 'brand-beta');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(1);
    expect(host.textContent).toContain('/brand-beta');

    await act(async () => {
      setter.call(searchInput, '');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const linkedFilter = findButtonByText(host, /^Linked$/);
    expect(linkedFilter).toBeDefined();
    await act(async () => {
      linkedFilter!.click();
    });
    expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(1);
    expect(host.textContent).toContain('/brand-alpha');

    const unlinkedFilter = findButtonByText(host, /^Unlinked$/);
    expect(unlinkedFilter).toBeDefined();
    await act(async () => {
      unlinkedFilter!.click();
    });
    expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(1);
    expect(host.textContent).toContain('/brand-beta');

    const betaBtn = host.querySelector('.bm-page-row-main') as HTMLButtonElement;
    await act(async () => {
      betaBtn.click();
    });
    expect(host.querySelector('.bm-url-link')?.textContent).toContain('https://usha.unool.co/brand-beta');
  });

  it('creates an inline text note via Write Note and deletes it cleanly', async () => {
    setupBaseFetch(async () => ({ ok: true, json: async () => ({}) }));

    await act(async () => {
      root.render(<BrandMaterialsSection workspaceId="ws-1" userId="u-1" platform="facebook" />);
    });
    await flushEffects();

    const writeNoteBtn = findButtonByText(host, 'Write Note');
    expect(writeNoteBtn).toBeDefined();
    await act(async () => {
      writeNoteBtn!.click();
    });

    const titleInput = host.querySelector('#bm-mat-title-text') as HTMLInputElement;
    const contentInput = host.querySelector('#bm-mat-content') as HTMLTextAreaElement;
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const textareaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;

    await act(async () => {
      inputSetter.call(titleInput, 'Care Instructions');
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      textareaSetter.call(contentInput, 'Wash cold and air dry flat.');
      contentInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const addBtn = findButtonByText(host, 'Add to Showcase');
    expect(addBtn).toBeDefined();
    await act(async () => {
      addBtn!.click();
    });

    expect(host.textContent).toContain('Care Instructions');
    expect(host.textContent).toContain('Wash cold and air dry flat.');

    const deleteBtn = host.querySelector('button[aria-label="Delete Care Instructions"]') as HTMLButtonElement;
    expect(deleteBtn).not.toBeNull();
    await act(async () => {
      deleteBtn.click();
    });

    expect(host.textContent).toContain('No materials added yet');
  });

  it('persists DM lead capture toggle card settings and hides IG-only toggles on Facebook', async () => {
    let capturedPutBody: any = null;
    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/api/brand-materials') && (!init?.method || init.method === 'GET')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            subdomain: 'usha',
            liveTemplate: 'the-voice',
            pages: [{ id: 'p1', slug: 'showcase', title: 'Main Showcase', materials: [], linked_posts: [] }],
            page: { id: 'p1', slug: 'showcase', title: 'Main Showcase', materials: [], linked_posts: [] },
          }),
        });
      }
      if (url.includes('/api/instagram/posts') || url.includes('/api/facebook/posts')) {
        return Promise.resolve({ ok: true, json: async () => ({ connected: true, username: 'demo', posts: [] }) });
      }
      if (url.includes('/api/brand-materials') && init?.method === 'PUT') {
        capturedPutBody = JSON.parse(String(init.body));
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, slug: 'showcase', pageUrl: 'https://usha.unool.co/' }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });

    await act(async () => {
      root.render(<BrandMaterialsSection workspaceId="ws-1" userId="u-1" platform="facebook" />);
    });
    await flushEffects();
    expect(host.textContent).not.toContain('Follow-to-Unlock Gate');
    expect(host.textContent).not.toContain('3h Unclicked Nudge');

    await act(async () => {
      root.render(<BrandMaterialsSection workspaceId="ws-1" userId="u-1" platform="instagram" />);
    });
    await flushEffects();
    expect(host.textContent).toContain('Follow-to-Unlock Gate');
    expect(host.textContent).toContain('3h Unclicked Nudge');

    const findCheckbox = (labelText: string) =>
      Array.from(host.querySelectorAll('.bm-toggle-card'))
        .find((l) => l.textContent?.includes(labelText))
        ?.querySelector('input[type="checkbox"]') as HTMLInputElement;

    await act(async () => {
      findCheckbox('Capture Email in DM').click();
      findCheckbox('Follow-to-Unlock Gate').click();
    });

    await act(async () => {
      findCheckbox('Auto-Send Email Copy').click();
    });

    expect(host.querySelector('#bm-capture-prompt')).not.toBeNull();

    const saveBtn = findButtonByText(host, 'Save & Update Showcase');
    expect(saveBtn).toBeDefined();
    await act(async () => {
      saveBtn!.click();
    });
    await flushEffects();

    expect(capturedPutBody).not.toBeNull();
    expect(capturedPutBody.theme.funnel).toMatchObject({
      capture_email: true,
      send_email_delivery: true,
      require_follow: true,
    });
  });

  it('deletes a page via DELETE /api/brand-materials and switches to the next remaining page', async () => {
    const originalConfirm = global.confirm;
    global.confirm = vi.fn().mockReturnValue(true);
    let deleteUrl = '';

    try {
      global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (url.includes('/api/brand-materials') && (!init?.method || init.method === 'GET')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              subdomain: 'usha',
              liveTemplate: 'the-voice',
              pages: [
                { id: 'p1', slug: 'first-page', title: 'First Page', materials: [], linked_posts: [] },
                { id: 'p2', slug: 'second-page', title: 'Second Page', materials: [], linked_posts: [] },
              ],
              page: { id: 'p1', slug: 'first-page', title: 'First Page', materials: [], linked_posts: [] },
            }),
          });
        }
        if (url.includes('/api/instagram/posts')) {
          return Promise.resolve({ ok: true, json: async () => ({ connected: true, username: 'demo', posts: [] }) });
        }
        if (url.includes('/api/brand-materials') && init?.method === 'DELETE') {
          deleteUrl = url;
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              pages: [{ id: 'p2', slug: 'second-page', title: 'Second Page', materials: [], linked_posts: [] }],
            }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      });

      await act(async () => {
        root.render(<BrandMaterialsSection workspaceId="ws-1" userId="u-1" platform="instagram" />);
      });
      await flushEffects();

      const deleteCurrentBtn = host.querySelector('button[aria-label="Delete current page"]') as HTMLButtonElement;
      expect(deleteCurrentBtn).not.toBeNull();
      await act(async () => {
        deleteCurrentBtn.click();
      });
      await flushEffects();

      expect(deleteUrl).toContain('slug=first-page');
      expect(host.querySelector('.bm-cmd-title')?.textContent).toBe('Second Page');
      expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(1);
    } finally {
      global.confirm = originalConfirm;
    }
  });
});
