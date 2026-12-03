// ── Billing feature types ────────────────────────────────────────
// Extracted from BillingClient.tsx for maintainability.

export interface PlanPricing {
  currency: string;
  monthly: number;
  annual: number;
  annualMonthly: number;
  monthlyDisplay: string;
  annualDisplay: string;
  annualMonthlyDisplay: string;
}

export interface PlanTrialInfo {
  enabled: boolean;
  durationDays: number;
  amount: number;
  display: string;
}

export interface PlanData {
  id: string;
  slug?: string;
  name: string;
  tagline: string;
  isFreeTier: boolean;
  sortOrder: number;
  templateCount: number;
  pricing: PlanPricing;
  trial?: PlanTrialInfo | null;
  limits: Record<string, number>;
  features: Record<string, boolean>;
}

export interface CurrentPlan {
  plan: { id: string; name: string; tagline: string };
  subscription: {
    id: string;
    status: string;
    billingCycle: string;
    amount: string;
    amountPaise: number;
    currency: string;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    trialEnd: string | null;
    cancelAtPeriodEnd: boolean;
    cancelledAt: string | null;
    paymentMethod: string | null;
  } | null;
  isFreeTier: boolean;
}

export type BillingCycle = 'monthly' | 'annual';

export interface ActiveCheckout {
  planId: string;
  planName: string;
  priceDisplay: string;
  billingCycle: BillingCycle;
  paymentSessionId: string;
  cfOrderId: string;
  mode?: 'sandbox' | 'production';
  isTrial?: boolean;
  isSubscriptionMandate?: boolean;
}

export interface PlanOverrideDisplay {
  monthlyInr: number | null;
  yearlyInr: number | null;
  annualMonthlyInr: number | null;
  note: string | null;
}
