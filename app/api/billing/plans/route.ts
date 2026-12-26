import { NextResponse } from 'next/server';
import {
  getAllPlansAsync,
  getPublicPlansAsync,
  detectCurrency,
  formatPrice,
  GST_ENABLED,
  X_METERED_ADDONS,
} from '@/lib/billing/plans';
import type { Currency } from '@/lib/billing/plans';
import { config } from '@/lib/config/schema';

/**
 * GET /api/billing/plans?country=IN
 * Returns the 3 public plans (Starter, Growth, Agency) with pricing for the detected currency.
 * Pass `?includeLegacy=true` only for admin/internal views.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const countryCode = url.searchParams.get('country') || undefined;
  const includeLegacy = url.searchParams.get('includeLegacy') === 'true';
  const currency: Currency = detectCurrency(countryCode);

  const sourcePlans = includeLegacy ? await getAllPlansAsync() : await getPublicPlansAsync();

  const plans = sourcePlans.map((plan) => {
    const trialAmount = plan.trial?.enabled
      ? (currency === 'INR' ? plan.trial.priceInrPaise : plan.trial.priceUsdCents)
      : null;

    return {
      id: plan.id,
      slug: plan.slug,
      name: plan.name,
      tagline: plan.tagline,
      isFreeTier: plan.isFreeTier,
      isPubliclyListed: plan.isPubliclyListed,
      sortOrder: plan.sortOrder,
      templateCount: plan.templateCount,
      pricing: {
        currency,
        monthly: plan.pricing[currency].monthly,
        annual: plan.pricing[currency].annual,
        annualTotal: plan.pricing[currency].annual,
        annualMonthly: plan.pricing[currency].annualMonthly,
        monthlyDisplay: formatPrice(plan.pricing[currency].monthly, currency),
        annualDisplay: formatPrice(plan.pricing[currency].annual, currency),
        annualMonthlyDisplay: formatPrice(plan.pricing[currency].annualMonthly, currency),
      },
      pricingUsd: {
        monthly: plan.pricing.USD.monthly,
        annual: plan.pricing.USD.annual,
        annualTotal: plan.pricing.USD.annual,
        annualMonthly: plan.pricing.USD.annualMonthly,
        monthlyDisplay: formatPrice(plan.pricing.USD.monthly, 'USD'),
        annualDisplay: formatPrice(plan.pricing.USD.annual, 'USD'),
        annualMonthlyDisplay: formatPrice(plan.pricing.USD.annualMonthly, 'USD'),
      },
      trial: plan.trial?.enabled && trialAmount !== null
        ? {
            enabled: true,
            durationDays: plan.trial.durationDays,
            amount: trialAmount,
            display: formatPrice(trialAmount, currency),
          }
        : null,
      limits: plan.limits,
      features: plan.features,
    };
  });

  return NextResponse.json({
    plans,
    currency,
    gstEnabled: GST_ENABLED,
    subscriptionsEnabled: Boolean(config.CASHFREE_SUBSCRIPTIONS_ENABLED),
    xAddons: X_METERED_ADDONS,
  });
}
