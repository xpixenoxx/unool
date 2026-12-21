import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StoryInspector } from '../StoryInspector';
import { createEmptyStorySlide, type StoryLayer, type StorySlide, type TextLayer } from '@/lib/stories/schemas';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeSlideWithText(overrides?: Partial<TextLayer['style']>): StorySlide {
  const slide = createEmptyStorySlide(0);
  slide.layers = [
    {
      id: 'txt-1',
      type: 'text',
      role: 'headline',
      text: 'Hey Guys',
      x: 100,
      y: 400,
      width: 800,
      height: 180,
      rotation: 0,
      zIndex: 1,
      opacity: 1,
      locked: false,
      visible: true,
      style: {
        fontFamily: 'Playfair Display',
        fontSize: 76,
        fontWeight: 700,
        fontStyle: 'normal',
        color: '#FFFFFF',
        textAlign: 'center',
        lineHeight: 1.2,
        letterSpacing: 0,
        ...overrides,
      },
      animation: {
        type: 'fade_in',
        startTimeSec: 0,
        durationSec: 0.6,
        delaySec: 0,
        easing: 'ease_out',
      },
    },
  ];
  return slide;
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('StoryInspector Text Color, Highlight, Outline & Apply Changes CTA', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it('streams pending style changes live to mobile preview without the old mini preview strip, commits only on Apply Changes, and supports Reset + re-apply', () => {
    const onUpdateLayer = vi.fn();
    const onPreviewLayerChange = vi.fn();
    let currentSlide = makeSlideWithText();
    const root = createRoot(container);

    const renderInspector = (slide: StorySlide) => {
      act(() => {
        root.render(
          <StoryInspector
            slide={slide}
            selectedLayerId="txt-1"
            mediaLibrary={[]}
            onLoadMediaLibrary={vi.fn()}
            onUpdateSlide={vi.fn()}
            onAddLayer={vi.fn()}
            onUpdateLayer={onUpdateLayer}
            onDeleteLayer={vi.fn()}
            onDuplicateLayer={vi.fn()}
            onReorderLayer={vi.fn()}
            onSelectLayer={vi.fn()}
            onApplyAiVariation={vi.fn()}
            onPreviewLayerChange={onPreviewLayerChange}
            onUploadFile={vi.fn()}
          />
        );
      });
    };

    renderInspector(currentSlide);

    // Open the Text tab
    const textTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Text')
    );
    expect(textTabBtn).toBeDefined();
    act(() => {
      textTabBtn!.click();
    });

    // Old dark mini preview strip must be removed
    expect(container.querySelector('.bg-\\[\\#2A221C\\]')).toBeNull();

    // Pick a vivid Text Color swatch -> immediately pushed to mobile canvas preview
    act(() => {
      (container.querySelector('[data-testid="text-color-swatch-EAB308"]') as HTMLButtonElement).click();
    });
    expect(onPreviewLayerChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        layerId: 'txt-1',
        patch: expect.objectContaining({
          style: expect.objectContaining({ color: '#EAB308' }),
        }),
      })
    );
    expect(onUpdateLayer).not.toHaveBeenCalled();

    // Reset reverts preview back to null without mutating the layer
    const resetBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Reset')
    );
    expect(resetBtn).toBeDefined();
    act(() => {
      resetBtn!.click();
    });
    expect(onPreviewLayerChange).toHaveBeenLastCalledWith(null);
    expect(onUpdateLayer).not.toHaveBeenCalled();

    // Pick a vivid Text Color swatch again
    act(() => {
      (container.querySelector('[data-testid="text-color-swatch-EAB308"]') as HTMLButtonElement).click();
    });
    // Enable Highlight and enter a custom hex
    act(() => {
      (container.querySelector('[data-testid="text-highlight-toggle"]') as HTMLButtonElement).click();
    });
    act(() => {
      setNativeInputValue(
        container.querySelector('[data-testid="text-highlight-hex"]') as HTMLInputElement,
        '#A855F7'
      );
    });
    // Enable Outline and pick a swatch
    act(() => {
      (container.querySelector('[data-testid="text-outline-toggle"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container.querySelector('[data-testid="text-outline-swatch-14110F"]') as HTMLButtonElement).click();
    });

    // Latest live mobile canvas preview includes color + highlight + outline
    expect(onPreviewLayerChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        layerId: 'txt-1',
        patch: expect.objectContaining({
          style: expect.objectContaining({
            color: '#EAB308',
            backgroundColor: '#A855F7',
            strokeColor: '#14110F',
            strokeWidth: 6,
          }),
        }),
      })
    );

    // Before clicking Apply Changes, layer is not mutated yet
    expect(onUpdateLayer).not.toHaveBeenCalled();

    // Click Apply Changes
    act(() => {
      (container.querySelector('[data-testid="apply-text-changes-btn"]') as HTMLButtonElement).click();
    });
    expect(onUpdateLayer).toHaveBeenCalledTimes(1);
    expect(onPreviewLayerChange).toHaveBeenLastCalledWith(null);

    const [id1, patch1, recordHistory1] = onUpdateLayer.mock.calls[0] as [string, Partial<TextLayer>, boolean];
    expect(id1).toBe('txt-1');
    expect(recordHistory1).toBe(true);
    expect(patch1.style?.color).toBe('#EAB308');
    expect(patch1.style?.backgroundColor).toBe('#A855F7');
    expect(patch1.style?.strokeColor).toBe('#14110F');
    expect(patch1.style?.strokeWidth).toBe(6);

    // Simulate parent state update with applied patch
    currentSlide = {
      ...currentSlide,
      layers: currentSlide.layers.map((l) =>
        l.id === 'txt-1' ? ({ ...l, ...patch1 } as StoryLayer) : l
      ),
    };
    renderInspector(currentSlide);

    // Edit again: change text color, toggle Highlight & Outline OFF, click Apply Changes again
    act(() => {
      (container.querySelector('[data-testid="text-color-swatch-22C55E"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container.querySelector('[data-testid="text-highlight-toggle"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container.querySelector('[data-testid="text-outline-toggle"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container.querySelector('[data-testid="apply-text-changes-btn"]') as HTMLButtonElement).click();
    });

    expect(onUpdateLayer).toHaveBeenCalledTimes(2);
    const [, patch2, recordHistory2] = onUpdateLayer.mock.calls[1] as [string, Partial<TextLayer>, boolean];
    expect(recordHistory2).toBe(true);
    expect(patch2.style?.color).toBe('#22C55E');
    expect(patch2.style?.backgroundColor).toBeUndefined();
    expect(patch2.style?.strokeColor).toBeUndefined();
    expect(patch2.style?.strokeWidth).toBeUndefined();

    act(() => {
      root.unmount();
    });
  });
});
