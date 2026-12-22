import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InstagramFirstCommentCard } from '../InstagramFirstCommentCard';
import { INSTAGRAM_FIRST_COMMENT_MAX_CHARS } from '@/lib/platforms/instagram/firstComment';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setNativeTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  descriptor?.set?.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('InstagramFirstCommentCard', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('renders textarea, account badge, and live character counter, and supports typing + Clear', () => {
    const onChange = vi.fn();
    const root = createRoot(container);

    const renderCard = (value: string) => {
      act(() => {
        root.render(
          <InstagramFirstCommentCard
            value={value}
            onChange={onChange}
            accountLabel="@demo_creator"
          />
        );
      });
    };

    renderCard('');
    expect(container.textContent).toContain('Instagram First Comment');
    expect(container.textContent).toContain('@demo_creator');
    expect(
      container.querySelector('[data-testid="instagram-pin-limitation-note"]')?.textContent
    ).toContain('Open on Instagram to Pin');
    expect(container.querySelector('[data-testid="instagram-first-comment-counter"]')?.textContent).toBe(
      `0 / ${INSTAGRAM_FIRST_COMMENT_MAX_CHARS.toLocaleString()}`
    );
    expect(container.querySelector('[data-testid="instagram-first-comment-clear"]')).toBeNull();

    const textarea = container.querySelector(
      '[data-testid="instagram-first-comment-input"]'
    ) as HTMLTextAreaElement;
    act(() => {
      setNativeTextareaValue(textarea, 'Check the link in bio! #launch');
    });
    expect(onChange).toHaveBeenCalledWith('Check the link in bio! #launch');

    renderCard('Check the link in bio! #launch');
    expect(container.querySelector('[data-testid="instagram-first-comment-counter"]')?.textContent).toBe(
      `30 / ${INSTAGRAM_FIRST_COMMENT_MAX_CHARS.toLocaleString()}`
    );

    const clearBtn = container.querySelector(
      '[data-testid="instagram-first-comment-clear"]'
    ) as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    act(() => {
      clearBtn.click();
    });
    expect(onChange).toHaveBeenCalledWith('');

    act(() => {
      root.unmount();
    });
  });

  it('shows validation error when exceeding 2,200 characters', () => {
    const root = createRoot(container);
    const tooLong = 'a'.repeat(INSTAGRAM_FIRST_COMMENT_MAX_CHARS + 15);

    act(() => {
      root.render(<InstagramFirstCommentCard value={tooLong} onChange={vi.fn()} />);
    });

    const err = container.querySelector('[data-testid="instagram-first-comment-error"]');
    expect(err).not.toBeNull();
    expect(err?.textContent).toContain('2,200');
    expect(container.querySelector('[data-testid="instagram-first-comment-counter"]')?.textContent).toBe(
      `${(INSTAGRAM_FIRST_COMMENT_MAX_CHARS + 15).toLocaleString()} / 2,200`
    );

    act(() => {
      root.unmount();
    });
  });
});
