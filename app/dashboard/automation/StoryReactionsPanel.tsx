'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { RefreshCw, ArrowUpRight, Link2 } from 'lucide-react';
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

function getInitials(handle: string | null | undefined): string {
  const clean = (handle || 'U').replace(/^@/, '').trim();
  if (!clean) return 'U';
  const parts = clean.split(/[._\s-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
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
  const hasContext = accounts.length > 0 || activeStories.length > 0 || lastSyncErrors.length > 0;

  return (
    <div className="sr-root" data-testid="story-reactions-panel">
      {/* Editorial Header */}
      <header className="sr-header">
        <div>
          <h2 className="sr-header-title un-editorial-font">Story Reactions &amp; Replies</h2>
          <p className="sr-header-sub">
            Live feed of Instagram Story emoji reactions, hearts, and message replies — synced from both webhooks and Instagram DM conversations.
          </p>
        </div>

        <div className="sr-header-actions">
          <Link href="/dashboard/stories" className="sr-btn sr-btn-link">
            <span>Stories Studio</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
          <Link href="/dashboard/signal?view=stories" className="sr-btn sr-btn-link">
            <span>Analytics</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
          <button
            type="button"
            data-testid="resync-story-webhooks-btn"
            className="sr-btn sr-btn-ghost"
            disabled={syncingWebhook}
            onClick={handleResyncWebhooks}
            aria-label={syncingWebhook ? 'Re-syncing All Webhooks' : 'Re-sync All Webhooks'}
          >
            <Link2 className={`h-3.5 w-3.5 ${syncingWebhook ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{syncingWebhook ? 'Syncing…' : 'Sync Webhooks'}</span>
          </button>
          <button
            type="button"
            data-testid="sync-story-reactions-btn"
            className="sr-btn sr-btn-primary"
            disabled={syncing}
            onClick={handleSyncStories}
            aria-label={syncing ? 'Syncing Story Reactions' : 'Sync Story Reactions'}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{syncing ? 'Syncing…' : 'Sync Stories'}</span>
          </button>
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
      </header>

      {/* Unified 4-Column KPI Strip */}
      <section className="sr-kpi-strip" aria-label="Story engagement summary">
        <div className="sr-kpi-cell">
          <span className="sr-kpi-label">Total Story Events</span>
          <div className="sr-kpi-value-row">
            <span className="sr-kpi-num un-editorial-font" data-testid="story-stat-total">
              {stats.total}
            </span>
          </div>
        </div>
        <div className="sr-kpi-cell">
          <span className="sr-kpi-label">Emoji Reactions</span>
          <div className="sr-kpi-value-row">
            <span
              className="sr-kpi-num sr-kpi-num--terracotta un-editorial-font"
              data-testid="story-stat-reactions"
            >
              {stats.reactions}
            </span>
            <span className="sr-kpi-sub">{stats.likes} likes</span>
          </div>
        </div>
        <div className="sr-kpi-cell">
          <span className="sr-kpi-label">Story Message Replies</span>
          <div className="sr-kpi-value-row">
            <span
              className="sr-kpi-num sr-kpi-num--cobalt un-editorial-font"
              data-testid="story-stat-replies"
            >
              {stats.replies}
            </span>
          </div>
        </div>
        <div className="sr-kpi-cell">
          <span className="sr-kpi-label">Auto-Replied</span>
          <div className="sr-kpi-value-row">
            <span
              className="sr-kpi-num sr-kpi-num--emerald un-editorial-font"
              data-testid="story-stat-replied"
            >
              {stats.autoReplied}
            </span>
            <span className="sr-kpi-sub">
              {stats.flagged} flagged{stats.failed > 0 ? `, ${stats.failed} failed` : ''}
            </span>
          </div>
        </div>
      </section>

      {/* Compact Two-Row Context Strip (Webhook Health + Active Stories + Diagnostics) */}
      {hasContext && (
        <section className="sr-context-strip" aria-label="Webhook health and active stories">
          {accounts.length > 0 && (
            <div className="sr-context-row">
              <span className="sr-micro-label">Webhook Health</span>
              <div className="sr-context-pills">
                {accounts.map((acct) => {
                  const handle = acct.username
                    ? `@${acct.username.replace(/^@/, '')}`
                    : acct.platformUserId;
                  const okMsgs = acct.hasMessages === true;
                  const okReact = acct.hasReactions === true;
                  const healthy = okMsgs && okReact;
                  return (
                    <div
                      key={acct.connectionId}
                      data-testid={`story-webhook-account-${acct.connectionId}`}
                      className={`sr-account-pill ${healthy ? 'sr-account-pill--ok' : 'sr-account-pill--warn'}`}
                    >
                      <span
                        className="sr-account-dot"
                        style={{ background: healthy ? '#10B981' : '#D97706' }}
                        aria-hidden="true"
                      />
                      <span>{handle}</span>
                      <span style={{ opacity: 0.55 }} aria-hidden="true">·</span>
                      <span>messages: {acct.hasMessages === null ? '?' : okMsgs ? 'ON' : 'OFF'}</span>
                      <span style={{ opacity: 0.55 }} aria-hidden="true">·</span>
                      <span>reactions: {acct.hasReactions === null ? '?' : okReact ? 'ON' : 'OFF'}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeStories.length > 0 && (
            <div className="sr-context-row">
              <span className="sr-micro-label">Active Stories</span>
              <div className="sr-context-pills">
                {activeStories.slice(0, 6).map((s) => (
                  <Link
                    key={s.id}
                    href={`/dashboard/stories?storyId=${encodeURIComponent(s.id)}`}
                    className="sr-story-pill"
                  >
                    <span aria-hidden="true">{s.positiveReactionEmoji}</span>
                    <span className="sr-story-pill-title">{s.title}</span>
                    <span
                      className={`sr-story-state ${s.reactionsEnabled ? 'sr-story-state--on' : 'sr-story-state--off'}`}
                    >
                      {s.reactionsEnabled ? 'ON' : 'OFF'}
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {lastSyncErrors.length > 0 && (
            <div data-testid="story-sync-diagnostics" className="sr-diag-alert" role="alert">
              <strong>Meta API Diagnostics:</strong>
              <ul>
                {lastSyncErrors.map((e, i) => (
                  <li key={i}>
                    <strong>{e.username ? `@${e.username}` : 'Account'}:</strong> {e.error}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* Cohesive Activity Ledger Shell */}
      <section className="sr-ledger-shell" aria-label="Story activity ledger">
        <div className="sr-filter-bar">
          <div className="sr-filter-pills">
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
                aria-pressed={filter === pill.id}
                className={`sr-filter-pill ${filter === pill.id ? 'active' : ''}`}
                onClick={() => {
                  storyReactionsHint.complete();
                  setFilter(pill.id);
                }}
              >
                {pill.label}
              </button>
            ))}
          </div>
          {!loading && (
            <span className="sr-filter-meta">
              Showing {events.length} of {stats.total} event{stats.total === 1 ? '' : 's'}
            </span>
          )}
        </div>

        {loading ? (
          <div className="sr-loading">
            <div className="un-spinner" />
            <p className="sr-empty-desc" style={{ marginBottom: 0 }}>
              Loading Story reactions &amp; replies...
            </p>
          </div>
        ) : events.length === 0 ? (
          <div className="sr-empty">
            <h3 className="sr-empty-title un-editorial-font">
              No Story Reactions or Replies Captured Yet
            </h3>
            <p className="sr-empty-desc">
              Click <strong>Sync Story Reactions</strong> right after reacting to a Story to pull events directly from Instagram conversations, or click <strong>Sync Webhooks</strong> to verify every connected Instagram account has both <code>messages</code> and <code>messaging_reactions</code> enabled.
            </p>
            <button
              type="button"
              className="sr-btn sr-btn-primary"
              disabled={syncing}
              onClick={handleSyncStories}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{syncing ? 'Syncing…' : 'Sync Story Reactions'}</span>
            </button>
            <p className="sr-empty-tip">
              Tip: For private accounts or test accounts in Meta App Development Mode, ensure the reacting account is added as an Instagram Tester or the app is in Live Mode with <code>instagram_business_manage_messages</code>.
            </p>
          </div>
        ) : (
          <div className="sr-table-wrap">
            <table className="sr-table">
              <thead>
                <tr>
                  <th>Sender</th>
                  <th>Type</th>
                  <th>Reaction / Message</th>
                  <th>Reply &amp; Note</th>
                  <th>Status</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id} data-testid={`story-activity-row-${ev.id}`}>
                    <td>
                      <div className="sr-sender">
                        <span className="sr-avatar" aria-hidden="true">
                          {getInitials(ev.senderUsername || ev.senderId)}
                        </span>
                        <span className="sr-sender-handle">
                          @{ev.senderUsername || ev.senderId}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span
                        className={`sr-type-pill ${
                          ev.eventType === 'reply' ? 'sr-type-pill--reply' : 'sr-type-pill--reaction'
                        }`}
                      >
                        {ev.eventType}
                      </span>
                    </td>
                    <td className="sr-inbound-text">{ev.messageText}</td>
                    <td className="sr-reply-cell">
                      <div className="sr-reply-text">{ev.aiReply || '—'}</div>
                      {ev.reasoning && <div className="sr-note-text">{ev.reasoning}</div>}
                    </td>
                    <td>
                      <div className="sr-status-group">
                        {ev.autoReplied && (
                          <span className="sr-status-pill sr-status-pill--sent">Sent</span>
                        )}
                        {ev.failed && (
                          <span className="sr-status-pill sr-status-pill--failed">Failed</span>
                        )}
                        {!ev.failed && ev.escalated && (
                          <span className="sr-status-pill sr-status-pill--flagged">Flagged</span>
                        )}
                        {!ev.autoReplied && !ev.failed && !ev.escalated && (
                          <span className="sr-status-pill sr-status-pill--neutral">
                            {ev.deliveryStatus || 'Logged'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="sr-time-cell">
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
      </section>
    </div>
  );
}
