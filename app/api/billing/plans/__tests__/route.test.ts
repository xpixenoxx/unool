import { describe, expect, it } from 'vitest';
import { GET } from '../route';

describe('GET /api/billing/plans contract (PROMPT14 §4B)', () => {
  it('returns annualTotal, pricingUsd, templateCount=24, and subscriptionsEnabled boolean', async () => {
    const res = await GET(new Request('http://localhost:3000/api/billing/plans?country=IN'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(typeof body.subscriptionsEnabled).toBe('boolean');
    expect(typeof body.gstEnabled).toBe('boolean');
    expect(Array.isArray(body.plans)).toBe(true);
    expect(body.plans.length).toBeGreaterThanOrEqual(3);

    const growth = body.plans.find((p: any) => p.id === 'pro');
    expect(growth).toBeDefined();
    expect(growth.templateCount).toBe(24);
    expect(growth.pricing.annualTotal).toBe(growth.pricing.annual);
    expect(growth.pricingUsd.monthly).toBe(1900);
    expect(growth.pricingUsd.annual).toBe(18000);
    expect(growth.trial?.amount).toBe(9900);
  });

  it('supports USD currency query cleanly', async () => {
    const res = await GET(new Request('http://localhost:3000/api/billing/plans?country=US'));
    const body = await res.json();
    expect(body.currency).toBe('USD');
    const growth = body.plans.find((p: any) => p.id === 'pro');
    expect(growth.pricing.currency).toBe('USD');
    expect(growth.trial?.amount).toBe(100);
  });
});
