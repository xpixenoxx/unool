import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import CampaignsPanel from '../CampaignsPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('HTMLInputElement value setter not found');
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function clickButtonByText(container: HTMLElement, textIncludes: string) {
  const buttons = Array.from(container.querySelectorAll('button'));
  const target = buttons.find((b) => (b.textContent || '').includes(textIncludes));
  if (!target) throw new Error(`Button containing "${textIncludes}" not found`);
  target.click();
}

describe('CampaignsPanel Ice Breakers & Persistent Menu', () => {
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

  it('keeps ice breaker payload synced with full question and retains persistent menu postback & web_url values', async () => {
    let savedBody: {
      workspaceId: string;
      iceBreakers: Array<{ question: string; payload: string }>;
      persistentMenu: Array<{ type: 'web_url' | 'postback'; title: string; url?: string; payload?: string }>;
    } | null = null;
    const onToast = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/instagram/campaigns')) {
          return {
            ok: true,
            json: async () => ({
              campaigns: [],
              metricsByCampaign: {},
              diagnostics: [],
              presets: [],
            }),
          };
        }
        if (url.startsWith('/api/instagram/messenger-profile') && (!init?.method || init.method === 'GET')) {
          return {
            ok: true,
            json: async () => ({
              iceBreakers: [],
              persistentMenu: [],
            }),
          };
        }
        if (url === '/api/instagram/messenger-profile' && init?.method === 'PUT') {
          savedBody = JSON.parse(String(init.body));
          return {
            ok: true,
            json: async () => ({
              success: true,
              iceBreakers: savedBody?.iceBreakers ?? [],
              persistentMenu: savedBody?.persistentMenu ?? [],
              metaSync: { iceBreakers: true, persistentMenu: true, errors: [] },
            }),
          };
        }
        throw new Error(`Unexpected fetch: ${init?.method || 'GET'} ${url}`);
      })
    );

    const root = createRoot(container);
    await act(async () => {
      root.render(<CampaignsPanel workspaceId="ws-test-1" onToast={onToast} />);
    });

    // Open Ice Breakers & Menu studio
    await act(async () => {
      clickButtonByText(container, 'Ice Breakers & Menu');
    });

    // Add Ice Breaker and type across multiple change events
    await act(async () => {
      clickButtonByText(container, '+ Add Ice Breaker');
    });
    const ibInput = container.querySelector('input[aria-label="Ice breaker question 1"]') as HTMLInputElement;
    expect(ibInput).toBeTruthy();

    await act(async () => {
      setInputValue(ibInput, 'S');
    });
    await act(async () => {
      setInputValue(ibInput, 'Send me the guide');
    });
    expect(ibInput.value).toBe('Send me the guide');

    // Add first Persistent Menu button (postback keyword)
    await act(async () => {
      clickButtonByText(container, '+ Add Menu Button');
    });
    const menuTitle1 = container.querySelector('input[aria-label="Menu label 1"]') as HTMLInputElement;
    const menuValue1 = container.querySelector('input[aria-label="Menu URL or trigger 1"]') as HTMLInputElement;
    expect(menuTitle1).toBeTruthy();
    expect(menuValue1).toBeTruthy();

    await act(async () => {
      setInputValue(menuTitle1, 'Free Guide');
      setInputValue(menuValue1, 'GUIDE');
    });
    expect(menuValue1.value).toBe('GUIDE');
    expect(container.textContent).toContain('Trigger');

    // Add second Persistent Menu button (web_url)
    await act(async () => {
      clickButtonByText(container, '+ Add Menu Button');
    });
    const menuTitle2 = container.querySelector('input[aria-label="Menu label 2"]') as HTMLInputElement;
    const menuValue2 = container.querySelector('input[aria-label="Menu URL or trigger 2"]') as HTMLInputElement;
    expect(menuTitle2).toBeTruthy();
    expect(menuValue2).toBeTruthy();

    await act(async () => {
      setInputValue(menuTitle2, 'My Hub');
      setInputValue(menuValue2, 'https://usha.unool.co');
    });
    expect(menuValue2.value).toBe('https://usha.unool.co');
    expect(container.textContent).toContain('URL');

    // Save & Push to Instagram
    await act(async () => {
      clickButtonByText(container, 'Save & Push to Instagram');
    });

    expect(savedBody).not.toBeNull();
    expect(savedBody).toEqual({
      workspaceId: 'ws-test-1',
      iceBreakers: [{ question: 'Send me the guide', payload: 'Send me the guide' }],
      persistentMenu: [
        { type: 'postback', title: 'Free Guide', payload: 'GUIDE' },
        { type: 'web_url', title: 'My Hub', url: 'https://usha.unool.co' },
      ],
    });
    expect(onToast).toHaveBeenCalledWith('Synced Ice Breakers & Persistent Menu live to Instagram!');

    await act(async () => {
      root.unmount();
    });
  });

  it('shows campaigns and ice breakers hints independently and transitions to studio hint until first starter is added', async () => {
    const onToast = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/instagram/campaigns')) {
          return {
            ok: true,
            json: async () => ({
              campaigns: [],
              metricsByCampaign: {},
              diagnostics: [],
              presets: [],
            }),
          };
        }
        if (url.startsWith('/api/instagram/messenger-profile')) {
          return {
            ok: true,
            json: async () => ({
              iceBreakers: [],
              persistentMenu: [],
            }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );

    const root1 = createRoot(container);
    await act(async () => {
      root1.render(<CampaignsPanel workspaceId="ws-hints-1" onToast={onToast} />);
    });

    expect(container.querySelector('[data-testid="hint-campaigns"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="hint-ice-breakers"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="hint-ice-breakers-studio"]')).toBeNull();

    // Opening the studio via "Set Up" hides header hint and shows in-studio hint
    await act(async () => {
      clickButtonByText(container, 'Set Up');
    });

    expect(container.querySelector('[data-testid="hint-ice-breakers"]')).toBeNull();
    expect(container.querySelector('[data-testid="hint-ice-breakers-studio"]')).toBeTruthy();

    // Adding the first ice breaker hides studio hint and persists completion
    await act(async () => {
      clickButtonByText(container, '+ Add Ice Breaker');
    });

    expect(container.querySelector('[data-testid="hint-ice-breakers-studio"]')).toBeNull();

    await act(async () => {
      root1.unmount();
    });

    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<CampaignsPanel workspaceId="ws-hints-1" onToast={onToast} />);
    });

    expect(container.querySelector('[data-testid="hint-ice-breakers"]')).toBeNull();
    expect(container.querySelector('[data-testid="hint-campaigns"]')).toBeTruthy();

    await act(async () => {
      root2.unmount();
    });
  });
});
