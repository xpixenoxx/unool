'use client';

import React, { useCallback, useEffect, useState } from 'react';

interface Props {
  workspaceId: string;
  guildId: string;
  availableChannels: Array<{ id: string; name: string }>;
}

export default function DiscordIntelligencePanel({ workspaceId, guildId, availableChannels }: Props) {
  const [insights, setInsights] = useState<any[]>([]);
  const [unanswered, setUnanswered] = useState<any[]>([]);
  const [channelId, setChannelId] = useState(availableChannels[0]?.id || '');
  const [period, setPeriod] = useState('24h');
  const [activeAction, setActiveAction] = useState<'channel_summary' | 'daily_digest' | 'trending' | 'moderator_report'>('channel_summary');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/discord/ai/intelligence?workspaceId=${encodeURIComponent(workspaceId)}&guildId=${encodeURIComponent(guildId)}`, { cache: 'no-store' });
    const data = await res.json();
    if (data.ok) {
      setInsights(data.insights || []);
      setUnanswered(data.unansweredQuestions || []);
    }
  }, [workspaceId, guildId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (action: string, extra?: Record<string, unknown>) => {
    if (
      action === 'channel_summary' ||
      action === 'daily_digest' ||
      action === 'trending' ||
      action === 'moderator_report'
    ) {
      setActiveAction(action);
    }
    setBusy(action);
    try {
      const res = await fetch('/api/discord/ai/intelligence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, guildId, action, period, ...extra }),
      });
      const data = await res.json();
      setNotice(data.ok ? 'Generated insight!' : data.error || 'Failed to generate');
      setTimeout(() => setNotice(null), 4000);
      await load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {notice && (
        <div style={{ padding: '10px 14px', borderRadius: 10, background: '#EEF2FF', border: '1px solid #C7D2FE', color: '#3730A3', fontSize: 13, fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* Generator Controls */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 10 }}>Generate Community Intelligence</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select className="un-input" style={{ width: 'auto' }} value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="1h">Last 1 Hour</option>
            <option value="24h">Last 24 Hours</option>
            <option value="7d">Last 7 Days</option>
          </select>
          <select className="un-input" style={{ width: 'auto' }} value={channelId} onChange={(e) => setChannelId(e.target.value)}>
            {availableChannels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
          </select>
          <button
            type="button"
            className={activeAction === 'channel_summary' ? 'un-btn un-btn-primary' : 'un-btn un-btn-secondary'}
            disabled={Boolean(busy) || !channelId}
            onClick={() => void runAction('channel_summary', { channelId, channelName: availableChannels.find((c) => c.id === channelId)?.name })}
          >
            {busy === 'channel_summary' ? 'Summarizing...' : 'Channel Summary'}
          </button>
          <button
            type="button"
            className={activeAction === 'daily_digest' ? 'un-btn un-btn-primary' : 'un-btn un-btn-secondary'}
            disabled={Boolean(busy)}
            onClick={() => void runAction('daily_digest')}
          >
            {busy === 'daily_digest' ? 'Generating...' : 'Daily Digest'}
          </button>
          <button
            type="button"
            className={activeAction === 'trending' ? 'un-btn un-btn-primary' : 'un-btn un-btn-secondary'}
            disabled={Boolean(busy)}
            onClick={() => void runAction('trending')}
          >
            {busy === 'trending' ? 'Analyzing...' : 'Trending Topics'}
          </button>
          <button
            type="button"
            className={activeAction === 'moderator_report' ? 'un-btn un-btn-primary' : 'un-btn un-btn-secondary'}
            disabled={Boolean(busy)}
            onClick={() => void runAction('moderator_report')}
          >
            {busy === 'moderator_report' ? 'Generating...' : 'Moderator Report'}
          </button>
        </div>
      </div>

      {/* Recent Insights */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 10 }}>Generated Reports &amp; Summaries ({insights.length})</div>
        {insights.length === 0 ? (
          <div style={{ color: '#8B7355', fontSize: 13 }}>No reports generated yet. Use the controls above to create one.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {insights.map((ins) => (
              <div key={ins.id} style={{ padding: 12, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                  <strong style={{ fontSize: 13.5, color: '#3D2B1F' }}>{ins.title}</strong>
                  <span style={{ fontSize: 11.5, color: '#8B7355' }}>{ins.insight_type} · {ins.message_count} msgs</span>
                </div>
                <div style={{ fontSize: 13, color: '#3D2B1F', whiteSpace: 'pre-wrap' }}>{ins.summary}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Unanswered Questions */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 10 }}>Unanswered Questions ({unanswered.length})</div>
        {unanswered.length === 0 ? (
          <div style={{ color: '#8B7355', fontSize: 13 }}>No tracked unanswered questions yet.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {unanswered.map((q) => (
              <div key={q.id} style={{ padding: 12, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                  <strong style={{ fontSize: 12.5, color: '#3D2B1F' }}>@{q.author_username || 'member'}</strong>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#4338CA' }}>{q.status}</span>
                </div>
                <div style={{ fontSize: 13, color: '#3D2B1F', marginBottom: 6 }}>{q.question_text}</div>
                {q.suggested_answer && (
                  <div style={{ fontSize: 12.5, color: '#4B5563', background: '#FFFDF9', padding: 8, borderRadius: 8, marginBottom: 6 }}>
                    <strong>Suggested Reply:</strong> {q.suggested_answer}
                  </div>
                )}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {q.message_jump_url && (
                    <a href={q.message_jump_url} target="_blank" rel="noopener noreferrer" className="un-btn un-btn-secondary" style={{ fontSize: 11.5, textDecoration: 'none' }}>Jump</a>
                  )}
                  {q.suggested_answer && (q.status === 'awaiting_response' || q.status === 'suggested_available') && (
                    <button type="button" className="un-btn un-btn-primary" style={{ fontSize: 11.5 }} onClick={() => void runAction('publish_unanswered_suggestion', { questionId: q.id })}>
                      Post Suggested Reply
                    </button>
                  )}
                  {(q.status === 'awaiting_response' || q.status === 'suggested_available') && (
                    <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 11.5 }} onClick={() => void runAction('resolve_unanswered', { questionId: q.id, status: 'resolved' })}>
                      Mark Resolved
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
