'use client';

import React, { useState, useEffect, useRef } from 'react';
import CampaignsPanel from './CampaignsPanel';
import LeadsVaultPanel from './LeadsVaultPanel';

interface CampaignsAndLeadsPanelProps {
  workspaceId: string;
  defaultLinkUrl?: string | null;
  initialView?: 'campaigns' | 'leads';
  refreshToken?: number;
  onViewChange?: (view: 'campaigns' | 'leads') => void;
  onToast: (message: string, type?: 'success' | 'error') => void;
}

export default function CampaignsAndLeadsPanel({
  workspaceId,
  defaultLinkUrl,
  initialView = 'campaigns',
  refreshToken = 0,
  onViewChange,
  onToast,
}: CampaignsAndLeadsPanelProps) {
  const [activeView, setActiveView] = useState<'campaigns' | 'leads'>(initialView);
  const [campaignCount, setCampaignCount] = useState<number | null>(null);
  const [leadCount, setLeadCount] = useState<number | null>(null);
  const lastRefreshTokenRef = useRef<number>(refreshToken);

  useEffect(() => {
    setActiveView(initialView);
  }, [initialView]);

  useEffect(() => {
    if (refreshToken <= lastRefreshTokenRef.current) return;
    lastRefreshTokenRef.current = refreshToken;
    if (activeView === 'campaigns') {
      setLeadCount(null);
    } else {
      setCampaignCount(null);
    }
  }, [refreshToken, activeView]);

  // Lightweight background fetch for the inactive view's badge count
  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;

    const loadInactiveCount = async () => {
      try {
        if (activeView === 'campaigns' && leadCount === null) {
          const res = await fetch(
            `/api/automation/contacts?workspaceId=${encodeURIComponent(workspaceId)}&platform=all&filter=all`
          );
          if (res.ok && !cancelled) {
            const data = await res.json();
            if (typeof data?.stats?.total === 'number') {
              setLeadCount(data.stats.total);
            } else if (Array.isArray(data?.contacts)) {
              setLeadCount(data.contacts.length);
            }
          }
        } else if (activeView === 'leads' && campaignCount === null) {
          const res = await fetch(
            `/api/instagram/campaigns?workspaceId=${encodeURIComponent(workspaceId)}`
          );
          if (res.ok && !cancelled) {
            const data = await res.json();
            if (Array.isArray(data?.campaigns)) {
              setCampaignCount(data.campaigns.length);
            }
          }
        }
      } catch {
        // Non-blocking badge count fetch
      }
    };

    loadInactiveCount();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, activeView, campaignCount, leadCount]);

  const handleSelectView = (view: 'campaigns' | 'leads') => {
    setActiveView(view);
    onViewChange?.(view);
  };

  return (
    <div className="cl-root">
      {/* Unified Workspace Header */}
      <div className="cl-header">
        <div style={{ minWidth: 220, flex: 1 }}>
          <h3 className="cl-header-title un-editorial-font">
            Campaigns &amp; Leads
          </h3>
          <p className="cl-header-sub">
            Auto-DM followers from keywords, then manage and export leads.
          </p>
        </div>

        {/* Sleek 2-Option Segmented Switcher */}
        <div
          role="tablist"
          aria-label="Campaigns and Leads sections"
          className="cl-seg-tabs"
        >
          {(
            [
              { id: 'campaigns' as const, label: 'Campaigns', count: campaignCount },
              { id: 'leads' as const, label: 'Leads', count: leadCount },
            ]
          ).map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`cal-tab-${item.id}`}
                aria-selected={isActive}
                onClick={() => handleSelectView(item.id)}
                className={`cl-seg-tab ${isActive ? 'active' : ''}`}
              >
                <span>{item.label}</span>
                {typeof item.count === 'number' && (
                  <span className="cl-seg-count">{item.count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Sub-View */}
      <div role="tabpanel" aria-labelledby={`cal-tab-${activeView}`}>
        {activeView === 'campaigns' ? (
          <CampaignsPanel
            embedded
            workspaceId={workspaceId}
            defaultLinkUrl={defaultLinkUrl}
            refreshToken={refreshToken}
            onToast={onToast}
            onCountChange={setCampaignCount}
          />
        ) : (
          <LeadsVaultPanel
            embedded
            workspaceId={workspaceId}
            refreshToken={refreshToken}
            onToast={onToast}
            onCountChange={setLeadCount}
          />
        )}
      </div>
    </div>
  );
}
