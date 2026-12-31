'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import { FeatureDiscoveryCallout, useFeatureHint } from './FeatureDiscoveryCallout';

export interface StoryActivityEvent {
  id: string;
  messageId: string;
  senderId: string;
  senderUsername: string | null;
  messageText: string;
  eventType: 'like' | 'reaction' | 'reply';
  classification: string;
  aiReply: string | null;
  autoReplied: boolean;
  escalated: boolean;
  failed: boolean;
  deliveryStatus: string;
  reasoning: string | null;
  createdAt: string;
}

export interface StoryActivityAccount {
  connectionId: string;
  username: string | null;
  displayName: string | null;
  platformUserId: string;
  subscribedFields: string[] | null;
  hasMessages: boolean | null;
  hasReactions: boolean | null;
}

export interface StoryActivityConfigSummary {
  id: string;
  title: string;
  status: string;
  reactionsEnabled: boolean;
  positiveReactionEmoji: string;
  autoReplyStoryMessages: boolean;
  updatedAt: string;
}

export interface StoryActivityPayload {
  events: StoryActivityEvent[];
  stats: {
    total: number;
    reactions: number;
    likes: number;
    replies: number;
    autoReplied: number;
    flagged: number;
    failed: number;
  };
  accounts: StoryActivityAccount[];
  activeStories: StoryActivityConfigSummary[];
}

interface StoryReactionsPanelProps {
  workspaceId: string | null;
  onToast: (message: string, type?: 'success' | 'error') => void;
  onSyncWebhooks: () => Promise<void>;
  syncingWebhook: boolean;
  onStatsLoaded?: (total: number) => void;
}

export function StoryReactionsPanel({
  workspaceId,
  onToast,
  onSyncWebhooks,
  syncingWebhook,
  onStatsLoaded,
}: StoryReactionsPanelProps) {
  const [filter, setFilter] = useState<'all' | 'reactions' | 'replies' | 'flagged'>('all');
  const [data, setData] = useState<StoryActivityPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [lastSyncErrors, setLastSyncErrors] = useState<Array<{ username: string | null; error: string }>>([]);
  const storyReactionsHint = useFeatureHint(
    workspaceId,
    'story_reactions',
    !loading && Boolean(data && data.events.length > 0)
  );

  const loadActivity = useCallback(
    async (opts?: { checkWebhooks?: boolean }) => {
      if (!workspaceId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const sp = new URLSearchParams({
          workspaceId,
          filter,
          limit: '50',
          ...(opts?.checkWebhooks ? { checkWebhooks: 'true' } : {}),
        });
        const res = await fetch(`/api/instagram/stories/activity?${sp.toString()}`, {
          cache: 'no-store',
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          onToast(errJson?.error || 'Failed to load Story reactions activity', 'error');
          return;
        }
        const json = (await res.json()) as StoryActivityPayload;
        setData(json);
        if (onStatsLoaded && json?.stats) {
          onStatsLoaded(json.stats.total);
        }
      } catch {
        onToast('Network error loading Story reactions', 'error');
      } finally {
        setLoading(false);
      }
    },
    [workspaceId, filter, onToast, onStatsLoaded]
  );

  useEffect(() => {
    void loadActivity({ checkWebhooks: true });
  }, [loadActivity]);

  const handleSyncStories = async () => {
    if (!workspaceId) return;
    storyReactionsHint.complete();
    setSyncing(true);
    setLastSyncErrors([]);
    try {
      const res = await fetch('/api/instagram/stories/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onToast(json?.error || 'Story reactions sync failed', 'error');
        return;
      }

      const acctErrors = Array.isArray(json.accounts)
        ? json.accounts
            .filter((a: any) => Boolean(a.apiError))
            .map((a: any) => ({ username: a.username || null, error: String(a.apiError) }))
        : [];
      setLastSyncErrors(acctErrors);

      if (json.newEventsProcessed > 0) {
        onToast(
          `Synced ${json.newEventsProcessed} new Story event${json.newEventsProcessed === 1 ? '' : 's'} (${json.repliesSent} replied, ${json.flaggedCount} flagged)!`,
          'success'
        );
      } else if (acctErrors.length > 0 && json.storyEventsFound === 0) {
        onToast(
          `Checked ${json.accountsChecked} account(s) — Meta returned an API error. See diagnostic card below.`,
          'error'
        );
      } else {
        onToast(
          `Scanned ${json.conversationsScanned || 0} conversation(s) across ${json.accountsChecked || 0} account(s) — ${json.storyEventsFound || 0} Story event(s) found, all up to date.`,
          'success'
        );
      }
      await loadActivity({ checkWebhooks: true });
    } catch {
      onToast('Error syncing Story reactions with Instagram', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleResyncWebhooks = async () => {
    await onSyncWebhooks();
    await loadActivity({ checkWebhooks: true });
  };

  const stats = data?.stats ?? {
    total: 0,
    reactions: 0,
    likes: 0,
    replies: 0,
    autoReplied: 0,
    flagged: 0,
    failed: 0,
  };
  const events = data?.events ?? [];
  const accounts = data?.accounts ?? [];
  const activeStories = data?.activeStories ?? [];

  return (
    <div data-testid="story-reactions-panel">
      {/* Top Diagnostic & Action Card */}
      <div className="un-card" style={{ marginBottom: 20 }}>
        <div
          style={{
            position: 'relative',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
            flexWrap: 'wrap',
            marginBottom: 14,
          }}
        >
          <div>
            <h3 className="un-editorial-font" style={{ fontSize: 18, fontWeight: 700, color: '#3D2B1F', margin: 0 }}>
              Story Reactions &amp; Replies Monitor
            </h3>
            <p style={{ fontSize: 12.5, color: '#8B7355', margin: '3px 0 0' }}>
              Live feed of Instagram Story emoji reactions, hearts, and message replies — synced from both webhooks and Instagram DM conversations.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="sync-story-reactions-btn"
              className="un-btn un-btn-primary"
              disabled={syncing}
              onClick={handleSyncStories}
              title={syncing ? 'Syncing Story Reactions…' : 'Sync Story Reactions'}
              aria-label={syncing ? 'Syncing Story Reactions' : 'Sync Story Reactions'}
              style={{ padding: '7px', minWidth: 32, height: 32, justifyContent: 'center' }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              data-testid="resync-story-webhooks-btn"
              className="un-btn un-btn-ghost"
              disabled={syncingWebhook}
              onClick={handleResyncWebhooks}
              title={syncingWebhook ? 'Re-syncing All Webhooks…' : 'Re-sync All Webhooks'}
              aria-label={syncingWebhook ? 'Re-syncing All Webhooks' : 'Re-sync All Webhooks'}
              style={{ padding: '7px', minWidth: 32, height: 32, justifyContent: 'center' }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingWebhook ? 'animate-spin' : ''}`} />
            </button>
            <Link href="/dashboard/stories" className="un-btn un-btn-ghost" style={{ fontSize: 12 }}>
              Open Stories Studio
            </Link>
            <Link href="/dashboard/signal?view=stories" className="un-btn un-btn-ghost" style={{ fontSize: 12 }}>
              Signal Analytics
            </Link>
          </div>
          <FeatureDiscoveryCallout
            visible={!loading && storyReactionsHint.visible}
            testId="hint-story-reactions"
            icon="flame"
            eyebrow="Catch Story Sparks"
            message="Every emoji tap & Story reply lands here — turn them into live DMs."
            pointer="top-right"
            placement="below-right"
            onDismiss={storyReactionsHint.dismiss}
          />
        </div>

        {/* Connected Account Webhook Status Pills */}
        {accounts.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: lastSyncErrors.length > 0 ? 12 : 0 }}>
            {accounts.map((acct) => {
              const handle = acct.username ? `@${acct.username.replace(/^@/, '')}` : acct.platformUserId;
              const okMsgs = acct.hasMessages === true;
              const okReact = acct.hasReactions === true;
              const pillBg = okMsgs && okReact ? '#ECFDF5' : '#FFFBEB';
              const pillBorder = okMsgs && okReact ? '#A7F3D0' : '#FDE68A';
              const pillText = okMsgs && okReact ? '#065F46' : '#92400E';
              return (
                <div
                  key={acct.connectionId}
                  data-testid={`story-webhook-account-${acct.connectionId}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 11px',
                    borderRadius: 10,
                    background: pillBg,
                    border: `1px solid ${pillBorder}`,
                    color: pillText,
                    fontSize: 11.5,
                    fontWeight: 600,
                  }}
                >
                  <span>{handle}</span>
                  <span style={{ opacity: 0.7 }}>·</span>
                  <span>messages: {acct.hasMessages === null ? '?' : okMsgs ? 'ON' : 'OFF'}</span>
                  <span style={{ opacity: 0.7 }}>·</span>
                  <span>reactions: {acct.hasReactions === null ? '?' : okReact ? 'ON' : 'OFF'}</span>
                </div>
              );
            })}
          </div>
        )}

        {/* Explicit Meta API Diagnostic Errors (never silently hidden) */}
        {lastSyncErrors.length > 0 && (
          <div
            data-testid="story-sync-diagnostics"
            style={{
              background: '#FEF2F2',
              border: '1px solid #FECACA',
              borderRadius: 12,
              padding: '10px 14px',
              fontSize: 12,
              color: '#991B1B',
            }}
          >
            <strong>Meta API Diagnostics:</strong>
            <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
              {lastSyncErrors.map((e, i) => (
                <li key={i}>
                  <strong>{e.username ? `@${e.username}` : 'Account'}:</strong> {e.error}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* KPI Stat Tiles */}
      <div className="un-stat-grid" style={{ marginBottom: 18 }}>
        <div className="un-stat-tile">
          <div className="un-stat-num un-editorial-font" data-testid="story-stat-total">
            {stats.total}
          </div>
          <div className="un-stat-label">Total Story Events</div>
        </div>
        <div className="un-stat-tile">
          <div className="un-stat-num un-editorial-font" style={{ color: '#C8613D' }} data-testid="story-stat-reactions">
            {stats.reactions}
          </div>
          <div className="un-stat-label">Emoji Reactions ({stats.likes} likes)</div>
        </div>
        <div className="un-stat-tile">
          <div className="un-stat-num un-editorial-font" style={{ color: '#1D4ED8' }} data-testid="story-stat-replies">
            {stats.replies}
          </div>
          <div className="un-stat-label">Story Message Replies</div>
        </div>
        <div className="un-stat-tile">
          <div className="un-stat-num un-editorial-font" style={{ color: '#047857' }} data-testid="story-stat-replied">
            {stats.autoReplied}
          </div>
          <div className="un-stat-label">
            Auto-Replied ({stats.flagged} flagged{stats.failed > 0 ? `, ${stats.failed} failed` : ''})
          </div>
        </div>
      </div>

      {/* Configured Active Stories Strip */}
      {activeStories.length > 0 && (
        <div className="un-card" style={{ marginBottom: 18, padding: '12px 16px' }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: '#6E5A48', marginBottom: 8 }}>
            Configured Stories &amp; Reaction Emoji
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {activeStories.slice(0, 6).map((s) => (
              <Link
                key={s.id}
                href={`/dashboard/stories?storyId=${encodeURIComponent(s.id)}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 10px',
                  borderRadius: 10,
                  background: '#FAF7F2',
                  border: '1px solid #E5DFD5',
                  color: '#3D2B1F',
                  fontSize: 11.5,
                  textDecoration: 'none',
                  fontWeight: 600,
                }}
              >
                <span>{s.positiveReactionEmoji}</span>
                <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {s.title}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    padding: '1px 6px',
                    borderRadius: 6,
                    background: s.reactionsEnabled ? '#ECFDF5' : '#F3F4F6',
                    color: s.reactionsEnabled ? '#047857' : '#6B7280',
                  }}
                >
                  {s.reactionsEnabled ? 'ON' : 'OFF'}
                </span>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Filter Pills */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
        {(
          [
            { id: 'all', label: `All (${stats.total})` },
            { id: 'reactions', label: `Reactions (${stats.reactions})` },
            { id: 'replies', label: `Replies (${stats.replies})` },
            { id: 'flagged', label: `Flagged / Failed (${stats.flagged + stats.failed})` },
          ] as const
        ).map((pill) => (
          <button
            key={pill.id}
            type="button"
            data-testid={`story-activity-filter-${pill.id}`}
            className={`un-btn ${filter === pill.id ? 'un-btn-primary' : 'un-btn-ghost'}`}
            style={{ fontSize: 12, padding: '6px 12px' }}
            onClick={() => {
              storyReactionsHint.complete();
              setFilter(pill.id);
            }}
          >
            {pill.label}
          </button>
        ))}
      </div>

      {/* Live Ledger Table */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '56px 0' }}>
          <div className="un-spinner" />
          <p style={{ color: '#8B7355', fontSize: 13 }}>Loading Story reactions &amp; replies...</p>
        </div>
      ) : events.length === 0 ? (
        <div className="un-card" style={{ textAlign: 'center', padding: '56px 20px' }}>
          <h4 className="un-editorial-font" style={{ fontSize: 18, fontWeight: 700, color: '#3D2B1F', marginBottom: 6 }}>
            No Story Reactions or Replies Captured Yet
          </h4>
          <p style={{ color: '#8B7355', fontSize: 13, maxWidth: 540, margin: '0 auto 14px', lineHeight: 1.5 }}>
            Click <strong>Sync Story Reactions</strong> right after reacting to a Story to pull events directly from Instagram conversations, or click <strong>Re-sync All Webhooks</strong> to verify every connected Instagram account has both <code>messages</code> and <code>messaging_reactions</code> enabled.
          </p>
          <p style={{ color: '#9A8C7E', fontSize: 12, margin: 0 }}>
            Tip: For private accounts or test accounts in Meta App Development Mode, ensure the reacting account is added as an Instagram Tester or the app is in Live Mode with <code>instagram_business_manage_messages</code>.
          </p>
        </div>
      ) : (
        <div className="un-table-card">
          <table className="un-table">
            <thead>
              <tr>
                <th>Sender Account</th>
                <th>Type</th>
                <th>Inbound Reaction / Message</th>
                <th>Sent Reply</th>
                <th>Status</th>
                <th>Diagnostic Details</th>
                <th>Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id} data-testid={`story-activity-row-${ev.id}`}>
                  <td>
                    <span style={{ fontWeight: 700, color: '#3D2B1F', fontSize: 12.5 }}>
                      @{ev.senderUsername || ev.senderId}
                    </span>
                  </td>
                  <td>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        padding: '2px 7px',
                        borderRadius: 8,
                        background: ev.eventType === 'reply' ? '#EFF6FF' : '#FDF1EC',
                        color: ev.eventType === 'reply' ? '#1D4ED8' : '#C8613D',
                        border: `1px solid ${ev.eventType === 'reply' ? '#BFDBFE' : '#F3C9B8'}`,
                      }}
                    >
                      {ev.eventType}
                    </span>
                  </td>
                  <td style={{ maxWidth: 200, color: '#3D2B1F', fontWeight: 600 }}>{ev.messageText}</td>
                  <td style={{ maxWidth: 200, color: '#5D4330', fontSize: 12 }}>
                    {ev.aiReply || '—'}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {ev.autoReplied && (
                        <span style={{ fontSize: 10.5, fontWeight: 700, background: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0', padding: '2px 7px', borderRadius: 8 }}>
                          Sent
                        </span>
                      )}
                      {ev.failed && (
                        <span style={{ fontSize: 10.5, fontWeight: 700, background: '#FEF2F2', color: '#B91C1C', border: '1px solid #FECACA', padding: '2px 7px', borderRadius: 8 }}>
                          Failed
                        </span>
                      )}
                      {!ev.failed && ev.escalated && (
                        <span style={{ fontSize: 10.5, fontWeight: 700, background: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', padding: '2px 7px', borderRadius: 8 }}>
                          Flagged
                        </span>
                      )}
                      {!ev.autoReplied && !ev.failed && !ev.escalated && (
                        <span style={{ fontSize: 10.5, fontWeight: 700, background: '#F3F4F6', color: '#4B5563', border: '1px solid #E5E7EB', padding: '2px 7px', borderRadius: 8 }}>
                          {ev.deliveryStatus || 'Logged'}
                        </span>
                      )}
                    </div>
                  </td>
                  <td style={{ maxWidth: 260, color: '#8B7355', fontSize: 11.5, lineHeight: 1.4 }}>
                    {ev.reasoning || '—'}
                  </td>
                  <td style={{ color: '#A69279', fontSize: 11, whiteSpace: 'nowrap' }}>
                    {new Date(ev.createdAt).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
