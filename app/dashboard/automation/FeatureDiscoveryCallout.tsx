'use client';

import React, { useCallback, useEffect, useState } from 'react';

export type FeatureHintId =
  | 'automation_power'
  | 'post_context'
  | 'force_follow_dm'
  | 'campaigns'
  | 'ice_breakers'
  | 'triage_queue'
  | 'brand_materials'
  | 'intent_lab'
  | 'story_reactions';

export type FeatureHintStatus = 'dismissed' | 'completed';

const STORAGE_PREFIX = 'unool_feature_hints_v1:';
const HINT_SYNC_EVENT = 'unool-feature-hint-updated';

function getStorageKey(workspaceId?: string | null): string {
  return `${STORAGE_PREFIX}${workspaceId?.trim() || 'default'}`;
}

function readHintMap(workspaceId?: string | null): Record<string, FeatureHintStatus> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getStorageKey(workspaceId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, FeatureHintStatus>) : {};
  } catch {
    return {};
  }
}

function writeHintStatus(
  workspaceId: string | null | undefined,
  hintId: FeatureHintId,
  status: FeatureHintStatus
): void {
  if (typeof window === 'undefined') return;
  try {
    const key = getStorageKey(workspaceId);
    const current = readHintMap(workspaceId);
    if (current[hintId] === status) return;
    current[hintId] = status;
    window.localStorage.setItem(key, JSON.stringify(current));
    window.dispatchEvent(
      new CustomEvent(HINT_SYNC_EVENT, {
        detail: { workspaceId: workspaceId?.trim() || 'default', hintId, status },
      })
    );
  } catch {
    // Gracefully ignore storage quota/privacy-mode errors
  }
}

export function markFeatureHintCompleted(
  workspaceId: string | null | undefined,
  hintId: FeatureHintId
): void {
  writeHintStatus(workspaceId, hintId, 'completed');
}

export function useFeatureHint(
  workspaceId: string | null | undefined,
  hintId: FeatureHintId,
  isAlreadyUsed = false
): { visible: boolean; dismiss: () => void; complete: () => void } {
  const [hydrated, setHydrated] = useState(false);
  const [status, setStatus] = useState<FeatureHintStatus | null>(null);

  useEffect(() => {
    const map = readHintMap(workspaceId);
    setStatus(map[hintId] ?? null);
    setHydrated(true);
  }, [workspaceId, hintId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetWs = workspaceId?.trim() || 'default';
    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId?: string; hintId?: string; status?: FeatureHintStatus }>).detail;
      if (detail?.workspaceId === targetWs && detail?.hintId === hintId && detail?.status) {
        setStatus(detail.status);
      }
    };
    window.addEventListener(HINT_SYNC_EVENT, onSync);
    return () => window.removeEventListener(HINT_SYNC_EVENT, onSync);
  }, [workspaceId, hintId]);

  useEffect(() => {
    if (!hydrated || !isAlreadyUsed || status === 'completed') return;
    setStatus('completed');
    writeHintStatus(workspaceId, hintId, 'completed');
  }, [hydrated, isAlreadyUsed, status, workspaceId, hintId]);

  const dismiss = useCallback(() => {
    setStatus('dismissed');
    writeHintStatus(workspaceId, hintId, 'dismissed');
  }, [workspaceId, hintId]);

  const complete = useCallback(() => {
    setStatus('completed');
    writeHintStatus(workspaceId, hintId, 'completed');
  }, [workspaceId, hintId]);

  const visible = hydrated && !isAlreadyUsed && status === null;
  return { visible, dismiss, complete };
}

export interface FeatureDiscoveryCalloutProps {
  visible: boolean;
  eyebrow: string;
  title?: string;
  message: string;
  pointer?: 'top-right' | 'top-left' | 'top' | 'bottom' | 'bottom-left' | 'none';
  onDismiss: () => void;
  actionLabel?: string;
  onAction?: () => void;
  testId?: string;
  style?: React.CSSProperties;
}

export function FeatureDiscoveryCallout({
  visible,
  eyebrow,
  title,
  message,
  pointer = 'none',
  onDismiss,
  actionLabel,
  onAction,
  testId,
  style,
}: FeatureDiscoveryCalloutProps) {
  if (!visible) return null;

  return (
    <div
      role="note"
      data-testid={testId}
      className="un-hint-callout"
      style={style}
    >
      {pointer !== 'none' && (
        <span aria-hidden="true" className={`un-hint-caret un-hint-caret-${pointer}`} />
      )}
      <div className="un-hint-body">
        <div className="un-hint-eyebrow-row">
          <span aria-hidden="true" className="un-hint-beacon" />
          <span className="un-hint-eyebrow">{eyebrow}</span>
        </div>
        {title && <div className="un-hint-title">{title}</div>}
        <p className="un-hint-message">{message}</p>
        {actionLabel && onAction && (
          <button
            type="button"
            className="un-hint-action"
            onClick={onAction}
          >
            {actionLabel}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="Close tip"
        className="un-hint-close"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  );
}

export default FeatureDiscoveryCallout;
