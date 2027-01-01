'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { rgbaFromHex } from '@/lib/profile/contrast';

export interface StackDeckCardItem {
  id: string;
  title: string;
  inkHex: string;
  className?: string;
  bodyClassName?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
  isDarkScrollbar?: boolean;
  content: React.ReactNode;
}

export interface StackDeckProps {
  cards: StackDeckCardItem[];
  isPreview?: boolean;
  disabled?: boolean;
  wrapClassName?: string;
  wrapStyle?: React.CSSProperties;
  extraCss?: string;
  children?: React.ReactNode;
}

const DWELL_DELAY_MS = 420;
const DWELL_COOLDOWN_MS = 650;
const CLICK_COOLDOWN_MS = 500;
const WHEEL_THRESHOLD = 36;
const WHEEL_END_WRAP_THRESHOLD = 70;
const WHEEL_COOLDOWN_MS = 560;
const WHEEL_WRAP_COOLDOWN_MS = 680;
const WHEEL_IDLE_RESET_MS = 240;
const TOUCH_SWIPE_WRAP_THRESHOLD_PX = 48;
const TOUCH_SWIPE_COOLDOWN_MS = 600;
const MOUSE_UNLOCK_DISTANCE_PX = 10;
const WRAP_UNLOCK_DISTANCE_PX = 12;
const DWELL_RING_RADIUS = 21;
const DWELL_RING_CIRCUMFERENCE = Number((2 * Math.PI * DWELL_RING_RADIUS).toFixed(2));

function getScrollParent(el: HTMLElement | null): HTMLElement | Window {
  if (typeof window === 'undefined' || !el) return window;
  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent);
    if (
      /(auto|scroll|overlay)/.test(style.overflowY) &&
      (parent.clientHeight === 0 || parent.scrollHeight > parent.clientHeight + 1)
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return window;
}

function isWindowScroll(target: HTMLElement | Window): target is Window {
  return target === window;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isMousePointerEvent(e: React.PointerEvent<HTMLElement>): boolean {
  const pt: string | undefined = e.pointerType;
  return pt === undefined || pt === '' || pt === 'mouse';
}

export function StackDeck({
  cards,
  isPreview = false,
  disabled = false,
  wrapClassName = '',
  wrapStyle,
  extraCss = '',
  children,
}: StackDeckProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [dwellingCardIndex, setDwellingCardIndex] = useState<number | null>(null);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const anchorRefs = useRef<Array<HTMLDivElement | null>>([]);
  const cardRefs = useRef<Array<HTMLElement | null>>([]);
  const activeIndexRef = useRef(0);

  const dwellTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dwellLockedUntilRef = useRef(0);
  const requiresMouseMoveRef = useRef(false);
  const lastHoverTriggerPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastButtonPointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const wheelAccumRef = useRef(0);
  const lastWheelTsRef = useRef(0);
  const wheelCooldownUntilRef = useRef(0);
  const touchStartRef = useRef<{
    x: number;
    y: number;
    cardIdx: number;
    wasAtBottom: boolean;
  } | null>(null);
  const touchCooldownUntilRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);

  const cardsRef = useRef(cards);
  cardsRef.current = cards;

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const clearDwellTimer = useCallback(() => {
    if (dwellTimerRef.current) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    setDwellingCardIndex(null);
  }, []);

  useEffect(() => {
    if (disabled) {
      clearDwellTimer();
    }
  }, [disabled, clearDwellTimer]);

  useEffect(() => {
    return () => {
      if (dwellTimerRef.current) clearTimeout(dwellTimerRef.current);
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  // Keep slot index bounded if optional cards toggle dynamically
  useEffect(() => {
    if (activeIndexRef.current >= cards.length) {
      const next = Math.max(0, cards.length - 1);
      activeIndexRef.current = next;
      setActiveIndex(next);
    }
  }, [cards.length]);

  const scrollToCard = useCallback(
    (
      targetIndex: number,
      source?: 'click' | 'hover' | 'wheel' | 'peek' | 'keyboard' | 'touch'
    ) => {
      if (typeof window === 'undefined') return;
      const total = cardsRef.current.length;
      if (total === 0) return;

      const clampedIndex = Math.max(0, Math.min(total - 1, targetIndex));
      if (source !== 'hover') {
        clearDwellTimer();
      }

      const wrapEl = wrapRef.current;
      const anchorEl = anchorRefs.current[clampedIndex];
      const cardEl = cardRefs.current[clampedIndex];
      const scrollParent = getScrollParent(wrapEl);

      const fallbackStickyTop =
        window.innerWidth <= 640 ? 16 + clampedIndex * 20 : 22 + clampedIndex * 18;
      const parsedTop = cardEl ? parseFloat(window.getComputedStyle(cardEl).top) : NaN;
      const stickyTop = Number.isFinite(parsedTop) ? parsedTop : fallbackStickyTop;

      let targetTop = 0;
      if (isWindowScroll(scrollParent)) {
        const currentY =
          window.scrollY ||
          window.pageYOffset ||
          document.documentElement.scrollTop ||
          document.body.scrollTop ||
          0;
        if (clampedIndex === 0) {
          const wrapTop = wrapEl ? wrapEl.getBoundingClientRect().top : 0;
          targetTop = Math.max(0, currentY + wrapTop);
        } else if (anchorEl) {
          targetTop = Math.max(0, currentY + anchorEl.getBoundingClientRect().top - stickyTop);
        }
      } else {
        const parentRect = scrollParent.getBoundingClientRect();
        if (clampedIndex === 0) {
          const wrapTop = wrapEl ? wrapEl.getBoundingClientRect().top : parentRect.top;
          targetTop = Math.max(0, scrollParent.scrollTop + (wrapTop - parentRect.top));
        } else if (anchorEl) {
          targetTop = Math.max(
            0,
            scrollParent.scrollTop + (anchorEl.getBoundingClientRect().top - parentRect.top) - stickyTop
          );
        }
      }

      if (clampedIndex === 0) {
        const firstBody = cardRefs.current[0]?.querySelector('.stack-card-body') as HTMLElement | null;
        if (firstBody) {
          firstBody.scrollTop = 0;
        }
      }

      const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';

      if (isWindowScroll(scrollParent)) {
        if (typeof window.scrollTo === 'function') {
          window.scrollTo({ top: targetTop, behavior });
        } else {
          document.documentElement.scrollTop = targetTop;
        }
      } else {
        if (typeof scrollParent.scrollTo === 'function') {
          scrollParent.scrollTo({ top: targetTop, behavior });
        } else {
          scrollParent.scrollTop = targetTop;
        }
      }

      activeIndexRef.current = clampedIndex;
      setActiveIndex(clampedIndex);
    },
    [clearDwellTimer]
  );

  // Sync --stack-vh with nearest scrollable ancestor & sync activeIndex on native scroll
  useEffect(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl || typeof window === 'undefined') return;

    const scrollParent = getScrollParent(wrapEl);

    const syncViewportHeight = () => {
      if (isWindowScroll(scrollParent)) {
        wrapEl.style.removeProperty('--stack-vh');
      } else if (scrollParent.clientHeight > 0) {
        wrapEl.style.setProperty('--stack-vh', `${scrollParent.clientHeight}px`);
      } else {
        wrapEl.style.removeProperty('--stack-vh');
      }
    };

    const syncActiveCardFromScroll = () => {
      const total = cardsRef.current.length;
      if (total === 0) return;

      const containerTop = isWindowScroll(scrollParent)
        ? 0
        : scrollParent.getBoundingClientRect().top;

      let nextActive = 0;
      for (let i = 0; i < total; i += 1) {
        const anchorEl = anchorRefs.current[i];
        const cardEl = cardRefs.current[i];
        if (!anchorEl) continue;

        const fallbackStickyTop =
          window.innerWidth <= 640 ? 16 + i * 20 : 22 + i * 18;
        const parsedTop = cardEl ? parseFloat(window.getComputedStyle(cardEl).top) : NaN;
        const stickyTop = Number.isFinite(parsedTop) ? parsedTop : fallbackStickyTop;

        const anchorOffset = anchorEl.getBoundingClientRect().top - containerTop;
        if (anchorOffset <= stickyTop + 40) {
          nextActive = i;
        }
      }

      if (nextActive !== activeIndexRef.current) {
        activeIndexRef.current = nextActive;
        setActiveIndex(nextActive);
      }
    };

    const handleScroll = () => {
      if (typeof requestAnimationFrame === 'function') {
        if (scrollRafRef.current !== null) return;
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = null;
          syncActiveCardFromScroll();
        });
      } else {
        syncActiveCardFromScroll();
      }
    };

    syncViewportHeight();
    syncActiveCardFromScroll();

    let resizeObserver: ResizeObserver | null = null;
    if (!isWindowScroll(scrollParent) && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        syncViewportHeight();
        syncActiveCardFromScroll();
      });
      resizeObserver.observe(scrollParent);
    }

    const handleResize = () => {
      syncViewportHeight();
      syncActiveCardFromScroll();
    };

    window.addEventListener('resize', handleResize);
    scrollParent.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      window.removeEventListener('resize', handleResize);
      scrollParent.removeEventListener('scroll', handleScroll);
      if (resizeObserver) resizeObserver.disconnect();
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [cards.length]);

  // Cursorflow wheel-at-boundary shifting (including wrap back to Card 1 at end of stack)
  useEffect(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl) return;

    const handleWheel = (e: WheelEvent) => {
      if (disabledRef.current) return;
      if (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;

      const total = cardsRef.current.length;
      if (total <= 1) return;

      const targetEl = e.target as HTMLElement | null;
      const cardEl =
        (targetEl?.closest('[data-stack-card]') as HTMLElement | null) ||
        cardRefs.current[activeIndexRef.current] ||
        null;

      const parsedIdx = cardEl?.dataset.stackCard
        ? Number.parseInt(cardEl.dataset.stackCard, 10)
        : NaN;
      const currentIdx =
        Number.isFinite(parsedIdx) && parsedIdx >= 0 && parsedIdx < total
          ? parsedIdx
          : activeIndexRef.current;

      const bodyEl = cardEl?.querySelector('.stack-card-body') as HTMLElement | null;
      const canScrollDown = bodyEl
        ? bodyEl.scrollTop + bodyEl.clientHeight < bodyEl.scrollHeight - 2
        : false;
      const canScrollUp = bodyEl ? bodyEl.scrollTop > 2 : false;

      if ((e.deltaY > 0 && canScrollDown) || (e.deltaY < 0 && canScrollUp)) {
        wheelAccumRef.current = 0;
        return;
      }

      const now = Date.now();
      if (now < wheelCooldownUntilRef.current) {
        e.preventDefault();
        return;
      }

      const directionChanged =
        (wheelAccumRef.current > 0 && e.deltaY < 0) ||
        (wheelAccumRef.current < 0 && e.deltaY > 0);
      if (directionChanged || now - lastWheelTsRef.current > WHEEL_IDLE_RESET_MS) {
        wheelAccumRef.current = 0;
      }

      wheelAccumRef.current += e.deltaY;
      lastWheelTsRef.current = now;

      if (wheelAccumRef.current > 0) {
        if (currentIdx < total - 1 && wheelAccumRef.current >= WHEEL_THRESHOLD) {
          e.preventDefault();
          wheelAccumRef.current = 0;
          wheelCooldownUntilRef.current = now + WHEEL_COOLDOWN_MS;
          scrollToCard(currentIdx + 1, 'wheel');
        } else if (currentIdx === total - 1 && wheelAccumRef.current >= WHEEL_END_WRAP_THRESHOLD) {
          e.preventDefault();
          wheelAccumRef.current = 0;
          wheelCooldownUntilRef.current = now + WHEEL_WRAP_COOLDOWN_MS;
          scrollToCard(0, 'wheel');
        }
      } else if (wheelAccumRef.current < 0) {
        if (currentIdx > 0 && wheelAccumRef.current <= -WHEEL_THRESHOLD) {
          e.preventDefault();
          wheelAccumRef.current = 0;
          wheelCooldownUntilRef.current = now + WHEEL_COOLDOWN_MS;
          scrollToCard(currentIdx - 1, 'wheel');
        }
      }
    };

    wrapEl.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      wrapEl.removeEventListener('wheel', handleWheel);
    };
  }, [scrollToCard]);

  // Mobile touch swipe-up wrap at the bottom of the final card back to Card 1
  useEffect(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (disabledRef.current || e.touches.length !== 1) {
        touchStartRef.current = null;
        return;
      }

      const total = cardsRef.current.length;
      if (total <= 1) {
        touchStartRef.current = null;
        return;
      }

      const touch = e.touches[0];
      const targetEl = e.target as HTMLElement | null;
      const cardEl =
        (targetEl?.closest('[data-stack-card]') as HTMLElement | null) ||
        cardRefs.current[activeIndexRef.current] ||
        null;

      const parsedIdx = cardEl?.dataset.stackCard
        ? Number.parseInt(cardEl.dataset.stackCard, 10)
        : NaN;
      const cardIdx =
        Number.isFinite(parsedIdx) && parsedIdx >= 0 && parsedIdx < total
          ? parsedIdx
          : activeIndexRef.current;

      const bodyEl = cardEl?.querySelector('.stack-card-body') as HTMLElement | null;
      const wasAtBottom = bodyEl
        ? bodyEl.scrollTop + bodyEl.clientHeight >= bodyEl.scrollHeight - 2
        : true;

      touchStartRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        cardIdx,
        wasAtBottom,
      };
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      if (disabledRef.current || !start || e.changedTouches.length === 0) return;

      const total = cardsRef.current.length;
      if (total <= 1) return;

      const endTouch = e.changedTouches[0];
      const deltaY = start.y - endTouch.clientY;
      const deltaX = Math.abs(start.x - endTouch.clientX);

      if (Math.abs(deltaY) < TOUCH_SWIPE_WRAP_THRESHOLD_PX || Math.abs(deltaY) <= deltaX * 1.25) {
        return;
      }
      if (Date.now() < touchCooldownUntilRef.current) return;

      if (
        (start.cardIdx === total - 1 || activeIndexRef.current === total - 1) &&
        start.wasAtBottom &&
        deltaY >= TOUCH_SWIPE_WRAP_THRESHOLD_PX
      ) {
        touchCooldownUntilRef.current = Date.now() + TOUCH_SWIPE_COOLDOWN_MS;
        scrollToCard(0, 'touch');
      }
    };

    const handleTouchCancel = () => {
      touchStartRef.current = null;
    };

    wrapEl.addEventListener('touchstart', handleTouchStart, { passive: true });
    wrapEl.addEventListener('touchend', handleTouchEnd, { passive: true });
    wrapEl.addEventListener('touchcancel', handleTouchCancel, { passive: true });
    return () => {
      wrapEl.removeEventListener('touchstart', handleTouchStart);
      wrapEl.removeEventListener('touchend', handleTouchEnd);
      wrapEl.removeEventListener('touchcancel', handleTouchCancel);
    };
  }, [scrollToCard]);

  // Unlock hover-dwell after cooldown when the user moves the pointer on the container
  useEffect(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl) return;

    const handleWrapPointerMove = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      if (!requiresMouseMoveRef.current) return;
      if (Date.now() < dwellLockedUntilRef.current) return;

      const triggerPos = lastHoverTriggerPosRef.current;
      if (!triggerPos) {
        requiresMouseMoveRef.current = false;
        return;
      }
      const distance = Math.hypot(e.clientX - triggerPos.x, e.clientY - triggerPos.y);
      if (distance >= WRAP_UNLOCK_DISTANCE_PX) {
        requiresMouseMoveRef.current = false;
      }
    };

    wrapEl.addEventListener('pointermove', handleWrapPointerMove);
    return () => {
      wrapEl.removeEventListener('pointermove', handleWrapPointerMove);
    };
  }, []);

  // Keyboard navigation at card boundaries
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (disabledRef.current) return;
      if (e.key !== 'ArrowDown' && e.key !== 'PageDown' && e.key !== 'ArrowUp' && e.key !== 'PageUp') {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (isPreview && wrapRef.current && target && !wrapRef.current.contains(target)) {
        return;
      }

      const total = cardsRef.current.length;
      if (total <= 1) return;

      const currentIdx = activeIndexRef.current;
      const cardEl = cardRefs.current[currentIdx];
      const bodyEl = cardEl?.querySelector('.stack-card-body') as HTMLElement | null;
      const canScrollDown = bodyEl
        ? bodyEl.scrollTop + bodyEl.clientHeight < bodyEl.scrollHeight - 2
        : false;
      const canScrollUp = bodyEl ? bodyEl.scrollTop > 2 : false;

      if ((e.key === 'ArrowDown' || e.key === 'PageDown') && !canScrollDown) {
        e.preventDefault();
        scrollToCard((currentIdx + 1) % total, 'keyboard');
      } else if ((e.key === 'ArrowUp' || e.key === 'PageUp') && !canScrollUp && currentIdx > 0) {
        e.preventDefault();
        scrollToCard(currentIdx - 1, 'keyboard');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPreview, scrollToCard]);

  // Arm hover-dwell on a transparent cue button
  const armDwell = useCallback(
    (slotIndex: number, nextIndex: number, clientX: number, clientY: number) => {
      clearDwellTimer();
      lastButtonPointerPosRef.current = { x: clientX, y: clientY };
      setDwellingCardIndex(slotIndex);

      dwellTimerRef.current = setTimeout(() => {
        dwellTimerRef.current = null;
        setDwellingCardIndex(null);
        requiresMouseMoveRef.current = true;
        lastHoverTriggerPosRef.current = {
          x: lastButtonPointerPosRef.current.x,
          y: lastButtonPointerPosRef.current.y,
        };
        dwellLockedUntilRef.current = Date.now() + DWELL_COOLDOWN_MS;
        scrollToCard(nextIndex, 'hover');
      }, DWELL_DELAY_MS);
    },
    [clearDwellTimer, scrollToCard]
  );

  const handleCuePointerEnter = useCallback(
    (slotIndex: number, nextIndex: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
      if (disabledRef.current) return;
      if (!isMousePointerEvent(e)) return;
      lastButtonPointerPosRef.current = { x: e.clientX ?? 0, y: e.clientY ?? 0 };
      if (Date.now() < dwellLockedUntilRef.current || requiresMouseMoveRef.current) return;
      armDwell(slotIndex, nextIndex, e.clientX ?? 0, e.clientY ?? 0);
    },
    [armDwell]
  );

  const handleCuePointerMove = useCallback(
    (slotIndex: number, nextIndex: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
      if (disabledRef.current) return;
      if (!isMousePointerEvent(e)) return;

      const cx = e.clientX ?? 0;
      const cy = e.clientY ?? 0;
      lastButtonPointerPosRef.current = { x: cx, y: cy };

      // Subtle magnetic pull toward cursor
      if (!prefersReducedMotion()) {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const rawX = ((cx - (rect.left + rect.width / 2)) / (rect.width / 2)) * 4;
          const rawY = ((cy - (rect.top + rect.height / 2)) / (rect.height / 2)) * 4;
          const mx = Math.max(-4, Math.min(4, rawX));
          const my = Math.max(-4, Math.min(4, rawY));
          e.currentTarget.style.setProperty('--mx', `${mx.toFixed(2)}px`);
          e.currentTarget.style.setProperty('--my', `${my.toFixed(2)}px`);
        }
      }

      if (Date.now() >= dwellLockedUntilRef.current) {
        if (requiresMouseMoveRef.current) {
          const triggerPos = lastHoverTriggerPosRef.current;
          const dist = triggerPos ? Math.hypot(cx - triggerPos.x, cy - triggerPos.y) : MOUSE_UNLOCK_DISTANCE_PX;
          if (dist >= MOUSE_UNLOCK_DISTANCE_PX) {
            requiresMouseMoveRef.current = false;
            armDwell(slotIndex, nextIndex, cx, cy);
          }
        } else if (dwellTimerRef.current === null) {
          armDwell(slotIndex, nextIndex, cx, cy);
        }
      }
    },
    [armDwell]
  );

  const handleCuePointerLeave = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      clearDwellTimer();
      e.currentTarget.style.setProperty('--mx', '0px');
      e.currentTarget.style.setProperty('--my', '0px');
      if (Date.now() >= dwellLockedUntilRef.current) {
        requiresMouseMoveRef.current = false;
      }
    },
    [clearDwellTimer]
  );

  const handleCueClick = useCallback(
    (nextIndex: number) => () => {
      if (disabledRef.current) return;
      clearDwellTimer();
      dwellLockedUntilRef.current = Date.now() + CLICK_COOLDOWN_MS;
      requiresMouseMoveRef.current = true;
      lastHoverTriggerPosRef.current = {
        x: lastButtonPointerPosRef.current.x,
        y: lastButtonPointerPosRef.current.y,
      };
      scrollToCard(nextIndex, 'click');
    },
    [clearDwellTimer, scrollToCard]
  );

  const handleCardClick = useCallback(
    (slotIndex: number) => (e: React.MouseEvent<HTMLElement>) => {
      if (disabledRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('a, button, input, textarea, select')) return;

      let isPeeking = slotIndex < activeIndexRef.current;
      if (!isPeeking && slotIndex < cardsRef.current.length - 1) {
        const nextCardEl = cardRefs.current[slotIndex + 1];
        if (nextCardEl) {
          const nextRect = nextCardEl.getBoundingClientRect();
          const currentRect = e.currentTarget.getBoundingClientRect();
          if (nextRect.top < currentRect.bottom - 12 && e.clientY < nextRect.top) {
            isPeeking = true;
          }
        }
      }

      if (!isPeeking) return;
      scrollToCard(slotIndex, 'peek');
    },
    [scrollToCard]
  );

  const renderCardCue = (slotIndex: number) => {
    const card = cards[slotIndex];
    if (!card || cards.length <= 1) return null;

    const isLast = slotIndex === cards.length - 1;
    const nextIndex = isLast ? 0 : slotIndex + 1;
    const nextCard = cards[nextIndex];
    const ariaLabel = isLast ? 'Back to first card' : `Next card: ${nextCard.title}`;
    const title = isLast ? 'Back to first card' : `Next: ${nextCard.title}`;
    const isDwelling = dwellingCardIndex === slotIndex;

    const cueStyle = {
      '--cue-bg': rgbaFromHex(card.inkHex, 0.08),
      '--cue-bg-hover': rgbaFromHex(card.inkHex, 0.16),
      '--cue-border': rgbaFromHex(card.inkHex, 0.22),
      '--cue-ink': card.inkHex,
    } as React.CSSProperties;

    return (
      <div className="stack-card-footer">
        <button
          type="button"
          className="stack-swipe-cue"
          style={cueStyle}
          data-direction={isLast ? 'up' : 'down'}
          data-dwelling={isDwelling ? 'true' : undefined}
          data-stack-cue={slotIndex}
          onClick={handleCueClick(nextIndex)}
          onPointerEnter={handleCuePointerEnter(slotIndex, nextIndex)}
          onPointerMove={handleCuePointerMove(slotIndex, nextIndex)}
          onPointerLeave={handleCuePointerLeave}
          title={title}
          aria-label={ariaLabel}
        >
          <svg
            className="stack-dwell-ring"
            viewBox="0 0 48 48"
            aria-hidden="true"
          >
            <circle cx="24" cy="24" r={DWELL_RING_RADIUS} />
          </svg>
          <svg
            className="stack-swipe-icon"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {isLast ? (
              <>
                <polyline points="7 14 12 9 17 14" />
                <polyline points="7 19 12 14 17 19" />
              </>
            ) : (
              <>
                <polyline points="7 6 12 11 17 6" />
                <polyline points="7 12 12 17 17 12" />
              </>
            )}
          </svg>
        </button>
      </div>
    );
  };

  const combinedWrapClass = wrapClassName
    ? `stack-wrap overflow-x-clip ${wrapClassName}`
    : 'stack-wrap overflow-x-clip';

  return (
    <div ref={wrapRef} className={combinedWrapClass} style={wrapStyle}>
      <style>{`
        .stack-wrap {
          --stack-bg: #f4f0e8;
          --stack-text-dark: #171714;
          --stack-text-light: #ece6d8;

          font-family: 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          background: var(--stack-bg);
          color: var(--stack-text-dark);
          min-height: 100vh;
          width: 100%;
          padding: 22px 14px 32px;
          position: relative;
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
        }

        .stack-container {
          max-width: 620px;
          margin: 0 auto;
          position: relative;
        }

        .stack-anchor {
          height: 0;
          width: 0;
          pointer-events: none;
          position: relative;
        }

        /* Hardware-Accelerated Stacking Physics with Guaranteed 5-6mm Margins */
        .stack-card {
          position: sticky;
          top: calc(22px + var(--n, 0) * 18px);
          border-radius: 26px;
          padding: clamp(16px, 2.8vw, 24px);
          margin-bottom: 28px;
          box-shadow: 0 14px 40px rgba(42, 42, 39, 0.14), 0 2px 10px rgba(0, 0, 0, 0.05);
          transform: translate3d(0, 0, 0);
          will-change: transform;
          transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
          min-height: calc(var(--stack-vh, 100dvh) - 44px - var(--n, 0) * 18px);
          max-height: calc(var(--stack-vh, 100dvh) - 44px - var(--n, 0) * 18px);
          overflow: hidden;
          display: flex;
          flex-direction: column;
        }

        .stack-peek-trigger {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          height: 28px;
          z-index: 5;
          padding: 0;
          margin: 0;
          border: 0;
          background: transparent;
          cursor: pointer;
          touch-action: manipulation;
          -webkit-tap-highlight-color: transparent;
        }

        .stack-card[data-last-card="true"] {
          margin-bottom: 0;
        }

        .stack-card[data-peeking="true"] {
          cursor: pointer;
        }

        .stack-card-body {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          overflow-x: hidden;
          overscroll-behavior: auto;
          -webkit-overflow-scrolling: touch;
          display: flex;
          flex-direction: column;
        }

        .stack-card-body::-webkit-scrollbar {
          width: 4px;
        }
        .stack-card-body::-webkit-scrollbar-track {
          background: transparent;
        }
        .stack-card-body::-webkit-scrollbar-thumb {
          background: rgba(0, 0, 0, 0.15);
          border-radius: 4px;
        }
        .stack-card[data-dark-scrollbar="true"] .stack-card-body::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.22);
        }

        .stack-card-footer {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          justify-content: center;
          padding-top: 10px;
          padding-bottom: max(2px, env(safe-area-inset-bottom, 0px));
        }

        /* Responsive Mobile Clearance */
        @media (max-width: 640px) {
          .stack-wrap {
            padding: 16px 8px calc(24px + env(safe-area-inset-bottom, 0px));
          }
          .stack-card {
            top: calc(16px + var(--n, 0) * 20px);
            padding: 14px 14px;
            border-radius: 20px;
            min-height: calc(var(--stack-vh, 100dvh) - 32px - env(safe-area-inset-bottom, 0px) - var(--n, 0) * 20px);
            max-height: calc(var(--stack-vh, 100dvh) - 32px - env(safe-area-inset-bottom, 0px) - var(--n, 0) * 20px);
          }
        }

        /* Transparent Glassmorphic Navigation Arrow Cue */
        .stack-swipe-cue {
          position: relative;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 44px;
          height: 44px;
          padding: 0;
          margin: 0 auto;
          border-radius: 50%;
          background: var(--cue-bg, rgba(0, 0, 0, 0.08));
          border: 1px solid var(--cue-border, rgba(0, 0, 0, 0.22));
          color: var(--cue-ink, #171714);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          cursor: pointer;
          user-select: none;
          touch-action: manipulation;
          -webkit-tap-highlight-color: transparent;
          transform: translate3d(var(--mx, 0px), var(--my, 0px), 0);
          transition: background 0.2s ease, border-color 0.2s ease, transform 0.16s cubic-bezier(0.16, 1, 0.3, 1);
        }

        .stack-swipe-cue:hover,
        .stack-swipe-cue:focus-visible {
          background: var(--cue-bg-hover, rgba(0, 0, 0, 0.16));
          border-color: var(--cue-ink, #171714);
        }

        .stack-swipe-cue:focus-visible {
          outline: 2px solid var(--cue-ink, #171714);
          outline-offset: 2px;
        }

        .stack-dwell-ring {
          position: absolute;
          inset: -3px;
          width: calc(100% + 6px);
          height: calc(100% + 6px);
          pointer-events: none;
          transform: rotate(-90deg);
        }

        .stack-dwell-ring circle {
          fill: none;
          stroke: var(--cue-ink, #171714);
          stroke-width: 2;
          stroke-linecap: round;
          stroke-dasharray: ${DWELL_RING_CIRCUMFERENCE};
          stroke-dashoffset: ${DWELL_RING_CIRCUMFERENCE};
          opacity: 0;
          transition: opacity 0.12s ease, stroke-dashoffset 0.12s linear;
        }

        .stack-swipe-cue[data-dwelling="true"] .stack-dwell-ring circle {
          opacity: 0.92;
          stroke-dashoffset: 0;
          transition: opacity 0.12s ease, stroke-dashoffset ${DWELL_DELAY_MS}ms linear;
        }

        .stack-swipe-cue[data-direction="down"] .stack-swipe-icon {
          animation: stackSwipeFloatDown 2s infinite ease-in-out;
        }

        .stack-swipe-cue[data-direction="up"] .stack-swipe-icon {
          animation: stackSwipeFloatUp 2s infinite ease-in-out;
        }

        @media (prefers-reduced-motion: reduce) {
          .stack-swipe-cue .stack-swipe-icon,
          .stack-card,
          .stack-swipe-cue,
          .stack-dwell-ring circle {
            animation: none !important;
            transition: none !important;
          }
        }

        @keyframes stackSwipeFloatDown {
          0%, 100% {
            transform: translateY(0);
            opacity: 0.65;
          }
          50% {
            transform: translateY(3px);
            opacity: 1;
          }
        }

        @keyframes stackSwipeFloatUp {
          0%, 100% {
            transform: translateY(0);
            opacity: 0.65;
          }
          50% {
            transform: translateY(-3px);
            opacity: 1;
          }
        }

        ${extraCss}
      `}</style>

      <main className="stack-container">
        {cards.map((card, slotIndex) => {
          const isLast = slotIndex === cards.length - 1;
          const cardClass = card.className ? `stack-card ${card.className}` : 'stack-card';
          const bodyClass = card.bodyClassName
            ? `stack-card-body ${card.bodyClassName}`
            : 'stack-card-body';

          return (
            <React.Fragment key={card.id}>
              <div
                ref={(el) => {
                  anchorRefs.current[slotIndex] = el;
                }}
                className="stack-anchor"
                data-stack-anchor={slotIndex}
                aria-hidden="true"
              />
              <section
                ref={(el) => {
                  cardRefs.current[slotIndex] = el;
                }}
                className={cardClass}
                style={
                  {
                    ...card.style,
                    '--n': slotIndex,
                    zIndex: 10 + slotIndex * 10,
                  } as React.CSSProperties
                }
                data-stack-card={slotIndex}
                data-last-card={isLast ? 'true' : undefined}
                data-dark-scrollbar={card.isDarkScrollbar ? 'true' : undefined}
                data-peeking={slotIndex < activeIndex ? 'true' : undefined}
                onClick={handleCardClick(slotIndex)}
                aria-label={card.ariaLabel || card.title}
              >
                {slotIndex < activeIndex && (
                  <button
                    type="button"
                    className="stack-peek-trigger"
                    data-stack-peek-trigger={slotIndex}
                    aria-label={`Back to ${card.title}`}
                    title={`Back to ${card.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      scrollToCard(slotIndex, 'peek');
                    }}
                  />
                )}
                <div className={bodyClass}>{card.content}</div>
                {renderCardCue(slotIndex)}
              </section>
            </React.Fragment>
          );
        })}
      </main>

      {children}
    </div>
  );
}

export default StackDeck;
