import { NextRequest, NextResponse } from 'next/server';
import { getCurrentAuth } from '@/lib/auth/server';
import { requireWorkspaceRole } from '@/lib/auth/workspaceAccess';
import { getOrderPayments, getOrder, getCashfreeSubscription } from '@/lib/billing/cashfree';
import { findOrderByCfOrderId, markOrderPaid, markOrderFailed } from '@/lib/billing/subscription';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function matchesExpectedAmount(
  providerAmountMajor: number | undefined | null,
  expectedMinor: number
): boolean {
  if (typeof providerAmountMajor !== 'number' || !Number.isFinite(providerAmountMajor)) {
    return false;
  }
  const providerMinor = Math.round(providerAmountMajor * 100);
  return Math.abs(providerMinor - expectedMinor) <= 1;
}

function matchesExpectedCurrency(
  providerCurrency: string | undefined | null,
  expectedCurrency: string
): boolean {
  if (typeof providerCurrency !== 'string' || !providerCurrency.trim()) {
    return false;
  }
  return providerCurrency.trim().toUpperCase() === expectedCurrency.trim().toUpperCase();
}

/**
 * GET /api/billing/verify?orderId=xxx
 * Client-side fallback verification.
 * After the Cashfree modal closes, the client polls this endpoint every 3s for 30s.
 * Server checks Cashfree API for payment status and activates the plan if paid.
 *
 * This is a FALLBACK — the webhook (PATH 1) is the primary verification path.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await getCurrentAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const roleCheck = await requireWorkspaceRole(auth.userId, auth.workspaceId, ['owner', 'admin']);
    if (!roleCheck.allowed) {
      return NextResponse.json(
        { error: 'Only workspace owners or admins can verify billing payments.' },
        { status: 403 }
      );
    }

    const orderId = request.nextUrl.searchParams.get('orderId');
    if (!orderId) {
      return NextResponse.json({ error: 'Missing orderId' }, { status: 400 });
    }

    // Check our database first
    const dbOrder = await findOrderByCfOrderId(orderId);
    if (!dbOrder) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    // Security: ensure this order belongs to the requesting user's workspace
    if (dbOrder.workspace_id !== auth.workspaceId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    // Already processed — return idempotently without calling markOrderPaid() or recomputing periodEnd
    if (dbOrder.status === 'PAID') {
      return NextResponse.json({
        status: 'PAID',
        planId: dbOrder.plan_id,
        billingCycle: dbOrder.billing_cycle,
        message: 'Payment successful! Your plan is now active.',
      }, {
        headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
      });
    }

    if (dbOrder.status === 'FAILED') {
      return NextResponse.json({
        status: 'FAILED',
        message: 'Payment failed. Please try again.',
      });
    }

    const orderMeta = (dbOrder.metadata && typeof dbOrder.metadata === 'object'
      ? dbOrder.metadata
      : {}) as Record<string, unknown>;
    const isTrialOrder = orderMeta.is_trial === true;

    // Order is still PENDING — check Cashfree for updates
    try {
      const payments = await getOrderPayments(orderId).catch(() => []);
      const successPayment = payments.find(p => p.payment_status === 'SUCCESS');

      let paymentId: string | undefined;
      const paymentMethodStr = successPayment?.payment_method
        ? Object.keys(successPayment.payment_method)[0] || 'unknown'
        : 'unknown';

      if (successPayment?.cf_payment_id) {
        if (
          !matchesExpectedAmount(successPayment.payment_amount, dbOrder.amount_paise) ||
          !matchesExpectedCurrency(successPayment.payment_currency, dbOrder.currency)
        ) {
          logger.warn('Cashfree payment amount/currency mismatch in verify — refusing activation', {
            orderId,
            expectedAmountPaise: dbOrder.amount_paise,
            expectedCurrency: dbOrder.currency,
            providerAmount: successPayment.payment_amount,
            providerCurrency: successPayment.payment_currency,
          });
          return NextResponse.json(
            { error: 'Payment amount or currency mismatch' },
            { status: 409 }
          );
        }
        paymentId = successPayment.cf_payment_id;
      }

      if (!paymentId && orderId.startsWith('sub_')) {
        try {
          const cfSub = await getCashfreeSubscription(orderId);
          const subState = (cfSub.subscription_status || '').toUpperCase();
          // Only treat ACTIVE (captured) subscriptions as paid — never pre-capture AUTHENTICATED
          if (subState === 'ACTIVE') {
            const subCurrency = cfSub.plan_details?.plan_currency;
            const subRecurring = cfSub.plan_details?.plan_recurring_amount;
            if (subCurrency && !matchesExpectedCurrency(subCurrency, dbOrder.currency)) {
              logger.warn('Cashfree subscription currency mismatch in verify — refusing activation', {
                orderId,
                expectedCurrency: dbOrder.currency,
                providerCurrency: subCurrency,
              });
              return NextResponse.json(
                { error: 'Payment amount or currency mismatch' },
                { status: 409 }
              );
            }
            if (
              !isTrialOrder &&
              typeof subRecurring === 'number' &&
              !matchesExpectedAmount(subRecurring, dbOrder.amount_paise)
            ) {
              logger.warn('Cashfree subscription amount mismatch in verify — refusing activation', {
                orderId,
                expectedAmountPaise: dbOrder.amount_paise,
                providerAmount: subRecurring,
              });
              return NextResponse.json(
                { error: 'Payment amount or currency mismatch' },
                { status: 409 }
              );
            }
            paymentId = cfSub.cf_subscription_id || orderId;
          }
        } catch (subVerifyErr) {
          logger.warn('Failed to fetch Cashfree subscription status fallback in verify', { orderId, error: subVerifyErr });
        }
      }

      if (!paymentId) {
        // Fallback: check Cashfree order status directly in case payment list indexing is delayed
        try {
          const cfOrder = await getOrder(orderId);
          if (cfOrder && (cfOrder.order_status === 'PAID' || cfOrder.order_status === 'SUCCESS')) {
            if (
              !matchesExpectedAmount(cfOrder.order_amount, dbOrder.amount_paise) ||
              !matchesExpectedCurrency(cfOrder.order_currency, dbOrder.currency)
            ) {
              logger.warn('Cashfree order amount/currency mismatch in verify — refusing activation', {
                orderId,
                expectedAmountPaise: dbOrder.amount_paise,
                expectedCurrency: dbOrder.currency,
                providerAmount: cfOrder.order_amount,
                providerCurrency: cfOrder.order_currency,
              });
              return NextResponse.json(
                { error: 'Payment amount or currency mismatch' },
                { status: 409 }
              );
            }
            paymentId = cfOrder.cf_order_id || 'cf_' + orderId;
          }
        } catch (e) {
          logger.warn('Failed to fetch Cashfree order status fallback in verify', { orderId, error: e });
        }
      }

      if (paymentId) {
        // Payment succeeded and matched amount/currency — activate plan in database
        const result = await markOrderPaid(
          orderId,
          paymentId,
          paymentMethodStr
        );

        if (result.success) {
          return NextResponse.json({
            status: 'PAID',
            planId: dbOrder.plan_id,
            billingCycle: dbOrder.billing_cycle,
            message: 'Payment successful! Your plan is now active.',
          }, {
            headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
          });
        }
      }

      // Check for failed payment
      const failedPayment = payments.find(
        p => p.payment_status === 'FAILED' || p.payment_status === 'CANCELLED'
      );

      if (failedPayment) {
        await markOrderFailed(orderId);
        return NextResponse.json({
          status: 'FAILED',
          message: failedPayment.payment_message || 'Payment failed. Please try again.',
        });
      }

      // Still pending
      return NextResponse.json({
        status: 'PENDING',
        message: 'Payment is being processed...',
      });
    } catch (cfError) {
      // Cashfree API call failed — return current DB status
      logger.warn('Cashfree verify API failed, returning DB status', {
        orderId,
        error: cfError instanceof Error ? cfError.message : String(cfError),
      });

      return NextResponse.json({
        status: dbOrder.status,
        message: 'Verifying payment...',
      });
    }
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Verify order failed', { error: err });
    return NextResponse.json(
      { error: 'Failed to verify payment' },
      { status: 500 }
    );
  }
}
