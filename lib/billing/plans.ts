// ============================================================
// PLAN DEFINITIONS — DB-backed with hardcoded fallback
// Admin edits at /admin/plans → saved to Supabase `plans` table
// → reflected on homepage, billing page, and Cashfree payments.
//
// SECURITY: Client NEVER sends prices. Server resolves from here.
// ============================================================

import { createClient } from '@supabase/supabase-js';

export type PlanId = 'spark' | 'creator' | 'pro' | 'studio';
export type PublicPlanAlias = 'starter' | 'growth' | 'agency';
export type BillingCycle = 'monthly' | 'annual';
export type Currency = 'INR' | 'USD';

export interface PlanPricing {
  monthly: number;       // Amount in smallest unit (paise for INR, cents for USD)
  annual: number;        // Total annual amount in smallest unit
  annualMonthly: number; // Monthly equivalent when paid annually (display only)
}

export interface PlanTrialOffer {
  enabled: boolean;
  durationDays: number;
  priceInrPaise: number;
  priceUsdCents: number;
}

export interface PlanLimits {
  posts_per_month: number;
  channels: number;
  ai_credits_per_month: number;
  ig_comments_per_month: number;
  linkedin_comments_per_month: number;
  human_ai_replies_per_month?: number;
  voice_notes_per_month?: number;
  team_seats: number;
  brand_voices: number;
  analytics_retention_days: number;
  workspaces: number;
}

export interface PlanFeatures {
  custom_domain: boolean;
  badge_removal: boolean;
  dm_concierge: boolean;
  dm_concierge_full: boolean;
  lead_scoring: boolean;
  follow_to_unlock: boolean;
  flightplan_ai: boolean;
  first_comment: boolean;
  content_humanizer: boolean;
  auto_hide_spam: boolean;
  csv_export: boolean;
  white_label: boolean;
  api_access: boolean;
  approval_workflows: boolean;
  priority_support: boolean;
  campaigns_engine?: boolean;
  audience_vault?: boolean;
  adaptive_ai_voice?: boolean;
  x_addon?: boolean;
}

export interface PlanDefinition {
  id: PlanId;
  slug: PublicPlanAlias | 'creator';
  name: string;
  tagline: string;
  pricing: Record<Currency, PlanPricing>;
  trial?: PlanTrialOffer;
  limits: PlanLimits;
  features: PlanFeatures;
  sortOrder: number;
  isFreeTier: boolean;
  isPubliclyListed: boolean;
  templateCount: number;
}

// Pixenox Solutions Private Limited is currently GST-exempt under
// Notification No. 10/2017–Integrated Tax (< ₹20,00,000 FY aggregate turnover).
// Issue "Commercial Invoice / Bill of Supply" and collect 0% GST while false.
export const GST_ENABLED = false;
export const GST_RATE = 0.18;
export const GST_READINESS_ALERT_INR_PAISE = 16_00_000 * 100; // ₹16,00,000 FY warning buffer
export const GST_MANDATORY_THRESHOLD_INR_PAISE = 20_00_000 * 100; // ₹20,00,000 FY statutory limit

// Optional Paid Metered X (Twitter) Add-On Packs (base plans include 0 X posts)
export const X_METERED_ADDONS = {
  pro: {
    id: 'x_pack_growth',
    name: 'X Metered Pack (Growth)',
    inrPaise: 49900, // ₹499/mo
    usdCents: 700,   // $7/mo
    linkPosts: 20,
    textPosts: 150,
  },
  studio: {
    id: 'x_pack_agency',
    name: 'X Metered Pack (Agency)',
    inrPaise: 99900, // ₹999/mo
    usdCents: 1400,  // $14/mo
    linkPosts: 45,
    textPosts: 350,
  },
} as const;

// ── HARDCODED FALLBACK (used if DB is unavailable) ──────────────
// Canonical DB IDs ('spark', 'pro', 'studio') are preserved so live
// PostgreSQL CHECK constraints and existing workspace rows remain 100% compatible.
// Public tier names: Starter ('spark') · Growth ('pro') · Agency ('studio').

export const PLANS_FALLBACK: Record<PlanId, PlanDefinition> = {
  spark: {
    id: 'spark',
    slug: 'starter',
    name: 'Starter',
    tagline: 'Free forever — publish on 2 channels & test real human AI replies.',
    pricing: {
      INR: { monthly: 0, annual: 0, annualMonthly: 0 },
      USD: { monthly: 0, annual: 0, annualMonthly: 0 },
    },
    limits: {
      posts_per_month: 15,
      channels: 2,
      ai_credits_per_month: 20,
      ig_comments_per_month: 1000,
      linkedin_comments_per_month: 0,
      human_ai_replies_per_month: 30,
      voice_notes_per_month: 5,
      team_seats: 1,
      brand_voices: 0,
      analytics_retention_days: 30,
      workspaces: 1,
    },
    features: {
      custom_domain: false,
      badge_removal: false,
      dm_concierge: false,
      dm_concierge_full: false,
      lead_scoring: false,
      follow_to_unlock: true,
      flightplan_ai: false,
      first_comment: false,
      content_humanizer: false,
      auto_hide_spam: false,
      csv_export: false,
      white_label: false,
      api_access: false,
      approval_workflows: false,
      priority_support: false,
      campaigns_engine: true,
      audience_vault: false,
      adaptive_ai_voice: false,
      x_addon: false,
    },
    sortOrder: 0,
    isFreeTier: true,
    isPubliclyListed: true,
    templateCount: 5,
  },

  // Grandfathered legacy tier — kept strictly for existing DB rows & admin compatibility;
  // hidden from public /pricing, homepage, and new checkouts.
  creator: {
    id: 'creator',
    slug: 'creator',
    name: 'Creator',
    tagline: 'Legacy grandfathered creator plan.',
    pricing: {
      INR: { monthly: 79900, annual: 799000, annualMonthly: 66600 },
      USD: { monthly: 900, annual: 9000, annualMonthly: 750 },
    },
    limits: {
      posts_per_month: -1,
      channels: 4,
      ai_credits_per_month: 150,
      ig_comments_per_month: 500,
      linkedin_comments_per_month: 0,
      human_ai_replies_per_month: 250,
      voice_notes_per_month: 25,
      team_seats: 1,
      brand_voices: 1,
      analytics_retention_days: 90,
      workspaces: 1,
    },
    features: {
      custom_domain: false,
      badge_removal: true,
      dm_concierge: true,
      dm_concierge_full: false,
      lead_scoring: false,
      follow_to_unlock: true,
      flightplan_ai: false,
      first_comment: false,
      content_humanizer: false,
      auto_hide_spam: true,
      csv_export: false,
      white_label: false,
      api_access: false,
      approval_workflows: false,
      priority_support: false,
      campaigns_engine: true,
      audience_vault: true,
      adaptive_ai_voice: false,
      x_addon: false,
    },
    sortOrder: 1,
    isFreeTier: false,
    isPubliclyListed: false,
    templateCount: 23,
  },

  pro: {
    id: 'pro',
    slug: 'growth',
    name: 'Growth',
    tagline: 'Kill "Check DM" bot spam. Publish everywhere & close in your real voice.',
    pricing: {
      // ₹11,988/yr stays safely below RBI's ₹15,000 frictionless UPI AutoPay ceiling even post-18% GST (₹14,145.84)
      INR: { monthly: 119900, annual: 1198800, annualMonthly: 99900 },
      USD: { monthly: 1900, annual: 18000, annualMonthly: 1500 },
    },
    trial: {
      enabled: true,
      durationDays: 7,
      priceInrPaise: 9900, // ₹99 7-day UPI AutoPay trial
      priceUsdCents: 100,  // $1 7-day trial
    },
    limits: {
      posts_per_month: 300,
      channels: 12,
      ai_credits_per_month: 150,
      ig_comments_per_month: -1,
      linkedin_comments_per_month: 0,
      human_ai_replies_per_month: 2500,
      voice_notes_per_month: 150,
      team_seats: 3,
      brand_voices: 5,
      analytics_retention_days: 365,
      workspaces: 1,
    },
    features: {
      custom_domain: true,
      badge_removal: true,
      dm_concierge: true,
      dm_concierge_full: true,
      lead_scoring: true,
      follow_to_unlock: true,
      flightplan_ai: true,
      first_comment: true,
      content_humanizer: true,
      auto_hide_spam: true,
      csv_export: true,
      white_label: false,
      api_access: false,
      approval_workflows: false,
      priority_support: true,
      campaigns_engine: true,
      audience_vault: true,
      adaptive_ai_voice: true,
      x_addon: false,
    },
    sortOrder: 2,
    isFreeTier: false,
    isPubliclyListed: true,
    templateCount: 23,
  },

  studio: {
    id: 'studio',
    slug: 'agency',
    name: 'Agency',
    tagline: 'Multi-brand command center for agencies managing up to 5 client brands.',
    pricing: {
      INR: { monthly: 499900, annual: 4798800, annualMonthly: 399900 },
      USD: { monthly: 5900, annual: 58800, annualMonthly: 4900 },
    },
    limits: {
      posts_per_month: 1500,
      channels: -1,
      ai_credits_per_month: 600,
      ig_comments_per_month: -1,
      linkedin_comments_per_month: 0,
      human_ai_replies_per_month: 12500,
      voice_notes_per_month: 750,
      team_seats: 10,
      brand_voices: -1,
      analytics_retention_days: 365,
      workspaces: 5,
    },
    features: {
      custom_domain: true,
      badge_removal: true,
      dm_concierge: true,
      dm_concierge_full: true,
      lead_scoring: true,
      follow_to_unlock: true,
      flightplan_ai: true,
      first_comment: true,
      content_humanizer: true,
      auto_hide_spam: true,
      csv_export: true,
      white_label: true,
      api_access: true,
      approval_workflows: true,
      priority_support: true,
      campaigns_engine: true,
      audience_vault: true,
      adaptive_ai_voice: true,
      x_addon: false,
    },
    sortOrder: 3,
    isFreeTier: false,
    isPubliclyListed: true,
    templateCount: 23,
  },
};

// ── In-memory cache (5-minute TTL) ─────────────────────────────
let planCache: Record<PlanId, PlanDefinition> | null = null;
let planCacheExpiry = 0;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getAdminClient() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) return null;
  return createClient(url, key);
}

/** Map a Supabase `plans` row to a PlanDefinition, merging INR from features JSONB */
function rowToPlanDefinition(row: Record<string, unknown>): PlanDefinition | null {
  const rawId = typeof row.id === 'string' ? row.id : '';
  if (!rawId) return null;
  const id = normalizePlanId(rawId);

  const fallback = PLANS_FALLBACK[id] || PLANS_FALLBACK.spark;

  const features = (row.features as Record<string, unknown>) || {};
  const limits = (row.limits as Record<string, unknown>) || {};

  const monthlyInr = typeof features.price_monthly_inr === 'number'
    ? features.price_monthly_inr
    : fallback.pricing.INR.monthly;
  const yearlyInr = typeof features.price_yearly_inr === 'number'
    ? features.price_yearly_inr
    : fallback.pricing.INR.annual;
  const annualMonthlyInr = typeof features.price_annual_monthly_inr === 'number'
    ? features.price_annual_monthly_inr
    : fallback.pricing.INR.annualMonthly;

  const monthlyUsd = typeof row.price_monthly_usd === 'number'
    ? row.price_monthly_usd
    : fallback.pricing.USD.monthly;
  const yearlyUsd = typeof row.price_yearly_usd === 'number'
    ? row.price_yearly_usd
    : fallback.pricing.USD.annual;

  const mergedLimits: PlanLimits = {
    posts_per_month: typeof limits.posts_per_month === 'number' ? limits.posts_per_month : fallback.limits.posts_per_month,
    channels: typeof limits.channels === 'number' ? limits.channels : fallback.limits.channels,
    ai_credits_per_month: typeof limits.ai_credits_per_month === 'number' ? limits.ai_credits_per_month : fallback.limits.ai_credits_per_month,
    ig_comments_per_month: typeof limits.ig_comments_per_month === 'number' ? limits.ig_comments_per_month : fallback.limits.ig_comments_per_month,
    linkedin_comments_per_month: typeof limits.linkedin_comments_per_month === 'number' ? limits.linkedin_comments_per_month : fallback.limits.linkedin_comments_per_month,
    human_ai_replies_per_month: typeof limits.human_ai_replies_per_month === 'number' ? limits.human_ai_replies_per_month : fallback.limits.human_ai_replies_per_month,
    voice_notes_per_month: typeof limits.voice_notes_per_month === 'number' ? limits.voice_notes_per_month : fallback.limits.voice_notes_per_month,
    team_seats: typeof limits.team_seats === 'number' ? limits.team_seats : fallback.limits.team_seats,
    brand_voices: typeof limits.brand_voices === 'number' ? limits.brand_voices : fallback.limits.brand_voices,
    analytics_retention_days: typeof limits.analytics_retention_days === 'number' ? limits.analytics_retention_days : fallback.limits.analytics_retention_days,
    workspaces: typeof limits.workspaces === 'number' ? limits.workspaces : fallback.limits.workspaces,
  };

  const templateCountVal =
    typeof limits.template_count === 'number'
      ? limits.template_count
      : typeof features.template_count === 'number'
        ? features.template_count
        : fallback.templateCount;

  const isPubliclyListed =
    typeof features.is_publicly_listed === 'boolean'
      ? features.is_publicly_listed
      : fallback.isPubliclyListed;

  return {
    id,
    slug: fallback.slug,
    name: (typeof row.name === 'string' && row.name.trim()) ? row.name : fallback.name,
    tagline: (typeof row.description === 'string' && row.description.trim()) ? row.description : fallback.tagline,
    pricing: {
      INR: {
        monthly: monthlyInr,
        annual: yearlyInr,
        annualMonthly: annualMonthlyInr,
      },
      USD: {
        monthly: monthlyUsd,
        annual: yearlyUsd,
        annualMonthly: yearlyUsd > 0 ? Math.round(yearlyUsd / 12) : 0,
      },
    },
    trial: fallback.trial,
    limits: mergedLimits,
    features: {
      ...fallback.features,
      ...(typeof row.features === 'object' && row.features !== null ? (row.features as Record<string, unknown>) : {}),
    } as PlanFeatures,
    sortOrder: typeof row.sort_order === 'number' ? row.sort_order : fallback.sortOrder,
    isFreeTier: fallback.isFreeTier,
    isPubliclyListed,
    templateCount: templateCountVal,
  };
}

/** Load plans from DB, fall back to hardcoded PLANS_FALLBACK on any error. */
async function loadPlansFromDb(): Promise<Record<PlanId, PlanDefinition>> {
  const client = getAdminClient();
  if (!client) return { ...PLANS_FALLBACK };

  try {
    const { data, error } = await client
      .from('plans')
      .select('*')
      .eq('is_active', true)
      .order('sort_order', { ascending: true });

    if (error || !data || data.length === 0) {
      return { ...PLANS_FALLBACK };
    }

    const result: Partial<Record<PlanId, PlanDefinition>> = {};
    for (const row of data) {
      const def = rowToPlanDefinition(row as Record<string, unknown>);
      if (def) result[def.id] = def;
    }

    for (const id of ['spark', 'creator', 'pro', 'studio'] as PlanId[]) {
      if (!result[id]) result[id] = PLANS_FALLBACK[id];
    }

    return result as Record<PlanId, PlanDefinition>;
  } catch {
    return { ...PLANS_FALLBACK };
  }
}

/** Get cached plans (server-side only). Refreshes every 5 minutes. */
async function getPlans(): Promise<Record<PlanId, PlanDefinition>> {
  const now = Date.now();
  if (planCache && now < planCacheExpiry) return planCache;

  const fresh = await loadPlansFromDb();
  planCache = fresh;
  planCacheExpiry = now + CACHE_TTL_MS;
  return fresh;
}

/** Clear the plan cache (called after admin updates a plan). */
export function clearPlanCache(_planId?: string): void {
  planCache = null;
  planCacheExpiry = 0;
}

// ── Public API ──────────────────────────────────────────────────

export function normalizePlanId(planId?: string | null): PlanId {
  if (!planId) return 'spark';
  const lower = planId.toLowerCase().trim();
  if (lower === 'free' || lower === 'spark' || lower === 'starter') return 'spark';
  if (lower === 'creator') return 'creator';
  if (lower === 'pro' || lower === 'growth') return 'pro';
  if (lower === 'studio' || lower === 'agency' || lower === 'enterprise' || lower === 'team') return 'studio';
  return 'spark';
}

export async function getPlanAsync(planId: string): Promise<PlanDefinition | null> {
  if (!planId) return null;
  const lower = planId.toLowerCase().trim();
  if (!['free', 'spark', 'starter', 'creator', 'pro', 'growth', 'studio', 'agency', 'enterprise', 'team'].includes(lower)) {
    return null;
  }
  const normalized = normalizePlanId(lower);
  const plans = await getPlans();
  return plans[normalized] || null;
}

export async function getPlanPriceAsync(
  planId: PlanId,
  cycle: BillingCycle,
  currency: Currency
): Promise<number> {
  const plan = await getPlanAsync(planId);
  if (!plan || plan.isFreeTier) return 0;
  return cycle === 'monthly'
    ? plan.pricing[currency].monthly
    : plan.pricing[currency].annual;
}

export async function getTrialPriceAsync(planId: PlanId, currency: Currency): Promise<number | null> {
  const plan = await getPlanAsync(planId);
  if (!plan?.trial?.enabled) return null;
  return currency === 'INR' ? plan.trial.priceInrPaise : plan.trial.priceUsdCents;
}

export async function getAllPlansAsync(): Promise<PlanDefinition[]> {
  const plans = await getPlans();
  return Object.values(plans).sort((a, b) => a.sortOrder - b.sortOrder);
}

/** Public 3-tier ladder (Starter, Growth, Agency) — hides grandfathered legacy Creator tier. */
export async function getPublicPlansAsync(): Promise<PlanDefinition[]> {
  const all = await getAllPlansAsync();
  return all.filter((p) => p.isPubliclyListed !== false);
}

// ── Synchronous fallback API (kept for non-async callers) ───────

export function getPlan(planId: string): PlanDefinition | null {
  if (!planId) return null;
  const lower = planId.toLowerCase().trim();
  if (!['free', 'spark', 'starter', 'creator', 'pro', 'growth', 'studio', 'agency', 'enterprise', 'team'].includes(lower)) {
    return null;
  }
  const mapped = normalizePlanId(lower);
  if (planCache && mapped in planCache) return planCache[mapped] || null;
  return PLANS_FALLBACK[mapped] || null;
}

export function getPlanPrice(planId: PlanId, cycle: BillingCycle, currency: Currency): number {
  const plan = getPlan(planId);
  if (!plan || plan.isFreeTier) return 0;
  return cycle === 'monthly'
    ? plan.pricing[currency].monthly
    : plan.pricing[currency].annual;
}

export function getAllPlans(): PlanDefinition[] {
  const plans = planCache || PLANS_FALLBACK;
  return Object.values(plans).sort((a, b) => a.sortOrder - b.sortOrder);
}

export function getPublicPlans(): PlanDefinition[] {
  return getAllPlans().filter((p) => p.isPubliclyListed !== false);
}

/**
 * Format price for display.
 * Amounts are stored in smallest unit (paise/cents).
 */
export function formatPrice(amountSmallest: number, currency: Currency): string {
  const amount = amountSmallest / 100;
  if (currency === 'INR') {
    return `₹${amount.toLocaleString('en-IN')}`;
  }
  return Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`;
}

/**
 * Detect currency from country/locale.
 */
export function detectCurrency(countryCode?: string): Currency {
  if (countryCode === 'IN') return 'INR';
  return 'USD';
}

/**
 * Check if a plan upgrade is valid.
 */
export function isValidUpgrade(fromPlanId: PlanId, toPlanId: PlanId): boolean {
  const from = getPlan(fromPlanId);
  const to = getPlan(toPlanId);
  if (!from || !to) return false;
  return to.sortOrder > from.sortOrder;
}

// Unverified free Pro reverse trial is DISABLED — replaced by ₹99 ($1) 7-day UPI AutoPay Growth trial.
export const REVERSE_TRIAL = {
  enabled: false,
  durationDays: 0,
  trialPlanId: 'spark' as PlanId,
  downgradePlanId: 'spark' as PlanId,
  reminderDaysBefore: 0,
};

export interface AdminPlanView {
  id: string;
  name: string;
  description: string | null;
  priceMonthlyUsd: number;
  priceYearlyUsd: number;
  features: Record<string, unknown>;
  limits: Record<string, unknown>;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

const CANONICAL_FEATURE_BULLETS: Record<PlanId, string[]> = {
  spark: [
    '1 brand workspace & 5 signature bio templates',
    '2 connected channels (Instagram + 1 Core channel)',
    '15 scheduled posts/month',
    '1,000 keyword comment/story DMs/month',
    '30 Human-Grade AI replies + 5 Hinglish voice-note turns/mo',
    '0% commission on your sales',
  ],
  creator: [
    'Grandfathered legacy tier',
    '4 connected channels & 23 persona templates',
    'Basic DM Concierge & 90-day analytics',
  ],
  pro: [
    'All Core channels (incl. Pinterest, YouTube & Discord) + 6 Creator Labs beta channels',
    '300 scheduled posts/month + 7-Day FlightPlan AI',
    'Unlimited keyword DMs + Humanized Anti-"Check DM" openers',
    '2,500 Human-Grade AI replies + 150 voice-note turns/mo',
    'All 23 signature templates + Unlimited Drops + Custom domain',
    'Audience Vault CRM, CSV export & HMAC webhooks (0% sales cut)',
  ],
  studio: [
    '5 client brand workspaces + 10 team seats (RBAC)',
    '1,500 scheduled posts/month across all client brands',
    'Unlimited keyword DMs + 12,500 Human-Grade AI replies/mo',
    '750 regional/Hinglish voice-note transcriptions/mo',
    '100% White-Label profiles, drops & custom domains per brand',
    'Priority onboarding call + cross-client digest',
  ],
};

export function getDefaultAdminPlans(): AdminPlanView[] {
  return (['spark', 'creator', 'pro', 'studio'] as PlanId[]).map((id) => {
    const p = PLANS_FALLBACK[id];
    return {
      id: p.id,
      name: p.name,
      description: p.tagline,
      priceMonthlyUsd: p.pricing.USD.monthly,
      priceYearlyUsd: p.pricing.USD.annual,
      features: {
        ...p.features,
        price_monthly_inr: p.pricing.INR.monthly,
        price_yearly_inr: p.pricing.INR.annual,
        price_annual_monthly_inr: p.pricing.INR.annualMonthly,
        template_count: p.templateCount,
        is_publicly_listed: p.isPubliclyListed,
        feature_bullets: CANONICAL_FEATURE_BULLETS[id],
      },
      limits: { ...p.limits, template_count: p.templateCount } as Record<string, unknown>,
      isActive: p.isPubliclyListed,
      sortOrder: p.sortOrder,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    };
  });
}
