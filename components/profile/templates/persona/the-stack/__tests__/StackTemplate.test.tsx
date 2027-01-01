// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { StackTemplate } from '../index';
import type { PublicProfile } from '@/components/profile/templates/types';

function createBaseProfile(overrides: Partial<PublicProfile> = {}): PublicProfile {
  return {
    id: 'profile-stack-1',
    subdomain: 'bunny',
    name: 'Bunny Studio',
    headline: 'Creator & Strategist',
    bio: 'Building tactile digital experiences.',
    avatarUrl: '',
    location: 'Bengaluru',
    email: 'hello@bunny.test',
    showEmail: true,
    links: [
      {
        id: 'link-1',
        label: 'Instagram',
        url: 'https://instagram.com/local_flex_',
        icon: null,
        clicks: 12,
        order: 0,
        isVisible: true,
      },
    ],
    proofs: [
      {
        id: 'proof-1',
        type: 'metric',
        label: 'Reach',
        value: '250K+',
      } as PublicProfile['proofs'][number],
    ],
    theme: {
      template: 'the-stack',
      preset: 'creative',
      accentColor: '#2563EB',
      customCss: null,
    },
    socialHandles: {
      instagram: 'local_flex_',
    },
    seo: {
      title: 'Bunny Studio',
      description: 'Creator & Strategist',
      image: null,
    },
    ...overrides,
  };
}

function createPointerEvent(
  type: 'pointerenter' | 'pointermove' | 'pointerleave',
  opts: { pointerType?: string; clientX?: number; clientY?: number } = {}
): Event {
  // React 19 delegates onPointerEnter/onPointerLeave from bubbling pointerover/pointerout events
  const domType =
    type === 'pointerenter' ? 'pointerover' : type === 'pointerleave' ? 'pointerout' : 'pointermove';
  const evt = new Event(domType, { bubbles: true, cancelable: true });
  Object.defineProperty(evt, 'pointerType', { value: opts.pointerType ?? 'mouse', configurable: true });
  Object.defineProperty(evt, 'clientX', { value: opts.clientX ?? 200, configurable: true });
  Object.defineProperty(evt, 'clientY', { value: opts.clientY ?? 600, configurable: true });
  return evt;
}

function mockAnchorPositions(container: HTMLElement, tops: number[]) {
  const anchors = container.querySelectorAll<HTMLElement>('[data-stack-anchor]');
  anchors.forEach((anchor, i) => {
    const top = tops[i] ?? i * 700;
    anchor.getBoundingClientRect = () =>
      ({
        top,
        bottom: top,
        left: 0,
        right: 600,
        width: 600,
        height: 0,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
  });

  const wrap = container.querySelector<HTMLElement>('.stack-wrap');
  if (wrap) {
    wrap.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 2800,
        left: 0,
        right: 1200,
        width: 1200,
        height: 2800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

describe('StackTemplate navigation & cursorflow', () => {
  let scrollToSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    scrollToSpy = vi.fn();
    Object.defineProperty(window, 'scrollTo', {
      writable: true,
      configurable: true,
      value: scrollToSpy,
    });
    Object.defineProperty(window, 'scrollY', {
      writable: true,
      configurable: true,
      value: 0,
    });
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders a transparent navigation arrow on every card (4-card profile)', () => {
    const { container } = render(<StackTemplate profile={createBaseProfile()} />);
    const cues = container.querySelectorAll('button.stack-swipe-cue');
    expect(cues).toHaveLength(4);

    expect(screen.getByRole('button', { name: 'Next card: Links & Channels' }).getAttribute('data-direction')).toBe('down');
    expect(screen.getByRole('button', { name: 'Next card: Highlights & Milestones' }).getAttribute('data-direction')).toBe('down');
    expect(screen.getByRole('button', { name: 'Next card: Initiate Contact' }).getAttribute('data-direction')).toBe('down');
    expect(screen.getByRole('button', { name: 'Back to first card' }).getAttribute('data-direction')).toBe('up');

    const cards = container.querySelectorAll('[data-stack-card]');
    expect(cards[0].getAttribute('style')).toContain('--n: 0');
    expect(cards[1].getAttribute('style')).toContain('--n: 1');
    expect(cards[2].getAttribute('style')).toContain('--n: 2');
    expect(cards[3].getAttribute('style')).toContain('--n: 3');
  });

  it('compacts slot indices and points Card 2 directly to Initiate Contact when Card 3 is omitted', () => {
    const profile = createBaseProfile({ proofs: [], recentActivity: [] });
    const { container } = render(<StackTemplate profile={profile} />);

    const cards = container.querySelectorAll('[data-stack-card]');
    expect(cards).toHaveLength(3);
    expect(cards[0].getAttribute('style')).toContain('--n: 0');
    expect(cards[1].getAttribute('style')).toContain('--n: 1');
    expect(cards[2].getAttribute('style')).toContain('--n: 2');

    const cues = container.querySelectorAll('button.stack-swipe-cue');
    expect(cues).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Next card: Links & Channels' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next card: Initiate Contact' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to first card' })).toBeTruthy();
  });

  it('cycles through all cards on click and wraps from last card back to first', () => {
    const { container } = render(<StackTemplate profile={createBaseProfile()} />);
    mockAnchorPositions(container, [0, 740, 1480, 2220]);

    fireEvent.click(screen.getByRole('button', { name: 'Next card: Links & Channels' }));
    // fallback stickyTop for slot 1 = 22 + 18 = 40 -> 740 - 40 = 700
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 700, behavior: 'smooth' });

    fireEvent.click(screen.getByRole('button', { name: 'Next card: Highlights & Milestones' }));
    // fallback stickyTop for slot 2 = 22 + 36 = 58 -> 1480 - 58 = 1422
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 1422, behavior: 'smooth' });

    fireEvent.click(screen.getByRole('button', { name: 'Next card: Initiate Contact' }));
    // fallback stickyTop for slot 3 = 22 + 54 = 76 -> 2220 - 76 = 2144
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 2144, behavior: 'smooth' });

    fireEvent.click(screen.getByRole('button', { name: 'Back to first card' }));
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('triggers shift on mouse hover dwell and cancels cleanly on pointerleave or touch', () => {
    const { container } = render(<StackTemplate profile={createBaseProfile()} />);
    mockAnchorPositions(container, [0, 740, 1480, 2220]);

    const cue0 = screen.getByRole('button', { name: 'Next card: Links & Channels' });
    const cue1 = screen.getByRole('button', { name: 'Next card: Highlights & Milestones' });

    // Touch pointer does NOT arm hover-dwell
    act(() => {
      cue0.dispatchEvent(createPointerEvent('pointerenter', { pointerType: 'touch' }));
    });
    expect(cue0.getAttribute('data-dwelling')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Mouse enter arms dwell; leave before 420ms cancels
    act(() => {
      cue0.dispatchEvent(createPointerEvent('pointerenter', { pointerType: 'mouse', clientX: 250, clientY: 600 }));
    });
    expect(cue0.getAttribute('data-dwelling')).toBe('true');
    act(() => {
      vi.advanceTimersByTime(200);
      cue0.dispatchEvent(createPointerEvent('pointerleave', { pointerType: 'mouse' }));
      vi.advanceTimersByTime(400);
    });
    expect(cue0.getAttribute('data-dwelling')).toBeNull();
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Mouse enter held >= 420ms shifts to Card 2
    act(() => {
      cue0.dispatchEvent(createPointerEvent('pointerenter', { pointerType: 'mouse', clientX: 250, clientY: 600 }));
    });
    expect(cue0.getAttribute('data-dwelling')).toBe('true');
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 700, behavior: 'smooth' });

    // Stationary cursor right after cooldown must NOT trigger a second shift
    act(() => {
      vi.advanceTimersByTime(700);
      cue1.dispatchEvent(createPointerEvent('pointerenter', { pointerType: 'mouse', clientX: 250, clientY: 600 }));
      vi.advanceTimersByTime(500);
    });
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    // Moving the mouse >= 10px after cooldown unlocks dwell and triggers Card 3
    act(() => {
      cue1.dispatchEvent(createPointerEvent('pointermove', { pointerType: 'mouse', clientX: 268, clientY: 600 }));
    });
    expect(cue1.getAttribute('data-dwelling')).toBe('true');
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(scrollToSpy).toHaveBeenCalledTimes(2);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 1422, behavior: 'smooth' });
  });

  it('handles cursorflow wheel scrolling without trapping inner scrollable cards and wraps at end', () => {
    const { container } = render(<StackTemplate profile={createBaseProfile()} />);
    mockAnchorPositions(container, [0, 740, 1480, 2220]);

    const cards = container.querySelectorAll<HTMLElement>('[data-stack-card]');
    const card0Body = cards[0].querySelector<HTMLElement>('.stack-card-body')!;
    const card1Body = cards[1].querySelector<HTMLElement>('.stack-card-body')!;
    const card3Body = cards[3].querySelector<HTMLElement>('.stack-card-body')!;

    // Inner card still has scroll room -> wheel must NOT preventDefault or shift card
    Object.defineProperty(card0Body, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(card0Body, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(card0Body, 'scrollTop', { value: 0, writable: true, configurable: true });

    const innerWheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    card0Body.dispatchEvent(innerWheel);
    expect(innerWheel.defaultPrevented).toBe(false);
    expect(scrollToSpy).not.toHaveBeenCalled();

    // At bottom of Card 1 -> wheel down shifts to Card 2
    card0Body.scrollTop = 700;
    const bottomWheel = new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true });
    act(() => {
      card0Body.dispatchEvent(bottomWheel);
    });
    expect(bottomWheel.defaultPrevented).toBe(true);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 700, behavior: 'smooth' });

    // Wait for cooldown, then wheel up at top of Card 2 -> shifts back to Card 1
    act(() => {
      vi.advanceTimersByTime(600);
    });
    Object.defineProperty(card1Body, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(card1Body, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(card1Body, 'scrollTop', { value: 0, writable: true, configurable: true });

    const upWheel = new WheelEvent('wheel', { deltaY: -60, bubbles: true, cancelable: true });
    act(() => {
      card1Body.dispatchEvent(upWheel);
    });
    expect(upWheel.defaultPrevented).toBe(true);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });

    // Wheel down past end of final card (Card 4) wraps back to Card 1
    act(() => {
      vi.advanceTimersByTime(600);
    });
    Object.defineProperty(card3Body, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(card3Body, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(card3Body, 'scrollTop', { value: 0, writable: true, configurable: true });

    const wrapWheel = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true });
    act(() => {
      card3Body.dispatchEvent(wrapWheel);
    });
    expect(wrapWheel.defaultPrevented).toBe(true);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('allows clicking a peeking earlier card to navigate back without hijacking link clicks', () => {
    const { container } = render(<StackTemplate profile={createBaseProfile()} />);
    mockAnchorPositions(container, [0, 740, 1480, 2220]);

    // Move to Card 3 so Cards 1 and 2 are peeking behind it
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Links & Channels' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Highlights & Milestones' }));

    const cards = container.querySelectorAll<HTMLElement>('[data-stack-card]');
    expect(cards[0].getAttribute('data-peeking')).toBe('true');
    expect(cards[1].getAttribute('data-peeking')).toBe('true');
    expect(cards[2].getAttribute('data-peeking')).toBeNull();

    scrollToSpy.mockClear();

    // Clicking a link inside Card 2 must NOT trigger peeking card navigation
    const igLink = cards[1].querySelector('a.stack-link-row')!;
    fireEvent.click(igLink);
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Clicking Card 1 surface navigates back to Card 1
    fireEvent.click(cards[0]);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('does not auto-scroll to recent activity on direct profile open', () => {
    const origScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    try {
      const profile = createBaseProfile({
        recentActivity: [
          {
            id: 'post-1',
            content: 'Latest post content',
            publishedAt: new Date().toISOString(),
            platforms: [{ platform: 'instagram', url: 'https://instagram.com/p/1' }],
          },
        ],
      });

      const { unmount } = render(<StackTemplate profile={profile} isPreview={false} />);
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
      unmount();

      render(<StackTemplate profile={{ ...profile, autoScroll: false }} isPreview={false} />);
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('auto-scrolls to recent activity only when explicitly requested and not in preview', () => {
    const origScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    try {
      const profile = createBaseProfile({
        autoScroll: true,
        recentActivity: [
          {
            id: 'post-1',
            content: 'Latest post content',
            publishedAt: new Date().toISOString(),
            platforms: [{ platform: 'instagram', url: 'https://instagram.com/p/1' }],
          },
        ],
      });

      // Preview mode suppresses autoScroll even when autoScroll: true
      const { unmount } = render(<StackTemplate profile={profile} isPreview={true} />);
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
      unmount();

      // Live page with explicit autoScroll: true triggers scrollIntoView
      render(<StackTemplate profile={profile} isPreview={false} />);
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(scrollIntoViewSpy).toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('styles the hero portrait image full-bleed with object-fit: cover and no padding', () => {
    const { container } = render(
      <StackTemplate profile={createBaseProfile({ avatarUrl: 'https://example.com/photo.jpg' })} />
    );
    const styleText = Array.from(container.querySelectorAll('style'))
      .map((el) => el.textContent || '')
      .join('\n');

    expect(styleText).toMatch(/\.stack-portrait\s*\{[\s\S]*aspect-ratio:\s*1\s*\/\s*1;/);
    expect(styleText).toMatch(/\.stack-portrait img\s*\{[\s\S]*object-fit:\s*cover;[\s\S]*padding:\s*0;/);
    expect(styleText).not.toMatch(/\.stack-portrait img\s*\{[^}]*object-fit:\s*contain/);
  });

  it('wraps from the last card back to Card 1 on mobile touch swipe-up only when at bottom', () => {
    const createTouchEvent = (type: 'touchstart' | 'touchend', clientX: number, clientY: number) => {
      const evt = new Event(type, { bubbles: true, cancelable: true });
      const list = [{ clientX, clientY }];
      Object.defineProperty(evt, type === 'touchstart' ? 'touches' : 'changedTouches', {
        value: list,
        configurable: true,
      });
      return evt;
    };

    const { container } = render(<StackTemplate profile={createBaseProfile()} />);
    mockAnchorPositions(container, [0, 740, 1480, 2220]);

    const cards = container.querySelectorAll<HTMLElement>('[data-stack-card]');
    const card0Body = cards[0].querySelector<HTMLElement>('.stack-card-body')!;
    const card3Body = cards[3].querySelector<HTMLElement>('.stack-card-body')!;
    card0Body.scrollTop = 180;

    // Navigate to last card (slot 3)
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Links & Channels' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Highlights & Milestones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Initiate Contact' }));
    scrollToSpy.mockClear();

    // Still scrollable inside Card 4 -> swipe-up must NOT wrap to Card 1
    Object.defineProperty(card3Body, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(card3Body, 'clientHeight', { value: 500, configurable: true });
    Object.defineProperty(card3Body, 'scrollTop', { value: 0, writable: true, configurable: true });

    act(() => {
      card3Body.dispatchEvent(createTouchEvent('touchstart', 200, 600));
      card3Body.dispatchEvent(createTouchEvent('touchend', 200, 500));
    });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // At bottom of Card 4 -> swipe-up wraps cleanly to Card 1 and resets Card 1 scrollTop
    card3Body.scrollTop = 700;
    act(() => {
      card3Body.dispatchEvent(createTouchEvent('touchstart', 200, 600));
      card3Body.dispatchEvent(createTouchEvent('touchend', 200, 500));
    });
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(card0Body.scrollTop).toBe(0);
  });

  it('renders an accessible peeking strip button on Card 1 when on the last card', () => {
    const { container } = render(<StackTemplate profile={createBaseProfile()} />);
    mockAnchorPositions(container, [0, 740, 1480, 2220]);

    // Move to Card 4 (slot 3)
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Links & Channels' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Highlights & Milestones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next card: Initiate Contact' }));
    scrollToSpy.mockClear();

    const peekBtn = screen.getByRole('button', { name: 'Back to Identity' });
    expect(peekBtn.getAttribute('data-stack-peek-trigger')).toBe('0');

    fireEvent.click(peekBtn);
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('skips non-scrolling overflow-y: auto ancestors in getScrollParent and scrolls window', () => {
    const wrapper = document.createElement('div');
    wrapper.style.overflowY = 'auto';
    Object.defineProperty(wrapper, 'clientHeight', { value: 800, configurable: true });
    Object.defineProperty(wrapper, 'scrollHeight', { value: 800, configurable: true });
    const wrapperScrollTo = vi.fn();
    wrapper.scrollTo = wrapperScrollTo;
    document.body.appendChild(wrapper);

    try {
      const { container, unmount } = render(<StackTemplate profile={createBaseProfile()} />, {
        container: wrapper,
      });
      mockAnchorPositions(container, [0, 740, 1480, 2220]);

      fireEvent.click(screen.getByRole('button', { name: 'Next card: Links & Channels' }));
      expect(wrapperScrollTo).not.toHaveBeenCalled();
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 700, behavior: 'smooth' });
      unmount();
    } finally {
      wrapper.remove();
    }
  });
});
