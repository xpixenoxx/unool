import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomCommentTemplatesControl } from '../CustomCommentTemplatesControl';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('CustomCommentTemplatesControl', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  it('hides the 3 template inputs when toggled off and enables on toggle click', async () => {
    const onSave = vi.fn();
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <CustomCommentTemplatesControl
          platform="instagram"
          enabled={false}
          templates={[]}
          onSave={onSave}
        />
      );
    });

    expect(container.querySelectorAll('input[type="text"]')).toHaveLength(0);
    const toggle = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(toggle).toBeTruthy();

    await act(async () => {
      toggle.click();
    });

    expect(onSave).toHaveBeenCalledWith({
      customCommentRepliesEnabled: true,
      customCommentReplyTemplates: [],
    });

    await act(async () => {
      root.unmount();
    });
  });

  it('shows warning when enabled with 0 templates and saves all 3 trimmed templates', async () => {
    const onSave = vi.fn();
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <CustomCommentTemplatesControl
          platform="instagram"
          enabled={true}
          templates={[]}
          onSave={onSave}
        />
      );
    });

    expect(container.textContent).toContain('Needs 1+ template');
    expect(container.textContent).toContain('Fill in at least 1 template below');

    const inputs = Array.from(container.querySelectorAll('input[type="text"]')) as HTMLInputElement[];
    expect(inputs).toHaveLength(3);

    await act(async () => {
      setInputValue(inputs[0], '  Sent to your DMs!  ');
      setInputValue(inputs[1], 'Check your inbox now');
      setInputValue(inputs[2], 'Dropped the resource for you');
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save templates')
    ) as HTMLButtonElement;
    expect(saveBtn).toBeTruthy();
    expect(saveBtn.disabled).toBe(false);

    await act(async () => {
      saveBtn.click();
    });

    expect(onSave).toHaveBeenCalledWith({
      customCommentRepliesEnabled: true,
      customCommentReplyTemplates: [
        'Sent to your DMs!',
        'Check your inbox now',
        'Dropped the resource for you',
      ],
    });

    await act(async () => {
      root.unmount();
    });
  });
});
