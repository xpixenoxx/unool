import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import BrandMaterialsPageView, {
  resolveShowcaseTheme,
  SHOWCASE_THEMES,
  cleanDisplayTitle,
  cleanDisplayTagline,
} from '../BrandMaterialsPageView';
import { CANONICAL_TEMPLATE_NAMES } from '@/lib/profile/templateNormalization';

describe('BrandMaterialsPageView & 24-template showcase resolver', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('resolves all 24 canonical templates and common aliases to their own distinct spec', () => {
    const canonicalIds = Object.keys(CANONICAL_TEMPLATE_NAMES);
    expect(canonicalIds.length).toBeGreaterThanOrEqual(24);

    for (const id of canonicalIds) {
      expect(SHOWCASE_THEMES[id], `Missing theme spec for ${id}`).toBeDefined();
      const resolved = resolveShowcaseTheme(id);
      expect(resolved.id).toBe(id);
    }

    expect(resolveShowcaseTheme('stack').id).toBe('the-stack');
    expect(resolveShowcaseTheme('bookshelf').id).toBe('the-bookshelf');
    expect(resolveShowcaseTheme('voice').id).toBe('the-voice');
    expect(resolveShowcaseTheme('minimal').id).toBe('lone');
    expect(resolveShowcaseTheme('the-bento', null, 'dark').isDark).toBe(true);
    expect(resolveShowcaseTheme('the-bento', null, 'light').isDark).toBe(false);
  });

  it('cleans noisy auto-generated titles and suppresses generic boilerplate taglines', () => {
    expect(cleanDisplayTitle('Belly fat taggatleda? Ee 5 food swaps... • Materials')).toBe(
      'Belly fat taggatleda? Ee 5 food swaps'
    );
    expect(cleanDisplayTitle('Diet Plan • Materials')).toBe('Diet Plan');
    expect(cleanDisplayTagline('Exclusive lookbooks, downloads & resources for this post')).toBeNull();
    expect(cleanDisplayTagline('"Exclusive resources & materials for this post"')).toBeNull();
    expect(cleanDisplayTagline('Official materials, catalogues, lookbooks & resources')).toBeNull();
    expect(cleanDisplayTagline('"5 simple daily swaps"')).toBe('5 simple daily swaps');
  });

  it('renders The Stack layout with live accent color overriding stale saved page template', async () => {
    await act(async () => {
      root.render(
        <BrandMaterialsPageView
          subdomain="bunny"
          slug="belly-fat-swaps"
          liveTemplate="the-stack"
          profileAccentColor="#2563EB"
          profile={{
            name: 'Bunny',
            subdomain: 'bunny',
            role: 'Gym And Fitness Motivator',
            bio: 'Daily fitness reels and practical swaps.',
          }}
          pageData={{
            title: 'Belly fat taggatleda? Ee 5 food swaps... • Materials',
            tagline: 'Exclusive lookbooks, downloads & resources for this post',
            theme: { template: 'human', accentColor: '#E07A5F' },
            materials: [
              {
                id: 'm1',
                type: 'website',
                title: 'DIET',
                url: 'https://www.notion.so/diet-plan-guide/',
              },
            ],
          }}
          livePost={{
            id: 'post-1',
            content: 'Belly fat still hanging around? Swap these 5 everyday foods!',
            publishedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
            platforms: [
              {
                platform: 'instagram',
                url: 'https://www.instagram.com/p/abc123/',
              },
            ],
          }}
        />
      );
    });

    const text = host.textContent || '';
    const html = host.innerHTML;

    // Live template & custom accent color applied (not stale 'human' / '#E07A5F')
    expect(html).toContain('stack-bm-card');
    expect(html).toContain('rgb(37, 99, 235)');
    expect(html).toContain('rgb(244, 240, 232)'); // #F4F0E8 Stack canvas
    expect(html).toContain('rgb(236, 230, 216)'); // #ECE6D8 Card 1
    expect(html).toContain('rgb(140, 154, 115)'); // #8C9A73 Card 3 Live Post
    expect(html).toContain('rgb(42, 42, 39)'); // #2A2A27 Card 4 Footer

    // Generic boilerplate removed, clean title & destination URL shown
    expect(text).toContain('Belly fat taggatleda? Ee 5 food swaps');
    expect(text).not.toContain('• Materials');
    expect(text).not.toContain('Exclusive lookbooks');
    expect(text).toContain('DIET');
    expect(text).toContain('Website Link');
    expect(text).toContain('notion.so/diet-plan-guide');
    expect(text).toContain('Open Link');

    // Live post card rendered with Instagram link
    expect(text).toContain('Live Post');
    expect(text).toContain('Belly fat still hanging around?');
    const igLink = host.querySelector('a[href="https://www.instagram.com/p/abc123/"]');
    expect(igLink).not.toBeNull();

    // ZERO share options anywhere
    expect(text).not.toMatch(/share item/i);
    expect(text).not.toMatch(/copy link/i);
    expect(text).not.toMatch(/the stack theme/i);
  });

  it('removes share options across image, pdf, website, and text materials on standard templates', async () => {
    await act(async () => {
      root.render(
        <BrandMaterialsPageView
          subdomain="maya"
          slug="launch-kit"
          liveTemplate="lone"
          profile={{ name: 'Maya', subdomain: 'maya', role: 'Designer' }}
          pageData={{
            title: 'Launch Kit',
            tagline: 'Press assets and brand notes',
            theme: { template: 'the-voice' },
            materials: [
              { id: 'img-1', type: 'image', title: 'Hero Shot', url: 'https://example.com/hero.png' },
              { id: 'pdf-1', type: 'pdf', title: 'Brand Deck', url: 'https://example.com/deck.pdf', size: '2.4 MB' },
              { id: 'txt-1', type: 'text', title: 'Release Notes', content: 'Welcome to the launch!' },
            ],
          }}
        />
      );
    });

    const text = host.textContent || '';
    expect(text).toContain('Launch Kit');
    expect(text).toContain('Press assets and brand notes');
    expect(text).not.toContain('"Press assets and brand notes"');
    expect(text).not.toMatch(/share item/i);
    expect(text).not.toMatch(/copy link/i);
    // Live post section omitted when livePost is null
    expect(host.querySelector('section[aria-label="Live Post"]')).toBeNull();
  });

  it('switches between multiple resources in-page and renders image lightbox safely', async () => {
    await act(async () => {
      root.render(
        <BrandMaterialsPageView
          subdomain="bunny"
          slug="fitness-pack"
          liveTemplate="the-stack"
          profile={{ name: 'Bunny', subdomain: 'bunny' }}
          pageData={{
            title: 'Fitness Pack',
            materials: [
              { id: 'm1', type: 'image', title: 'Workout Plan', url: 'https://example.com/plan.png' },
              { id: 'm2', type: 'text', title: 'Macro Notes', content: 'Protein: 150g daily.' },
            ],
          }}
        />
      );
    });

    // Open image lightbox
    const zoomBtn = host.querySelector('button[aria-label="Zoom Workout Plan"]') as HTMLButtonElement;
    expect(zoomBtn).not.toBeNull();
    await act(async () => {
      zoomBtn.click();
    });
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    // Close lightbox via Escape
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    // Switch to text material in-page
    const switchBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Macro Notes')
    );
    expect(switchBtn).toBeDefined();
    await act(async () => {
      switchBtn!.click();
    });

    expect(host.textContent).toContain('Protein: 150g daily.');
    expect(host.textContent).toContain('Copy Text');
    expect(host.textContent).not.toMatch(/share item/i);
    expect(host.textContent).not.toMatch(/copy link/i);
  });

  it('stacks The Stack Brand Materials cards with cascading offsets, z-index, and navigation arrows', async () => {
    await act(async () => {
      root.render(
        <BrandMaterialsPageView
          subdomain="bunny"
          slug="belly-fat-swaps"
          liveTemplate="the-stack"
          profileAccentColor="#2563EB"
          profile={{ name: 'Bunny', subdomain: 'bunny', role: 'Coach' }}
          pageData={{
            title: 'Belly fat swaps',
            materials: [
              { id: 'm1', type: 'website', title: 'DIET', url: 'https://example.com/diet' },
            ],
          }}
          livePost={{
            id: 'post-1',
            content: '5 simple daily swaps',
            publishedAt: new Date().toISOString(),
            platforms: [{ platform: 'instagram', url: 'https://instagram.com/p/1' }],
          }}
        />
      );
    });

    const cards = Array.from(host.querySelectorAll<HTMLElement>('[data-stack-card]'));
    expect(cards).toHaveLength(4);
    cards.forEach((card, i) => {
      expect(card.classList.contains('stack-card')).toBe(true);
      expect(card.classList.contains('stack-bm-card')).toBe(true);
      expect(card.getAttribute('data-stack-card')).toBe(String(i));
      expect(card.getAttribute('style')).toContain(`--n: ${i}`);
      expect(card.style.zIndex).toBe(String(10 + i * 10));
    });

    expect(host.querySelector('button[aria-label="Next card: Resources & Links"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Next card: Live Post"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Next card: Creator Profile"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Back to first card"]')).not.toBeNull();
  });

  it('compacts The Stack Brand Materials slots when livePost is omitted', async () => {
    await act(async () => {
      root.render(
        <BrandMaterialsPageView
          subdomain="bunny"
          slug="diet-only"
          liveTemplate="the-stack"
          profile={{ name: 'Bunny', subdomain: 'bunny' }}
          pageData={{
            title: 'Diet Guide',
            materials: [
              { id: 'm1', type: 'website', title: 'DIET', url: 'https://example.com/diet' },
            ],
          }}
        />
      );
    });

    const cards = Array.from(host.querySelectorAll<HTMLElement>('[data-stack-card]'));
    expect(cards).toHaveLength(3);
    expect(cards[0].getAttribute('style')).toContain('--n: 0');
    expect(cards[1].getAttribute('style')).toContain('--n: 1');
    expect(cards[2].getAttribute('style')).toContain('--n: 2');
    expect(cards[2].style.zIndex).toBe('30');
    expect(host.querySelector('button[aria-label="Next card: Creator Profile"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Back to first card"]')).not.toBeNull();
  });

  it('supports arrow clicks, wheel wrap at end of stack, and disables wheel shifting while lightbox is open', async () => {
    vi.useFakeTimers();
    const scrollToSpy = vi.fn();
    const origScrollTo = window.scrollTo;
    const origScrollY = window.scrollY;
    const origMatchMedia = window.matchMedia;

    Object.defineProperty(window, 'scrollTo', { writable: true, configurable: true, value: scrollToSpy });
    Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: 0 });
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

    try {
      await act(async () => {
        root.render(
          <BrandMaterialsPageView
            subdomain="bunny"
            slug="fitness-pack"
            liveTemplate="the-stack"
            profile={{ name: 'Bunny', subdomain: 'bunny' }}
            pageData={{
              title: 'Fitness Pack',
              materials: [
                { id: 'm1', type: 'image', title: 'Workout Plan', url: 'https://example.com/plan.png' },
              ],
            }}
            livePost={{
              id: 'post-1',
              content: '5 swaps',
              publishedAt: new Date().toISOString(),
              platforms: [{ platform: 'instagram', url: 'https://instagram.com/p/1' }],
            }}
          />
        );
      });

      const anchors = host.querySelectorAll<HTMLElement>('[data-stack-anchor]');
      anchors.forEach((anchor, i) => {
        const top = i * 740;
        anchor.getBoundingClientRect = () =>
          ({ top, bottom: top, left: 0, right: 600, width: 600, height: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
      });
      const wrap = host.querySelector<HTMLElement>('.stack-wrap')!;
      wrap.getBoundingClientRect = () =>
        ({ top: 0, bottom: 2960, left: 0, right: 1200, width: 1200, height: 2960, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

      // Navigate via arrow cues 0 -> 1 -> 2 -> 3 -> 0
      await act(async () => {
        (host.querySelector('button[aria-label="Next card: Resources & Links"]') as HTMLButtonElement).click();
      });
      expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 700, behavior: 'smooth' });

      await act(async () => {
        (host.querySelector('button[aria-label="Next card: Live Post"]') as HTMLButtonElement).click();
      });
      expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 1422, behavior: 'smooth' });

      await act(async () => {
        (host.querySelector('button[aria-label="Next card: Creator Profile"]') as HTMLButtonElement).click();
      });
      expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 2144, behavior: 'smooth' });

      await act(async () => {
        (host.querySelector('button[aria-label="Back to first card"]') as HTMLButtonElement).click();
      });
      expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });

      // Wheel down past end of Card 4 wraps back to Card 1
      const card3Body = host.querySelector<HTMLElement>('[data-stack-card="3"] .stack-card-body')!;
      Object.defineProperty(card3Body, 'scrollHeight', { value: 500, configurable: true });
      Object.defineProperty(card3Body, 'clientHeight', { value: 500, configurable: true });
      Object.defineProperty(card3Body, 'scrollTop', { value: 0, writable: true, configurable: true });

      scrollToSpy.mockClear();
      const wrapWheel = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true });
      await act(async () => {
        card3Body.dispatchEvent(wrapWheel);
      });
      expect(wrapWheel.defaultPrevented).toBe(true);
      expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });

      // Open lightbox -> wheel events must NOT shift cards
      await act(async () => {
        vi.advanceTimersByTime(800);
        (host.querySelector('button[aria-label="Zoom Workout Plan"]') as HTMLButtonElement).click();
      });
      expect(host.querySelector('[role="dialog"]')).not.toBeNull();

      scrollToSpy.mockClear();
      const blockedWheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
      await act(async () => {
        card3Body.dispatchEvent(blockedWheel);
      });
      expect(blockedWheel.defaultPrevented).toBe(false);
      expect(scrollToSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      Object.defineProperty(window, 'scrollTo', { writable: true, configurable: true, value: origScrollTo });
      Object.defineProperty(window, 'scrollY', { writable: true, configurable: true, value: origScrollY });
      Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: origMatchMedia });
    }
  });
});
