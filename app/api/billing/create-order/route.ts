import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import {
  createOrder as createCashfreeOrder,
  createCashfreeSubscription,
  getCashfreeMode,
} from '@/lib/billing/cashfree';
import { createPaymentOrder, findOrderByIdempotencyKey } from '@/lib/billing/subscription';
import {
  generateIdempotencyKey,
  generateOrderId,
  generateSubscriptionId,
} from '@/lib/billing/idempotency';
import {
  getPlanAsync,
  getPlanPriceAsync,
  getTrialPriceAsync,
  normalizePlanId,
} from '@/lib/billing/plans';
import type { PlanId, BillingCycle, Currency } from '@/lib/billing/plans';
import { logger } from '@/lib/logger';
import { config } from '@/lib/config/schema';
import { getActiveOverrideForWorkspace } from '@/lib/billing/overrides';

function normalizeValidPhone(raw?: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  const tenDigit = digits.slice(-10);
  // Reject obvious fake placeholder digits like 9999999999 or 0000000000
  if (/^(\d)\1{9}$/.test(tenDigit)) return null;
  return tenDigit;
}

/**
 * POST /api/billing/create-order
 * Creates a Cashfree UPI AutoPay subscription (when CASHFREE_SUBSCRIPTIONS_ENABLED=true)
 * or a PCI-DSS SAQ-A Cashfree payment session for plan upgrades and ₹99 ($1) 7-day Growth trials.
 *
 * SECURITY:
 * - Client sends planId + billingCycle (+ optional isTrial, customerPhone). NEVER sends price.
 * - Server resolves price from DB / canonical plan definitions.
 * - Dummy '9999999999' phone fallback removed — validates real customer phone.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json()) as Record<string, unknown>;
    const rawPlanId = typeof body.planId === 'string' ? body.planId : '';
    const billingCycle = typeof body.billingCycle === 'string' ? body.billingCycle : '';
    const requestedCurrency = typeof body.currency === 'string' ? body.currency : 'INR';
    const isTrial = body.isTrial === true;
    const preferAutoPay = body.useAutoPay !== false;

    if (!rawPlanId || !billingCycle) {
      return NextResponse.json(
        { error: 'Missing required fields: planId, billingCycle' },
        { status: 400 }
      );
    }

    const plan = await getPlanAsync(rawPlanId);
    if (!plan) {
      return NextResponse.json({ error: 'Invalid plan' }, { status: 400 });
    }

    const planId: PlanId = normalizePlanId(plan.id);

    if (plan.isFreeTier) {
      return NextResponse.json({ error: 'Cannot purchase the free tier' }, { status: 400 });
    }

    if (!['monthly', 'annual'].includes(billingCycle)) {
      return NextResponse.json({ error: 'Invalid billing cycle' }, { status: 400 });
    }

    const currency: Currency = requestedCurrency === 'USD' ? 'USD' : 'INR';

    // Resolve standard recurring price (or custom admin override)
    let recurringAmountPaise: number;
    const override = await getActiveOverrideForWorkspace(auth.workspaceId, planId);

    if (override) {
      if (currency === 'INR') {
        recurringAmountPaise = billingCycle === 'annual'
          ? (override.custom_yearly_inr ?? 0)
          : (override.custom_monthly_inr ?? 0);
      } else {
        recurringAmountPaise = billingCycle === 'annual'
          ? (override.custom_yearly_usd ?? 0)
          : (override.custom_monthly_usd ?? 0);
      }
    } else {
      recurringAmountPaise = await getPlanPriceAsync(planId, billingCycle as BillingCycle, currency);
    }

    if (recurringAmountPaise <= 0) {
      return NextResponse.json({ error: 'Invalid plan configuration' }, { status: 500 });
    }

    // Resolve upfront charge amount (₹99 / $1 if valid 7-day trial, else full cycle price)
    let upfrontAmountPaise = recurringAmountPaise;
    let trialDays = 0;

    if (isTrial) {
      const trialPrice = await getTrialPriceAsync(planId, currency);
      if (trialPrice === null || !plan.trial?.enabled) {
        return NextResponse.json(
          { error: 'Paid trial is not available for the selected plan.' },
          { status: 400 }
        );
      }

      // Prevent repeat ₹99 trial abuse on the same workspace
      const { createClient: createSbClient } = await import('@supabase/supabase-js');
      const adminClient = createSbClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY);
      const { data: priorTrial } = await adminClient
        .from('payment_orders')
        .select('id')
        .eq('workspace_id', auth.workspaceId)
        .eq('status', 'PAID')
        .limit(1)
        .maybeSingle();

      if (priorTrial) {
        return NextResponse.json(
          { error: '7-day introductory trial is available once per workspace. Please select a standard plan.' },
          { status: 400 }
        );
      }

      upfrontAmountPaise = trialPrice;
      trialDays = plan.trial.durationDays;
    }

    const upfrontDecimal = upfrontAmountPaise / 100;
    const recurringDecimal = recurringAmountPaise / 100;

    // Resolve real customer email, name, and phone (NEVER inject fake '9999999999')
    let customerEmail = '';
    let customerPhone = normalizeValidPhone(body.customerPhone);
    let customerName = 'Unool Customer';

    try {
      const { createClient: createSbClient } = await import('@supabase/supabase-js');
      const adminClient = createSbClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY);
      const { data: userData } = await adminClient.auth.admin.getUserById(auth.userId);
      if (userData?.user?.email) customerEmail = userData.user.email;
      if (!customerPhone) {
        customerPhone =
          normalizeValidPhone(userData?.user?.phone) ||
          normalizeValidPhone(userData?.user?.user_metadata?.phone);
      }
      customerName =
        (typeof userData?.user?.user_metadata?.full_name === 'string' && userData.user.user_metadata.full_name) ||
        (typeof userData?.user?.user_metadata?.name === 'string' && userData.user.user_metadata.name) ||
        customerName;
    } catch {
      // Non-fatal lookup failure
    }

    if (!customerEmail) {
      return NextResponse.json(
        { error: 'A verified account email is required before starting checkout.' },
        { status: 400 }
      );
    }

    if (!customerPhone) {
      return NextResponse.json(
        {
          error: 'Please enter your 10-digit mobile number for RBI UPI AutoPay & bank mandate notifications.',
          code: 'PHONE_REQUIRED',
        },
        { status: 400 }
      );
    }

    // Idempotency check (scoped by trial vs full purchase)
    const idempotencyKey = generateIdempotencyKey(
      auth.userId,
      `${planId}${isTrial ? ':trial' : ''}`,
      billingCycle
    );
    const existingOrder = await findOrderByIdempotencyKey(idempotencyKey);

    if (existingOrder && existingOrder.status === 'PENDING' && existingOrder.payment_session_id) {
      return NextResponse.json({
        paymentSessionId: existingOrder.payment_session_id,
        cfOrderId: existingOrder.cf_order_id,
        orderId: existingOrder.id,
        mode: getCashfreeMode(),
        isSubscriptionMandate: Boolean(existingOrder.metadata?.is_subscription_mandate),
      });
    }

    const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
    const proto = request.headers.get('x-forwarded-proto') || 'https';
    const appUrl = host ? `${proto}://${host}` : (config.NEXT_PUBLIC_APP_URL || 'https://unool.co');
    const sanitizedCustomerId = auth.userId.replace(/[^a-zA-Z0-9_-]/g, '') || 'unool_user';

    // Path A: Native Cashfree Subscriptions API (UPI AutoPay + Card e-Mandates) when enabled
    if (preferAutoPay && config.CASHFREE_SUBSCRIPTIONS_ENABLED) {
      try {
        const subscriptionId = generateSubscriptionId();
        const firstChargeIso = isTrial
          ? new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000).toISOString()
          : undefined;

        const cfSub = await createCashfreeSubscription({
          subscription_id: subscriptionId,
          customer_details: {
            customer_id: sanitizedCustomerId,
            customer_name: customerName,
            customer_email: customerEmail,
            customer_phone: customerPhone,
          },
          plan_details: {
            plan_name: `Unool ${plan.name} (${billingCycle})`,
            plan_type: 'PERIODIC',
            plan_currency: currency,
            plan_recurring_amount: recurringDecimal,
            plan_max_amount: recurringDecimal,
            plan_intervals: 1,
            plan_interval_type: billingCycle === 'annual' ? 'YEAR' : 'MONTH',
          },
          authorization_details: {
            authorization_amount: upfrontDecimal,
            authorization_amount_refund: false,
            payment_methods: ['upi', 'card', 'enach'],
          },
          subscription_first_charge_time: firstChargeIso,
          subscription_meta: {
            return_url: `${appUrl}/api/billing/callback?order_id=${subscriptionId}&status={subscription_status}`,
            notification_channel: ['EMAIL', 'SMS'],
          },
          subscription_note: isTrial
            ? `Unool ${plan.name} ${trialDays}-day trial (${upfrontDecimal} ${currency}) -> ${recurringDecimal} ${currency}/${billingCycle}`
            : `Unool ${plan.name} (${billingCycle}) AutoPay`,
          subscription_tags: {
            plan_id: planId,
            billing_cycle: billingCycle,
            workspace_id: auth.workspaceId,
            is_trial: String(isTrial),
          },
        });

        const dbOrder = await createPaymentOrder({
          workspaceId: auth.workspaceId,
          userId: auth.userId,
          cfOrderId: subscriptionId,
          planId,
          billingCycle: billingCycle as BillingCycle,
          amountPaise: upfrontAmountPaise,
          currency,
          idempotencyKey,
          paymentSessionId: cfSub.subscription_session_id,
          metadata: {
            is_trial: isTrial,
            trial_days: trialDays,
            recurring_amount_paise: recurringAmountPaise,
            cf_subscription_id: subscriptionId,
            is_subscription_mandate: true,
          },
        });

        return NextResponse.json({
          paymentSessionId: cfSub.subscription_session_id,
          subscriptionSessionId: cfSub.subscription_session_id,
          cfOrderId: subscriptionId,
          orderId: dbOrder.id,
          mode: getCashfreeMode(),
          isSubscriptionMandate: true,
        });
      } catch (subErr) {
        logger.warn('Cashfree Subscriptions API unavailable — falling back gracefully to Cashfree Order session', {
          workspaceId: auth.workspaceId,
          error: subErr instanceof Error ? subErr.message : String(subErr),
        });
      }
    }

    // Path B: Standard Cashfree PG Order Session (PCI SAQ-A Drop-in / UPI / QR / Netbanking)
    const orderId = generateOrderId();

    const cfOrder = await createCashfreeOrder({
      order_id: orderId,
      order_amount: upfrontDecimal,
      order_currency: currency,
      customer_details: {
        customer_id: sanitizedCustomerId,
        customer_name: customerName,
        customer_email: customerEmail,
        customer_phone: customerPhone,
      },
      order_meta: {
        return_url: `${appUrl}/api/billing/callback?order_id=${orderId}&status={order_status}`,
        notify_url: `${appUrl}/api/webhooks/cashfree`,
        payment_methods: 'upi,cc,dc,nb,app',
      },
      order_note: isTrial
        ? `Unool ${plan.name} - ${trialDays}-Day Trial`
        : `Unool ${plan.name} - ${billingCycle}${override ? ' (custom)' : ''}`,
      order_tags: {
        plan_id: planId,
        billing_cycle: billingCycle,
        workspace_id: auth.workspaceId,
        is_trial: String(isTrial),
        ...(override ? { override_id: override.id } : {}),
      },
    });

    const dbOrder = await createPaymentOrder({
      workspaceId: auth.workspaceId,
      userId: auth.userId,
      cfOrderId: orderId,
      planId,
      billingCycle: billingCycle as BillingCycle,
      amountPaise: upfrontAmountPaise,
      currency,
      idempotencyKey,
      paymentSessionId: cfOrder.payment_session_id,
      metadata: {
        is_trial: isTrial,
        trial_days: trialDays,
        recurring_amount_paise: recurringAmountPaise,
        is_subscription_mandate: false,
      },
    });

    return NextResponse.json({
      paymentSessionId: cfOrder.payment_session_id,
      cfOrderId: orderId,
      orderId: dbOrder.id,
      mode: getCashfreeMode(),
      isSubscriptionMandate: false,
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Create order failed', { error: err });
    return NextResponse.json(
      { error: err.message || 'Failed to create payment order' },
      { status: 500 }
    );
  }
}
