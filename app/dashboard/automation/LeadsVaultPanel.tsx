'use client';

import React, { useState, useEffect, useCallback, useId, useRef } from 'react';
import { UnoolSelect } from '@/components/ui/unool-select';

interface LeadsVaultPanelProps {
  workspaceId: string;
  embedded?: boolean;
  refreshToken?: number;
  onCountChange?: (count: number) => void;
  onToast: (message: string, type?: 'success' | 'error') => void;
}

export default function LeadsVaultPanel({
  workspaceId,
  embedded = false,
  refreshToken = 0,
  onCountChange,
  onToast,
}: LeadsVaultPanelProps) {
  const uid = useId();
  const lastRefreshTokenRef = useRef<number>(refreshToken);
  const [contacts, setContacts] = useState<any[]>([]);
  const [stats, setStats] = useState({ total: 0, withEmail: 0, withPhone: 0, vip: 0, hot: 0, optedOut: 0 });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [segmentFilter, setSegmentFilter] = useState('all');

  // Webhooks (Zapier / Make / n8n / Custom CRM)
  const [showWebhooks, setShowWebhooks] = useState(false);
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [hookName, setHookName] = useState('');
  const [hookUrl, setHookUrl] = useState('');
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  // Add Contact drawer
  const [showAddContact, setShowAddContact] = useState(false);
  const [newPlatform, setNewPlatform] = useState<'instagram' | 'facebook' | 'threads'>('instagram');
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newTags, setNewTags] = useState('');
  const [addingContact, setAddingContact] = useState(false);

  // Inline controls state
  const [confirmEraseId, setConfirmEraseId] = useState<string | null>(null);
  const [tagInputContactId, setTagInputContactId] = useState<string | null>(null);
  const [tagDraft, setTagDraft] = useState('');

  const loadContacts = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        workspaceId,
        platform: platformFilter,
        filter: segmentFilter,
        ...(search.trim() ? { search: search.trim() } : {}),
      });
      const [cRes, wRes] = await Promise.all([
        fetch(`/api/automation/contacts?${qs.toString()}`),
        fetch(`/api/automation/webhooks?workspaceId=${encodeURIComponent(workspaceId)}`),
      ]);
      if (cRes.ok) {
        const data = await cRes.json();
        setContacts(data.contacts || []);
        if (data.stats) {
          setStats(data.stats);
          if (typeof data.stats.total === 'number') {
            onCountChange?.(data.stats.total);
          }
        }
      } else {
        onToast('Failed to load Audience Vault contacts', 'error');
      }
      if (wRes.ok) {
        const wData = await wRes.json();
        setWebhooks(wData.webhooks || []);
      }
    } catch {
      onToast('Network error loading Audience Vault', 'error');
    } finally {
      setLoading(false);
    }
  }, [workspaceId, platformFilter, segmentFilter, search, onToast, onCountChange]);

  useEffect(() => {
    const t = setTimeout(loadContacts, 150);
    return () => clearTimeout(t);
  }, [loadContacts]);

  useEffect(() => {
    if (refreshToken <= lastRefreshTokenRef.current) return;
    lastRefreshTokenRef.current = refreshToken;
    void loadContacts();
  }, [refreshToken, loadContacts]);

  const toggleAiPause = async (contact: any) => {
    const isPaused = contact.ai_paused_until && Date.parse(contact.ai_paused_until) > Date.now();
    try {
      const res = await fetch(`/api/automation/contacts/${contact.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          ...(isPaused ? { resumeAi: true } : { pauseAiHours: 24 }),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onToast(isPaused ? `Resumed AI for ${formatHandle(contact)}` : `Paused AI for 24h on ${formatHandle(contact)}`);
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to update AI pause state', 'error');
      }
    } catch {
      onToast('Network error updating AI pause state', 'error');
    }
  };

  const toggleVip = async (contact: any) => {
    try {
      const res = await fetch(`/api/automation/contacts/${contact.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, is_vip: !contact.is_vip }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onToast(!contact.is_vip ? `Marked ${formatHandle(contact)} as VIP` : `Removed VIP flag from ${formatHandle(contact)}`);
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to update VIP status', 'error');
      }
    } catch {
      onToast('Network error updating VIP status', 'error');
    }
  };

  const updateTags = async (contact: any, nextTags: string[]) => {
    try {
      const res = await fetch(`/api/automation/contacts/${contact.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, tags: nextTags }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setTagInputContactId(null);
        setTagDraft('');
        onToast(`Updated tags for ${formatHandle(contact)}`);
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to update tags', 'error');
      }
    } catch {
      onToast('Network error updating tags', 'error');
    }
  };

  const eraseContact = async (contact: any) => {
    try {
      const res = await fetch(`/api/automation/contacts/${contact.id}?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setConfirmEraseId(null);
        onToast(`Erased ${formatHandle(contact)} across CRM & logs (GDPR/DPDP)`);
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to erase contact', 'error');
      }
    } catch {
      onToast('Network error erasing contact', 'error');
    }
  };

  const addContact = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = newUsername.replace(/^@/, '').trim();
    if (!cleanUser && !newEmail.trim()) {
      onToast('Enter a username or email address', 'error');
      return;
    }
    setAddingContact(true);
    try {
      const res = await fetch('/api/automation/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          platform: newPlatform,
          username: cleanUser || undefined,
          email: newEmail.trim() || undefined,
          phone: newPhone.trim() || undefined,
          tags: newTags.split(',').map((t) => t.trim()).filter(Boolean),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNewUsername('');
        setNewEmail('');
        setNewPhone('');
        setNewTags('');
        setShowAddContact(false);
        onToast('Contact added to Audience Vault!');
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to add contact', 'error');
      }
    } catch {
      onToast('Network error adding contact', 'error');
    } finally {
      setAddingContact(false);
    }
  };

  const exportCsv = () => {
    const qs = new URLSearchParams({
      workspaceId,
      platform: platformFilter,
      filter: segmentFilter,
      format: 'csv',
      ...(search.trim() ? { search: search.trim() } : {}),
    });
    window.open(`/api/automation/contacts?${qs.toString()}`, '_blank');
  };

  const addWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/automation/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          name: hookName,
          target_type: 'webhook',
          url: hookUrl,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setCreatedSecret(data.signingSecret || null);
        setHookName('');
        setHookUrl('');
        onToast('Webhook destination added!');
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to add webhook', 'error');
      }
    } catch {
      onToast('Network error adding webhook', 'error');
    }
  };

  const sendTestWebhook = async () => {
    try {
      const res = await fetch('/api/automation/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, action: 'test' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onToast(`Test event dispatched: ${data.delivered} delivered, ${data.failed} failed`);
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to dispatch test event', 'error');
      }
    } catch {
      onToast('Network error dispatching test event', 'error');
    }
  };

  const deleteWebhook = async (id: string) => {
    try {
      const res = await fetch(`/api/automation/webhooks?workspaceId=${encodeURIComponent(workspaceId)}&id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onToast('Webhook removed');
        loadContacts();
      } else {
        onToast(data?.error || 'Failed to remove webhook', 'error');
      }
    } catch {
      onToast('Network error removing webhook', 'error');
    }
  };

  const formatHandle = (c: any) => {
    const rawUser = String(c?.username || '').replace(/^@/, '').trim();
    if (rawUser && !/^\d+$/.test(rawUser)) return `@${rawUser}`;
    const idStr = String(c?.platform_user_id || '');
    const prefix = c?.platform === 'facebook' ? 'FB' : c?.platform === 'threads' ? 'Threads' : 'IG';
    return idStr ? `${prefix} User #${idStr.slice(-6)}` : 'Unknown Contact';
  };

  const getInitials = (c: any) => {
    const label = formatHandle(c).replace(/^@/, '');
    return label.slice(0, 2).toUpperCase() || 'LD';
  };

  return (
    <div className="cl-root">
      {/* Header / Section Toolbar */}
      <div className={embedded ? 'cl-subbar' : 'cl-header'}>
        <div>
          {embedded ? (
            <h4 className="cl-subbar-title">Captured Leads</h4>
          ) : (
            <h3 className="cl-header-title un-editorial-font">Captured Leads</h3>
          )}
          <p className="cl-subbar-desc">
            Contacts who interacted with your campaigns or shared their email or phone.
          </p>
        </div>
        <div className="cl-subbar-actions">
          <button type="button" className="cl-btn-secondary" onClick={() => setShowAddContact((v) => !v)}>
            {showAddContact ? 'Close Form' : '+ Add Contact'}
          </button>
          <button type="button" className="cl-btn-secondary" onClick={() => setShowWebhooks((v) => !v)}>
            {showWebhooks ? 'Hide Webhooks' : `Webhooks (${webhooks.length})`}
          </button>
          <button type="button" className="cl-btn-primary" onClick={exportCsv}>
            Export CSV
          </button>
        </div>
      </div>

      {/* Unified 5-Column KPI Strip */}
      <div className="cl-kpi-strip">
        {[
          { label: 'Total Contacts', value: stats.total, color: '#3D2B1F' },
          { label: 'Verified Emails', value: stats.withEmail, color: '#047857' },
          { label: 'WhatsApp / Phones', value: stats.withPhone, color: '#1D4ED8' },
          { label: 'VIP Creators', value: stats.vip, color: '#92400E' },
          { label: 'Hot Intent (60+)', value: stats.hot, color: '#9F3C16' },
        ].map((item) => (
          <div key={item.label} className="cl-kpi-cell">
            <div className="cl-kpi-label">{item.label}</div>
            <div className="cl-kpi-value" style={{ color: item.color }}>{item.value}</div>
          </div>
        ))}
      </div>

      {/* Manual Add Contact Studio */}
      {showAddContact && (
        <form className="cl-studio-card" onSubmit={addContact}>
          <div className="cl-studio-head">
            <div>
              <h4 className="cl-studio-title un-editorial-font">Add Consented Contact</h4>
              <p className="cl-studio-sub">Manually add a contact with explicit permission.</p>
            </div>
            <button type="button" className="cl-btn-secondary" onClick={() => setShowAddContact(false)}>Cancel</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 10, alignItems: 'flex-end' }}>
            <div>
              <label className="un-label" htmlFor={`${uid}-cplat`}>Channel</label>
              <UnoolSelect
                id={`${uid}-cplat`}
                value={newPlatform}
                onValueChange={(next) => setNewPlatform(next as 'instagram' | 'facebook' | 'threads')}
                searchable={false}
                size="md"
                options={[
                  { value: 'instagram', label: 'Instagram' },
                  { value: 'facebook', label: 'Facebook' },
                  { value: 'threads', label: 'Threads' },
                ]}
              />
            </div>
            <div>
              <label className="un-label" htmlFor={`${uid}-cuser`}>Handle</label>
              <input id={`${uid}-cuser`} className="un-input" placeholder="@username" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} />
            </div>
            <div>
              <label className="un-label" htmlFor={`${uid}-cemail`}>Email</label>
              <input id={`${uid}-cemail`} type="email" className="un-input" placeholder="lead@example.com" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
            </div>
            <div>
              <label className="un-label" htmlFor={`${uid}-cphone`}>Phone / WhatsApp</label>
              <input id={`${uid}-cphone`} className="un-input" placeholder="+91 9876543210" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
            </div>
            <div>
              <label className="un-label" htmlFor={`${uid}-ctags`}>Tags (comma-separated)</label>
              <input id={`${uid}-ctags`} className="un-input" placeholder="buyer, waitlist" value={newTags} onChange={(e) => setNewTags(e.target.value)} />
            </div>
            <button type="submit" className="cl-btn-primary" style={{ height: 42 }} disabled={addingContact}>
              {addingContact ? 'Saving...' : 'Save Contact'}
            </button>
          </div>
        </form>
      )}

      {/* Outbound HMAC Webhooks Studio */}
      {showWebhooks && (
        <div className="cl-studio-card">
          <div className="cl-studio-head">
            <div>
              <h4 className="cl-studio-title un-editorial-font">Outbound Webhooks</h4>
              <p className="cl-studio-sub">Send signed lead events to Zapier, Make, n8n, or your CRM.</p>
            </div>
            <button type="button" className="cl-btn-secondary" onClick={sendTestWebhook}>Send Test Event</button>
          </div>
          <form onSubmit={addWebhook} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 14 }}>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label className="un-label" htmlFor={`${uid}-hname`}>Name</label>
              <input id={`${uid}-hname`} required className="un-input" value={hookName} onChange={(e) => setHookName(e.target.value)} placeholder="e.g. HubSpot via Zapier" />
            </div>
            <div style={{ flex: 2, minWidth: 220 }}>
              <label className="un-label" htmlFor={`${uid}-hurl`}>Endpoint URL (https://)</label>
              <input id={`${uid}-hurl`} type="url" required className="un-input" value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} placeholder="https://hooks.zapier.com/..." />
            </div>
            <button type="submit" className="cl-btn-primary" style={{ height: 42 }}>Add Webhook</button>
          </form>

          {createdSecret && (
            <div role="status" aria-live="polite" style={{ padding: '10px 14px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0', fontSize: 12.5, marginBottom: 12 }}>
              <strong>Signing Secret (save once — sent via <code>X-Unool-Signature</code>):</strong> <code>{createdSecret}</code>
            </div>
          )}

          {webhooks.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {webhooks.map((w) => (
                <div key={w.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 13px', borderRadius: 11, background: '#FAF7F2', border: '1px solid #ECE3D6', fontSize: 12.5, gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <strong>{w.name}</strong> — <code>{w.url}</code>
                    {w.last_status_code ? <span style={{ marginLeft: 8, color: w.last_status_code < 300 ? '#047857' : '#B91C1C' }}>Last HTTP {w.last_status_code}</span> : null}
                  </div>
                  <button type="button" className="cl-btn-secondary" style={{ padding: '4px 10px', fontSize: 11.5 }} onClick={() => deleteWebhook(w.id)}>Remove</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Unified CRM Directory Card */}
      <div className="cl-directory-shell">
        <div role="search" className="cl-directory-bar">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 280px', alignItems: 'center' }}>
            <label htmlFor={`${uid}-search`} className="sr-only">Search leads by handle, email, phone, or tag</label>
            <input
              id={`${uid}-search`}
              type="search"
              className="un-input"
              style={{ maxWidth: 270, background: '#FFFFFF', padding: '8px 12px', fontSize: 12.5 }}
              placeholder="Search @handle, email, phone, tag..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <UnoolSelect
              aria-label="Filter by platform"
              value={platformFilter}
              onValueChange={setPlatformFilter}
              variant="pill"
              size="sm"
              searchable={false}
              options={[
                { value: 'all', label: 'All Channels' },
                { value: 'instagram', label: 'Instagram' },
                { value: 'facebook', label: 'Facebook' },
                { value: 'threads', label: 'Threads' },
              ]}
            />
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {[
              { id: 'all', label: 'All' },
              { id: 'leads', label: 'Emails / Phones' },
              { id: 'hot', label: 'Hot 60+' },
              { id: 'vip', label: 'VIPs' },
              { id: 'paused', label: 'AI Paused' },
            ].map((pill) => (
              <button
                key={pill.id}
                type="button"
                aria-pressed={segmentFilter === pill.id}
                onClick={() => setSegmentFilter(pill.id)}
                className={`cl-filter-pill ${segmentFilter === pill.id ? 'active' : ''}`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        <div tabIndex={0} role="region" aria-labelledby={`${uid}-caption`} className="cl-table-scroll">
          <table className="cl-table">
            <caption id={`${uid}-caption`} className="sr-only">
              Audience Vault consented leads directory
            </caption>
            <thead>
              <tr>
                <th scope="col">Contact</th>
                <th scope="col">Lead Info</th>
                <th scope="col">Intent</th>
                <th scope="col">Activity</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={5} style={{ padding: 34, textAlign: 'center', color: '#6B5641' }}>Loading Audience Vault...</td></tr>
              ) : contacts.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ padding: 38, textAlign: 'center', color: '#6B5641' }}>
                    No contacts yet. As followers interact with your campaigns or share their email/phone, they appear here automatically.
                  </td>
                </tr>
              ) : (
                contacts.map((c) => {
                  const aiPaused = Boolean(c.ai_paused_until && Date.parse(c.ai_paused_until) > Date.now());
                  const score = Number(c.intent_score || 0);
                  const tags: string[] = Array.isArray(c.tags) ? c.tags : [];
                  return (
                    <tr key={c.id}>
                      <th scope="row" style={{ fontWeight: 600, color: '#3D2B1F', textAlign: 'left' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span className="cl-avatar" aria-hidden="true">
                            {c.profile_pic_url ? (
                              <img src={c.profile_pic_url} alt="" />
                            ) : (
                              getInitials(c)
                            )}
                          </span>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span title={c.platform_user_id ? `ID: ${c.platform_user_id}` : undefined}>
                                {formatHandle(c)}
                              </span>
                              {c.is_vip && <span className="cl-pill surface" style={{ color: '#92400E', background: '#FEF3C7', borderColor: '#F3D999', padding: '1px 7px', fontSize: 10 }}>VIP</span>}
                              {c.opted_out && <span className="cl-pill" style={{ background: '#FEE2E2', color: '#B91C1C', padding: '1px 7px', fontSize: 10 }}>Opted Out</span>}
                              {aiPaused && <span className="cl-pill feature" style={{ padding: '1px 7px', fontSize: 10 }}>AI Paused</span>}
                            </div>
                            <div style={{ fontSize: 11, color: '#6B5641', fontWeight: 500, marginTop: 1 }}>
                              {c.platform}{c.follower_count ? ` · ${c.follower_count.toLocaleString()} followers` : ''}
                              {c.is_following_business === true ? ' · Following' : ''}
                            </div>
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4, alignItems: 'center' }}>
                              {tags.map((t) => (
                                <span
                                  key={t}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    fontSize: 10.5,
                                    padding: '1px 7px',
                                    borderRadius: 9999,
                                    background: '#FAF4E8',
                                    color: '#5D4330',
                                    border: '1px solid #E5DBCB',
                                  }}
                                >
                                  {t}
                                  <button
                                    type="button"
                                    aria-label={`Remove tag ${t}`}
                                    onClick={() => updateTags(c, tags.filter((x) => x !== t))}
                                    style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: '#6B5641', fontSize: 11, lineHeight: 1 }}
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                              {tagInputContactId === c.id ? (
                                <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                                  <input
                                    type="text"
                                    aria-label="New tag name"
                                    className="un-input"
                                    style={{ width: 90, padding: '2px 6px', fontSize: 11, height: 22 }}
                                    value={tagDraft}
                                    placeholder="tag..."
                                    autoFocus
                                    onChange={(e) => setTagDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        const next = tagDraft.trim();
                                        if (next) updateTags(c, Array.from(new Set([...tags, next])));
                                      } else if (e.key === 'Escape') {
                                        setTagInputContactId(null);
                                        setTagDraft('');
                                      }
                                    }}
                                  />
                                  <button
                                    type="button"
                                    className="cl-btn-ghost"
                                    style={{ padding: '1px 7px', fontSize: 10.5 }}
                                    onClick={() => {
                                      const next = tagDraft.trim();
                                      if (next) updateTags(c, Array.from(new Set([...tags, next])));
                                      else setTagInputContactId(null);
                                    }}
                                  >
                                    Save
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTagInputContactId(c.id);
                                    setTagDraft('');
                                  }}
                                  style={{
                                    fontSize: 10,
                                    padding: '1px 7px',
                                    borderRadius: 9999,
                                    border: '1px dashed #D5C8B5',
                                    background: 'transparent',
                                    color: '#6B5641',
                                    cursor: 'pointer',
                                  }}
                                >
                                  + Tag
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </th>
                      <td>
                        {c.email && <div style={{ color: '#047857', fontWeight: 600 }}>{c.email}</div>}
                        {c.phone && <div style={{ color: '#1D4ED8', fontWeight: 600 }}>{c.phone}</div>}
                        {!c.email && !c.phone && <span style={{ color: '#846E57', fontSize: 12 }}>No email/phone yet</span>}
                        {c.consent_at && <div style={{ fontSize: 10.5, color: '#6B5641' }}>Opt-in: {new Date(c.consent_at).toLocaleDateString()}</div>}
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <strong style={{ color: score >= 70 ? '#047857' : score >= 45 ? '#9F3C16' : '#5D4330', fontVariantNumeric: 'tabular-nums' }}>{score}</strong>
                          <div style={{ width: 64, height: 6, borderRadius: 9999, background: '#EDE5D8', overflow: 'hidden' }}>
                            <div style={{ width: `${Math.min(100, score)}%`, height: '100%', background: score >= 70 ? '#10B981' : score >= 45 ? '#C85A32' : '#B8A996' }} />
                          </div>
                        </div>
                      </td>
                      <td style={{ fontSize: 12, color: '#6B5641', whiteSpace: 'nowrap' }}>
                        {c.total_comments || 0} cmts · {c.total_dms || 0} DMs · {c.total_clicks || 0} clicks
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                          <button type="button" className="cl-btn-secondary" style={{ padding: '4.5px 9px', fontSize: 11.5 }} onClick={() => toggleVip(c)}>
                            {c.is_vip ? 'Unmark VIP' : 'VIP'}
                          </button>
                          <button type="button" className="cl-btn-secondary" style={{ padding: '4.5px 9px', fontSize: 11.5 }} onClick={() => toggleAiPause(c)}>
                            {aiPaused ? 'Resume AI' : 'Pause AI 24h'}
                          </button>
                          {confirmEraseId === c.id ? (
                            <>
                              <button
                                type="button"
                                className="cl-btn-secondary danger"
                                style={{ padding: '4.5px 9px', fontSize: 11.5, fontWeight: 700 }}
                                onClick={() => eraseContact(c)}
                              >
                                Confirm Erase
                              </button>
                              <button type="button" className="cl-btn-secondary" style={{ padding: '4.5px 8px', fontSize: 11.5 }} onClick={() => setConfirmEraseId(null)}>
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button type="button" className="cl-btn-secondary danger" style={{ padding: '4.5px 9px', fontSize: 11.5 }} onClick={() => setConfirmEraseId(c.id)}>
                              Erase
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
