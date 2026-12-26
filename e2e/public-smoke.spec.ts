import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const PUBLIC_ROUTES = [
  { path: '/', expectedTitle: /Unool/i },
  { path: '/pricing', expectedTitle: /pricing/i },
  { path: '/privacy', expectedTitle: /Privacy Policy/i },
  { path: '/terms', expectedTitle: /Terms of Service/i },
  { path: '/signin', expectedTitle: /Sign In/i },
  { path: '/templates', expectedTitle: /Profile Templates/i },
] as const;

test.describe('Unool Public Smoke & Accessibility Gate', () => {
  for (const route of PUBLIC_ROUTES) {
    test(`${route.path} returns 200, distinct title, zero 5xx/pageerrors`, async ({ page }) => {
      const pageErrors: string[] = [];
      const serverErrors: string[] = [];

      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('response', (res) => {
        if (res.status() >= 500) {
          serverErrors.push(`${res.status()} ${res.url()}`);
        }
      });

      const response = await page.goto(route.path, { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await expect(page).toHaveTitle(route.expectedTitle);

      // Primary heading or landmark visible
      await expect(page.locator('h1, main').first()).toBeVisible({ timeout: 10000 });
      expect(pageErrors, `Uncaught pageerrors on ${route.path}`).toEqual([]);
      expect(serverErrors, `5xx responses on ${route.path}`).toEqual([]);
    });
  }

  test('mobile viewport renders / and /pricing without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/', '/pricing', '/signin']) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2
      );
      expect(overflow, `Horizontal overflow detected on mobile ${path}`).toBe(false);
    }
  });

  test('WCAG accessibility audit on /pricing, /signin, and /terms has zero critical violations', async ({
    page,
  }) => {
    for (const path of ['/pricing', '/signin', '/terms']) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();
      const critical = results.violations.filter((v) => v.impact === 'critical');
      expect(
        critical,
        `Critical axe-core violations on ${path}: ${critical.map((c) => c.id).join(', ')}`
      ).toEqual([]);
    }
  });

  test('nonexistent creator profile returns 404 with noindex', async ({ page }) => {
    const response = await page.goto('/u/nonexistent-smoke-profile-xyz-2026', {
      waitUntil: 'domcontentloaded',
    });
    expect(response?.status()).toBe(404);
    const cacheControl = (response?.headers()['cache-control'] || '').toLowerCase();
    expect(cacheControl).not.toContain('public');
    const robotsValues = await page.locator('meta[name="robots"]').evaluateAll((els) =>
      els.map((el) => (el.getAttribute('content') || '').toLowerCase())
    );
    expect(robotsValues.length).toBeGreaterThan(0);
    for (const val of robotsValues) {
      expect(val).toContain('noindex');
    }
  });
});
