'use client';

import React from 'react';
import { Check, RefreshCw, Sparkles, Clock } from 'lucide-react';
import { sanitizeTriageRationale } from '@/lib/services/automation/triageRationale';
import { FeatureDiscoveryCallout } from './FeatureDiscoveryCallout';
import type { FlaggedComment } from './types';

export type TriageCategory = 'all' | 'collabs' | 'dms' | 'stories' | 'comments';

export interface TriageCategoryCounts {
  all: number;
  collabs: number;
  dms: number;
  stories: number;
  comments: number;
}

export interface ClassificationStyle {
  bg: string;
  text: string;
  dot: string;
  border: string;
  label: string;
}

interface TriageQueuePanelProps {
  flagged: FlaggedComment[];
  statusFilter: string;
  onStatusFilterChange: (status: string) => void;
  flaggedType: TriageCategory;
  onFlaggedTypeChange: (type: TriageCategory) => void;
  flaggedTypeCounts: TriageCategoryCounts;
  pendingCount: number;
  inboxLoading: boolean;
  editReplies: Record<string, string>;
  setEditReplies: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  editMode: Record<string, boolean>;
  setEditMode: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  onRefresh: () => void;
  onAction: (id: string, action: 'approve' | 'reject' | 'reply', ownerReply?: string) => void;
  triageHint: { visible: boolean; dismiss: () => void; complete: () => void };
  classificationStyles: Record<string, ClassificationStyle>;
}

const CHANNEL_META: ReadonlyArray<{
  id: TriageCategory;
  label: string;
  dotClass: string;
  note: string;
  emptyTitle: string;
  emptyLabel: string;
}> = [
  {
    id: 'all',
    label: 'All',
    dotClass: 'tq-dot--all',
    note: '',
    emptyTitle: 'Triage Queue Clear',
    emptyLabel: 'All pending items have been resolved or approved.',
  },
  {
    id: 'collabs',
    label: 'Collabs & Promotions',
    dotClass: 'tq-dot--collabs',
    note: 'Held without auto-reply for manual review',
    emptyTitle: 'No Collab or Promotion Inquiries',
    emptyLabel: 'collaboration or promotion pitches',
  },
  {
    id: 'dms',
    label: 'Direct Messages',
    dotClass: 'tq-dot--dms',
    note: "Reply within Meta's 24h messaging window",
    emptyTitle: 'No Escalated DMs',
    emptyLabel: 'escalated DMs',
  },
  {
    id: 'stories',
    label: 'Story Replies & Reactions',
    dotClass: 'tq-dot--stories',
    note: "Reply within Meta's 24h messaging window",
    emptyTitle: 'No Flagged Story Replies or Reactions',
    emptyLabel: 'flagged Story replies or reactions',
  },
  {
    id: 'comments',
    label: 'Comments',
    dotClass: 'tq-dot--comments',
    note: 'Public replies posted under the Instagram comment',
    emptyTitle: 'No Flagged Comments',
    emptyLabel: 'flagged comments',
  },
];

const STATUS_FILTERS = ['pending', 'approved', 'replied', 'rejected', 'all'] as const;

function getInitials(handle: string | null | undefined): string {
  const clean = (handle || 'U').replace(/^@/, '').trim();
  if (!clean) return 'U';
  const parts = clean.split(/[._\s-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function TriageQueuePanel({
  flagged,
  statusFilter,
  onStatusFilterChange,
  flaggedType,
  onFlaggedTypeChange,
  flaggedTypeCounts,
  pendingCount,
  inboxLoading,
  editReplies,
  setEditReplies,
  editMode,
  setEditMode,
  onRefresh,
  onAction,
  triageHint,
  classificationStyles,
}: TriageQueuePanelProps) {
  const activeChannelMeta = CHANNEL_META.find((m) => m.id === flaggedType) || CHANNEL_META[0];

  const renderTriageCard = (item: FlaggedComment) => {
    const fallbackStyle = classificationStyles.unrelated || {
      bg: '#F8FAFC',
      text: '#64748B',
      dot: '#94A3B8',
      border: '#E2E8F0',
      label: 'General Conversation',
    };
    const style = classificationStyles[item.classification] || fallbackStyle;
    const isEdit = Boolean(editMode[item.id]);
    const hasSuggestedDraft = Boolean(item.suggested_reply && item.suggested_reply !== 'SKIP');
    const originalSuggested = hasSuggestedDraft ? (item.suggested_reply || '').trim() : '';
    const currentDraft = (
      editReplies[item.id] ?? (hasSuggestedDraft ? item.suggested_reply : '') ?? ''
    ).trim();
    const isCustomEdited = hasSuggestedDraft ? currentDraft !== originalSuggested : true;
    const isDmOrStory = item.item_type === 'dm' || item.item_type === 'story';
    const canSend = hasSuggestedDraft || isEdit;
    const textareaId = `tq-reply-${item.id}`;

    const channelBadgeLabel =
      item.item_type === 'story'
        ? item.story_kind === 'reaction'
          ? 'Story Reaction'
          : 'Story Reply'
        : item.item_type === 'dm'
          ? 'Escalated Direct Message'
          : 'Flagged Comment';
    const channelBadgeClass =
      item.item_type === 'story'
        ? 'tq-pill--story'
        : item.item_type === 'dm'
          ? 'tq-pill--dm'
          : 'tq-pill--comment';

    return (
      <article
        key={item.id}
        data-testid={`triage-card-${item.id}`}
        className={`tq-card ${item.priority === 'high' ? 'tq-card--priority' : ''}`}
      >
        <div className="tq-card-head">
          <div className="tq-identity">
            <span
              className={`tq-avatar ${item.is_vip ? 'tq-avatar--vip' : ''}`}
              aria-hidden="true"
            >
              {getInitials(item.commenter_username)}
            </span>
            <div className="tq-identity-body">
              <div className="tq-username-row">
                <span className="tq-username">@{item.commenter_username || 'unknown'}</span>
                {item.is_vip && (
                  <span className="tq-pill tq-pill--vip">★ VIP</span>
                )}
                {item.is_collab_promo && (
                  <span className="tq-pill tq-pill--collab">Collab &amp; Promotion</span>
                )}
              </div>
              <div className="tq-badges">
                <span className={`tq-pill ${channelBadgeClass}`}>{channelBadgeLabel}</span>
                <span
                  className="tq-pill"
                  style={{
                    background: style.bg,
                    color: style.text,
                    borderColor: style.border,
                  }}
                >
                  {style.label}
                </span>
                {item.lead_score >= 2 && (
                  <span className="tq-pill tq-pill--intent">High Commercial Intent</span>
                )}
                {item.priority === 'high' && (
                  <span className="tq-pill tq-pill--priority">PRIORITY</span>
                )}
              </div>
            </div>
          </div>

          <div className="tq-meta-right">
            {(item.item_type === 'dm' || item.item_type === 'story') && item.window_status && (
              <span className={`tq-window tq-window--${item.window_status}`}>
                <Clock className="h-3 w-3" aria-hidden="true" />
                {item.window_status === 'expired'
                  ? '24h Meta Window Expired'
                  : item.window_status === 'expiring_soon'
                    ? `24h Window: ${Math.max(1, Math.round(item.window_hours_left || 1))}h left`
                    : `24h Window Open (${Math.round(item.window_hours_left || 24)}h)`}
              </span>
            )}
            <span className="tq-time">
              {new Date(item.created_at).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
        </div>

        <blockquote className="tq-quote">“{item.comment_text}”</blockquote>

        {item.reasoning && (
          <div className="tq-rationale">
            <span className="tq-rationale-label">Flag Rationale:</span>
            <span>
              {sanitizeTriageRationale(item.reasoning, {
                channel: item.item_type,
                classification: item.classification,
              })}
            </span>
          </div>
        )}

        {item.status === 'pending' ? (
          <>
            {!isEdit && hasSuggestedDraft && (
              <div className="tq-draft-box">
                <div className="tq-draft-label">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>Suggested Draft</span>
                </div>
                <p className="tq-draft-text">{editReplies[item.id] ?? item.suggested_reply}</p>
              </div>
            )}

            {isEdit && (
              <div className="tq-draft-box">
                <label htmlFor={textareaId} className="tq-draft-label">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>
                    {hasSuggestedDraft ? 'Suggested Draft (Editing)' : 'Your Reply'}
                  </span>
                </label>
                <textarea
                  id={textareaId}
                  className="tq-textarea"
                  placeholder="Write your personal reply..."
                  value={
                    editReplies[item.id] ??
                    (hasSuggestedDraft ? item.suggested_reply : '')
                  }
                  onChange={(e) =>
                    setEditReplies((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                />
              </div>
            )}

            <div className="tq-actions">
              <div className="tq-actions-left">
                {canSend && (
                  <button
                    type="button"
                    className={`tq-btn ${isCustomEdited ? 'tq-btn-primary' : 'tq-btn-espresso'}`}
                    disabled={!currentDraft}
                    onClick={() => {
                      if (!currentDraft) return;
                      if (hasSuggestedDraft && !isCustomEdited) {
                        onAction(item.id, 'approve');
                      } else {
                        onAction(item.id, 'reply', currentDraft);
                      }
                      if (isEdit) {
                        setEditMode((prev) => ({ ...prev, [item.id]: false }));
                      }
                    }}
                  >
                    {isCustomEdited
                      ? isDmOrStory
                        ? 'Send Custom DM'
                        : 'Send Custom Reply'
                      : isDmOrStory
                        ? 'Approve & Send DM'
                        : 'Approve & Post Reply'}
                  </button>
                )}
                <button
                  type="button"
                  className="tq-btn tq-btn-ghost"
                  onClick={() => {
                    if (isEdit) {
                      setEditReplies((prev) => {
                        const next = { ...prev };
                        delete next[item.id];
                        return next;
                      });
                    }
                    setEditMode((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                  }}
                >
                  {isEdit ? 'Cancel' : hasSuggestedDraft ? 'Edit Draft' : 'Write Reply'}
                </button>
              </div>
              <button
                type="button"
                className="tq-btn tq-btn-danger-ghost"
                onClick={() => onAction(item.id, 'reject')}
              >
                Dismiss
              </button>
            </div>
          </>
        ) : (
          <div className="tq-resolution">
            <div className="tq-resolution-head">
              <span>Resolution:</span>
              <span className="tq-resolution-badge">
                <Check className="h-3 w-3" aria-hidden="true" />
                {item.status}
              </span>
            </div>
            {item.owner_reply && (
              <div>Dispatched reply: “{item.owner_reply}”</div>
            )}
          </div>
        )}
      </article>
    );
  };

  const renderGroupedContent = () => {
    if (flaggedType !== 'all') {
      return <div className="tq-cards">{flagged.map(renderTriageCard)}</div>;
    }

    const groups: ReadonlyArray<{
      id: Exclude<TriageCategory, 'all'>;
      label: string;
      dotClass: string;
      note: string;
      items: FlaggedComment[];
    }> = [
      {
        id: 'collabs',
        label: 'Collabs & Promotions',
        dotClass: 'tq-dot--collabs',
        note: 'Held without auto-reply for manual review',
        items: flagged.filter((item) => Boolean(item.is_collab_promo)),
      },
      {
        id: 'dms',
        label: 'Direct Messages',
        dotClass: 'tq-dot--dms',
        note: "Reply within Meta's 24h messaging window",
        items: flagged.filter((item) => !item.is_collab_promo && item.item_type === 'dm'),
      },
      {
        id: 'stories',
        label: 'Story Replies & Reactions',
        dotClass: 'tq-dot--stories',
        note: "Reply within Meta's 24h messaging window",
        items: flagged.filter((item) => !item.is_collab_promo && item.item_type === 'story'),
      },
      {
        id: 'comments',
        label: 'Comments',
        dotClass: 'tq-dot--comments',
        note: 'Public replies posted under the Instagram comment',
        items: flagged.filter(
          (item) =>
            !item.is_collab_promo && item.item_type !== 'dm' && item.item_type !== 'story'
        ),
      },
    ];

    const populatedGroups = groups.filter((g) => g.items.length > 0);
    const emptyGroups = groups.filter((g) => g.items.length === 0);

    return (
      <div className="tq-sections">
        {populatedGroups.map((group) => (
          <section key={group.id} className="tq-section" aria-label={group.label}>
            <div className="tq-section-head">
              <div className="tq-section-title-group">
                <span className={`tq-dot ${group.dotClass}`} aria-hidden="true" />
                <h3 className="tq-section-title">{group.label}</h3>
                <span className="tq-section-count">{group.items.length}</span>
              </div>
              <span className="tq-section-rule" aria-hidden="true" />
              <span className="tq-section-note">{group.note}</span>
            </div>
            <div className="tq-cards">{group.items.map(renderTriageCard)}</div>
          </section>
        ))}

        {emptyGroups.length > 0 && (
          <div className="tq-empty-summary" data-testid="triage-empty-summary">
            <span className="tq-micro-label">Empty categories</span>
            <div className="tq-empty-summary-chips">
              {emptyGroups.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  className="tq-empty-chip"
                  onClick={() => {
                    triageHint.complete();
                    onFlaggedTypeChange(group.id);
                  }}
                >
                  <span className={`tq-dot ${group.dotClass}`} aria-hidden="true" />
                  <span>{group.label} (0)</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="tq-root" data-testid="triage-queue-panel">
      {/* Editorial Header */}
      <header className="tq-header">
        <div>
          <div className="tq-header-title-row">
            <h2 className="tq-header-title un-editorial-font">Triage Queue</h2>
            {pendingCount > 0 && (
              <span className="tq-pending-chip" role="status" aria-atomic="true">
                {pendingCount} Pending
              </span>
            )}
          </div>
          <p className="tq-header-sub">
            VIP contacts appear first, followed by newest items so active 24h DM windows are never buried.
          </p>
        </div>
        <div className="tq-header-actions">
          <button
            type="button"
            className="tq-btn tq-btn-ghost"
            onClick={onRefresh}
            disabled={inboxLoading}
            aria-label="Refresh Queue"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${inboxLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
          <FeatureDiscoveryCallout
            visible={triageHint.visible}
            testId="hint-triage-queue"
            icon="shield"
            eyebrow="Human Safety Net"
            message="Unsure drafts & collabs wait here — every edit trains your AI's voice."
            pointer="top-right"
            placement="below-right"
            onDismiss={triageHint.dismiss}
          />
        </div>
      </header>

      {/* Unified Two-Tier Filter Toolbar */}
      <div className="tq-toolbar">
        <div className="tq-channel-tabs" role="tablist" aria-label="Triage categories">
          {CHANNEL_META.map((tab) => {
            const isActive = flaggedType === tab.id;
            const count = flaggedTypeCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-testid={`triage-type-${tab.id}`}
                className={`tq-channel-tab ${isActive ? 'active' : ''}`}
                onClick={() => {
                  triageHint.complete();
                  onFlaggedTypeChange(tab.id);
                }}
              >
                <span className={`tq-dot ${tab.dotClass}`} aria-hidden="true" />
                <span>{tab.label}</span>
                <span className="tq-tab-count">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="tq-status-row">
          <div className="tq-status-left">
            <span className="tq-micro-label">Status</span>
            <div className="tq-status-pills">
              {STATUS_FILTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  data-testid={`triage-status-${s}`}
                  className={`tq-status-pill ${statusFilter === s ? 'active' : ''}`}
                  aria-pressed={statusFilter === s}
                  onClick={() => onStatusFilterChange(s)}
                >
                  <span>{s.charAt(0).toUpperCase() + s.slice(1)}</span>
                  {s === 'pending' && pendingCount > 0 && (
                    <span className="tq-status-count">{pendingCount}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
          {!inboxLoading && flagged.length > 0 && (
            <span className="tq-time">
              Showing {flagged.length} item{flagged.length === 1 ? '' : 's'}
            </span>
          )}
        </div>
      </div>

      {/* Body */}
      {inboxLoading ? (
        <div className="tq-empty">
          <div className="un-spinner" />
          <p className="tq-empty-sub">Loading review queue...</p>
        </div>
      ) : flagged.length === 0 ? (
        <div className="tq-empty">
          <div className="tq-empty-icon" aria-hidden="true">
            <Check className="h-5 w-5" />
          </div>
          <h3 className="tq-empty-title un-editorial-font">{activeChannelMeta.emptyTitle}</h3>
          <p className="tq-empty-sub">
            {flaggedType === 'all'
              ? activeChannelMeta.emptyLabel
              : `No ${activeChannelMeta.emptyLabel} match the "${statusFilter}" filter.`}
          </p>
        </div>
      ) : (
        renderGroupedContent()
      )}
    </div>
  );
}
