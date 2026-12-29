import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  FeatureDiscoveryCallout,
  resetSessionDismissedHints,
  useFeatureHint,
  type FeatureHintId,
} from '../FeatureDiscoveryCallout';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({
  workspaceId = 'ws-hint-test',
  hintId = 'post_context' as FeatureHintId,
  icon = 'sparkle' as const,
  isAlreadyUsed = false,
}: {
  workspaceId?: string;
  hintId?: FeatureHintId;
  icon?: React.ComponentProps<typeof FeatureDiscoveryCallout>['icon'];
  isAlreadyUsed?: boolean;
}) {
  const hint = useFeatureHint(workspaceId, hintId, isAlreadyUsed);
  return (
    <div>
      <FeatureDiscoveryCallout
        visible={hint.visible}
        testId="callout"
        icon={icon}
        eyebrow="Make AI Sound Like You"
        message="Drop real post facts so replies sound like you."
        pointer="bottom"
        onDismiss={hint.dismiss}
        actionLabel="Try it"
        onAction={hint.complete}
      />
      <button type="button" data-testid="complete-btn" onClick={hint.complete}>
        Use feature
      </button>
    </div>
  );
}

describe('FeatureDiscoveryCallout & useFeatureHint', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    window.localStorage.clear();
    resetSessionDismissedHints();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    container.remove();
  });

  it('dismisses for current session on Close tip (×) and reappears on fresh open until completed', async () => {
    const root1 = createRoot(container);
    await act(async () => {
      root1.render(<Harness />);
    });

    const callout = container.querySelector('[data-testid="callout"]');
    expect(callout).toBeTruthy();
    expect(callout?.className).toContain('un-hint-pill');
    expect(callout?.className).toContain('un-hint-float-below-right');
    expect(callout?.querySelector('.un-hint-medallion')).toBeTruthy();
    expect(callout?.querySelector('.un-hint-live-dot')).toBeTruthy();
    expect(callout?.textContent).toContain('Make AI Sound Like You');

    const closeBtn = container.querySelector('button[aria-label="Close tip"]') as HTMLButtonElement;
    expect(closeBtn).toBeTruthy();
    await act(async () => {
      closeBtn.click();
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();
    expect(window.localStorage.getItem('unool_feature_hints_v1:ws-hint-test')).toBeNull();

    await act(async () => {
      root1.unmount();
    });

    // Same session remount: stays dismissed
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<Harness />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root2.unmount();
    });

    // Fresh page open (new session memory): reappears until actually used
    resetSessionDismissedHints();
    const root3 = createRoot(container);
    await act(async () => {
      root3.render(<Harness />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeTruthy();

    await act(async () => {
      root3.unmount();
    });
  });

  it('ignores legacy dismissed entries in localStorage and still displays until completed', async () => {
    window.localStorage.setItem(
      'unool_feature_hints_v1:ws-hint-legacy',
      JSON.stringify({ post_context: 'dismissed', campaigns: 'completed' })
    );

    const root1 = createRoot(container);
    await act(async () => {
      root1.render(<Harness workspaceId="ws-hint-legacy" hintId="post_context" />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeTruthy();
    await act(async () => {
      root1.unmount();
    });

    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<Harness workspaceId="ws-hint-legacy" hintId="campaigns" />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();
    await act(async () => {
      root2.unmount();
    });
  });

  it('disappears immediately when user completes/starts using feature and stays hidden on fresh open', async () => {
    const root1 = createRoot(container);
    await act(async () => {
      root1.render(<Harness hintId="campaigns" />);
    });

    expect(container.querySelector('[data-testid="callout"]')).toBeTruthy();

    const useBtn = container.querySelector('[data-testid="complete-btn"]') as HTMLButtonElement;
    await act(async () => {
      useBtn.click();
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();
    expect(window.localStorage.getItem('unool_feature_hints_v1:ws-hint-test')).toContain('"campaigns":"completed"');

    await act(async () => {
      root1.unmount();
    });

    // Fresh open (session cleared): still stays hidden because it was completed
    resetSessionDismissedHints();
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<Harness hintId="campaigns" />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root2.unmount();
    });
  });

  it('never renders when isAlreadyUsed is true', async () => {
    const root = createRoot(container);
    await act(async () => {
      root.render(<Harness hintId="automation_power" isAlreadyUsed />);
    });

    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('supports dm_faq hint with book icon and persists completion across remount', async () => {
    const root1 = createRoot(container);
    await act(async () => {
      root1.render(<Harness hintId="dm_faq" icon="book" />);
    });

    const callout = container.querySelector('[data-testid="callout"]');
    expect(callout).toBeTruthy();
    expect(callout?.querySelector('.un-hint-medallion svg path')).toBeTruthy();

    const useBtn = container.querySelector('[data-testid="complete-btn"]') as HTMLButtonElement;
    await act(async () => {
      useBtn.click();
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root1.unmount();
    });

    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<Harness hintId="dm_faq" icon="book" />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root2.unmount();
    });

    const root3 = createRoot(container);
    await act(async () => {
      root3.render(<Harness workspaceId="ws-hint-already-used" hintId="dm_faq" icon="book" isAlreadyUsed />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root3.unmount();
    });
  });

  it('supports mobile swipe-to-close horizontally while ignoring small nudges and vertical scroll', async () => {
    vi.useFakeTimers();

    const createTouchEvent = (type: string, x: number, y: number, isEnd = false) => {
      const touch = { clientX: x, clientY: y, identifier: 1 };
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: isEnd ? [] : [touch] });
      Object.defineProperty(ev, 'changedTouches', { value: [touch] });
      return ev;
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<Harness workspaceId="ws-hint-swipe" hintId="post_context" />);
    });

    const callout = container.querySelector('[data-testid="callout"]') as HTMLDivElement;
    expect(callout).toBeTruthy();

    // 1. Vertical scroll gesture: should NOT swipe or dismiss
    await act(async () => {
      callout.dispatchEvent(createTouchEvent('touchstart', 150, 100));
      callout.dispatchEvent(createTouchEvent('touchmove', 155, 180));
      callout.dispatchEvent(createTouchEvent('touchend', 155, 180, true));
      vi.advanceTimersByTime(250);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeTruthy();
    expect(callout.getAttribute('data-swipe-exit')).toBeNull();

    // 2. Small horizontal nudge (dx = 20): should snap back without dismissing
    await act(async () => {
      callout.dispatchEvent(createTouchEvent('touchstart', 150, 100));
      callout.dispatchEvent(createTouchEvent('touchmove', 170, 102));
      callout.dispatchEvent(createTouchEvent('touchend', 170, 102, true));
      vi.advanceTimersByTime(250);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeTruthy();
    expect(callout.getAttribute('data-swipe-exit')).toBeNull();

    // 3. Horizontal swipe left past threshold (dx = -90): exits left and dismisses for session
    await act(async () => {
      callout.dispatchEvent(createTouchEvent('touchstart', 200, 100));
      callout.dispatchEvent(createTouchEvent('touchmove', 110, 104));
      callout.dispatchEvent(createTouchEvent('touchend', 110, 104, true));
    });
    expect(callout.getAttribute('data-swipe-exit')).toBe('left');

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });

    // Fresh open after swipe-dismiss: should reappear since feature wasn't used
    resetSessionDismissedHints();
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<Harness workspaceId="ws-hint-swipe" hintId="post_context" />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeTruthy();

    await act(async () => {
      root2.unmount();
    });
  });
});
