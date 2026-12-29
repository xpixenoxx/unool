'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

export type FeatureHintId =
  | 'automation_power'
  | 'post_context'
  | 'force_follow_dm'
  | 'dm_faq'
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
  | 'book'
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

// Dismissals live only in memory for the current page session so hints
// reappear on every fresh open until the user actually completes the feature.
const sessionDismissedMap = new Map<string, Set<FeatureHintId>>();

export function resetSessionDismissedHints(): void {
  sessionDismissedMap.clear();
}

function getWorkspaceKey(workspaceId?: string | null): string {
  return workspaceId?.trim() || 'default';
}

function getStorageKey(workspaceId?: string | null): string {
  return `${STORAGE_PREFIX}${getWorkspaceKey(workspaceId)}`;
}

function readCompletedMap(workspaceId?: string | null): Record<string, FeatureHintStatus> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getStorageKey(workspaceId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const completed: Record<string, FeatureHintStatus> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === 'completed') completed[k] = 'completed';
    }
    return completed;
  } catch {
    return {};
  }
}

function readHintStatus(
  workspaceId: string | null | undefined,
  hintId: FeatureHintId
): FeatureHintStatus | null {
  if (readCompletedMap(workspaceId)[hintId] === 'completed') {
    return 'completed';
  }
  if (sessionDismissedMap.get(getWorkspaceKey(workspaceId))?.has(hintId)) {
    return 'dismissed';
  }
  return null;
}

function writeHintStatus(
  workspaceId: string | null | undefined,
  hintId: FeatureHintId,
  status: FeatureHintStatus
): void {
  if (typeof window === 'undefined') return;
  const wsKey = getWorkspaceKey(workspaceId);
  const currentStatus = readHintStatus(workspaceId, hintId);
  if (currentStatus === status) return;

  if (status === 'completed') {
    sessionDismissedMap.get(wsKey)?.delete(hintId);
    try {
      const completed = readCompletedMap(workspaceId);
      completed[hintId] = 'completed';
      window.localStorage.setItem(getStorageKey(workspaceId), JSON.stringify(completed));
    } catch {
      // Gracefully ignore storage quota/privacy-mode errors
    }
  } else {
    let dismissedSet = sessionDismissedMap.get(wsKey);
    if (!dismissedSet) {
      dismissedSet = new Set<FeatureHintId>();
      sessionDismissedMap.set(wsKey, dismissedSet);
    }
    dismissedSet.add(hintId);
  }

  window.dispatchEvent(
    new CustomEvent(HINT_SYNC_EVENT, {
      detail: { workspaceId: wsKey, hintId, status },
    })
  );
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
    setStatus(readHintStatus(workspaceId, hintId));
  }, [workspaceId, hintId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetWs = getWorkspaceKey(workspaceId);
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
    setStatus(readHintStatus(workspaceId, hintId));
    setHydrated(true);
  }, [workspaceId, hintId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetWs = getWorkspaceKey(workspaceId);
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
    case 'book':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M2.4 3.4h4.1A1.5 1.5 0 018 4.9v8.5a1.2 1.2 0 00-1.2-1.2H2.4V3.4z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
          <path d="M13.6 3.4H9.5A1.5 1.5 0 008 4.9v8.5a1.2 1.2 0 011.2-1.2h4.4V3.4z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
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
  const swipeStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    locked: 'x' | 'y' | null;
    active: boolean;
  }>({ x: 0, y: 0, time: 0, locked: null, active: false });
  const exitTimerRef = useRef<number | null>(null);
  const [swipeX, setSwipeX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const [swipeExitDir, setSwipeExitDir] = useState<-1 | 0 | 1>(0);

  useEffect(() => {
    if (visible) {
      setSwipeX(0);
      setIsSwiping(false);
      setSwipeExitDir(0);
    }
  }, [visible]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, []);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (swipeExitDir !== 0 || e.touches.length !== 1) return;
    const touch = e.touches[0];
    swipeStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      locked: null,
      active: true,
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    if (!start.active || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;

    if (start.locked === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.15) {
        start.locked = 'x';
        setIsSwiping(true);
      } else {
        start.locked = 'y';
        return;
      }
    }

    if (start.locked === 'x') {
      setSwipeX(dx);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    if (!start.active) return;
    const priorLock = start.locked;
    const startX = start.x;
    const startTime = start.time;
    start.active = false;
    start.locked = null;

    if (priorLock !== 'x') {
      setIsSwiping(false);
      setSwipeX(0);
      return;
    }

    const endTouch = e.changedTouches?.[0];
    const finalDx = endTouch ? endTouch.clientX - startX : swipeX;
    const velocity = Math.abs(finalDx) / Math.max(1, Date.now() - startTime);

    if (Math.abs(finalDx) >= 60 || (Math.abs(finalDx) >= 28 && velocity >= 0.4)) {
      const dir: -1 | 1 = finalDx >= 0 ? 1 : -1;
      setIsSwiping(false);
      setSwipeExitDir(dir);
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
      exitTimerRef.current = window.setTimeout(() => {
        exitTimerRef.current = null;
        onDismiss();
      }, 180);
    } else {
      setIsSwiping(false);
      setSwipeX(0);
    }
  };

  const handleTouchCancel = () => {
    swipeStartRef.current.active = false;
    swipeStartRef.current.locked = null;
    setIsSwiping(false);
    setSwipeX(0);
  };

  if (!visible) return null;

  const placementClass = placement !== 'inline' ? `un-hint-float-${placement}` : '';
  const swipeStyle: React.CSSProperties | undefined =
    swipeExitDir !== 0
      ? {
          transform: `translateX(${swipeExitDir * 120}%)`,
          opacity: 0,
          transition: 'transform 180ms cubic-bezier(0.32, 0, 0.67, 0), opacity 180ms ease',
          animation: 'none',
        }
      : isSwiping
        ? {
            transform: `translateX(${swipeX}px)`,
            opacity: Math.max(0.2, 1 - Math.abs(swipeX) / 220),
            transition: 'none',
            animation: 'none',
          }
        : undefined;

  return (
    <div
      role="note"
      data-testid={testId}
      data-swiping={isSwiping ? 'true' : undefined}
      data-swipe-exit={swipeExitDir !== 0 ? (swipeExitDir > 0 ? 'right' : 'left') : undefined}
      className={`un-hint-pill ${placementClass}`.trim()}
      style={swipeStyle ? { ...style, ...swipeStyle } : style}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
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
      <span aria-hidden="true" className="un-hint-swipe-bar" />
    </div>
  );
}

export default FeatureDiscoveryCallout;
