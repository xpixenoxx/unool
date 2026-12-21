import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StoryReactionPanel } from '../StoryReactionPanel';
import { createDefaultStoryEngagementConfig } from '@/lib/stories/schemas';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('StoryReactionPanel', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('shows Instagram-only warning when no Instagram Story destination is selected', () => {
    const root = createRoot(container);
    act(() => {
      root.render(
        <StoryReactionPanel
          config={createDefaultStoryEngagementConfig()}
          onChange={vi.fn()}
          hasInstagramDestination={false}
        />
      );
    });

    expect(container.textContent).toContain('Meta does not expose Story reply webhooks for Facebook Pages');
  });

  it('lets the creator select a preset emoji and add their own custom reaction emoji', () => {
    const onChange = vi.fn();
    const root = createRoot(container);

    act(() => {
      root.render(
        <StoryReactionPanel
          config={createDefaultStoryEngagementConfig()}
          onChange={onChange}
          hasInstagramDestination={true}
        />
      );
    });

    // Click preset 🔥 button
    const fireBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '🔥'
    );
    expect(fireBtn).toBeDefined();
    act(() => {
      fireBtn?.click();
    });

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        positiveReactionEmoji: '🔥',
      })
    );

    // Add custom emoji 🥳
    const customInput = container.querySelector(
      'input[aria-label="Custom reaction emoji"]'
    ) as HTMLInputElement;
    act(() => {
      setNativeInputValue(customInput, '🥳');
    });

    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add')
    );
    act(() => {
      addBtn?.click();
    });

    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        positiveReactionEmoji: '🥳',
        customReactions: ['🥳'],
      })
    );
  });
});
