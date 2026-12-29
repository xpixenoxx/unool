'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

interface ChannelOption {
  id: string;
  name: string;
  kind?: string;
}

interface Props {
  workspaceId: string;
  guildId: string;
  guildName?: string | null;
  availableChannels: ChannelOption[];
}

const FEATURE_LABELS: Array<{ key: string; label: string; desc: string }> = [
  { key: 'auto_reply_enabled', label: 'AI Auto Reply', desc: 'Answer eligible member questions automatically' },
  { key: 'contextual_replies_enabled', label: 'Contextual Replies', desc: 'Read recent conversation & reply references before responding' },
  { key: 'faq_automation_enabled', label: 'FAQ Automation', desc: 'Match verified administrator FAQs with source links' },
  { key: 'moderation_enabled', label: 'AI Moderation', desc: 'Flag spam, scams, harassment, and rule violations for review' },
  { key: 'conversation_summaries_enabled', label: 'Conversation Summaries', desc: 'Enable on-demand channel summaries & daily digests' },
  { key: 'unanswered_detection_enabled', label: 'Unanswered Question Detection', desc: 'Track unresolved questions and detect human replies' },
  { key: 'community_assistant_enabled', label: 'Community Assistant (/ask)', desc: 'Answer member lookups from authorized server context' },
  { key: 'onboarding_enabled', label: 'Onboarding Assistant', desc: 'Welcome new members with rules, channels, and links' },
  { key: 'moderator_assistant_enabled', label: 'Moderator Assistant', desc: 'Surface recurring issues and FAQ recommendations' },
];

export default function DiscordAIAutomationPanel({ workspaceId, guildId, guildName, availableChannels }: Props) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const loadSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const [toast, setToast] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);
  const [serverConfig, setServerConfig] = useState<any>(null);
  const [channelConfigs, setChannelConfigs] = useState<any[]>([]);
  const [optOuts, setOptOuts] = useState<any[]>([]);
  const [responses, setResponses] = useState<any[]>([]);
  const [recentLogs, setRecentLogs] = useState<any[]>([]);
  const [moderationEvents, setModerationEvents] = useState<any[]>([]);
  const [moderationFilter, setModerationFilter] = useState<'all' | 'pending' | 'auto_deleted' | 'reviewed'>('all');
  const [replyingEventId, setReplyingEventId] = useState<string | null>(null);
  const [moderationReplyText, setModerationReplyText] = useState('');
  const [draftingEventId, setDraftingEventId] = useState<string | null>(null);
  const [submittingModId, setSubmittingModId] = useState<string | null>(null);
  const [confirmDeleteModId, setConfirmDeleteModId] = useState<string | null>(null);
  const [health, setHealth] = useState<any>(null);
  const [syncSummary, setSyncSummary] = useState<any>(null);
  const [simInput, setSimInput] = useState('');
  const [simResult, setSimResult] = useState<any>(null);
  const [editingResponseId, setEditingResponseId] = useState<string | null>(null);
  const [editedText, setEditedText] = useState('');
  const [newOptOutId, setNewOptOutId] = useState('');
  const [newOptOutName, setNewOptOutName] = useState('');

  const flash = (msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 5000);
  };

  const loadAll = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++loadSeqRef.current;

    setLoading(true);
    setLoadError(null);
    setServerConfig(null);
    setChannelConfigs([]);
    setOptOuts([]);
    setResponses([]);
    setRecentLogs([]);
    setModerationEvents([]);
    setReplyingEventId(null);
    setModerationReplyText('');
    setConfirmDeleteModId(null);
    setSyncSummary(null);
    setSimResult(null);
    setEditingResponseId(null);

    try {
      const [cfgRes, respRes, modRes] = await Promise.all([
        fetch(`/api/discord/ai/config?workspaceId=${encodeURIComponent(workspaceId)}&guildId=${encodeURIComponent(guildId)}`, {
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch(`/api/discord/ai/responses?workspaceId=${encodeURIComponent(workspaceId)}&guildId=${encodeURIComponent(guildId)}&status=pending`, {
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch(`/api/discord/ai/moderation?workspaceId=${encodeURIComponent(workspaceId)}&guildId=${encodeURIComponent(guildId)}&status=all`, {
          cache: 'no-store',
          signal: controller.signal,
        }),
      ]);
      const cfgData = await cfgRes.json();
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;

      if (cfgData.ok && cfgData.serverConfig) {
        setServerConfig({
          ...cfgData.serverConfig,
          guild_id: cfgData.serverConfig.guild_id || guildId,
          community_name:
            typeof cfgData.serverConfig.community_name === 'string' && cfgData.serverConfig.community_name.trim()
              ? cfgData.serverConfig.community_name
              : guildName || '',
        });
        setChannelConfigs(cfgData.channelConfigs || []);
        setOptOuts(cfgData.optOuts || []);
        setRecentLogs(cfgData.recentLogs || []);
        setHealth(cfgData.health || null);
      } else {
        const msg = cfgData.error || 'Failed to load AI config';
        setLoadError(msg);
        flash(msg, 'err');
      }
      const respData = await respRes.json();
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      if (respData.ok) setResponses(respData.responses || []);
      else flash(respData.error || 'Failed to load pending AI suggestions', 'err');

      const modData = await modRes.json().catch(() => ({ ok: false }));
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      if (modData.ok && Array.isArray(modData.events)) {
        setModerationEvents(modData.events);
      }
    } catch (err) {
      if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
        return;
      }
      if (seq === loadSeqRef.current) {
        const msg = 'Network error loading Discord AI settings';
        setLoadError(msg);
        flash(msg, 'err');
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [workspaceId, guildId, guildName]);

  useEffect(() => {
    void loadAll();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadAll]);

  const saveServerConfig = async () => {
    if (!serverConfig || (serverConfig.guild_id && serverConfig.guild_id !== guildId)) return;
    setSaving(true);
    try {
      const { id, workspace_id, guild_id, created_at, updated_at, ...payload } = serverConfig;
      void id; void workspace_id; void guild_id; void created_at; void updated_at;
      const res = await fetch('/api/discord/ai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          guildId,
          serverConfig: { ...payload, guildName: guildName || serverConfig.guild_name },
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setServerConfig(data.serverConfig);
        flash('Saved Discord AI settings');
      } else {
        let errorMsg = data.error || 'Failed to save settings';
        if (errorMsg === 'Invalid server configuration' && data.details?.fieldErrors) {
          const firstField = Object.entries(data.details.fieldErrors).find(
            ([, errs]) => Array.isArray(errs) && errs.length > 0
          ) as [string, string[]] | undefined;
          if (firstField) {
            errorMsg = `Invalid server configuration (${firstField[0]}: ${firstField[1][0]})`;
          }
        }
        flash(errorMsg, 'err');
      }
    } finally {
      setSaving(false);
    }
  };

  const updateChannel = async (ch: ChannelOption, patch: Record<string, unknown>) => {
    const existing = channelConfigs.find((c) => c.channel_id === ch.id);
    const res = await fetch('/api/discord/ai/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId,
        guildId,
        channelConfig: {
          channel_id: ch.id,
          channel_name: ch.name,
          ai_enabled: existing?.ai_enabled ?? false,
          context_authorized: existing?.context_authorized ?? false,
          operating_mode: existing?.operating_mode ?? null,
          channel_instructions: existing?.channel_instructions ?? '',
          ...patch,
        },
      }),
    });
    const data = await res.json();
    if (data.ok) {
      await loadAll();
      flash(`Updated #${ch.name}`);
    } else {
      flash(data.error || 'Failed to update channel', 'err');
    }
  };

  const resumeTakeover = async (channelId: string) => {
    const res = await fetch('/api/discord/ai/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, guildId, action: 'resume_takeover', channelId }),
    });
    const data = await res.json();
    if (data.ok) {
      flash('Resumed AI for channel');
      await loadAll();
    } else {
      flash(data.error || 'Failed to resume AI', 'err');
    }
  };

  const runSync = async () => {
    setSyncing(true);
    setSyncSummary(null);
    try {
      const res = await fetch('/api/discord/ai/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, guildId }),
      });
      const data = await res.json();
      setSyncSummary(data);
      if (data.ok) {
        const parts = [
          `Synced ${data.channelsScanned} channel(s)`,
          `${data.messagesDiscovered} scanned`,
          `${data.suggestionsCreated || 0} pending suggestion(s)`,
          `${data.autoPublished || 0} auto-sent`,
        ];
        if (data.enqueued > 0) parts.push(`${data.enqueued} queued`);
        flash(parts.join(' · '), 'ok');
      } else {
        flash('Sync reported errors', 'err');
      }
      await loadAll();
    } finally {
      setSyncing(false);
    }
  };

  const runSimulator = async () => {
    if (!simInput.trim()) return;
    setSimResult(null);
    const res = await fetch('/api/discord/ai/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, guildId, dryRunMessage: simInput.trim() }),
    });
    const data = await res.json();
    if (data.ok) setSimResult(data.simulation);
    else flash(data.error || 'Simulation failed', 'err');
  };

  const reviewResponse = async (responseId: string, action: 'approve' | 'edit_and_publish' | 'reject' | 'dismiss') => {
    const res = await fetch('/api/discord/ai/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId,
        guildId,
        responseId,
        action,
        ...(action === 'edit_and_publish' ? { editedText } : {}),
      }),
    });
    const data = await res.json();
    if (data.ok) {
      setEditingResponseId(null);
      flash(action === 'reject' || action === 'dismiss' ? 'Suggestion dismissed' : 'Published reply to Discord!');
      await loadAll();
    } else {
      flash(data.error || 'Action failed', 'err');
    }
  };

  const reviewModeration = async (
    eventId: string,
    action: 'approve_delete' | 'unblock' | 'unblock_and_reply' | 'resolve' | 'dismiss',
    replyText?: string
  ) => {
    setSubmittingModId(eventId);
    try {
      const res = await fetch('/api/discord/ai/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          guildId,
          eventId,
          action,
          ...(replyText !== undefined ? { replyText } : {}),
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setReplyingEventId(null);
        setModerationReplyText('');
        setConfirmDeleteModId(null);
        const msg =
          action === 'unblock_and_reply'
            ? 'Unblocked and replied on Discord!'
            : action === 'unblock'
              ? 'Marked as unblocked.'
              : action === 'approve_delete'
                ? 'Deleted message on Discord.'
                : 'Block confirmed.';
        flash(msg);
        await loadAll();
      } else {
        flash(data.error || 'Moderation action failed', 'err');
      }
    } finally {
      setSubmittingModId(null);
    }
  };

  const draftModerationReply = async (eventId: string) => {
    setDraftingEventId(eventId);
    try {
      const res = await fetch('/api/discord/ai/moderation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspaceId,
          guildId,
          eventId,
          action: 'draft_reply',
        }),
      });
      const data = await res.json();
      if (data.ok && typeof data.draft === 'string') {
        setReplyingEventId(eventId);
        setModerationReplyText(data.draft);
      } else {
        flash(data.error || 'Could not draft reply', 'err');
      }
    } finally {
      setDraftingEventId(null);
    }
  };

  const addOptOut = async () => {
    if (!newOptOutId.trim()) return;
    const res = await fetch('/api/discord/ai/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, guildId, action: 'add_opt_out', discordUserId: newOptOutId.trim(), discordUsername: newOptOutName.trim() || null }),
    });
    const data = await res.json();
    if (data.ok) {
      setNewOptOutId('');
      setNewOptOutName('');
      await loadAll();
      flash('Added member opt-out');
    } else flash(data.error || 'Failed', 'err');
  };

  const removeOptOut = async (discordUserId: string) => {
    const res = await fetch('/api/discord/ai/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, guildId, action: 'remove_opt_out', discordUserId }),
    });
    const data = await res.json();
    if (data.ok) {
      await loadAll();
      flash('Removed member opt-out');
    }
  };

  if (loading) {
    return (
      <div className="un-card" style={{ padding: 32, textAlign: 'center', color: '#8B7355' }}>
        Loading Discord AI configuration...
      </div>
    );
  }

  if (!serverConfig) {
    return (
      <div className="un-card" style={{ padding: 32, textAlign: 'center', color: '#8B7355', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
        <div>{loadError || 'Failed to load Discord AI configuration.'}</div>
        <button type="button" className="un-btn un-btn-secondary" onClick={() => void loadAll()}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {toast && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 600,
            background: toast.type === 'ok' ? '#ECFDF5' : '#FEF2F2',
            border: `1px solid ${toast.type === 'ok' ? '#A7F3D0' : '#FECACA'}`,
            color: toast.type === 'ok' ? '#047857' : '#B91C1C',
          }}
        >
          {toast.msg}
        </div>
      )}

      {/* Health & Permission Warnings */}
      {health && (!health.botTokenConfigured || !health.aiProviderConfigured || health.missingPermissions || syncSummary?.missingMessageContentIntent) && (
        <div style={{ padding: 14, borderRadius: 12, background: '#FFFBEB', border: '1px solid #FDE68A', color: '#92400E', fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontWeight: 700 }}>Configuration &amp; Discord Intent Warnings</div>
          {!health.botTokenConfigured && <div>• <code>DISCORD_BOT_TOKEN</code> is missing on the server — bot reading/replying is disabled.</div>}
          {!health.aiProviderConfigured && <div>• No AI provider API key (<code>GROQ_API_KEY</code> / <code>ANTHROPIC_API_KEY</code> / <code>OPENAI_API_KEY</code>) is configured.</div>}
          {health.missingPermissions && <div>• Bot lacks channel permissions: {health.channelsFetchError}</div>}
          {syncSummary?.missingMessageContentIntent && (
            <div>• Privileged <strong>Message Content Intent</strong> appears disabled in Discord Developer Portal (standard messages returned empty text). Enable it under Bot → Privileged Gateway Intents.</div>
          )}
        </div>
      )}

      {/* Master Control Bar */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700, color: '#3D2B1F' }}>
              Discord AI Community Engine — {guildName || guildId}
            </div>
            <div style={{ fontSize: 12.5, color: '#8B7355', marginTop: 2 }}>
              One configurable engine adapts to Gaming, Developer, Education, Business, Product, and General communities.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, color: serverConfig.enabled ? '#047857' : '#8B7355', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(serverConfig.enabled)}
                onChange={(e) => setServerConfig({ ...serverConfig, enabled: e.target.checked })}
              />
              {serverConfig.enabled ? 'AI Enabled' : 'AI Disabled'}
            </label>
            <button type="button" className="un-btn un-btn-secondary" onClick={() => void runSync()} disabled={syncing}>
              {syncing ? 'Syncing...' : 'Sync Now'}
            </button>
            <button type="button" className="un-btn un-btn-primary" onClick={() => void saveServerConfig()} disabled={saving}>
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12, marginTop: 14 }}>
          <div>
            <div className="un-label">Operating Mode</div>
            <select
              className="un-input"
              value={serverConfig.operating_mode}
              onChange={(e) => setServerConfig({ ...serverConfig, operating_mode: e.target.value })}
            >
              <option value="suggestion">Suggestion Mode (Human Approval)</option>
              <option value="auto">Auto Mode (Publish when confident)</option>
              <option value="monitoring">Monitoring Mode (Insights &amp; Flags Only)</option>
            </select>
          </div>
          <div>
            <div className="un-label">Confidence Threshold ({Math.round(serverConfig.confidence_threshold * 100)}%)</div>
            <input
              type="range"
              min="0.3"
              max="0.95"
              step="0.05"
              style={{ width: '100%', marginTop: 8 }}
              value={serverConfig.confidence_threshold}
              onChange={(e) => setServerConfig({ ...serverConfig, confidence_threshold: Number(e.target.value) })}
            />
          </div>
          <div>
            <div className="un-label">Low-Confidence Fallback</div>
            <select
              className="un-input"
              value={serverConfig.low_confidence_behavior}
              onChange={(e) => setServerConfig({ ...serverConfig, low_confidence_behavior: e.target.value })}
            >
              <option value="clarify">Ask for clarification</option>
              <option value="suggest_channel">Suggest support channel</option>
              <option value="escalate">Escalate to moderator</option>
              <option value="silent">Stay silent</option>
            </select>
          </div>
          <div>
            <div className="un-label">Human Takeover Cooldown (min)</div>
            <input
              type="number"
              min={0}
              max={1440}
              className="un-input"
              value={serverConfig.human_takeover_minutes}
              onChange={(e) => setServerConfig({ ...serverConfig, human_takeover_minutes: Number(e.target.value) })}
            />
          </div>
        </div>
      </div>

      {/* Pending Suggestions Approval Queue (Always visible) */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: responses.length > 0 ? '1.5px solid #C7D2FE' : '1px solid #E8DFD0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: responses.length > 0 ? '#3730A3' : '#3D2B1F' }}>
            Pending AI Reply Suggestions ({responses.length})
          </div>
          <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => void loadAll()}>
            Refresh
          </button>
        </div>
        {responses.length === 0 ? (
          <div style={{ fontSize: 12.5, color: '#8B7355', padding: '10px 12px', borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0' }}>
            No pending AI suggestions right now. Eligible questions in Suggestion Mode (or below confidence threshold in Auto Mode) appear here after clicking Sync Now or on scheduled sync.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {responses.map((r) => (
              <div key={r.id} style={{ padding: 12, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0' }}>
                <div style={{ fontSize: 11.5, color: '#8B7355', marginBottom: 4 }}>
                  @{r.author_username} · {r.response_type} · Confidence {Math.round(Number(r.confidence || 0) * 100)}%
                </div>
                <div style={{ fontSize: 13, color: '#3D2B1F', marginBottom: 6 }}>
                  <strong>Member:</strong> {r.original_message}
                </div>
                {editingResponseId === r.id ? (
                  <textarea
                    className="un-input"
                    rows={3}
                    value={editedText}
                    onChange={(e) => setEditedText(e.target.value)}
                    style={{ marginBottom: 8 }}
                  />
                ) : (
                  <div style={{ fontSize: 13, color: '#1F2937', background: '#FFFFFF', padding: 8, borderRadius: 8, border: '1px solid #E8DFD0', marginBottom: 8 }}>
                    {r.generated_response}
                  </div>
                )}
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {editingResponseId === r.id ? (
                    <>
                      <button type="button" className="un-btn un-btn-primary" onClick={() => void reviewResponse(r.id, 'edit_and_publish')}>Publish Edited</button>
                      <button type="button" className="un-btn un-btn-secondary" onClick={() => setEditingResponseId(null)}>Cancel</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="un-btn un-btn-primary" onClick={() => void reviewResponse(r.id, 'approve')}>Approve &amp; Send</button>
                      <button type="button" className="un-btn un-btn-secondary" onClick={() => { setEditingResponseId(r.id); setEditedText(r.generated_response); }}>Edit</button>
                      <button type="button" className="un-btn un-btn-secondary" onClick={() => void reviewResponse(r.id, 'reject')}>Reject</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Community Context & Rules */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 12 }}>
          Community Context, Tone &amp; Rules
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <div>
            <div className="un-label">Community Name</div>
            <input className="un-input" value={serverConfig.community_name} onChange={(e) => setServerConfig({ ...serverConfig, community_name: e.target.value })} />
          </div>
          <div>
            <div className="un-label">Category</div>
            <select className="un-input" value={serverConfig.community_category} onChange={(e) => setServerConfig({ ...serverConfig, community_category: e.target.value })}>
              {['Gaming', 'Developer', 'Education', 'Business', 'Product', 'General', 'Other'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <div className="un-label">Language</div>
            <input className="un-input" value={serverConfig.response_language} onChange={(e) => setServerConfig({ ...serverConfig, response_language: e.target.value })} />
          </div>
          <div>
            <div className="un-label">Communication Style</div>
            <select className="un-input" value={serverConfig.communication_style} onChange={(e) => setServerConfig({ ...serverConfig, communication_style: e.target.value })}>
              <option value="casual">Casual</option>
              <option value="balanced">Balanced</option>
              <option value="professional">Professional</option>
            </select>
          </div>
          <div>
            <div className="un-label">Response Length</div>
            <select className="un-input" value={serverConfig.response_length} onChange={(e) => setServerConfig({ ...serverConfig, response_length: e.target.value })}>
              <option value="short">Short</option>
              <option value="medium">Medium</option>
              <option value="detailed">Detailed</option>
            </select>
          </div>
          <div>
            <div className="un-label">Tone</div>
            <input className="un-input" value={serverConfig.tone} onChange={(e) => setServerConfig({ ...serverConfig, tone: e.target.value })} />
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12, marginTop: 12 }}>
          <div>
            <div className="un-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Community Purpose</span>
              <span style={{ fontSize: 11, fontWeight: 500, color: '#8B7355' }}>
                {(serverConfig.community_purpose || '').length} / 4000
              </span>
            </div>
            <textarea
              className="un-input"
              rows={4}
              maxLength={4000}
              value={serverConfig.community_purpose}
              onChange={(e) => setServerConfig({ ...serverConfig, community_purpose: e.target.value })}
            />
          </div>
          <div>
            <div className="un-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Allowed / Restricted Content &amp; Moderation Rules</span>
              <span style={{ fontSize: 11, fontWeight: 500, color: '#8B7355' }}>
                {(serverConfig.moderation_instructions || '').length} / 6000
              </span>
            </div>
            <textarea
              className="un-input"
              rows={4}
              maxLength={6000}
              value={serverConfig.moderation_instructions}
              onChange={(e) => setServerConfig({ ...serverConfig, moderation_instructions: e.target.value })}
              placeholder="e.g. No unsolicited promo links; constructive feedback allowed."
            />
          </div>
        </div>
        <div style={{ marginTop: 10, display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={Boolean(serverConfig.use_emojis)} onChange={(e) => setServerConfig({ ...serverConfig, use_emojis: e.target.checked })} />
            Allow emojis in replies
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={Boolean(serverConfig.auto_delete_high_severity)} onChange={(e) => setServerConfig({ ...serverConfig, auto_delete_high_severity: e.target.checked })} />
            Auto-delete deterministic high-confidence scam/phishing messages
          </label>
        </div>
      </div>

      {/* 9 Feature Switches */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 12 }}>Feature Modules</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
          {FEATURE_LABELS.map((f) => (
            <label key={f.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 10, borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(serverConfig[f.key])}
                onChange={(e) => setServerConfig({ ...serverConfig, [f.key]: e.target.checked })}
                style={{ marginTop: 3 }}
              />
              <span>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#3D2B1F' }}>{f.label}</div>
                <div style={{ fontSize: 11.5, color: '#8B7355' }}>{f.desc}</div>
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* Per-Channel Authorization & Operating Mode */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: '#3D2B1F', marginBottom: 10 }}>Channel-Level Controls &amp; Context Authorization</div>
        {availableChannels.length === 0 ? (
          <div style={{ fontSize: 13, color: '#8B7355' }}>No channels loaded yet. Verify bot permissions in Live Streams.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {availableChannels.map((ch) => {
              const cfg = channelConfigs.find((c) => c.channel_id === ch.id);
              const takeoverActive = cfg?.human_takeover_until && new Date(cfg.human_takeover_until).getTime() > Date.now();
              return (
                <div key={ch.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, padding: '10px 12px', borderRadius: 10, background: '#FAF6EE', border: '1px solid #E8DFD0' }}>
                  <div style={{ fontWeight: 700, color: '#3D2B1F', fontSize: 13 }}>#{ch.name}</div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                      <input type="checkbox" checked={Boolean(cfg?.context_authorized)} onChange={(e) => void updateChannel(ch, { context_authorized: e.target.checked })} />
                      Context Authorized
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                      <input type="checkbox" checked={Boolean(cfg?.ai_enabled)} onChange={(e) => void updateChannel(ch, { ai_enabled: e.target.checked })} />
                      AI Enabled
                    </label>
                    <select
                      className="un-input"
                      style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                      value={cfg?.operating_mode || ''}
                      onChange={(e) => void updateChannel(ch, { operating_mode: e.target.value || null })}
                    >
                      <option value="">Inherit ({serverConfig.operating_mode})</option>
                      <option value="auto">Auto</option>
                      <option value="suggestion">Suggestion</option>
                      <option value="monitoring">Monitoring</option>
                    </select>
                    {takeoverActive && (
                      <button type="button" className="un-btn un-btn-secondary" style={{ fontSize: 11, padding: '4px 8px' }} onClick={() => void resumeTakeover(ch.id)}>
                        Resume AI
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Onboarding & Test Simulator & Opt-Outs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
        <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: '#3D2B1F', marginBottom: 8 }}>Test Simulator (Dry Run)</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="un-input" value={simInput} onChange={(e) => setSimInput(e.target.value)} placeholder="Type a sample member question..." />
            <button type="button" className="un-btn un-btn-secondary" onClick={() => void runSimulator()}>Test</button>
          </div>
          {simResult && (
            <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: '#FAF6EE', fontSize: 12.5, color: '#3D2B1F' }}>
              <strong>Result:</strong> {simResult.status} ({simResult.action})
              {simResult.skipReason && <div style={{ marginTop: 4 }}>{simResult.skipReason}</div>}
            </div>
          )}
        </div>

        <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: '#3D2B1F', marginBottom: 8 }}>Member AI Opt-Outs ({optOuts.length})</div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <input className="un-input" value={newOptOutId} onChange={(e) => setNewOptOutId(e.target.value)} placeholder="Discord User ID" />
            <input className="un-input" value={newOptOutName} onChange={(e) => setNewOptOutName(e.target.value)} placeholder="Username (opt)" />
            <button type="button" className="un-btn un-btn-secondary" onClick={() => void addOptOut()}>Add</button>
          </div>
          {optOuts.map((o) => (
            <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, padding: '4px 0', borderBottom: '1px solid #F3ECE0' }}>
              <span>{o.discord_username || o.discord_user_id} ({o.reason})</span>
              <button type="button" style={{ background: 'none', border: 'none', color: '#B91C1C', cursor: 'pointer', fontSize: 12 }} onClick={() => void removeOptOut(o.discord_user_id)}>Remove</button>
            </div>
          ))}
        </div>
      </div>

      {/* Flagged & Auto-Blocked Review */}
      {(() => {
        const pendingModCount = moderationEvents.filter((e) => e.review_status === 'pending').length;
        const autoDeletedModCount = moderationEvents.filter(
          (e) => e.suggested_action === 'auto_deleted'
        ).length;
        const reviewedModCount = moderationEvents.filter(
          (e) => e.review_status !== 'pending' && e.suggested_action !== 'auto_deleted'
        ).length;
        const filteredModEvents = moderationEvents.filter((e) => {
          if (moderationFilter === 'pending') return e.review_status === 'pending';
          if (moderationFilter === 'auto_deleted') return e.suggested_action === 'auto_deleted';
          if (moderationFilter === 'reviewed') {
            return e.review_status !== 'pending' && e.suggested_action !== 'auto_deleted';
          }
          return true;
        });

        const sevBadge = (sev: string) => {
          if (sev === 'critical') return { bg: '#FEE2E2', text: '#B91C1C' };
          if (sev === 'high') return { bg: '#FFEDD5', text: '#C2410C' };
          if (sev === 'medium') return { bg: '#FEF3C7', text: '#92400E' };
          return { bg: '#EEF2FF', text: '#3730A3' };
        };

        const formatCat = (cat: string) =>
          String(cat || 'flagged').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

        const getModStatusMeta = (ev: any) => {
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
        };

        return (
          <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <div>
                <div style={{ fontSize: 14.5, fontWeight: 700, color: '#3D2B1F' }}>
                  Flagged &amp; Auto-Blocked Review ({moderationEvents.length})
                </div>
                <div style={{ fontSize: 12, color: '#8B7355', marginTop: 2 }}>
                  Automated flagging and blocking runs as configured. Review flagged messages, check why they were caught, and unblock or reply to flagged messages here.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {([
                  ['all', `All (${moderationEvents.length})`],
                  ['pending', `Flagged · Needs Review (${pendingModCount})`],
                  ['auto_deleted', `Auto-Deleted (${autoDeletedModCount})`],
                  ['reviewed', `Reviewed (${reviewedModCount})`],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={moderationFilter === key ? 'un-btn un-btn-primary' : 'un-btn un-btn-secondary'}
                    style={{ fontSize: 11.5, padding: '4px 10px' }}
                    onClick={() => setModerationFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredModEvents.length === 0 ? (
              <div style={{ fontSize: 12.5, color: '#8B7355' }}>
                No flagged or auto-blocked messages match this filter.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {filteredModEvents.map((ev) => {
                  const sev = sevBadge(ev.severity);
                  const statusMeta = getModStatusMeta(ev);
                  const channel = availableChannels.find((c) => c.id === ev.channel_id);
                  const isAutoDeleted = ev.suggested_action === 'auto_deleted';
                  const isFlaggedPending = ev.review_status === 'pending' && !isAutoDeleted;
                  const decisionStr = String(ev.moderator_decision || '');
                  const sentReply = decisionStr.startsWith('unblocked_and_replied:')
                    ? decisionStr.replace(/^unblocked_and_replied:\s*/, '')
                    : null;

                  return (
                    <div
                      key={ev.id}
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        background: '#FAF6EE',
                        border: isFlaggedPending ? '1.5px solid #FCD34D' : '1px solid #E8DFD0',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ padding: '2px 7px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, background: sev.bg, color: sev.text }}>
                            {String(ev.severity || 'low').toUpperCase()}
                          </span>
                          <span style={{ fontSize: 12.5, fontWeight: 700, color: '#3D2B1F' }}>
                            @{ev.author_username || 'member'}
                          </span>
                          <span style={{ fontSize: 11.5, color: '#8B7355' }}>
                            · {formatCat(ev.violation_category)}
                            {channel ? ` · #${channel.name}` : ''}
                          </span>
                        </div>
                        <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 999, background: statusMeta.bg, color: statusMeta.text }}>
                          {statusMeta.label}
                        </span>
                      </div>

                      <div style={{ padding: 9, borderRadius: 8, background: '#FFFFFF', border: '1px solid #E8DFD0', fontSize: 13, color: '#3D2B1F', wordBreak: 'break-word' }}>
                        {ev.original_message}
                      </div>

                      <div style={{ fontSize: 12, color: '#6B5744', background: '#F5EFE4', padding: '7px 10px', borderRadius: 8 }}>
                        <div><strong>Matched Rule:</strong> {ev.matched_rule || 'Community safety guidelines'}</div>
                        <div style={{ marginTop: 2 }}>
                          <strong>Reason:</strong> {ev.ai_explanation || 'Flagged by automated moderation rules.'}
                          {!isAutoDeleted && ev.message_jump_url && (
                            <>
                              {' · '}
                              <a href={ev.message_jump_url} target="_blank" rel="noopener noreferrer" style={{ color: '#4338CA', fontWeight: 600 }}>
                                Jump to message
                              </a>
                            </>
                          )}
                        </div>
                      </div>

                      {sentReply && (
                        <div style={{ fontSize: 12, color: '#065F46', background: '#ECFDF5', border: '1px solid #A7F3D0', padding: '7px 10px', borderRadius: 8 }}>
                          <strong>Sent Reply:</strong> {sentReply}
                        </div>
                      )}

                      {isFlaggedPending && (
                        replyingEventId === ev.id ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
                            <textarea
                              className="un-input"
                              rows={3}
                              placeholder="Write your reply to this flagged Discord message..."
                              value={moderationReplyText}
                              onChange={(e) => setModerationReplyText(e.target.value)}
                            />
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="un-btn un-btn-primary"
                                disabled={submittingModId === ev.id || !moderationReplyText.trim()}
                                onClick={() => void reviewModeration(ev.id, 'unblock_and_reply', moderationReplyText.trim())}
                              >
                                {submittingModId === ev.id ? 'Sending...' : 'Send Reply & Unblock'}
                              </button>
                              <button
                                type="button"
                                className="un-btn un-btn-secondary"
                                disabled={draftingEventId === ev.id}
                                onClick={() => void draftModerationReply(ev.id)}
                              >
                                {draftingEventId === ev.id ? 'Drafting...' : 'Draft AI Reply'}
                              </button>
                              <button
                                type="button"
                                className="un-btn un-btn-secondary"
                                onClick={() => { setReplyingEventId(null); setModerationReplyText(''); }}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : confirmDeleteModId === ev.id ? (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="un-btn"
                              style={{ background: '#DC2626', color: '#FFF' }}
                              disabled={submittingModId === ev.id}
                              onClick={() => void reviewModeration(ev.id, 'approve_delete')}
                            >
                              Confirm Delete on Discord
                            </button>
                            <button
                              type="button"
                              className="un-btn un-btn-secondary"
                              onClick={() => setConfirmDeleteModId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="un-btn un-btn-primary"
                              onClick={() => { setReplyingEventId(ev.id); setModerationReplyText(''); setConfirmDeleteModId(null); }}
                            >
                              Unblock &amp; Reply
                            </button>
                            <button
                              type="button"
                              className="un-btn un-btn-secondary"
                              disabled={submittingModId === ev.id}
                              onClick={() => void reviewModeration(ev.id, 'unblock')}
                            >
                              Unblock Only
                            </button>
                            <button
                              type="button"
                              className="un-btn"
                              style={{ background: '#FEE2E2', color: '#B91C1C', border: '1px solid #FECACA' }}
                              onClick={() => setConfirmDeleteModId(ev.id)}
                            >
                              Delete on Discord
                            </button>
                            <button
                              type="button"
                              className="un-btn un-btn-secondary"
                              disabled={submittingModId === ev.id}
                              onClick={() => void reviewModeration(ev.id, 'resolve')}
                            >
                              Confirm Block
                            </button>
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
                              <button
                                type="button"
                                className="un-btn un-btn-secondary"
                                style={{ fontSize: 11.5, padding: '4px 10px' }}
                                disabled={submittingModId === ev.id}
                                onClick={() => void reviewModeration(ev.id, 'unblock')}
                              >
                                Mark False Positive
                              </button>
                              <button
                                type="button"
                                className="un-btn un-btn-secondary"
                                style={{ fontSize: 11.5, padding: '4px 10px' }}
                                disabled={submittingModId === ev.id}
                                onClick={() => void reviewModeration(ev.id, 'resolve')}
                              >
                                Confirm Block
                              </button>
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
        );
      })()}

      {/* Recent AI Activity Logs */}
      {(() => {
        const MODERATION_LOG_ACTIONS = new Set([
          'moderation_flagged',
          'moderation_auto_deleted',
          'unblocked',
          'unblocked_replied',
          'moderation_deleted',
          'moderation_confirmed',
        ]);
        const activityLogs = recentLogs.filter((l) => !MODERATION_LOG_ACTIONS.has(String(l.selected_action || '')));
        return (
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
        <div style={{ fontSize: 14.5, fontWeight: 700, color: '#3D2B1F', marginBottom: 8 }}>
          Recent AI Activity ({activityLogs.length})
        </div>
        {activityLogs.length === 0 ? (
          <div style={{ fontSize: 12.5, color: '#8B7355' }}>
            No Discord AI activity recorded for this server yet. Send a question in an AI-enabled channel and click Sync Now.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {activityLogs.slice(0, 10).map((log) => {
              const statusKey = log.selected_action || log.processing_status || 'processed';
              const statusLabel =
                statusKey === 'approved_published'
                  ? 'Approved & Sent'
                  : statusKey === 'auto_published'
                    ? 'Auto Replied'
                    : statusKey === 'pending'
                      ? 'Pending'
                      : statusKey === 'rejected'
                        ? 'Rejected'
                        : statusKey === 'dismissed'
                          ? 'Dismissed'
                          : statusKey === 'skipped'
                            ? 'Skipped'
                            : statusKey === 'failed'
                              ? 'Failed'
                              : statusKey;
              const isPending = statusKey === 'pending';
              const isSuccess = statusKey === 'auto_published' || statusKey === 'approved_published';
              const isFailed = log.processing_status === 'failed' || statusKey === 'failed';
              const pendingResp = log.discord_message_id
                ? responses.find((r) => r.discord_message_id === log.discord_message_id)
                : null;
              return (
                <div
                  key={log.id || `${log.discord_message_id}-${log.created_at}`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: '#FAF6EE',
                    border: pendingResp ? '1.5px solid #C7D2FE' : '1px solid #E8DFD0',
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, color: '#3D2B1F' }}>
                        @{log.author_username || 'member'}
                        {log.detected_intent ? (
                          <span style={{ fontWeight: 500, color: '#8B7355', marginLeft: 6 }}>
                            · {log.detected_intent}
                          </span>
                        ) : null}
                      </div>
                      {log.message_excerpt && (
                        <div style={{ color: '#4B3A2C', marginTop: 2, wordBreak: 'break-word' }}>
                          {log.message_excerpt}
                        </div>
                      )}
                      {log.skip_reason && (
                        <div style={{ color: '#8B7355', fontSize: 11.5, marginTop: 3 }}>
                          Reason: {String(log.skip_reason).replace(/_/g, ' ')}
                        </div>
                      )}
                    </div>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: 999,
                        whiteSpace: 'nowrap',
                        background: isSuccess ? '#ECFDF5' : isPending ? '#EEF2FF' : isFailed ? '#FEF2F2' : '#F3ECE0',
                        color: isSuccess ? '#047857' : isPending ? '#3730A3' : isFailed ? '#B91C1C' : '#6E5A47',
                      }}
                    >
                      {statusLabel}
                    </span>
                  </div>
                  {pendingResp && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6, borderTop: '1px solid #E8DFD0' }}>
                      <div style={{ fontSize: 11.5, fontWeight: 700, color: '#3730A3' }}>
                        Recommended Reply · Confidence {Math.round(Number(pendingResp.confidence || 0) * 100)}%
                      </div>
                      {editingResponseId === pendingResp.id ? (
                        <textarea
                          className="un-input"
                          rows={3}
                          value={editedText}
                          onChange={(e) => setEditedText(e.target.value)}
                        />
                      ) : (
                        <div style={{ fontSize: 13, color: '#1F2937', background: '#FFFFFF', padding: 8, borderRadius: 8, border: '1px solid #E8DFD0' }}>
                          {pendingResp.generated_response}
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {editingResponseId === pendingResp.id ? (
                          <>
                            <button type="button" className="un-btn un-btn-primary" onClick={() => void reviewResponse(pendingResp.id, 'edit_and_publish')}>Publish Edited</button>
                            <button type="button" className="un-btn un-btn-secondary" onClick={() => setEditingResponseId(null)}>Cancel</button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="un-btn un-btn-primary" onClick={() => void reviewResponse(pendingResp.id, 'approve')}>Approve &amp; Send</button>
                            <button type="button" className="un-btn un-btn-secondary" onClick={() => { setEditingResponseId(pendingResp.id); setEditedText(pendingResp.generated_response); }}>Edit</button>
                            <button type="button" className="un-btn un-btn-secondary" onClick={() => void reviewResponse(pendingResp.id, 'reject')}>Reject</button>
                          </>
                        )}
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
      })()}

      {/* Onboarding Welcome Template */}
      <div className="un-card" style={{ padding: 18, background: '#FFFDF9', border: '1px solid #E8DFD0' }}>
        <div style={{ fontSize: 14.5, fontWeight: 700, color: '#3D2B1F', marginBottom: 8 }}>Member Onboarding Welcome Template</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
          <div>
            <div className="un-label">Welcome Channel</div>
            <select className="un-input" value={serverConfig.welcome_channel_id || ''} onChange={(e) => setServerConfig({ ...serverConfig, welcome_channel_id: e.target.value || null })}>
              <option value="">Same channel as join event</option>
              {availableChannels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
            </select>
          </div>
          <div>
            <div className="un-label">Template (supports {'{mention}'}, {'{username}'}, {'{community}'})</div>
            <textarea className="un-input" rows={2} value={serverConfig.welcome_message_template} onChange={(e) => setServerConfig({ ...serverConfig, welcome_message_template: e.target.value })} placeholder="Welcome {mention} to {community}! Start in #general or #support." />
          </div>
        </div>
      </div>
    </div>
  );
}
