// ============================================================
// SUBSCRIPTION MANAGEMENT — Database operations for billing
// Handles order creation/tracking, Cashfree AutoPay subscription
// lifecycle, 7-day ₹99 trials, 3-day payment-retry grace periods,
// plan activation, and webhook event deduplication.
// ============================================================

import { logger } from '@/lib/logger';
import { cancelCashfreeSubscription } from './cashfree';
import { clearPlanCache as clearPlansTableCache, type PlanId, type BillingCycle, type Currency } from './plans';
import { clearPlanCache as clearEnforcementCache } from '@/lib/plan-enforcement';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { trackServerFunnelEvent } from '@/lib/analytics/posthog';

export const PAST_DUE_GRACE_DAYS = 3;

// ── Types ───────────────────────────────────────────────────────

export interface PaymentOrder {
  id: string;
  workspace_id: string;
  user_id: string;
  cf_order_id: string;
  plan_id: PlanId;
  billing_cycle: BillingCycle;
  amount_paise: number;
  currency: Currency;
  status: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED';
  cf_payment_id: string | null;
  payment_method: string | null;
  idempotency_key: string | null;
  payment_session_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface Subscription {
  id: string;
  workspace_id: string;
  user_id: string;
  cf_subscription_id: string | null;
  plan_id: PlanId;
  billing_cycle: BillingCycle;
  status: 'created' | 'authorized' | 'active' | 'past_due' | 'paused' | 'cancelled' | 'expired';
  amount_paise: number;
  currency: Currency;
  current_period_start: string | null;
  current_period_end: string | null;
  trial_end: string | null;
  cancel_at_period_end: boolean;
  cancelled_at: string | null;
  payment_method: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

// ── Payment Orders ──────────────────────────────────────────────

export async function createPaymentOrder(params: {
  workspaceId: string;
  userId: string;
  cfOrderId: string;
  planId: PlanId;
  billingCycle: BillingCycle;
  amountPaise: number;
  currency: Currency;
  idempotencyKey: string;
  paymentSessionId: string;
  metadata?: Record<string, unknown>;
}): Promise<PaymentOrder> {
  const { data, error } = await supabaseAdmin
    .from('payment_orders')
    .insert({
      workspace_id: params.workspaceId,
      user_id: params.userId,
      cf_order_id: params.cfOrderId,
      plan_id: params.planId,
      billing_cycle: params.billingCycle,
      amount_paise: params.amountPaise,
      currency: params.currency,
      idempotency_key: params.idempotencyKey,
      payment_session_id: params.paymentSessionId,
      metadata: params.metadata || {},
      status: 'PENDING',
    })
    .select()
    .single();

  if (error) {
    if (error.code === '23505' && error.message.includes('idempotency_key')) {
      logger.info('Idempotency hit — returning existing order', {
        idempotencyKey: params.idempotencyKey,
      });
      const { data: existing } = await supabaseAdmin
        .from('payment_orders')
        .select()
        .eq('idempotency_key', params.idempotencyKey)
        .single();

      if (existing) return existing as PaymentOrder;
    }
    throw new Error(`Failed to create payment order: ${error.message}`);
  }

  return data as PaymentOrder;
}

export async function findOrderByIdempotencyKey(key: string): Promise<PaymentOrder | null> {
  const { data } = await supabaseAdmin
    .from('payment_orders')
    .select()
    .eq('idempotency_key', key)
    .single();

  return (data as PaymentOrder) || null;
}

export async function findOrderByCfOrderId(cfOrderId: string): Promise<PaymentOrder | null> {
  const { data } = await supabaseAdmin
    .from('payment_orders')
    .select()
    .eq('cf_order_id', cfOrderId)
    .single();

  return (data as PaymentOrder) || null;
}

/**
 * Mark a payment order as PAID and activate the plan (or 7-day paid trial).
 * Uses optimistic row-level locking to prevent race conditions.
 */
export async function markOrderPaid(
  cfOrderId: string,
  cfPaymentId: string,
  paymentMethod?: string
): Promise<{ success: boolean; alreadyProcessed: boolean }> {
  const { data: order } = await supabaseAdmin
    .from('payment_orders')
    .select()
    .eq('cf_order_id', cfOrderId)
    .single();

  if (!order) {
    logger.error('Order not found for payment', { error: new Error('Order not found'), cfOrderId });
    return { success: false, alreadyProcessed: false };
  }

  const orderMeta = (order.metadata && typeof order.metadata === 'object' ? order.metadata : {}) as Record<string, unknown>;
  const isTrialOrder = orderMeta.is_trial === true;
  const trialDays = typeof orderMeta.trial_days === 'number' && orderMeta.trial_days > 0 ? orderMeta.trial_days : 7;
  const periodEnd = isTrialOrder
    ? calculateDaysFromNow(trialDays)
    : calculatePeriodEnd(order.billing_cycle as BillingCycle);
  const cfSubId = typeof orderMeta.cf_subscription_id === 'string' && orderMeta.cf_subscription_id
    ? orderMeta.cf_subscription_id
    : cfPaymentId;

  if (order.status === 'PAID') {
    logger.info('Order already paid, guaranteeing workspace and subscription sync', { cfOrderId });
    try {
      await activateWorkspacePlan(
        order.workspace_id,
        order.plan_id,
        order.billing_cycle,
        periodEnd,
        isTrialOrder ? 'trialing' : 'active'
      );
    } catch (wsErr) {
      logger.error('Failed to activate workspace plan on already paid order', {
        error: wsErr instanceof Error ? wsErr : new Error(String(wsErr)),
        workspaceId: order.workspace_id,
      });
    }

    try {
      await upsertSubscription({
        workspaceId: order.workspace_id,
        userId: order.user_id,
        planId: order.plan_id as PlanId,
        billingCycle: order.billing_cycle as BillingCycle,
        amountPaise: order.amount_paise,
        currency: order.currency as Currency,
        cfSubscriptionId: cfSubId,
        status: 'active',
        currentPeriodStart: order.created_at || new Date().toISOString(),
        currentPeriodEnd: periodEnd,
        trialEnd: isTrialOrder ? periodEnd : undefined,
        paymentMethod: paymentMethod || order.payment_method || undefined,
      });
    } catch (subErr) {
      logger.error('Failed to upsert subscription on already paid order', {
        error: subErr instanceof Error ? subErr : new Error(String(subErr)),
        workspaceId: order.workspace_id,
      });
    }

    return { success: true, alreadyProcessed: true };
  }

  if (order.status !== 'PENDING') {
    logger.warn('Order in unexpected status', { cfOrderId, status: String(order.status) });
    return { success: false, alreadyProcessed: false };
  }

  const { data: updatedRows, error: updateError } = await supabaseAdmin
    .from('payment_orders')
    .update({
      status: 'PAID',
      cf_payment_id: cfPaymentId,
      payment_method: paymentMethod || null,
      updated_at: new Date().toISOString(),
    })
    .eq('cf_order_id', cfOrderId)
    .eq('status', 'PENDING')
    .select('id');

  if (updateError) {
    logger.error('Failed to update order', { cfOrderId, error: new Error(updateError.message) });
    return { success: false, alreadyProcessed: false };
  }

  if (!updatedRows || updatedRows.length === 0) {
    logger.info('Order already transitioned by concurrent caller — skipping duplicate side effects', { cfOrderId });
    return { success: true, alreadyProcessed: true };
  }

  let planActivated = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await activateWorkspacePlan(
        order.workspace_id,
        order.plan_id,
        order.billing_cycle,
        periodEnd,
        isTrialOrder ? 'trialing' : 'active'
      );
      planActivated = true;
      break;
    } catch (wsErr) {
      logger.error(`Failed to activate workspace plan (attempt ${attempt}/3)`, {
        error: wsErr instanceof Error ? wsErr : new Error(String(wsErr)),
        workspaceId: order.workspace_id,
        planId: order.plan_id,
      });
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
  if (!planActivated) {
    logger.error('CRITICAL: Payment recorded but workspace plan NOT activated. Manual intervention required.', {
      cfOrderId,
      workspaceId: order.workspace_id,
      planId: order.plan_id,
    });
  }

  let subscriptionCreated = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await upsertSubscription({
        workspaceId: order.workspace_id,
        userId: order.user_id,
        planId: order.plan_id as PlanId,
        billingCycle: order.billing_cycle as BillingCycle,
        amountPaise: order.amount_paise,
        currency: order.currency as Currency,
        cfSubscriptionId: cfSubId,
        status: 'active',
        currentPeriodStart: new Date().toISOString(),
        currentPeriodEnd: periodEnd,
        trialEnd: isTrialOrder ? periodEnd : undefined,
        paymentMethod: paymentMethod || order.payment_method || undefined,
      });
      subscriptionCreated = true;
      break;
    } catch (subErr) {
      logger.error(`Failed to upsert subscription (attempt ${attempt}/3)`, {
        error: subErr instanceof Error ? subErr : new Error(String(subErr)),
        workspaceId: order.workspace_id,
      });
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
  if (!subscriptionCreated) {
    logger.error('CRITICAL: Payment recorded but subscription NOT created. Manual intervention required.', {
      cfOrderId,
      workspaceId: order.workspace_id,
    });
  }

  // Only award full paid-conversion referral rewards on full recurring payments (never on ₹99/$1 7-day trials)
  if (!isTrialOrder) {
    try {
      const { recordReferralConversion } = await import('@/lib/referrals/service');
      await recordReferralConversion(order.user_id);
    } catch (refErr) {
      logger.warn('Failed to record referral conversion on payment', { error: refErr, userId: order.user_id });
    }
  }

  logger.info('Payment order completed and plan activated', {
    cfOrderId,
    cfPaymentId,
    workspaceId: order.workspace_id,
    planId: order.plan_id,
    isTrialOrder,
  });

  void trackServerFunnelEvent(
    order.workspace_id,
    isTrialOrder ? 'trial_99_started' : 'paid_autopay_activated',
    {
      planId: order.plan_id,
      billingCycle: order.billing_cycle,
      isTrial: isTrialOrder,
    }
  );

  return { success: true, alreadyProcessed: false };
}

export async function markOrderFailed(cfOrderId: string): Promise<void> {
  await supabaseAdmin
    .from('payment_orders')
    .update({
      status: 'FAILED',
      updated_at: new Date().toISOString(),
    })
    .eq('cf_order_id', cfOrderId)
    .eq('status', 'PENDING');
}

/**
 * Mark a payment order as REFUNDED, revert workspace entitlement,
 * and claw back any referral conversion rewards earned by the referrer.
 */
export async function markOrderRefunded(
  cfOrderId: string
): Promise<{ refunded: boolean; userId?: string }> {
  const order = await findOrderByCfOrderId(cfOrderId);
  if (!order) {
    logger.warn('markOrderRefunded: order not found', { cfOrderId });
    return { refunded: false };
  }

  if (order.status === 'REFUNDED') {
    return { refunded: false, userId: order.user_id };
  }

  const { data: updatedRows, error: updateErr } = await supabaseAdmin
    .from('payment_orders')
    .update({
      status: 'REFUNDED',
      updated_at: new Date().toISOString(),
    })
    .eq('cf_order_id', cfOrderId)
    .eq('status', 'PAID')
    .select('id');

  if (updateErr || !updatedRows || updatedRows.length === 0) {
    logger.info('markOrderRefunded: order not in PAID state — skipping', {
      cfOrderId,
      status: order.status,
    });
    return { refunded: false, userId: order.user_id };
  }

  try {
    await cancelSubscription(order.workspace_id, true);
  } catch (cancelErr) {
    logger.warn('Failed to cancel workspace subscription on refund', {
      error: cancelErr,
      workspaceId: order.workspace_id,
      cfOrderId,
    });
  }

  try {
    const { revokeReferralConversionOnRefund } = await import('@/lib/referrals/service');
    await revokeReferralConversionOnRefund(order.user_id, cfOrderId);
  } catch (refErr) {
    logger.warn('Failed to revoke referral conversion on refund', {
      error: refErr,
      userId: order.user_id,
      cfOrderId,
    });
  }

  logger.info('Payment order refunded and entitlements reversed', {
    cfOrderId,
    workspaceId: order.workspace_id,
    userId: order.user_id,
  });

  return { refunded: true, userId: order.user_id };
}

// ── Subscription Management ────────────────────────────────────

export async function upsertSubscription(params: {
  workspaceId: string;
  userId: string;
  planId: PlanId;
  billingCycle: BillingCycle;
  amountPaise: number;
  currency: Currency;
  cfSubscriptionId?: string;
  status?: Subscription['status'];
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
  trialEnd?: string;
  paymentMethod?: string;
  metadata?: Record<string, unknown>;
}): Promise<Subscription> {
  const { data, error } = await supabaseAdmin
    .from('subscriptions')
    .upsert(
      {
        workspace_id: params.workspaceId,
        user_id: params.userId,
        plan_id: params.planId,
        billing_cycle: params.billingCycle,
        amount_paise: params.amountPaise,
        currency: params.currency,
        cf_subscription_id: params.cfSubscriptionId || null,
        status: params.status || 'active',
        current_period_start: params.currentPeriodStart || new Date().toISOString(),
        current_period_end: params.currentPeriodEnd || calculatePeriodEnd(params.billingCycle),
        trial_end: params.trialEnd || null,
        payment_method: params.paymentMethod || null,
        ...(params.metadata ? { metadata: params.metadata } : {}),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id' }
    )
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to upsert subscription: ${error.message}`);
  }

  return data as Subscription;
}

export async function getWorkspaceSubscription(workspaceId: string): Promise<Subscription | null> {
  const { data } = await supabaseAdmin
    .from('subscriptions')
    .select()
    .eq('workspace_id', workspaceId)
    .single();

  return (data as Subscription) || null;
}

export async function findSubscriptionByCfId(cfSubscriptionId: string): Promise<Subscription | null> {
  const { data } = await supabaseAdmin
    .from('subscriptions')
    .select()
    .eq('cf_subscription_id', cfSubscriptionId)
    .maybeSingle();

  return (data as Subscription) || null;
}

/**
 * Handle recurring AutoPay charge success (Day 8 post-trial or monthly/annual renewal).
 */
export async function handleSubscriptionRenewalPaid(params: {
  cfSubscriptionId: string;
  workspaceId?: string;
  amountPaise?: number;
  currency?: Currency;
}): Promise<boolean> {
  const sub =
    (await findSubscriptionByCfId(params.cfSubscriptionId)) ||
    (params.workspaceId ? await getWorkspaceSubscription(params.workspaceId) : null);

  if (!sub) {
    logger.warn('Subscription renewal webhook could not find local subscription', params);
    return false;
  }

  const nextEnd = calculatePeriodEnd(sub.billing_cycle);
  await activateWorkspacePlan(sub.workspace_id, sub.plan_id, sub.billing_cycle, nextEnd, 'active');

  await upsertSubscription({
    workspaceId: sub.workspace_id,
    userId: sub.user_id,
    planId: sub.plan_id,
    billingCycle: sub.billing_cycle,
    amountPaise: params.amountPaise ?? sub.amount_paise,
    currency: params.currency ?? sub.currency,
    cfSubscriptionId: params.cfSubscriptionId,
    status: 'active',
    currentPeriodStart: new Date().toISOString(),
    currentPeriodEnd: nextEnd,
    trialEnd: undefined,
    paymentMethod: sub.payment_method || 'upi_autopay',
    metadata: { ...(sub.metadata || {}), grace_period_ends_at: null },
  });

  try {
    const { recordReferralConversion } = await import('@/lib/referrals/service');
    await recordReferralConversion(sub.user_id);
  } catch (refErr) {
    logger.warn('Failed to record referral conversion on AutoPay renewal', { error: refErr, userId: sub.user_id });
  }

  void trackServerFunnelEvent(sub.workspace_id, 'paid_autopay_activated', {
    planId: sub.plan_id,
    billingCycle: sub.billing_cycle,
    renewal: true,
  });

  return true;
}

/**
 * Apply 3-day payment-retry grace period when a recurring AutoPay charge fails.
 * Keeps workspace entitlements alive during the 3-day Cashfree bank retry window
 * before expiring down to Starter ('spark').
 */
export async function markSubscriptionPastDueWithGrace(params: {
  cfSubscriptionId: string;
  workspaceId?: string;
  reason?: string;
}): Promise<void> {
  const sub =
    (await findSubscriptionByCfId(params.cfSubscriptionId)) ||
    (params.workspaceId ? await getWorkspaceSubscription(params.workspaceId) : null);

  if (!sub) return;

  const graceEndsAt = calculateDaysFromNow(PAST_DUE_GRACE_DAYS);

  await supabaseAdmin
    .from('subscriptions')
    .update({
      status: 'past_due',
      current_period_end: graceEndsAt,
      metadata: {
        ...(sub.metadata || {}),
        grace_period_ends_at: graceEndsAt,
        last_payment_failure: params.reason || 'AutoPay debit failed — retrying within 3-day grace window',
      },
      updated_at: new Date().toISOString(),
    })
    .eq('id', sub.id);

  // Preserve active service during the 3-day retry window; auto-expires via plan_expires_at if all retries fail
  await supabaseAdmin
    .from('workspaces')
    .update({
      plan_status: 'active',
      plan_expires_at: graceEndsAt,
      updated_at: new Date().toISOString(),
    })
    .eq('id', sub.workspace_id);

  clearEnforcementCache(sub.workspace_id);
  logger.warn('Subscription entered 3-day retry grace period', {
    workspaceId: sub.workspace_id,
    cfSubscriptionId: params.cfSubscriptionId,
    graceEndsAt,
  });
}

/**
 * Cancel a subscription (1-click self-serve cancel).
 * Also revokes any active Cashfree UPI AutoPay / e-mandate so the customer is never charged again.
 */
export async function cancelSubscription(
  workspaceId: string,
  immediate: boolean = false
): Promise<void> {
  const existingSub = await getWorkspaceSubscription(workspaceId).catch(() => null);
  if (existingSub?.cf_subscription_id && existingSub.cf_subscription_id.startsWith('sub_')) {
    try {
      await cancelCashfreeSubscription(existingSub.cf_subscription_id);
    } catch (cfErr) {
      logger.warn('Non-fatal: Cashfree remote subscription cancel skipped or already cancelled', {
        workspaceId,
        cfSubscriptionId: existingSub.cf_subscription_id,
        error: cfErr instanceof Error ? cfErr.message : String(cfErr),
      });
    }
  }

  if (immediate) {
    await supabaseAdmin
      .from('subscriptions')
      .update({
        status: 'cancelled',
        cancelled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('workspace_id', workspaceId);

    await supabaseAdmin
      .from('workspaces')
      .update({
        plan: 'spark',
        plan_status: 'active',
        plan_expires_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', workspaceId);
  } else {
    await supabaseAdmin
      .from('subscriptions')
      .update({
        cancel_at_period_end: true,
        cancelled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('workspace_id', workspaceId);
  }

  clearEnforcementCache(workspaceId);
  clearPlansTableCache();
  logger.info('Subscription cancelled', { workspaceId, immediate });
}

// ── Plan Activation ─────────────────────────────────────────────

export async function activateWorkspacePlan(
  workspaceId: string,
  planId: string,
  billingCycle: string,
  overrideExpiresAt?: string,
  planStatus: 'active' | 'trialing' = 'active'
): Promise<void> {
  const periodEnd = overrideExpiresAt || calculatePeriodEnd(billingCycle as BillingCycle);

  let { error } = await supabaseAdmin
    .from('workspaces')
    .update({
      plan: planId,
      plan_status: planStatus,
      plan_expires_at: periodEnd,
      updated_at: new Date().toISOString(),
    })
    .eq('id', workspaceId);

  if (error && (error.message.includes('updated_at') || error.code === '42703')) {
    const retry = await supabaseAdmin
      .from('workspaces')
      .update({
        plan: planId,
        plan_status: planStatus,
        plan_expires_at: periodEnd,
      })
      .eq('id', workspaceId);
    error = retry.error;
  }

  if (error) {
    logger.error('Failed to activate workspace plan', {
      workspaceId,
      planId,
      error: new Error(error.message),
    });
    throw new Error(`Failed to activate plan: ${error.message}`);
  }

  clearEnforcementCache(workspaceId);
  clearPlansTableCache(planId);
  logger.info('Workspace plan activated', { workspaceId, planId, billingCycle, planStatus, expiresAt: periodEnd });
}

// ── Webhook Event Deduplication ─────────────────────────────────

export async function recordWebhookEvent(
  cfPaymentId: string,
  orderId: string,
  eventType: string,
  rawPayload: unknown
): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from('webhook_events')
    .insert({
      cf_payment_id: cfPaymentId,
      order_id: orderId,
      event_type: eventType,
      processed: true,
      raw_payload: rawPayload,
    });

  if (error) {
    if (error.code === '23505') {
      logger.info('Duplicate webhook event, skipping', { cfPaymentId, eventType });
      return false;
    }
    logger.error('Failed to record webhook event', { error: new Error(error.message) });
    throw error;
  }

  return true;
}

// ── Helpers ─────────────────────────────────────────────────────

export function calculateDaysFromNow(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export function calculatePeriodEnd(billingCycle: BillingCycle): string {
  const now = new Date();
  if (billingCycle === 'annual') {
    now.setFullYear(now.getFullYear() + 1);
  } else {
    now.setMonth(now.getMonth() + 1);
  }
  return now.toISOString();
}

export async function getPendingStaleOrders(
  olderThanMinutes: number = 10
): Promise<PaymentOrder[]> {
  const threshold = new Date(Date.now() - olderThanMinutes * 60 * 1000).toISOString();

  const { data } = await supabaseAdmin
    .from('payment_orders')
    .select()
    .eq('status', 'PENDING')
    .lt('created_at', threshold)
    .order('created_at', { ascending: true })
    .limit(50);

  return (data as PaymentOrder[]) || [];
}
