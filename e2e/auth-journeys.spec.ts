import { test, expect } from '@playwright/test';

const TEST_EMAIL = process.env.E2E_AUTH_EMAIL || process.env.E2E_TEST_EMAIL || '';
const TEST_PASSWORD = process.env.E2E_AUTH_PASSWORD || process.env.E2E_TEST_PASSWORD || '';

test.describe('AUTH-01 & AUTH-02 Browser Journeys', () => {
  test('AUTH-02: /signin?error=oauth_denied shows neutral status banner on desktop & 390x844 mobile', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const serverErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
    });

    const res = await page.goto('/signin?error=oauth_denied', { waitUntil: 'domcontentloaded' });
    expect(res?.status()).toBe(200);

    const banner = page.getByRole('status');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('oauth_denied');
    await expect(banner).toContainText('Sign in to retry from Settings');

    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2
    );
    expect(overflow).toBe(false);
    expect(pageErrors).toEqual([]);
    expect(serverErrors).toEqual([]);
  });

  test('AUTH-01 (Part A — public funnel): /pricing -> /signup persists cycle, currency, plan & trial intent with truthful AutoPay copy', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const res = await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    expect(res?.status()).toBe(200);

    // When CASHFREE_SUBSCRIPTIONS_ENABLED=false, pricing page must not advertise active UPI AutoPay trial
    const subsFlag = process.env.CASHFREE_SUBSCRIPTIONS_ENABLED === 'true';
    if (!subsFlag) {
      await expect(page.locator('body')).not.toContainText('7-day UPI AutoPay trial');
      await expect(page.locator('body')).not.toContainText('via Cashfree UPI AutoPay or card mandate');
    }

    // Switch currency to USD
    const usdToggle = page.getByRole('button', { name: /USD|\$/i }).first();
    if (await usdToggle.isVisible()) {
      await usdToggle.click();
    }

    const proSignupLink = page
      .locator('a[href*="/signup?plan=pro"]')
      .filter({ hasText: /7-Day Trial/i })
      .first();
    await expect(proSignupLink).toBeVisible();
    const href = await proSignupLink.getAttribute('href');
    expect(href).toBeTruthy();
    expect(href).toContain('plan=pro');
    expect(href).toContain('trial=true');
    expect(href).toContain('cycle=');
    expect(href).toContain('currency=');

    await proSignupLink.click();
    await page.waitForURL(/\/signup\?.*plan=pro/, { timeout: 10000 });

    const storedPlan = await page.evaluate(() => sessionStorage.getItem('unool_signup_plan'));
    const rawIntent = await page.evaluate(() => sessionStorage.getItem('unool_signup_intent'));
    expect(storedPlan).toBe('pro');
    expect(rawIntent).toBeTruthy();
    const intent = JSON.parse(rawIntent as string) as {
      plan?: string;
      cycle?: string;
      currency?: string;
      trial?: boolean;
    };
    expect(intent.plan).toBe('pro');
    expect(intent.trial).toBe(true);
    expect(['annual', 'monthly']).toContain(intent.cycle);
    expect(['INR', 'USD']).toContain(intent.currency);
    expect(pageErrors).toEqual([]);
  });

  test('AUTH-01 (Part B — authorized account): consumes & clears unool_signup_intent on /dashboard/billing', async ({
    page,
  }) => {
    test.skip(
      !TEST_EMAIL || !TEST_PASSWORD,
      'Requires authorized test account credentials (E2E_AUTH_EMAIL & E2E_AUTH_PASSWORD)'
    );

    await page.goto('/signup?plan=pro&trial=true&cycle=annual&currency=USD', {
      waitUntil: 'domcontentloaded',
    });
    await page.goto('/signin', { waitUntil: 'domcontentloaded' });
    await page.fill('input[type="email"]', TEST_EMAIL);
    await page.fill('input[type="password"]', TEST_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL(/\/dashboard/, { timeout: 15000 });

    await page.goto('/dashboard/billing', { waitUntil: 'domcontentloaded' });
    await expect.poll(async () => page.evaluate(() => sessionStorage.getItem('unool_signup_intent'))).toBeNull();
    await expect(page.getByRole('button', { name: '$ USD' })).toHaveAttribute('aria-pressed', 'true');
  });
});
