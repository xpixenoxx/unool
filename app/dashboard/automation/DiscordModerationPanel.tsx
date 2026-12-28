'use client';

import React, { useCallback, useEffect, useState } from 'react';

interface Props {
  workspaceId: string;
  guildId: string;
  availableChannels: Array<{ id: string; name: string }>;
}

const SEVERITY_COLORS: Record<string, { bg: string; text: string }> = {
  low: { bg: '#EEF2FF', text: '#3730A3' },
  medium: { bg: '#FEF3C7', text: '#92400E' },
  high: { bg: '#FFEDD5', text: '#C2410C' },
  critical: { bg: '#FEE2E2', text: '#B91C1C' },
};

export default function DiscordModerationPanel({ workspaceId, guildId, availableChannels }: Props) {
  const [events, setEvents] = useState<any[]>([]);
  const [stats, setStats] = useState({ totalFlagged: 0, pendingReviews: 0, resolvedCases: 0, byCategory: {} as Record<string, number> });
  const [channelId, setChannelId] = useState('all');
  const [severity, setSeverity] = useState('all');
  const [status, setStatus] = useState('pending');
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ workspaceId, guildId, channelId, severity, status });
      const res = await fetch(`/api/discord/ai/moderation?${qs.toString()}`, { cache: 'no-store' });
      const data = await res.json();
      if (data.ok) {
        setEvents(data.events || []);
        setStats(data.stats || { totalFlagged: 0, pendingReviews: 0, resolvedCases: 0, byCategory: {} });
      }
    } finally {
      setLoading(false);
    }
  }, [workspaceId, guildId, channelId, severity, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (eventId: string, action: 'approve_delete' | 'reject' | 'dismiss' | 'resolve') => {
    const res = await fetch('/api/discord/ai/moderation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, guildId, eventId, action }),
    });
    const data = await res.json();
    if (data.ok) {
      setConfirmDeleteId(null);
      setNotice(action === 'approve_delete' ? 'Message deleted on Discord and marked resolved.' : `Marked as ${action}.`);
      setTimeout(() => setNotice(null), 4000);
      await load();
    } else {
      setNotice(data.error || 'Moderation action failed');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {notice && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0', color: '#047857', fontSize: 13, fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <div className="un-card" style={{ padding: 14, background: '#FFFDF9' }}>
          <div style={{ fontSize: 11.5, color: '#8B7355', fontWeight: 700 }}>Total Flagged</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#3D2B1F' }}>{stats.totalFlagged}</div>
        </div>
        <div className="un-card" style={{ padding: 14, background: '#FFFDF9' }}>
          <div style={{ fontSize: 11.5, color: '#8B7355', fontWeight: 700 }}>Pending Reviews</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#B45309' }}>{stats.pendingReviews}</div>
        </div>
        <div className="un-card" style={{ padding: 14, background: '#FFFDF9' }}>
          <div style={{ fontSize: 11.5, color: '#8B7355', fontWeight: 700 }}>Resolved Cases</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#047857' }}>{stats.resolvedCases}</div>
        </div>
      </div>

      {/* Filters */}
      <div className="un-card" style={{ padding: 14, background: '#FFFDF9', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <select className="un-input" style={{ width: 'auto' }} value={channelId} onChange={(e) => setChannelId(e.target.value)}>
          <option value="all">All Channels</option>
          {availableChannels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
        </select>
        <select className="un-input" style={{ width: 'auto' }} value={severity} onChange={(e) => setSeverity(e.target.value)}>
          <option value="all">All Severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <select className="un-input" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="pending">Pending Review</option>
          <option value="all">All Statuses</option>
          <option value="approved_deleted">Deleted</option>
          <option value="dismissed">Dismissed</option>
          <option value="rejected">Rejected</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>

      {/* Queue */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 12 }}>
          Moderation Review Queue (No automatic ban/kick/timeout)
        </div>
        {loading ? (
          <div style={{ color: '#8B7355', fontSize: 13 }}>Loading moderation events...</div>
        ) : events.length === 0 ? (
          <div style={{ color: '#8B7355', fontSize: 13 }}>No moderation flags match the selected filters.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {events.map((ev) => {
              const sevStyle = SEVERITY_COLORS[ev.severity] || SEVERITY_COLORS.low;
              return (
                <div key={ev.id} style={{ padding: 12, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: sevStyle.bg, color: sevStyle.text }}>
                        {ev.severity.toUpperCase()}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 700, color: '#3D2B1F' }}>{ev.violation_category}</span>
                      <span style={{ fontSize: 11.5, color: '#8B7355' }}>@{ev.author_username || 'member'}</span>
                    </div>
                    <span style={{ fontSize: 11.5, color: '#6B5744', fontWeight: 600 }}>{ev.review_status}</span>
                  </div>
                  <div style={{ padding: 8, borderRadius: 8, background: '#FFFDF9', border: '1px solid #E8DFD0', fontSize: 13, color: '#3D2B1F', marginBottom: 6 }}>
                    {ev.original_message}
                  </div>
                  <div style={{ fontSize: 12, color: '#6B5744', marginBottom: 8 }}>
                    <strong>Rule:</strong> {ev.matched_rule || 'Community safety'} · <strong>Reason:</strong> {ev.ai_explanation}
                    {ev.message_jump_url && (
                      <>
                        {' · '}
                        <a href={ev.message_jump_url} target="_blank" rel="noopener noreferrer" style={{ color: '#4338CA' }}>Jump to message</a>
                      </>
                    )}
                  </div>
                  {ev.review_status === 'pending' && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {confirmDeleteId === ev.id ? (
                        <>
                          <button type="button" className="un-btn" style={{ background: '#DC2626', color: '#FFF' }} onClick={() => void act(ev.id, 'approve_delete')}>Confirm Delete on Discord</button>
                          <button type="button" className="un-btn un-btn-secondary" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="un-btn" style={{ background: '#FEE2E2', color: '#B91C1C', border: '1px solid #FECACA' }} onClick={() => setConfirmDeleteId(ev.id)}>Approve Delete</button>
                          <button type="button" className="un-btn un-btn-secondary" onClick={() => void act(ev.id, 'reject')}>Reject Flag</button>
                          <button type="button" className="un-btn un-btn-secondary" onClick={() => void act(ev.id, 'dismiss')}>Dismiss</button>
                          <button type="button" className="un-btn un-btn-primary" onClick={() => void act(ev.id, 'resolve')}>Mark Resolved</button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
