import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  FeatureDiscoveryCallout,
  useFeatureHint,
  type FeatureHintId,
} from '../FeatureDiscoveryCallout';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({
  workspaceId = 'ws-hint-test',
  hintId = 'post_context' as FeatureHintId,
  isAlreadyUsed = false,
}: {
  workspaceId?: string;
  hintId?: FeatureHintId;
  isAlreadyUsed?: boolean;
}) {
  const hint = useFeatureHint(workspaceId, hintId, isAlreadyUsed);
  return (
    <div>
      <FeatureDiscoveryCallout
        visible={hint.visible}
        testId="callout"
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
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('renders for first-time user, dismisses on Close tip (×), and stays dismissed on remount', async () => {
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

    await act(async () => {
      root1.unmount();
    });

    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<Harness />);
    });
    expect(container.querySelector('[data-testid="callout"]')).toBeNull();

    await act(async () => {
      root2.unmount();
    });
  });

  it('disappears immediately when user completes/starts using feature and stays hidden on remount', async () => {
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

    await act(async () => {
      root1.unmount();
    });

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
});
