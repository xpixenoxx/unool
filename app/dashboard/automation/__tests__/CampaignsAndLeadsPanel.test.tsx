import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import CampaignsAndLeadsPanel from '../CampaignsAndLeadsPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function mockAutomationFetches() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/instagram/campaigns')) {
        return {
          ok: true,
          json: async () => ({
            campaigns: [
              {
                id: 'camp_1',
                name: 'Free Guide DM',
                is_active: true,
                trigger_surface: 'comment',
                trigger_surfaces: ['comment'],
                trigger_mode: 'fuzzy',
                keywords: ['GUIDE'],
                total_sends: 12,
              },
            ],
            metricsByCampaign: {
              camp_1: {
                triggered: 12,
                dmSent: 10,
                followVerified: 4,
                leadsCaptured: 3,
                linkClicks: 5,
                totalLinkClicks: 6,
                totalCoupons: 0,
                availableCoupons: 0,
                variantASends: 0,
                variantAClicks: 0,
                variantBSends: 0,
                variantBClicks: 0,
              },
            },
            diagnostics: [],
            presets: [],
          }),
        };
      }
      if (url.startsWith('/api/instagram/messenger-profile')) {
        return {
          ok: true,
          json: async () => ({ iceBreakers: [], persistentMenu: [] }),
        };
      }
      if (url.startsWith('/api/automation/contacts')) {
        return {
          ok: true,
          json: async () => ({
            contacts: [
              {
                id: 'lead_1',
                platform: 'instagram',
                platform_user_id: 'ig_999999',
                username: 'maya_creates',
                email: 'maya@example.com',
                intent_score: 82,
                tags: ['hot'],
                total_comments: 2,
                total_dms: 3,
                total_clicks: 1,
                is_vip: false,
                opted_out: false,
              },
            ],
            stats: { total: 4, withEmail: 2, withPhone: 1, vip: 1, hot: 2, optedOut: 0 },
          }),
        };
      }
      if (url.startsWith('/api/automation/webhooks')) {
        return {
          ok: true,
          json: async () => ({ webhooks: [] }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    })
  );
}

describe('CampaignsAndLeadsPanel', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    mockAutomationFetches();
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('defaults to Campaigns view, shows both counts, and switches cleanly to Leads view', async () => {
    const onViewChange = vi.fn();
    const onToast = vi.fn();
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <CampaignsAndLeadsPanel
          workspaceId="ws-test-1"
          onViewChange={onViewChange}
          onToast={onToast}
        />
      );
    });

    // Header & Campaigns content visible
    expect(container.textContent).toContain('Campaigns & Leads');
    expect(container.textContent).toContain('Keyword Campaigns');
    expect(container.textContent).toContain('Free Guide DM');

    // Both tab counts populated
    const campaignsTab = container.querySelector('#cal-tab-campaigns') as HTMLButtonElement;
    const leadsTab = container.querySelector('#cal-tab-leads') as HTMLButtonElement;
    expect(campaignsTab.getAttribute('aria-selected')).toBe('true');
    expect(campaignsTab.textContent).toContain('1');
    expect(leadsTab.getAttribute('aria-selected')).toBe('false');
    expect(leadsTab.textContent).toContain('4');

    // Switch to Leads view
    await act(async () => {
      leadsTab.click();
    });
    // LeadsVaultPanel debounces its initial fetch by 150ms
    await act(async () => {
      await new Promise((r) => setTimeout(r, 220));
    });

    expect(onViewChange).toHaveBeenCalledWith('leads');
    expect(leadsTab.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('Captured Leads');
    expect(container.textContent).toContain('@maya_creates');
    expect(container.textContent).toContain('maya@example.com');

    await act(async () => {
      root.unmount();
    });
  });

  it('opens Leads view directly when initialView="leads" (deep-link compatibility)', async () => {
    const onToast = vi.fn();
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <CampaignsAndLeadsPanel
          workspaceId="ws-test-1"
          initialView="leads"
          onToast={onToast}
        />
      );
    });
    // LeadsVaultPanel debounces its initial fetch by 150ms
    await act(async () => {
      await new Promise((r) => setTimeout(r, 220));
    });

    const leadsTab = container.querySelector('#cal-tab-leads') as HTMLButtonElement;
    const campaignsTab = container.querySelector('#cal-tab-campaigns') as HTMLButtonElement;
    expect(leadsTab.getAttribute('aria-selected')).toBe('true');
    expect(campaignsTab.textContent).toContain('1');
    expect(leadsTab.textContent).toContain('4');
    expect(container.textContent).toContain('Captured Leads');
    expect(container.textContent).toContain('@maya_creates');

    await act(async () => {
      root.unmount();
    });
  });

  it('places active campaigns above Quick-Start Templates and supports builder submission & campaign tools', async () => {
    let createdPayload: any = null;
    const baseFetch = global.fetch as ReturnType<typeof vi.fn>;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/instagram/campaigns' && init?.method === 'POST') {
          createdPayload = JSON.parse(String(init.body));
          return {
            ok: true,
            json: async () => ({ campaign: { id: 'camp_new', ...createdPayload }, keywordAnalysis: {} }),
          };
        }
        if (url.startsWith('/api/instagram/campaigns')) {
          return {
            ok: true,
            json: async () => ({
              campaigns: [
                {
                  id: 'camp_1',
                  name: 'Free Guide DM',
                  is_active: true,
                  trigger_surface: 'comment',
                  trigger_surfaces: ['comment'],
                  trigger_mode: 'fuzzy',
                  keywords: ['GUIDE'],
                  total_sends: 12,
                },
              ],
              metricsByCampaign: {
                camp_1: {
                  triggered: 12,
                  dmSent: 10,
                  followVerified: 4,
                  leadsCaptured: 3,
                  linkClicks: 5,
                  totalLinkClicks: 6,
                  totalCoupons: 5,
                  availableCoupons: 3,
                  variantASends: 0,
                  variantAClicks: 0,
                  variantBSends: 0,
                  variantBClicks: 0,
                },
              },
              diagnostics: [],
              presets: [
                {
                  id: 'preset_1',
                  title: 'Link-in-DM Drop',
                  badge: 'Popular',
                  tagline: 'Send a direct link on any comment.',
                  defaults: { name: 'Link-in-DM Drop', keywords: ['LINK'] },
                },
              ],
            }),
          };
        }
        if (url.includes('/coupons')) {
          return {
            ok: true,
            json: async () => ({ stats: { total: 5, claimed: 2, available: 3 } }),
          };
        }
        return baseFetch(url, init);
      })
    );

    const onToast = vi.fn();
    const root = createRoot(container);

    await act(async () => {
      root.render(<CampaignsAndLeadsPanel workspaceId="ws-test-1" onToast={onToast} />);
    });

    // Show Templates toggle exists and renders Quick-Start Templates BELOW active campaign card
    const toggleTemplatesBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Templates')
    );
    expect(toggleTemplatesBtn).toBeTruthy();
    await act(async () => {
      toggleTemplatesBtn!.click();
    });
    const html = container.innerHTML;
    expect(html.indexOf('Free Guide DM')).toBeLessThan(html.indexOf('Link-in-DM Drop'));

    // Open Coupons tool and verify campaign name is shown in studio header
    const couponsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Coupons')
    );
    await act(async () => {
      couponsBtn!.click();
    });
    expect(container.textContent).toContain('Coupon Code Pool — Free Guide DM');

    // Open Campaign Builder, fill required fields, and submit POST /api/instagram/campaigns
    const newCampBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('+ New Campaign')
    );
    await act(async () => {
      newCampBtn!.click();
    });

    const nameInput = container.querySelector('input[name="name"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(nameInput, 'Summer Drop DM');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(createdPayload).not.toBeNull();
    expect(createdPayload.name).toBe('Summer Drop DM');
    expect(createdPayload.keywords).toEqual(['GUIDE', 'LINK']);
    expect(createdPayload.trigger_surfaces).toEqual(['comment']);

    await act(async () => {
      root.unmount();
    });
  });

  it('filters leads by segment pill and adds a new consented contact', async () => {
    const requestedUrls: string[] = [];
    let postedContact: any = null;
    const baseFetch = global.fetch as ReturnType<typeof vi.fn>;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        requestedUrls.push(url);
        if (url === '/api/automation/contacts' && init?.method === 'POST') {
          postedContact = JSON.parse(String(init.body));
          return { ok: true, json: async () => ({ contact: { id: 'lead_2', ...postedContact } }) };
        }
        return baseFetch(url, init);
      })
    );

    const onToast = vi.fn();
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <CampaignsAndLeadsPanel workspaceId="ws-test-1" initialView="leads" onToast={onToast} />
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 220));
    });

    const vipPill = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'VIPs'
    );
    expect(vipPill).toBeTruthy();
    await act(async () => {
      vipPill!.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 220));
    });
    expect(requestedUrls.some((u) => u.includes('filter=vip'))).toBe(true);

    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('+ Add Contact')
    );
    await act(async () => {
      addBtn!.click();
    });

    const handleInput = container.querySelector('input[placeholder="@username"]') as HTMLInputElement;
    const emailInput = container.querySelector('input[placeholder="lead@example.com"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(handleInput, '@new_creator');
      handleInput.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(emailInput, 'new@example.com');
      emailInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(postedContact).not.toBeNull();
    expect(postedContact.username).toBe('new_creator');
    expect(postedContact.email).toBe('new@example.com');

    await act(async () => {
      root.unmount();
    });
  });
});
