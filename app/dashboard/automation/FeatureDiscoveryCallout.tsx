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

export type FeatureHintIcon =
  | 'bolt'
  | 'sparkle'
  | 'lock'
  | 'target'
  | 'chat'
  | 'shield'
  | 'layers'
  | 'flask'
  | 'flame';

export type FeatureHintPointer =
  | 'top-right'
  | 'top-left'
  | 'top'
  | 'bottom-right'
  | 'bottom-left'
  | 'bottom'
  | 'none';

export type FeatureHintPlacement =
  | 'below-right'
  | 'below-left'
  | 'above-right'
  | 'above-left'
  | 'inline';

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

export function useFeatureHintStatus(
  workspaceId: string | null | undefined,
  hintId: FeatureHintId
): FeatureHintStatus | null {
  const [status, setStatus] = useState<FeatureHintStatus | null>(null);

  useEffect(() => {
    setStatus(readHintMap(workspaceId)[hintId] ?? null);
  }, [workspaceId, hintId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetWs = workspaceId?.trim() || 'default';
    const onSync = (event: Event) => {
      const detail = (
        event as CustomEvent<{ workspaceId?: string; hintId?: string; status?: FeatureHintStatus }>
      ).detail;
      if (detail?.workspaceId === targetWs && detail?.hintId === hintId && detail?.status) {
        setStatus(detail.status);
      }
    };
    window.addEventListener(HINT_SYNC_EVENT, onSync);
    return () => window.removeEventListener(HINT_SYNC_EVENT, onSync);
  }, [workspaceId, hintId]);

  return status;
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
      const detail = (
        event as CustomEvent<{ workspaceId?: string; hintId?: string; status?: FeatureHintStatus }>
      ).detail;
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

function HintIconGlyph({ icon }: { icon: FeatureHintIcon }) {
  switch (icon) {
    case 'bolt':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M9.2 1.8L3.4 9h4.1l-.7 5.2 5.8-7.2H8.5l.7-5.2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      );
    case 'lock':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <rect x="3.2" y="7" width="9.6" height="6.8" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
          <path d="M5.4 7V5.2a2.6 2.6 0 015.2 0V7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'target':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="8" cy="8" r="2.8" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="8" cy="8" r="0.8" fill="currentColor" />
        </svg>
      );
    case 'chat':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M2.6 4.2A1.8 1.8 0 014.4 2.4h7.2a1.8 1.8 0 011.8 1.8v5a1.8 1.8 0 01-1.8 1.8H7.2L4 13.6V11H4.4a1.8 1.8 0 01-1.8-1.8v-5z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
        </svg>
      );
    case 'shield':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M8 1.8l5 2v4c0 3.2-2.1 5.6-5 6.4-2.9-.8-5-3.2-5-6.4v-4l5-2z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
          <path d="M5.8 8.1l1.5 1.5 3-3.1" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'layers':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M8 2.2l5.8 3.2L8 8.6 2.2 5.4 8 2.2z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
          <path d="M2.2 8.6L8 11.8l5.8-3.2" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M2.2 11.2L8 14.2l5.8-3" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" opacity="0.6" />
        </svg>
      );
    case 'flask':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M6.2 2.2h3.6M6.8 2.2v3.6L3.4 11.8A1.4 1.4 0 004.6 14h6.8a1.4 1.4 0 001.2-2.2L9.2 5.8V2.2" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'flame':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M8.4 1.8c.4 2.3-1.4 3.4-1.4 5.2a1.6 1.6 0 003.2.2c0-1.1-.4-1.9-.4-2.8 1.9 1.2 3 3 3 5.1A4.8 4.8 0 013.2 9.5c0-2.6 2.1-4.8 5.2-7.7z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      );
    case 'sparkle':
    default:
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M8 1.8l1.3 4 4 1.3-4 1.3L8 12.4l-1.3-4-4-1.3 4-1.3L8 1.8z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
        </svg>
      );
  }
}

export interface FeatureDiscoveryCalloutProps {
  visible: boolean;
  eyebrow: string;
  title?: string;
  message: string;
  icon?: FeatureHintIcon;
  pointer?: FeatureHintPointer;
  placement?: FeatureHintPlacement;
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
  icon = 'sparkle',
  pointer = 'none',
  placement = 'below-right',
  onDismiss,
  actionLabel,
  onAction,
  testId,
  style,
}: FeatureDiscoveryCalloutProps) {
  if (!visible) return null;

  const placementClass = placement !== 'inline' ? `un-hint-float-${placement}` : '';

  return (
    <div
      role="note"
      data-testid={testId}
      className={`un-hint-pill ${placementClass}`.trim()}
      style={style}
    >
      {pointer !== 'none' && (
        <span aria-hidden="true" className={`un-hint-tail un-hint-tail-${pointer}`} />
      )}
      <div aria-hidden="true" className="un-hint-medallion">
        <HintIconGlyph icon={icon} />
        <span className="un-hint-live-dot" />
      </div>
      <div className="un-hint-copy">
        <div className="un-hint-eyebrow">{eyebrow}</div>
        {title && <div className="un-hint-title">{title}</div>}
        <p className="un-hint-message">{message}</p>
      </div>
      <div className="un-hint-controls">
        {actionLabel && onAction && (
          <button type="button" className="un-hint-cta" onClick={onAction}>
            {actionLabel}
          </button>
        )}
        <button
          type="button"
          aria-label="Close tip"
          className="un-hint-close"
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
    </div>
  );
}

export default FeatureDiscoveryCallout;
