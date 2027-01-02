'use client';

import React, { useState, useEffect, useCallback, useId } from 'react';
import { UnoolSelect } from '@/components/ui/unool-select';
import {
  ALL_CAMPAIGN_TRIGGER_SURFACES,
  getCampaignSurfaces,
  type InstagramCampaign,
  type CampaignPlaybookPreset,
  type CampaignTriggerSurface,
  type CampaignTriggerMode,
} from '@/lib/services/automation/campaignMatcher';
import type { CampaignDiagnostic, CampaignFunnelMetrics } from '@/lib/services/automation/campaignDoctor';
import { FeatureDiscoveryCallout, useFeatureHint } from './FeatureDiscoveryCallout';

interface CampaignsPanelProps {
  workspaceId: string;
  defaultLinkUrl?: string | null;
  embedded?: boolean;
  onCountChange?: (count: number) => void;
  onToast: (message: string, type?: 'success' | 'error') => void;
}

const SURFACE_LABELS: Record<CampaignTriggerSurface, string> = {
  comment: 'Post / Reel Comment',
  story_reply: 'Story Reply',
  story_mention: 'Story Mention',
  live_comment: 'IG Live Comment',
  dm_keyword: 'Inbound DM Keyword',
  ad_referral: 'Click-to-DM Ad',
  reel_share: 'Shared Reel DM',
  post_share: 'Shared Post DM',
};

const EMPTY_FORM = {
  name: '',
  trigger_surfaces: ['comment'] as CampaignTriggerSurface[],
  trigger_mode: 'fuzzy' as CampaignTriggerMode,
  media_id: '',
  ad_id: '',
  keywords: 'GUIDE, LINK',
  exclude_keywords: 'scam, spam',
  ignore_sub_comments: false,
  ignore_tag_only_comments: true,
  dedup_user_post_hours: 24,
  humanize_opening: true,
  public_replies: 'Just dropped the full breakdown in your inbox — are you testing this on your own brand or client accounts?\nSent the details straight over — curious which part caught your eye first!',
  dm_opening_enabled: false,
  dm_opening_text: 'Hey! Ready for the full breakdown? Tap below 👇',
  dm_opening_button_title: 'Send it to me',
  dm_message: 'Here is your instant access! Let me know what you think once you check it out 🙌',
  dm_card_title: '',
  dm_card_subtitle: '',
  dm_cta_title: 'Open Resource',
  dm_cta_url: '',
  dm_extra_bubbles: '',
  require_follow: false,
  follow_ask_text: '',
  capture_email: false,
  capture_phone: false,
  capture_prompt: 'Drop your best email below and I will send your permanent copy right away 👇',
  send_email_delivery: false,
  ab_variant_b_dm: '',
  ab_split_pct: 50,
  nudge_enabled: false,
  nudge_delay_minutes: 180,
  nudge_text: 'Quick check-in — did the link open okay for you?',
  closed_dm_public_fallback: 'Looks like your DMs are restricted — tap our bio link to grab it directly!',
  max_total_sends: '',
  playbook_id: '',
};

export default function CampaignsPanel({
  workspaceId,
  defaultLinkUrl,
  embedded = false,
  onCountChange,
  onToast,
}: CampaignsPanelProps) {
  const formUid = useId();
  const [campaigns, setCampaigns] = useState<InstagramCampaign[]>([]);
  const [metrics, setMetrics] = useState<Record<string, CampaignFunnelMetrics>>({});
  const [diagnostics, setDiagnostics] = useState<CampaignDiagnostic[]>([]);
  const [presets, setPresets] = useState<CampaignPlaybookPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [showBuilder, setShowBuilder] = useState(false);
  const [showPresets, setShowPresets] = useState<boolean | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [editingCampaignId, setEditingCampaignId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM, dm_cta_url: defaultLinkUrl || '' });
  const [keywordWarnings, setKeywordWarnings] = useState<string[]>([]);

  // Active tools drawers (Backfill, Coupons, Giveaway Picker, Ice Breakers)
  const [backfillBusyId, setBackfillBusyId] = useState<string | null>(null);
  const [couponTargetId, setCouponTargetId] = useState<string | null>(null);
  const [couponCodesText, setCouponCodesText] = useState('');
  const [couponStats, setCouponStats] = useState<{ total: number; claimed: number; available: number } | null>(null);
  const [winnerTargetId, setWinnerTargetId] = useState<string | null>(null);
  const [winnerResult, setWinnerResult] = useState<{ totalEligible: number; winners: any[] } | null>(null);
  const [winnerReqFollow, setWinnerReqFollow] = useState(true);
  const [winnerReqEmail, setWinnerReqEmail] = useState(false);

  // Ice Breakers & Persistent Menu
  const [showMessengerProfile, setShowMessengerProfile] = useState(false);
  const [iceBreakers, setIceBreakers] = useState<Array<{ question: string; payload: string }>>([]);
  const [persistentMenu, setPersistentMenu] = useState<Array<{ type: 'web_url' | 'postback'; title: string; url?: string; payload?: string }>>([]);
  const [savingProfile, setSavingProfile] = useState(false);

  const campaignsHint = useFeatureHint(workspaceId, 'campaigns', !loading && campaigns.length > 0);
  const iceBreakersHint = useFeatureHint(workspaceId, 'ice_breakers', !loading && iceBreakers.length > 0);

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    try {
      const [campRes, profRes] = await Promise.all([
        fetch(`/api/instagram/campaigns?workspaceId=${encodeURIComponent(workspaceId)}`),
        fetch(`/api/instagram/messenger-profile?workspaceId=${encodeURIComponent(workspaceId)}`),
      ]);
      if (campRes.ok) {
        const data = await campRes.json();
        const list = data.campaigns || [];
        setCampaigns(list);
        onCountChange?.(list.length);
        setMetrics(data.metricsByCampaign || {});
        setDiagnostics(data.diagnostics || []);
        setPresets(data.presets || []);
      }
      if (profRes.ok) {
        const pData = await profRes.json();
        setIceBreakers(pData.iceBreakers || []);
        setPersistentMenu(pData.persistentMenu || []);
      }
    } finally {
      setLoading(false);
    }
  }, [workspaceId, onCountChange]);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  const applyPreset = (preset: CampaignPlaybookPreset) => {
    const d = preset.defaults;
    const presetSurfaces: CampaignTriggerSurface[] =
      Array.isArray(d.trigger_surfaces) && d.trigger_surfaces.length > 0
        ? d.trigger_surfaces
        : [d.trigger_surface || 'comment'];
    setForm({
      ...EMPTY_FORM,
      name: d.name || preset.title,
      playbook_id: preset.id,
      trigger_surfaces: presetSurfaces,
      trigger_mode: d.trigger_mode || 'fuzzy',
      keywords: (d.keywords || []).join(', '),
      exclude_keywords: (d.exclude_keywords || []).join(', '),
      ignore_tag_only_comments: d.ignore_tag_only_comments ?? true,
      dedup_user_post_hours: d.dedup_user_post_hours ?? 24,
      humanize_opening: d.humanize_opening !== false,
      public_replies: (d.public_replies || []).join('\n'),
      dm_opening_enabled: Boolean(d.dm_opening_enabled),
      dm_opening_text: d.dm_opening_text || EMPTY_FORM.dm_opening_text,
      dm_opening_button_title: d.dm_opening_button_title || 'Send it to me',
      dm_message: d.dm_message || EMPTY_FORM.dm_message,
      dm_card_title: d.dm_card_title || '',
      dm_cta_title: d.dm_cta_title || 'Open Link',
      dm_cta_url: d.dm_cta_url || defaultLinkUrl || '',
      require_follow: Boolean(d.require_follow),
      capture_email: Boolean(d.capture_email),
      capture_phone: Boolean(d.capture_phone),
      capture_prompt: d.capture_prompt || EMPTY_FORM.capture_prompt,
      send_email_delivery: Boolean(d.send_email_delivery),
      nudge_enabled: Boolean(d.nudge_enabled),
      nudge_delay_minutes: d.nudge_delay_minutes ?? 180,
      nudge_text: d.nudge_text || EMPTY_FORM.nudge_text,
    });
    setEditingCampaignId(null);
    setKeywordWarnings([]);
    setShowAdvanced(presetSurfaces.includes('ad_referral'));
    setShowBuilder(true);
  };

  const startEditCampaign = (camp: InstagramCampaign) => {
    setForm({
      ...EMPTY_FORM,
      name: camp.name || '',
      playbook_id: camp.playbook_id || '',
      trigger_surfaces: getCampaignSurfaces(camp),
      trigger_mode: camp.trigger_mode || 'fuzzy',
      media_id: camp.media_id || '',
      ad_id: camp.ad_id || '',
      keywords: (camp.keywords || []).join(', '),
      exclude_keywords: (camp.exclude_keywords || []).join(', '),
      ignore_sub_comments: Boolean(camp.ignore_sub_comments),
      ignore_tag_only_comments: Boolean(camp.ignore_tag_only_comments),
      dedup_user_post_hours: camp.dedup_user_post_hours ?? 24,
      humanize_opening: camp.humanize_opening !== false,
      public_replies: (camp.public_replies || []).join('\n'),
      dm_opening_enabled: Boolean(camp.dm_opening_enabled),
      dm_opening_text: camp.dm_opening_text || EMPTY_FORM.dm_opening_text,
      dm_opening_button_title: camp.dm_opening_button_title || 'Send it to me',
      dm_message: camp.dm_message || '',
      dm_card_title: camp.dm_card_title || '',
      dm_card_subtitle: camp.dm_card_subtitle || '',
      dm_cta_title: camp.dm_cta_title || 'Open Resource',
      dm_cta_url: camp.dm_cta_url || '',
      dm_extra_bubbles: (camp.dm_extra_bubbles || []).join('\n'),
      require_follow: Boolean(camp.require_follow),
      follow_ask_text: camp.follow_ask_text || '',
      capture_email: Boolean(camp.capture_email),
      capture_phone: Boolean(camp.capture_phone),
      capture_prompt: camp.capture_prompt || EMPTY_FORM.capture_prompt,
      send_email_delivery: Boolean(camp.send_email_delivery),
      ab_variant_b_dm: camp.ab_variant_b_dm || '',
      ab_split_pct: camp.ab_split_pct ?? 50,
      nudge_enabled: Boolean(camp.nudge_enabled),
      nudge_delay_minutes: camp.nudge_delay_minutes ?? 180,
      nudge_text: camp.nudge_text || EMPTY_FORM.nudge_text,
      closed_dm_public_fallback: camp.closed_dm_public_fallback || EMPTY_FORM.closed_dm_public_fallback,
      max_total_sends: camp.max_total_sends ? String(camp.max_total_sends) : '',
    });
    setEditingCampaignId(camp.id);
    setKeywordWarnings([]);
    const hasAdvanced = Boolean(
      camp.media_id ||
      camp.ad_id ||
      camp.dm_card_title ||
      camp.ab_variant_b_dm ||
      getCampaignSurfaces(camp).includes('ad_referral')
    );
    setShowAdvanced(hasAdvanced);
    setShowBuilder(true);
  };

  const toggleTriggerSurface = (surface: CampaignTriggerSurface) => {
    setForm((prev) => {
      const exists = prev.trigger_surfaces.includes(surface);
      if (exists) {
        if (prev.trigger_surfaces.length <= 1) {
          onToast('Select at least one trigger surface', 'error');
          return prev;
        }
        return {
          ...prev,
          trigger_surfaces: prev.trigger_surfaces.filter((s) => s !== surface),
        };
      }
      return {
        ...prev,
        trigger_surfaces: [...prev.trigger_surfaces, surface],
      };
    });
  };

  const handleSaveCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      onToast('Enter a campaign name', 'error');
      return;
    }
    if (form.trigger_surfaces.length === 0) {
      onToast('Select at least one trigger surface', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        workspaceId,
        ...form,
        trigger_surface: form.trigger_surfaces[0],
        trigger_surfaces: form.trigger_surfaces,
        keywords: form.keywords.split(',').map((s) => s.trim()).filter(Boolean),
        exclude_keywords: form.exclude_keywords.split(',').map((s) => s.trim()).filter(Boolean),
        public_replies: form.public_replies.split('\n').map((s) => s.trim()).filter(Boolean),
        dm_extra_bubbles: form.dm_extra_bubbles.split('\n').map((s) => s.trim()).filter(Boolean),
        max_total_sends: form.max_total_sends ? Number(form.max_total_sends) : null,
      };
      const isEditing = Boolean(editingCampaignId);
      const res = await fetch(
        isEditing ? `/api/instagram/campaigns/${editingCampaignId}` : '/api/instagram/campaigns',
        {
          method: isEditing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (res.ok) {
        const warns: string[] = [
          ...(data.keywordAnalysis?.warnings || []),
          ...(data.keywordAnalysis?.collisions || []).map(
            (c: any) => `Keyword "${c.keyword}" overlaps with "${c.campaignName}"`
          ),
        ];
        setKeywordWarnings(warns);
        onToast(isEditing ? `Campaign "${form.name}" updated!` : `Campaign "${form.name}" launched!`);
        setEditingCampaignId(null);
        setShowBuilder(false);
        loadCampaigns();
      } else {
        onToast(data.error || (isEditing ? 'Failed to update campaign' : 'Failed to create campaign'), 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  const toggleCampaign = async (camp: InstagramCampaign) => {
    const res = await fetch(`/api/instagram/campaigns/${camp.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, is_active: !camp.is_active }),
    });
    if (res.ok) {
      onToast(`${camp.name} ${!camp.is_active ? 'activated' : 'paused'}`);
      loadCampaigns();
    }
  };

  const promoteWinner = async (campaignId: string, winner: 'A' | 'B') => {
    const res = await fetch(`/api/instagram/campaigns/${campaignId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, promoteWinner: winner }),
    });
    if (res.ok) {
      onToast(`Promoted Variant ${winner} to 100% traffic`);
      loadCampaigns();
    }
  };

  const deleteCampaign = async (camp: InstagramCampaign) => {
    const res = await fetch(`/api/instagram/campaigns/${camp.id}?workspaceId=${encodeURIComponent(workspaceId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      onToast(`Deleted "${camp.name}"`);
      loadCampaigns();
    }
  };

  const runBackfill = async (camp: InstagramCampaign) => {
    setBackfillBusyId(camp.id);
    try {
      const res = await fetch(`/api/instagram/campaigns/${camp.id}/backfill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, dryRun: false, maxToSend: 15 }),
      });
      const data = await res.json();
      if (res.ok) {
        onToast(
          `7-Day Backfill scanned ${data.scanned} comments → matched ${data.matchedCount}, dispatched ${data.sentCount} DMs.`
        );
        loadCampaigns();
      } else {
        onToast(data.error || 'Backfill failed', 'error');
      }
    } finally {
      setBackfillBusyId(null);
    }
  };

  const openCoupons = async (campaignId: string) => {
    setCouponTargetId(campaignId);
    setCouponCodesText('');
    const res = await fetch(`/api/instagram/campaigns/${campaignId}/coupons?workspaceId=${encodeURIComponent(workspaceId)}`);
    if (res.ok) {
      const data = await res.json();
      setCouponStats(data.stats);
    }
  };

  const uploadCoupons = async () => {
    if (!couponTargetId || !couponCodesText.trim()) return;
    const res = await fetch(`/api/instagram/campaigns/${couponTargetId}/coupons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, codes: couponCodesText }),
    });
    const data = await res.json();
    if (res.ok) {
      onToast(`Uploaded ${data.uploadedCount} unique promo codes`);
      setCouponCodesText('');
      openCoupons(couponTargetId);
      loadCampaigns();
    } else {
      onToast(data.error || 'Upload failed', 'error');
    }
  };

  const drawWinners = async (campaignId: string) => {
    const res = await fetch(`/api/instagram/campaigns/${campaignId}/pick-winner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId,
        winnerCount: 1,
        requireFollow: winnerReqFollow,
        requireEmail: winnerReqEmail,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setWinnerResult({ totalEligible: data.totalEligible || 0, winners: data.winners || [] });
    } else {
      onToast(data.error || 'Draw failed', 'error');
    }
  };

  const saveMessengerProfile = async () => {
    setSavingProfile(true);
    try {
      const res = await fetch('/api/instagram/messenger-profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, iceBreakers, persistentMenu }),
      });
      const data = await res.json();
      if (res.ok) {
        if (Array.isArray(data.iceBreakers)) {
          setIceBreakers(data.iceBreakers);
          if (data.iceBreakers.length > 0) iceBreakersHint.complete();
        }
        if (Array.isArray(data.persistentMenu)) setPersistentMenu(data.persistentMenu);
        const syncErrors: string[] = Array.isArray(data.metaSync?.errors)
          ? data.metaSync.errors.filter(Boolean)
          : [];
        if (syncErrors.length > 0) {
          onToast(`Saved locally, but Meta sync reported: ${syncErrors.join(' · ')}`, 'error');
        } else if (data.metaSync?.iceBreakers || data.metaSync?.persistentMenu) {
          onToast('Synced Ice Breakers & Persistent Menu live to Instagram!');
        } else {
          onToast('Saved Ice Breakers & Menu (connect Instagram to push live).');
        }
      } else {
        onToast(data.error || 'Sync failed', 'error');
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const presetsVisible = showPresets === null ? campaigns.length === 0 : showPresets;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Header / Section Toolbar */}
      <div style={{ position: 'relative' }}>
        {embedded ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              padding: '2px 2px 0',
            }}
          >
            <div>
              <h4
                style={{
                  fontSize: 16,
                  fontWeight: 700,
                  color: '#3D2B1F',
                  margin: 0,
                  lineHeight: 1.3,
                }}
              >
                Keyword Campaigns
              </h4>
              <p style={{ fontSize: 13, color: '#6E5A48', margin: '2px 0 0' }}>
                Reply automatically to comments, story replies, and DMs.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="un-btn un-btn-secondary"
                onClick={() => {
                  setShowMessengerProfile((v) => !v);
                }}
              >
                {showMessengerProfile ? 'Hide Ice Breakers & Menu' : 'Ice Breakers & Menu'}
              </button>
              <button
                type="button"
                className="un-btn un-btn-primary"
                onClick={() => {
                  campaignsHint.complete();
                  setEditingCampaignId(null);
                  setShowAdvanced(false);
                  setForm({ ...EMPTY_FORM, dm_cta_url: defaultLinkUrl || '' });
                  setShowBuilder((v) => !v);
                }}
              >
                {showBuilder ? 'Close Builder' : '+ New Campaign'}
              </button>
            </div>
          </div>
        ) : (
          <div className="un-master-hero" style={{ padding: '20px 24px', marginBottom: 0 }}>
            <div>
              <h3 className="un-editorial-font" style={{ fontSize: 20, fontWeight: 700, color: '#3D2B1F', margin: 0 }}>
                Keyword Campaigns
              </h3>
              <p style={{ fontSize: 13, color: '#6E5A48', margin: '4px 0 0' }}>
                Reply automatically to comments, story replies, and DMs — AI fills in when no keyword matches.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="un-btn un-btn-secondary"
                onClick={() => {
                  setShowMessengerProfile((v) => !v);
                }}
              >
                {showMessengerProfile ? 'Hide Ice Breakers & Menu' : 'Ice Breakers & Menu'}
              </button>
              <button
                type="button"
                className="un-btn un-btn-primary"
                onClick={() => {
                  campaignsHint.complete();
                  setEditingCampaignId(null);
                  setShowAdvanced(false);
                  setForm({ ...EMPTY_FORM, dm_cta_url: defaultLinkUrl || '' });
                  setShowBuilder((v) => !v);
                }}
              >
                {showBuilder ? 'Close Builder' : '+ New Campaign'}
              </button>
            </div>
          </div>
        )}

        {/* Floating Obsidian Coach Pills */}
        {!loading && !showMessengerProfile && iceBreakersHint.visible && (
          <FeatureDiscoveryCallout
            visible
            testId="hint-ice-breakers"
            icon="chat"
            eyebrow="One-Tap DM Starters"
            message="Add up to 4 clickable Ice Breakers so visitors never face a blank DM."
            pointer="bottom-right"
            placement="above-right"
            actionLabel="Set Up"
            onAction={() => setShowMessengerProfile(true)}
            onDismiss={iceBreakersHint.dismiss}
            style={{ bottom: 'calc(100% + 10px)', right: 16 }}
          />
        )}
        {!loading && !showBuilder && campaignsHint.visible && (
          <FeatureDiscoveryCallout
            visible
            testId="hint-campaigns"
            icon="target"
            eyebrow="Zero-Miss Keywords"
            message={'Pick a magic word like "LINK" — every comment or story reply triggers an instant DM.'}
            pointer="top-right"
            placement="below-right"
            onDismiss={campaignsHint.dismiss}
            style={{ top: 'calc(100% + 10px)', right: 16 }}
          />
        )}
      </div>

      {/* Campaign Doctor Live Diagnostics */}
      {diagnostics.length > 0 && (
        <div
          role="region"
          aria-label="Campaign Doctor diagnostics"
          style={{
            background: '#FFFBEB',
            border: '1.5px solid #FDE68A',
            borderRadius: 16,
            padding: '14px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: '#92400E', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            Campaign Doctor — {diagnostics.length} Actionable Finding{diagnostics.length > 1 ? 's' : ''}
          </div>
          {diagnostics.map((d) => (
            <div
              key={`${d.campaignId}-${d.code}`}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                flexWrap: 'wrap',
                background: '#FFFFFF',
                borderRadius: 12,
                padding: '10px 14px',
                border: '1px solid #FDE68A',
              }}
            >
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: '#3D2B1F' }}>{d.headline}</div>
                <div style={{ fontSize: 12, color: '#6E5A48', marginTop: 2 }}>{d.detail}</div>
              </div>
              <span style={{ fontSize: 11.5, fontWeight: 700, color: '#B45309', background: '#FEF3C7', padding: '4px 10px', borderRadius: 20 }}>
                {d.suggestedAction}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Ice Breakers (max 4) & Persistent Menu Studio */}
      {showMessengerProfile && (
        <div className="un-card">
          <div className="un-card-header">
            <div className="un-card-title">
              <span>Instagram DM Ice Breakers (Max 4) &amp; Persistent Menu</span>
            </div>
            <button type="button" className="un-btn un-btn-primary" onClick={saveMessengerProfile} disabled={savingProfile}>
              {savingProfile ? 'Syncing to Meta...' : 'Save & Push to Instagram'}
            </button>
          </div>
          <div className="un-grid-2">
            <div style={{ position: 'relative' }}>
              <FeatureDiscoveryCallout
                visible={!loading && iceBreakers.length === 0 && iceBreakersHint.visible}
                testId="hint-ice-breakers-studio"
                icon="chat"
                eyebrow="Add Your First Starter"
                message="Followers tap these questions before typing — link them to a keyword campaign or AI reply."
                pointer="bottom-left"
                placement="above-left"
                actionLabel="Add First"
                onAction={() => setIceBreakers((prev) => (prev.length === 0 ? [{ question: '', payload: '' }] : prev))}
                onDismiss={iceBreakersHint.dismiss}
              />
              <div className="un-label" style={{ marginBottom: 8 }}>DM Starter Questions (Shown before a follower types)</div>
              {iceBreakers.map((ib, idx) => (
                <div key={idx} style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                  <input
                    className="un-input"
                    aria-label={`Ice breaker question ${idx + 1}`}
                    placeholder="e.g. Send me the free starter kit"
                    maxLength={80}
                    value={ib.question}
                    onChange={(e) => {
                      const next = [...iceBreakers];
                      next[idx] = { ...next[idx], question: e.target.value, payload: e.target.value };
                      setIceBreakers(next);
                    }}
                  />
                  <button
                    type="button"
                    className="un-btn un-btn-secondary"
                    onClick={() => setIceBreakers(iceBreakers.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              {iceBreakers.length < 4 && (
                <button
                  type="button"
                  className="un-btn un-btn-secondary"
                  onClick={() => {
                    iceBreakersHint.complete();
                    setIceBreakers([...iceBreakers, { question: '', payload: '' }]);
                  }}
                >
                  + Add Ice Breaker ({iceBreakers.length}/4)
                </button>
              )}
            </div>
            <div>
              <div className="un-label" style={{ marginBottom: 8 }}>Persistent DM Menu (Up to 5 links or quick triggers)</div>
              {persistentMenu.map((item, idx) => (
                <div key={idx} style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    className="un-input"
                    style={{ flex: 1, minWidth: 120 }}
                    aria-label={`Menu label ${idx + 1}`}
                    placeholder="Button title (max 30 chars)"
                    maxLength={30}
                    value={item.title}
                    onChange={(e) => {
                      const next = [...persistentMenu];
                      next[idx] = { ...next[idx], title: e.target.value };
                      setPersistentMenu(next);
                    }}
                  />
                  <input
                    className="un-input"
                    style={{ flex: 1, minWidth: 160 }}
                    aria-label={`Menu URL or trigger ${idx + 1}`}
                    placeholder="https://... or keyword trigger (e.g. GUIDE)"
                    value={item.type === 'web_url' ? (item.url ?? '') : (item.payload ?? '')}
                    onChange={(e) => {
                      const next = [...persistentMenu];
                      const val = e.target.value;
                      next[idx] = /^https?:\/\//i.test(val.trim())
                        ? { type: 'web_url', title: next[idx].title, url: val }
                        : { type: 'postback', title: next[idx].title, payload: val };
                      setPersistentMenu(next);
                    }}
                  />
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '4px 8px',
                      borderRadius: 999,
                      background: item.type === 'web_url' ? '#EEF2FF' : '#FEF3C7',
                      color: item.type === 'web_url' ? '#3730A3' : '#92400E',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.type === 'web_url' ? 'URL' : 'Trigger'}
                  </span>
                  <button
                    type="button"
                    className="un-btn un-btn-secondary"
                    onClick={() => setPersistentMenu(persistentMenu.filter((_, i) => i !== idx))}
                  >
                    ×
                  </button>
                </div>
              ))}
              {persistentMenu.length < 5 && (
                <button
                  type="button"
                  className="un-btn un-btn-secondary"
                  onClick={() =>
                    setPersistentMenu([
                      ...persistentMenu,
                      defaultLinkUrl
                        ? { type: 'web_url', title: 'Visit My Hub', url: defaultLinkUrl }
                        : { type: 'postback', title: '', payload: '' },
                    ])
                  }
                >
                  + Add Menu Button ({persistentMenu.length}/5)
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Quick-Start Templates (Playbooks) */}
      {presets.length > 0 && (
        <div
          style={{
            background: '#FFFDF9',
            border: '1px solid #E8DFCE',
            borderRadius: 16,
            padding: '14px 18px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              marginBottom: presetsVisible ? 12 : 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h4 style={{ fontSize: 14.5, fontWeight: 700, color: '#3D2B1F', margin: 0 }}>
                Quick-Start Templates
              </h4>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: '#F5EFE4',
                  color: '#5D4330',
                }}
              >
                {presets.length}
              </span>
              <span style={{ fontSize: 12.5, color: '#6E5A48' }}>
                Pick a template to prefill a campaign in seconds.
              </span>
            </div>
            {campaigns.length > 0 && (
              <button
                type="button"
                className="un-btn un-btn-secondary"
                style={{ padding: '5px 12px', fontSize: 12 }}
                onClick={() => setShowPresets(!presetsVisible)}
              >
                {presetsVisible ? 'Hide templates' : 'Show templates'}
              </button>
            )}
          </div>

          {presetsVisible && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p)}
                  style={{
                    textAlign: 'left',
                    padding: '13px 15px',
                    borderRadius: 12,
                    border: '1px solid #E8DFCE',
                    background: '#FFFFFF',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    minHeight: 48,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13.5, fontWeight: 700, color: '#3D2B1F' }}>{p.title}</span>
                    <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 20, background: '#FAF4E8', color: '#7C5A10', whiteSpace: 'nowrap' }}>
                      {p.badge}
                    </span>
                  </div>
                  <span style={{ fontSize: 12, color: '#5D4330', lineHeight: 1.4 }}>{p.tagline}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Campaign Builder Form */}
      {showBuilder && (
        <form className="un-card" onSubmit={handleSaveCampaign} aria-labelledby={`${formUid}-heading`} style={{ margin: 0 }}>
          <div className="un-card-header">
            <div>
              <h4 id={`${formUid}-heading`} style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#3D2B1F' }}>
                {editingCampaignId ? 'Edit Campaign' : 'Create Campaign'}
              </h4>
              <p style={{ margin: '2px 0 0', fontSize: 12.5, color: '#6E5A48' }}>
                Set the trigger keyword, write the DM reply, and pick any optional add-ons.
              </p>
            </div>
            <button
              type="button"
              className="un-btn un-btn-secondary"
              onClick={() => {
                setEditingCampaignId(null);
                setShowBuilder(false);
              }}
            >
              Cancel
            </button>
          </div>

          <div className="un-grid-2" style={{ gap: 22 }}>
            {/* Column 1: 1. Trigger */}
            <div>
              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 700,
                  color: '#3D2B1F',
                  paddingBottom: 8,
                  marginBottom: 14,
                  borderBottom: '1px solid #EFE7D8',
                }}
              >
                1. Trigger
              </div>

              <div className="un-field">
                <label className="un-label" htmlFor={`${formUid}-name`} style={{ color: '#3D2B1F' }}>Campaign Name *</label>
                <input
                  id={`${formUid}-name`}
                  name="name"
                  required
                  className="un-input"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Free Guide DM"
                />
              </div>

              <fieldset className="un-field" style={{ border: '1px solid #E8DFCE', borderRadius: 12, padding: '10px 12px', background: '#FAF8F4' }}>
                <legend className="un-label" style={{ padding: '0 6px', marginBottom: 0, color: '#3D2B1F' }}>
                  Where should this trigger?
                </legend>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: 6, marginTop: 6, fontSize: 12.5 }}>
                  {ALL_CAMPAIGN_TRIGGER_SURFACES.map((surface) => {
                    const checked = form.trigger_surfaces.includes(surface);
                    return (
                      <label
                        key={surface}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          cursor: 'pointer',
                          padding: '5px 8px',
                          borderRadius: 8,
                          color: '#3D2B1F',
                          fontWeight: checked ? 600 : 500,
                          background: checked ? '#EFE6D5' : 'transparent',
                        }}
                      >
                        <input
                          type="checkbox"
                          name="trigger_surfaces"
                          value={surface}
                          checked={checked}
                          onChange={() => toggleTriggerSurface(surface)}
                        />
                        <span>{SURFACE_LABELS[surface]}</span>
                      </label>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11.5, color: '#6E5A48', marginTop: 8, lineHeight: 1.35 }}>
                  Shared posts, shared reels, and story mentions trigger even without typed text.
                </div>
              </fieldset>

              <div className="un-field">
                <label className="un-label" htmlFor={`${formUid}-mode`} style={{ color: '#3D2B1F' }}>Match Mode</label>
                <UnoolSelect
                  id={`${formUid}-mode`}
                  name="trigger_mode"
                  value={form.trigger_mode}
                  onValueChange={(next) => setForm({ ...form, trigger_mode: next as CampaignTriggerMode })}
                  searchable={false}
                  size="md"
                  options={[
                    { value: 'fuzzy', label: 'Fuzzy', description: 'Catches typos like LIKN → LINK' },
                    { value: 'contains', label: 'Contains Keyword', description: 'Matches anywhere in text' },
                    { value: 'exact', label: 'Exact Match Only', description: 'Strict keyword match' },
                    { value: 'any', label: 'Any Message / Comment', description: 'Trigger on every inbound event' },
                  ]}
                />
              </div>

              {form.trigger_mode !== 'any' && (
                <div className="un-field">
                  <label className="un-label" htmlFor={`${formUid}-kws`} style={{ color: '#3D2B1F' }}>Trigger Keywords (comma-separated)</label>
                  <input
                    id={`${formUid}-kws`}
                    name="keywords"
                    className="un-input"
                    value={form.keywords}
                    onChange={(e) => setForm({ ...form, keywords: e.target.value })}
                    placeholder="GUIDE, LINK, SEND"
                  />
                </div>
              )}

              <div className="un-field">
                <label className="un-label" htmlFor={`${formUid}-excl`} style={{ color: '#3D2B1F' }}>Exclude Keywords (skip if present)</label>
                <input
                  id={`${formUid}-excl`}
                  name="exclude_keywords"
                  className="un-input"
                  value={form.exclude_keywords}
                  onChange={(e) => setForm({ ...form, exclude_keywords: e.target.value })}
                  placeholder="scam, refund, fake"
                />
              </div>
            </div>

            {/* Column 2: 2. Reply & Link + 3. Optional Add-Ons */}
            <div>
              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 700,
                  color: '#3D2B1F',
                  paddingBottom: 8,
                  marginBottom: 14,
                  borderBottom: '1px solid #EFE7D8',
                }}
              >
                2. Reply &amp; Link
              </div>

              <div className="un-field">
                <label className="un-label" htmlFor={`${formUid}-dm`} style={{ color: '#3D2B1F' }}>
                  Primary DM Message <span style={{ fontWeight: 500, color: '#6E5A48' }}>(&#123;username&#125;, &#123;link&#125;, &#123;&#123;coupon&#125;&#125;)</span>
                </label>
                <textarea
                  id={`${formUid}-dm`}
                  name="dm_message"
                  required
                  className="un-input un-textarea"
                  value={form.dm_message}
                  onChange={(e) => setForm({ ...form, dm_message: e.target.value })}
                />
              </div>

              <div className="un-field">
                <label className="un-label" htmlFor={`${formUid}-url`} style={{ color: '#3D2B1F' }}>
                  Tracked Link URL <span style={{ fontWeight: 500, color: '#6E5A48' }}>(tracks clicks via /go/)</span>
                </label>
                <input
                  id={`${formUid}-url`}
                  type="url"
                  name="dm_cta_url"
                  className="un-input"
                  value={form.dm_cta_url}
                  onChange={(e) => setForm({ ...form, dm_cta_url: e.target.value })}
                  placeholder="https://yourbrand.unool.co/offer"
                />
              </div>

              <div className="un-field" style={{ background: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: 10, padding: '10px 12px', marginBottom: 14 }}>
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={form.humanize_opening !== false}
                    onChange={(e) => setForm({ ...form, humanize_opening: e.target.checked })}
                    style={{ marginTop: 3 }}
                  />
                  <span>
                    <strong style={{ display: 'block', fontSize: 12.5, color: '#14532D' }}>
                      Anti-&ldquo;Check DM&rdquo; Human Starter Mode (Recommended)
                    </strong>
                    <span style={{ fontSize: 11.5, color: '#166534', lineHeight: 1.35, display: 'block', marginTop: 2 }}>
                      Writes a unique public reply and natural DM intro around your link, falling back to the lines below only if AI is paused.
                    </span>
                  </span>
                </label>
              </div>

              <div className="un-field">
                <label className="un-label" htmlFor={`${formUid}-pub`} style={{ color: '#3D2B1F' }}>Fallback Public Comment Replies (1 per line)</label>
                <textarea
                  id={`${formUid}-pub`}
                  name="public_replies"
                  className="un-input un-textarea"
                  value={form.public_replies}
                  onChange={(e) => setForm({ ...form, public_replies: e.target.value })}
                />
              </div>

              <div
                style={{
                  fontSize: 13.5,
                  fontWeight: 700,
                  color: '#3D2B1F',
                  paddingBottom: 8,
                  marginTop: 18,
                  marginBottom: 12,
                  borderBottom: '1px solid #EFE7D8',
                }}
              >
                3. Optional Add-Ons
              </div>

              <fieldset style={{ border: '1px solid #E8DFCE', borderRadius: 12, padding: 12, marginBottom: 12, background: '#FAF8F4' }}>
                <legend className="sr-only">Optional Add-Ons</legend>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 12.5, color: '#3D2B1F' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.dm_opening_enabled} onChange={(e) => setForm({ ...form, dm_opening_enabled: e.target.checked })} />
                    <span>Opening DM Button</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.require_follow} onChange={(e) => setForm({ ...form, require_follow: e.target.checked })} />
                    <span>Follow-to-Unlock Gate</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.capture_email} onChange={(e) => setForm({ ...form, capture_email: e.target.checked })} />
                    <span>Capture Email in DM</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.capture_phone} onChange={(e) => setForm({ ...form, capture_phone: e.target.checked })} />
                    <span>Capture Phone / WhatsApp</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.send_email_delivery} onChange={(e) => setForm({ ...form, send_email_delivery: e.target.checked })} />
                    <span>Auto-Send Email Copy</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.nudge_enabled} onChange={(e) => setForm({ ...form, nudge_enabled: e.target.checked })} />
                    <span>3h Unclicked Nudge</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.ignore_tag_only_comments} onChange={(e) => setForm({ ...form, ignore_tag_only_comments: e.target.checked })} />
                    <span>Ignore @Tag-Only</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer' }}>
                    <input type="checkbox" checked={form.ignore_sub_comments} onChange={(e) => setForm({ ...form, ignore_sub_comments: e.target.checked })} />
                    <span>Ignore Sub-Replies</span>
                  </label>
                </div>
              </fieldset>

              {(form.capture_email || form.capture_phone) && (
                <div className="un-field">
                  <label className="un-label" htmlFor={`${formUid}-cap`} style={{ color: '#3D2B1F' }}>Lead Capture Prompt</label>
                  <input
                    id={`${formUid}-cap`}
                    className="un-input"
                    value={form.capture_prompt}
                    onChange={(e) => setForm({ ...form, capture_prompt: e.target.value })}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Collapsible Advanced Options */}
          <div style={{ marginTop: 8, paddingTop: 14, borderTop: '1px solid #EFE7D8' }}>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                background: 'none',
                border: 'none',
                padding: '4px 0',
                cursor: 'pointer',
                fontSize: 13,
                fontWeight: 700,
                color: '#5D4330',
              }}
            >
              <span>{showAdvanced ? '▾ Hide Advanced Options' : '▸ Advanced Options'}</span>
              <span style={{ fontWeight: 500, fontSize: 12, color: '#6E5A48' }}>
                (Post ID, Ad ID, Rich Card &amp; A/B Test)
              </span>
            </button>

            {showAdvanced && (
              <div className="un-grid-2" style={{ marginTop: 14, gap: 18 }}>
                <div>
                  <div className="un-field">
                    <label className="un-label" htmlFor={`${formUid}-media`} style={{ color: '#3D2B1F' }}>Specific Instagram Post / Media ID (optional)</label>
                    <input
                      id={`${formUid}-media`}
                      name="media_id"
                      className="un-input"
                      value={form.media_id}
                      onChange={(e) => setForm({ ...form, media_id: e.target.value })}
                      placeholder="Leave blank to apply to all posts"
                    />
                    <p style={{ fontSize: 11.5, color: '#6E5A48', marginTop: 4 }}>
                      Post-specific campaigns override Brand &amp; Materials. All-posts campaigns skip posts that already have Brand &amp; Materials attached.
                    </p>
                  </div>

                  {form.trigger_surfaces.includes('ad_referral') && (
                    <div className="un-field">
                      <label className="un-label" htmlFor={`${formUid}-ad-id`} style={{ color: '#3D2B1F' }}>Click-to-DM Ad ID (optional)</label>
                      <input
                        id={`${formUid}-ad-id`}
                        name="ad_id"
                        className="un-input"
                        value={form.ad_id}
                        onChange={(e) => setForm({ ...form, ad_id: e.target.value })}
                        placeholder="Leave blank for all ads"
                      />
                    </div>
                  )}
                </div>

                <div>
                  <div className="un-field">
                    <label className="un-label" htmlFor={`${formUid}-card`} style={{ color: '#3D2B1F' }}>Optional Rich CTA Card Title</label>
                    <input
                      id={`${formUid}-card`}
                      name="dm_card_title"
                      className="un-input"
                      value={form.dm_card_title}
                      onChange={(e) => setForm({ ...form, dm_card_title: e.target.value })}
                      placeholder="e.g. Free 2026 Growth Vault"
                    />
                  </div>

                  <div className="un-field">
                    <label className="un-label" htmlFor={`${formUid}-ab`} style={{ color: '#3D2B1F' }}>Optional A/B Variant B DM Copy (50/50 split)</label>
                    <textarea
                      id={`${formUid}-ab`}
                      name="ab_variant_b_dm"
                      className="un-input"
                      rows={2}
                      value={form.ab_variant_b_dm}
                      onChange={(e) => setForm({ ...form, ab_variant_b_dm: e.target.value })}
                      placeholder="Challenger copy to test against your primary DM"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, paddingTop: 14, marginTop: 10, borderTop: '1px solid #EFE7D8' }}>
            <button type="submit" className="un-btn un-btn-primary" disabled={saving}>
              {saving ? 'Saving...' : editingCampaignId ? 'Save Changes' : 'Launch Live Campaign'}
            </button>
          </div>
        </form>
      )}

      {keywordWarnings.length > 0 && (
        <div role="status" aria-live="polite" style={{ padding: '12px 16px', borderRadius: 12, background: '#FEF3C7', color: '#92400E', fontSize: 12.5 }}>
          <strong>Keyword Health Notice:</strong> {keywordWarnings.join(' · ')}
        </div>
      )}

      {/* Coupon Pool Modal-Inline Panel */}
      {couponTargetId && (
        <div className="un-card" style={{ borderColor: '#C4A265' }}>
          <div className="un-card-header">
            <div className="un-card-title">
              <span>Unique Coupon Code Pool</span>
              {couponStats && (
                <span style={{ fontSize: 12, color: '#047857', background: '#ECFDF5', padding: '2px 10px', borderRadius: 20 }}>
                  {couponStats.available} available / {couponStats.total} total
                </span>
              )}
            </div>
            <button type="button" className="un-btn un-btn-secondary" onClick={() => setCouponTargetId(null)}>Close</button>
          </div>
          <p style={{ fontSize: 12.5, color: '#6E5A48', marginTop: 0 }}>
            Paste one unique code per line. Include <code>&#123;&#123;coupon&#125;&#125;</code> in your campaign DM — Postgres atomically locks and assigns one unique code per follower with zero duplicates.
          </p>
          <textarea
            className="un-input un-textarea"
            rows={4}
            placeholder={"VIP-1001\nVIP-1002\nVIP-1003"}
            value={couponCodesText}
            onChange={(e) => setCouponCodesText(e.target.value)}
          />
          <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="un-btn un-btn-primary" onClick={uploadCoupons}>Upload Promo Codes</button>
          </div>
        </div>
      )}

      {/* Fair Giveaway Winner Picker Panel */}
      {winnerTargetId && (
        <div className="un-card" style={{ borderColor: '#C4A265' }}>
          <div className="un-card-header">
            <div className="un-card-title"><span>Fair Giveaway Winner Picker</span></div>
            <button type="button" className="un-btn un-btn-secondary" onClick={() => { setWinnerTargetId(null); setWinnerResult(null); }}>Close</button>
          </div>
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={winnerReqFollow} onChange={(e) => setWinnerReqFollow(e.target.checked)} />
              <span>Must be Verified Follower</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={winnerReqEmail} onChange={(e) => setWinnerReqEmail(e.target.checked)} />
              <span>Must have Submitted Email</span>
            </label>
            <button type="button" className="un-btn un-btn-primary" onClick={() => drawWinners(winnerTargetId)}>
              Draw Random Winner
            </button>
          </div>
          {winnerResult && (
            <div role="status" aria-live="polite" style={{ padding: 14, borderRadius: 12, background: '#ECFDF5', border: '1px solid #A7F3D0' }}>
              <div style={{ fontSize: 12, color: '#047857', fontWeight: 700 }}>
                Eligible unique entries: {winnerResult.totalEligible}
              </div>
              {winnerResult.winners.length === 0 ? (
                <div style={{ fontSize: 13, color: '#3D2B1F', marginTop: 4 }}>No eligible participants yet for these filters.</div>
              ) : (
                winnerResult.winners.map((w, idx) => (
                  <div key={idx} style={{ fontSize: 15, fontWeight: 700, color: '#065F46', marginTop: 6 }}>
                    Winner #{idx + 1}: @{w.username} {w.email ? `(${w.email})` : ''}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Active Campaigns List */}
      {loading ? (
        <div className="un-card" style={{ textAlign: 'center', padding: 40, color: '#5D4330', margin: 0 }}>Loading campaigns...</div>
      ) : campaigns.length === 0 ? (
        <div className="un-card" style={{ textAlign: 'center', padding: 42, margin: 0 }}>
          <div className="un-editorial-font" style={{ fontSize: 18, fontWeight: 700, color: '#3D2B1F' }}>No Keyword Campaigns Yet</div>
          <p style={{ fontSize: 13, color: '#6E5A48', maxWidth: 440, margin: '6px auto 0' }}>
            Click a quick-start template above or select <strong>+ New Campaign</strong> to start replying automatically.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {campaigns.map((camp) => {
            const m = metrics[camp.id];
            const ctr = m && m.dmSent > 0 ? Math.min(100, Math.round((m.linkClicks / m.dmSent) * 100)) : 0;
            return (
              <div key={camp.id} className="un-card" style={{ padding: '18px 20px', margin: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 16, fontWeight: 700, color: '#3D2B1F' }}>{camp.name}</span>
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 9px', borderRadius: 20, background: camp.is_active ? '#ECFDF5' : '#F1F5F9', color: camp.is_active ? '#047857' : '#475569' }}>
                        {camp.is_active ? 'LIVE' : 'PAUSED'}
                      </span>
                      {getCampaignSurfaces(camp).map((s) => (
                        <span
                          key={s}
                          style={{ fontSize: 11, fontWeight: 600, padding: '2px 9px', borderRadius: 20, background: '#FAF4E8', color: '#7C5A10' }}
                        >
                          {SURFACE_LABELS[s]}
                        </span>
                      ))}
                      {camp.require_follow && <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 20, background: '#EFF6FF', color: '#1D4ED8' }}>Follow-Gate</span>}
                      {(camp.capture_email || camp.capture_phone) && <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 20, background: '#F5F3FF', color: '#6D28D9' }}>Lead Capture</span>}
                    </div>
                    <div style={{ fontSize: 12.5, color: '#5D4330', marginTop: 6 }}>
                      <strong>Triggers ({camp.trigger_mode}):</strong>{' '}
                      {camp.trigger_mode === 'any' ? 'All interactions' : (camp.keywords || []).join(', ') || 'None'}
                      {camp.media_id ? ` · Bound to Post ${camp.media_id}` : ' · All posts'}
                    </div>
                  </div>
                  {/* Primary Actions */}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button type="button" className="un-btn un-btn-secondary" style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => startEditCampaign(camp)}>
                      Edit
                    </button>
                    <button type="button" className="un-btn un-btn-secondary" style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => toggleCampaign(camp)}>
                      {camp.is_active ? 'Pause' : 'Activate'}
                    </button>
                    <button type="button" className="un-btn un-btn-secondary" style={{ padding: '6px 12px', fontSize: 12, color: '#B91C1C' }} onClick={() => deleteCampaign(camp)}>
                      Delete
                    </button>
                  </div>
                </div>

                {/* Live Funnel Metrics Strip */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 10, marginTop: 14, paddingTop: 12, borderTop: '1px solid #EFE7D8' }}>
                  <div><div style={{ fontSize: 11.5, fontWeight: 600, color: '#6E5A48' }}>Triggered</div><div style={{ fontSize: 16, fontWeight: 700, color: '#3D2B1F' }}>{m?.triggered ?? camp.total_sends ?? 0}</div></div>
                  <div><div style={{ fontSize: 11.5, fontWeight: 600, color: '#6E5A48' }}>DMs Sent</div><div style={{ fontSize: 16, fontWeight: 700, color: '#3D2B1F' }}>{m?.dmSent ?? 0}</div></div>
                  <div><div style={{ fontSize: 11.5, fontWeight: 600, color: '#6E5A48' }}>Follow Unlocks</div><div style={{ fontSize: 16, fontWeight: 700, color: '#1D4ED8' }}>{m?.followVerified ?? 0}</div></div>
                  <div><div style={{ fontSize: 11.5, fontWeight: 600, color: '#6E5A48' }}>Leads Captured</div><div style={{ fontSize: 16, fontWeight: 700, color: '#047857' }}>{m?.leadsCaptured ?? 0}</div></div>
                  <div>
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: '#6E5A48' }}>Link Clicks (CTR)</div>
                    <div
                      style={{ fontSize: 16, fontWeight: 700, color: '#C8613D' }}
                      title={
                        m && (m.totalLinkClicks ?? 0) > m.linkClicks
                          ? `${m.totalLinkClicks} total human clicks · ${m.linkClicks} unique`
                          : undefined
                      }
                    >
                      {m?.linkClicks ?? 0} ({ctr}%)
                    </div>
                  </div>
                </div>

                {/* Campaign Tools Row */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 12, paddingTop: 10, borderTop: '1px solid #F5EFE4' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 600, color: '#6E5A48', marginRight: 2 }}>Tools:</span>
                  {getCampaignSurfaces(camp).includes('comment') && (
                    <button
                      type="button"
                      className="un-btn un-btn-secondary"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      disabled={backfillBusyId === camp.id}
                      onClick={() => runBackfill(camp)}
                    >
                      {backfillBusyId === camp.id ? 'Scanning 7d...' : '7-Day Backfill'}
                    </button>
                  )}
                  <button type="button" className="un-btn un-btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => openCoupons(camp.id)}>
                    Coupons {m?.totalCoupons ? `(${m.availableCoupons}/${m.totalCoupons})` : ''}
                  </button>
                  <button type="button" className="un-btn un-btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => { setWinnerTargetId(camp.id); setWinnerResult(null); }}>
                    Pick Winner
                  </button>
                </div>

                {/* A/B Split Comparison */}
                {camp.ab_variant_b_dm && m && (
                  <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, background: '#FAF7F2', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, fontSize: 12, color: '#3D2B1F' }}>
                    <span>
                      <strong>A/B Split:</strong> Variant A: {m.variantAClicks}/{m.variantASends} clicks · Variant B: {m.variantBClicks}/{m.variantBSends} clicks
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="un-btn un-btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => promoteWinner(camp.id, 'A')}>Promote A</button>
                      <button type="button" className="un-btn un-btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => promoteWinner(camp.id, 'B')}>Promote B</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
