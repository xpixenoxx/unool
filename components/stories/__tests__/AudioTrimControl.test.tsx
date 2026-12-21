import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AudioTrimControl, formatAudioTime } from '../AudioTrimControl';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('AudioTrimControl', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('formats audio timestamps cleanly', () => {
    expect(formatAudioTime(0)).toBe('0:00');
    expect(formatAudioTime(15)).toBe('0:15');
    expect(formatAudioTime(65.4)).toBe('1:05.4');
  });

  it('displays trim readout, emits start/end updates, and clamps trimStart < trimEnd', () => {
    const onChange = vi.fn();
    const root = createRoot(container);

    act(() => {
      root.render(
        <AudioTrimControl
          durationSec={30}
          trimStartSec={0}
          trimEndSec={15}
          startOffsetSec={0}
          onChange={onChange}
        />
      );
    });

    const summary = container.querySelector('[data-testid="audio-trim-summary"]');
    expect(summary?.textContent).toContain('0:00');
    expect(summary?.textContent).toContain('0:15');
    expect(summary?.textContent).toContain('15.0s');

    // Update Trim Start to 5.5s
    act(() => {
      setNativeInputValue(
        container.querySelector('[data-testid="audio-trim-start-input"]') as HTMLInputElement,
        '5.5'
      );
    });
    expect(onChange).toHaveBeenLastCalledWith({
      durationSec: 30,
      trimStartSec: 5.5,
      trimEndSec: 15,
      startOffsetSec: 0,
    });

    // Update Trim End to 22.0s
    act(() => {
      setNativeInputValue(
        container.querySelector('[data-testid="audio-trim-end-input"]') as HTMLInputElement,
        '22'
      );
    });
    expect(onChange).toHaveBeenLastCalledWith({
      durationSec: 30,
      trimStartSec: 0,
      trimEndSec: 22,
      startOffsetSec: 0,
    });

    // Attempt invalid Trim Start >= Trim End (clamped to keep >= 0.5s clip)
    act(() => {
      setNativeInputValue(
        container.querySelector('[data-testid="audio-trim-start-input"]') as HTMLInputElement,
        '25'
      );
    });
    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1][0];
    expect(lastCall.trimEndSec - lastCall.trimStartSec).toBeGreaterThanOrEqual(0.5);

    act(() => {
      root.unmount();
    });
  });
});
