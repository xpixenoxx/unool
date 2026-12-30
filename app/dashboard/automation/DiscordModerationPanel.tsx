'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { UnoolSelect } from '@/components/ui/unool-select';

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

function getStatusMeta(ev: any): { label: string; bg: string; text: string } {
  const decision = String(ev.moderator_decision || '');
  if (ev.suggested_action === 'auto_deleted' && ev.review_status === 'approved_deleted') {
    return { label: 'Auto-Deleted', bg: '#FEE2E2', text: '#B91C1C' };
  }
  if (ev.review_status === 'pending') {
    return { label: 'Flagged', bg: '#FEF3C7', text: '#92400E' };
  }
  if (decision.startsWith('unblocked_and_replied')) {
    return { label: 'Unblocked & Replied', bg: '#ECFDF5', text: '#047857' };
  }
  if (ev.review_status === 'rejected') {
    return { label: 'Unblocked', bg: '#ECFDF5', text: '#047857' };
  }
  if (ev.review_status === 'approved_deleted') {
    return { label: 'Deleted', bg: '#FEE2E2', text: '#B91C1C' };
  }
  return { label: 'Confirmed Block', bg: '#F3ECE0', text: '#6E5A47' };
}

export default function DiscordModerationPanel({ workspaceId, guildId, availableChannels }: Props) {
  const [events, setEvents] = useState<any[]>([]);
  const [stats, setStats] = useState({
    totalFlagged: 0,
    pendingReviews: 0,
    autoDeletedCount: 0,
    resolvedCases: 0,
    byCategory: {} as Record<string, number>,
  });
  const [channelId, setChannelId] = useState('all');
  const [severity, setSeverity] = useState('all');
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [replyingEventId, setReplyingEventId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [draftingEventId, setDraftingEventId] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ workspaceId, guildId, channelId, severity, status });
      const res = await fetch(`/api/discord/ai/moderation?${qs.toString()}`, { cache: 'no-store' });
      const data = await res.json();
      if (data.ok) {
        setEvents(data.events || []);
        setStats(
          data.stats || {
            totalFlagged: 0,
            pendingReviews: 0,
            autoDeletedCount: 0,
            resolvedCases: 0,
            byCategory: {},
          }
        );
      }
    } finally {
      setLoading(false);
    }
  }, [workspaceId, guildId, channelId, severity, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (
    eventId: string,
    action: 'approve_delete' | 'reject' | 'dismiss' | 'resolve' | 'unblock' | 'unblock_and_reply',
    reply?: string
  ) => {
    setSubmittingId(eventId);
    try {
      const res = await fetch('/api/discord/ai/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          guildId,
          eventId,
          action,
          ...(reply !== undefined ? { replyText: reply } : {}),
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setConfirmDeleteId(null);
        setReplyingEventId(null);
        setReplyText('');
        setNotice(
          action === 'approve_delete'
            ? 'Message deleted on Discord and marked resolved.'
            : action === 'unblock_and_reply'
              ? 'Unblocked and replied on Discord.'
              : action === 'unblock'
                ? 'Marked as unblocked.'
                : `Marked as ${action}.`
        );
        setTimeout(() => setNotice(null), 4000);
        await load();
      } else {
        setNotice(data.error || 'Moderation action failed');
      }
    } finally {
      setSubmittingId(null);
    }
  };

  const draftReply = async (eventId: string) => {
    setDraftingEventId(eventId);
    try {
      const res = await fetch('/api/discord/ai/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, guildId, eventId, action: 'draft_reply' }),
      });
      const data = await res.json();
      if (data.ok && typeof data.draft === 'string') {
        setReplyingEventId(eventId);
        setReplyText(data.draft);
      } else {
        setNotice(data.error || 'Could not draft reply');
      }
    } finally {
      setDraftingEventId(null);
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
          <div style={{ fontSize: 11.5, color: '#8B7355', fontWeight: 700 }}>Auto-Deleted</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#B91C1C' }}>{stats.autoDeletedCount ?? 0}</div>
        </div>
        <div className="un-card" style={{ padding: 14, background: '#FFFDF9' }}>
          <div style={{ fontSize: 11.5, color: '#8B7355', fontWeight: 700 }}>Resolved Cases</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: '#047857' }}>{stats.resolvedCases}</div>
        </div>
      </div>

      {/* Filters */}
      <div className="un-card" style={{ padding: 14, background: '#FFFDF9', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <UnoolSelect
          value={channelId}
          onValueChange={setChannelId}
          aria-label="Filter by channel"
          variant="pill"
          size="sm"
          searchPlaceholder="Filter channels…"
          options={[
            { value: 'all', label: 'All Channels' },
            ...availableChannels.map((c) => ({ value: c.id, label: `#${c.name}` })),
          ]}
        />
        <UnoolSelect
          value={severity}
          onValueChange={setSeverity}
          aria-label="Filter by severity"
          variant="pill"
          size="sm"
          searchable={false}
          options={[
            { value: 'all', label: 'All Severities' },
            { value: 'critical', label: 'Critical' },
            { value: 'high', label: 'High' },
            { value: 'medium', label: 'Medium' },
            { value: 'low', label: 'Low' },
          ]}
        />
        <UnoolSelect
          value={status}
          onValueChange={setStatus}
          aria-label="Filter by status"
          variant="pill"
          size="sm"
          searchable={false}
          options={[
            { value: 'all', label: 'All Statuses' },
            { value: 'pending', label: 'Pending Review' },
            { value: 'approved_deleted', label: 'Auto-Deleted / Deleted' },
            { value: 'rejected', label: 'Unblocked' },
            { value: 'dismissed', label: 'Dismissed' },
            { value: 'resolved', label: 'Resolved / Replied' },
          ]}
        />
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
              const statusMeta = getStatusMeta(ev);
              const isAutoDeleted = ev.suggested_action === 'auto_deleted';
              const isFlaggedPending = ev.review_status === 'pending' && !isAutoDeleted;
              const decisionStr = String(ev.moderator_decision || '');
              const sentReply = decisionStr.startsWith('unblocked_and_replied:')
                ? decisionStr.replace(/^unblocked_and_replied:\s*/, '')
                : null;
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
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 999, background: statusMeta.bg, color: statusMeta.text }}>
                      {statusMeta.label}
                    </span>
                  </div>
                  <div style={{ padding: 8, borderRadius: 8, background: '#FFFDF9', border: '1px solid #E8DFD0', fontSize: 13, color: '#3D2B1F', marginBottom: 6 }}>
                    {ev.original_message}
                  </div>
                  <div style={{ fontSize: 12, color: '#6B5744', marginBottom: 8 }}>
                    <strong>Rule:</strong> {ev.matched_rule || 'Community safety'} · <strong>Reason:</strong> {ev.ai_explanation}
                    {!isAutoDeleted && ev.message_jump_url && (
                      <>
                        {' · '}
                        <a href={ev.message_jump_url} target="_blank" rel="noopener noreferrer" style={{ color: '#4338CA' }}>Jump to message</a>
                      </>
                    )}
                  </div>
                  {sentReply && (
                    <div style={{ fontSize: 12, color: '#065F46', background: '#ECFDF5', border: '1px solid #A7F3D0', padding: '7px 10px', borderRadius: 8, marginBottom: 8 }}>
                      <strong>Sent Reply:</strong> {sentReply}
                    </div>
                  )}
                  {isFlaggedPending && (
                    replyingEventId === ev.id ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <textarea
                          className="un-input"
                          rows={3}
                          placeholder="Write your reply to this flagged Discord message..."
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                        />
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="un-btn un-btn-primary"
                            disabled={submittingId === ev.id || !replyText.trim()}
                            onClick={() => void act(ev.id, 'unblock_and_reply', replyText.trim())}
                          >
                            {submittingId === ev.id ? 'Sending...' : 'Send Reply & Unblock'}
                          </button>
                          <button
                            type="button"
                            className="un-btn un-btn-secondary"
                            disabled={draftingEventId === ev.id}
                            onClick={() => void draftReply(ev.id)}
                          >
                            {draftingEventId === ev.id ? 'Drafting...' : 'Draft AI Reply'}
                          </button>
                          <button
                            type="button"
                            className="un-btn un-btn-secondary"
                            onClick={() => { setReplyingEventId(null); setReplyText(''); }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : confirmDeleteId === ev.id ? (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="un-btn" style={{ background: '#DC2626', color: '#FFF' }} disabled={submittingId === ev.id} onClick={() => void act(ev.id, 'approve_delete')}>Confirm Delete on Discord</button>
                        <button type="button" className="un-btn un-btn-secondary" onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="un-btn un-btn-primary" onClick={() => { setReplyingEventId(ev.id); setReplyText(''); setConfirmDeleteId(null); }}>Unblock &amp; Reply</button>
                        <button type="button" className="un-btn un-btn-secondary" disabled={submittingId === ev.id} onClick={() => void act(ev.id, 'unblock')}>Unblock Only</button>
                        <button type="button" className="un-btn" style={{ background: '#FEE2E2', color: '#B91C1C', border: '1px solid #FECACA' }} onClick={() => setConfirmDeleteId(ev.id)}>Delete on Discord</button>
                        <button type="button" className="un-btn un-btn-secondary" disabled={submittingId === ev.id} onClick={() => void act(ev.id, 'resolve')}>Confirm Block</button>
                      </div>
                    )
                  )}
                  {isAutoDeleted && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11.5, color: '#8B7355' }}>
                        Auto-deleted on Discord — logged here for human review.
                      </span>
                      {ev.review_status === 'approved_deleted' && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button type="button" className="un-btn un-btn-secondary" disabled={submittingId === ev.id} onClick={() => void act(ev.id, 'unblock')}>Mark False Positive</button>
                          <button type="button" className="un-btn un-btn-secondary" disabled={submittingId === ev.id} onClick={() => void act(ev.id, 'resolve')}>Confirm Block</button>
                        </div>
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
