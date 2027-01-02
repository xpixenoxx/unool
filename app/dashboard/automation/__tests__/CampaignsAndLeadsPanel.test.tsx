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
});
