'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { UnoolSelect } from '@/components/ui/unool-select';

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
          <UnoolSelect
            value={period}
            onValueChange={setPeriod}
            aria-label="Summary period"
            variant="pill"
            size="sm"
            searchable={false}
            options={[
              { value: '1h', label: 'Last 1 Hour' },
              { value: '24h', label: 'Last 24 Hours' },
              { value: '7d', label: 'Last 7 Days' },
            ]}
          />
          <UnoolSelect
            value={channelId}
            onValueChange={setChannelId}
            aria-label="Target Discord channel"
            variant="pill"
            size="sm"
            searchPlaceholder="Filter channels…"
            placeholder="Select channel…"
            options={availableChannels.map((c) => ({ value: c.id, label: `#${c.name}` }))}
          />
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
            {insights.map((ins) => {
              const data = (ins.structured_data && typeof ins.structured_data === 'object') ? ins.structured_data : {};
              const modHighlights = data.moderationHighlights;
              const byCategory: Record<string, number> = modHighlights?.byCategory || {};
              const recurringIssues: any[] = Array.isArray(data.recurringIssues) ? data.recurringIssues : [];
              const urgentDiscussions: string[] = Array.isArray(data.urgentDiscussions) ? data.urgentDiscussions : [];
              const faqRecommendations: string[] = Array.isArray(data.faqRecommendations) ? data.faqRecommendations : [];
              const topics: string[] = Array.isArray(data.topics) ? data.topics : [];
              const importantQuestions: string[] = Array.isArray(data.importantQuestions) ? data.importantQuestions : [];
              const unresolvedIssues: string[] = Array.isArray(data.unresolvedIssues) ? data.unresolvedIssues : [];
              const flagTotal = Number(modHighlights?.totalFlags ?? data.moderationFlagCount ?? 0);
              const flagPending = Number(modHighlights?.pendingFlags ?? 0);

              return (
                <div key={ins.id} style={{ padding: 12, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <strong style={{ fontSize: 13.5, color: '#3D2B1F' }}>{ins.title}</strong>
                    <span style={{ fontSize: 11.5, color: '#8B7355' }}>{ins.insight_type} · {ins.message_count} msgs</span>
                  </div>
                  <div style={{ fontSize: 13, color: '#3D2B1F', whiteSpace: 'pre-wrap' }}>{ins.summary}</div>

                  {flagTotal > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#FEF3C7', color: '#92400E' }}>
                        {flagTotal} flag(s){flagPending > 0 ? ` · ${flagPending} pending` : ''}
                      </span>
                      {Object.entries(byCategory).map(([cat, count]) => (
                        <span key={cat} style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: '#F3ECE0', color: '#6E5A47' }}>
                          {cat.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}: {count}
                        </span>
                      ))}
                    </div>
                  )}

                  {recurringIssues.length > 0 && (
                    <div style={{ background: '#FFFDF9', border: '1px solid #E8DFD0', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: '#3D2B1F' }}>Recurring Issues</div>
                      {recurringIssues.map((issue, idx) => (
                        <div key={`${ins.id}-issue-${idx}`} style={{ fontSize: 12.5, color: '#3D2B1F', borderTop: idx > 0 ? '1px solid #F3ECE0' : 'none', paddingTop: idx > 0 ? 6 : 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong>{issue.title}</strong>
                            <span style={{ fontSize: 10.5, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: '#FFEDD5', color: '#C2410C' }}>
                              {issue.reportCount} report{issue.reportCount === 1 ? '' : 's'}
                            </span>
                          </div>
                          {Array.isArray(issue.symptoms) && issue.symptoms.length > 0 && (
                            <ul style={{ margin: '4px 0 0 18px', padding: 0, fontSize: 12, color: '#6B5744' }}>
                              {issue.symptoms.map((sym: string, sIdx: number) => (
                                <li key={sIdx}>{sym}</li>
                              ))}
                            </ul>
                          )}
                          {issue.suggestedModeratorResponse && (
                            <div style={{ fontSize: 12, color: '#4B5563', marginTop: 4 }}>
                              <strong>Suggested Action:</strong> {issue.suggestedModeratorResponse}
                            </div>
                          )}
                          {Array.isArray(issue.messageLinks) && issue.messageLinks.length > 0 && (
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                              {issue.messageLinks.map((url: string, lIdx: number) => (
                                <a key={lIdx} href={url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11.5, color: '#4338CA', fontWeight: 600 }}>
                                  Jump #{lIdx + 1}
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {urgentDiscussions.length > 0 && (
                    <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: 10 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: '#B91C1C', marginBottom: 4 }}>Urgent Discussions</div>
                      <ul style={{ margin: '0 0 0 18px', padding: 0, fontSize: 12, color: '#7F1D1D', display: 'flex', flexDirection: 'column', gap: 2 }}>
                        {urgentDiscussions.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {faqRecommendations.length > 0 && (
                    <div style={{ background: '#EEF2FF', border: '1px solid #C7D2FE', borderRadius: 8, padding: 10 }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: '#3730A3', marginBottom: 4 }}>FAQ Recommendations</div>
                      <ul style={{ margin: '0 0 0 18px', padding: 0, fontSize: 12, color: '#312E81', display: 'flex', flexDirection: 'column', gap: 2 }}>
                        {faqRecommendations.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {topics.length > 0 && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: '#6B5744' }}>Topics:</span>
                      {topics.map((t, idx) => (
                        <span key={idx} style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: '#F3ECE0', color: '#3D2B1F' }}>
                          {t}
                        </span>
                      ))}
                    </div>
                  )}

                  {importantQuestions.length > 0 && (
                    <div style={{ fontSize: 12, color: '#4B5563' }}>
                      <strong>Key Questions:</strong> {importantQuestions.join(' · ')}
                    </div>
                  )}

                  {unresolvedIssues.length > 0 && (
                    <div style={{ fontSize: 12, color: '#92400E' }}>
                      <strong>Unresolved:</strong> {unresolvedIssues.join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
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
