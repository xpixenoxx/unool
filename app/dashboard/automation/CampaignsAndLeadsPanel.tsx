'use client';

import React, { useState, useEffect } from 'react';
import CampaignsPanel from './CampaignsPanel';
import LeadsVaultPanel from './LeadsVaultPanel';

interface CampaignsAndLeadsPanelProps {
  workspaceId: string;
  defaultLinkUrl?: string | null;
  initialView?: 'campaigns' | 'leads';
  onViewChange?: (view: 'campaigns' | 'leads') => void;
  onToast: (message: string, type?: 'success' | 'error') => void;
}

export default function CampaignsAndLeadsPanel({
  workspaceId,
  defaultLinkUrl,
  initialView = 'campaigns',
  onViewChange,
  onToast,
}: CampaignsAndLeadsPanelProps) {
  const [activeView, setActiveView] = useState<'campaigns' | 'leads'>(initialView);
  const [campaignCount, setCampaignCount] = useState<number | null>(null);
  const [leadCount, setLeadCount] = useState<number | null>(null);

  useEffect(() => {
    setActiveView(initialView);
  }, [initialView]);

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Clean Unified Header Card */}
      <div
        className="un-card"
        style={{
          padding: '18px 22px',
          margin: 0,
          background: '#FFFDF9',
          border: '1px solid #E8DFCE',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 220, flex: 1 }}>
          <h3
            className="un-editorial-font"
            style={{
              fontSize: 18,
              fontWeight: 700,
              color: '#3D2B1F',
              margin: 0,
              lineHeight: 1.25,
            }}
          >
            Campaigns &amp; Leads
          </h3>
          <p
            style={{
              fontSize: 13,
              color: '#6E5A48',
              margin: '4px 0 0',
              lineHeight: 1.45,
            }}
          >
            Auto-DM people who comment a keyword, then manage and export the leads you capture.
          </p>
        </div>

        {/* High-Contrast 2-Option Segmented Switcher */}
        <div
          role="tablist"
          aria-label="Campaigns and Leads sections"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: 4,
            borderRadius: 12,
            background: '#F5EFE4',
            border: '1px solid #E2D7C8',
          }}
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
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '8px 16px',
                  borderRadius: 9,
                  border: isActive ? '1px solid #3D2B1F' : '1px solid transparent',
                  background: isActive ? '#3D2B1F' : 'transparent',
                  color: isActive ? '#FAF6EE' : '#5D4330',
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  transition: 'all 0.15s ease',
                }}
              >
                <span>{item.label}</span>
                {typeof item.count === 'number' && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '1px 7px',
                      borderRadius: 999,
                      background: isActive ? 'rgba(250, 246, 238, 0.2)' : '#E8DFCE',
                      color: isActive ? '#FAF6EE' : '#3D2B1F',
                    }}
                  >
                    {item.count}
                  </span>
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
            onToast={onToast}
            onCountChange={setCampaignCount}
          />
        ) : (
          <LeadsVaultPanel
            embedded
            workspaceId={workspaceId}
            onToast={onToast}
            onCountChange={setLeadCount}
          />
        )}
      </div>
    </div>
  );
}
