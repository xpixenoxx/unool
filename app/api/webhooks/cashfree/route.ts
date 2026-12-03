import { NextRequest, NextResponse } from 'next/server';
import { verifyWebhookSignature } from '@/lib/billing/cashfree';
import {
  markOrderPaid,
  markOrderFailed,
  markOrderRefunded,
  handleSubscriptionRenewalPaid,
  markSubscriptionPastDueWithGrace,
  cancelSubscription,
  findSubscriptionByCfId,
  recordWebhookEvent,
} from '@/lib/billing/subscription';
import { logger } from '@/lib/logger';
import type { CashfreeWebhookPayload } from '@/lib/billing/cashfree';
import type { Currency } from '@/lib/billing/plans';

/**
 * POST /api/webhooks/cashfree
 * Handles Cashfree PG & Cashfree Subscriptions (UPI AutoPay / e-Mandate) webhooks.
 *
 * SECURITY LAYERS:
 * 1. HMAC-SHA256 constant-time signature verification (fail-closed)
 * 2. Timestamp staleness check (reject >5min old)
 * 3. Idempotency via UNIQUE(cf_payment_id) in webhook_events table
 * 4. Optimistic locking on payment_orders + 3-day payment-retry grace window on AutoPay failures
 */
export async function POST(request: NextRequest) {
  let rawBody: string;

  try {
    rawBody = await request.text();
  } catch {
    logger.error('Failed to read webhook body');
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }

  const signature = request.headers.get('x-webhook-signature') || '';
  const timestamp = request.headers.get('x-webhook-timestamp') || '';

  if (!signature || !timestamp) {
    logger.warn('Webhook missing signature or timestamp headers');
    return NextResponse.json({ error: 'Missing signature' }, { status: 401 });
  }

  const isValid = verifyWebhookSignature(rawBody, signature, timestamp);
  if (!isValid) {
    logger.warn('Webhook signature verification failed');
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let payload: CashfreeWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as CashfreeWebhookPayload;
  } catch {
    logger.error('Failed to parse webhook payload');
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const eventType = payload.type;
  const subPayload = payload.data?.subscription || payload.data?.subscription_details;

  logger.info('Cashfree webhook received', {
    eventType,
    orderId: payload.data?.order?.order_id,
    subscriptionId: subPayload?.subscription_id,
    paymentId: payload.data?.payment?.cf_payment_id,
  });

  try {
    switch (eventType) {
      case 'PAYMENT_SUCCESS_WEBHOOK':
      case 'PAYMENT_SUCCESS': {
        const payment = payload.data.payment;
        const order = payload.data.order;

        if (!payment?.cf_payment_id || !order?.order_id) {
          logger.error('Missing payment or order data in webhook', { eventType });
          return NextResponse.json({ error: 'Missing data' }, { status: 400 });
        }

        const isNew = await recordWebhookEvent(
          payment.cf_payment_id,
          order.order_id,
          eventType,
          payload
        );

        if (!isNew) {
          return NextResponse.json({ status: 'already_processed' });
        }

        const paymentMethodStr = payment.payment_method
          ? Object.keys(payment.payment_method)[0] || 'unknown'
          : 'unknown';

        await markOrderPaid(order.order_id, payment.cf_payment_id, paymentMethodStr);
        return NextResponse.json({ status: 'ok' });
      }

      case 'SUBSCRIPTION_AUTH_STATUS':
      case 'SUBSCRIPTION_STATUS_CHANGED': {
        const subId = subPayload?.subscription_id;
        const subStatus = (subPayload?.subscription_status || '').toUpperCase();
        if (!subId) {
          return NextResponse.json({ status: 'ok' });
        }

        const dedupeKey = `sub_status:${subId}:${subStatus}:${timestamp}`;
        const isNew = await recordWebhookEvent(dedupeKey, subId, eventType, payload);
        if (!isNew) {
          return NextResponse.json({ status: 'already_processed' });
        }

        if (subStatus === 'ACTIVE' || subStatus === 'AUTHENTICATED') {
          await markOrderPaid(
            subId,
            payload.data?.payment?.cf_payment_id || `mandate_${subId}`,
            'upi_autopay'
          );
        } else if (subStatus === 'CANCELLED' || subStatus === 'CUSTOMER_CANCELLED') {
          const existing = await findSubscriptionByCfId(subId);
          if (existing) {
            await cancelSubscription(existing.workspace_id, false);
          }
        } else if (subStatus === 'ON_HOLD' || subStatus === 'BANK_APPROVAL_FAILED') {
          await markSubscriptionPastDueWithGrace({
            cfSubscriptionId: subId,
            workspaceId: subPayload?.subscription_tags?.workspace_id,
            reason: `Mandate status: ${subStatus}`,
          });
        }

        return NextResponse.json({ status: 'ok' });
      }

      case 'SUBSCRIPTION_PAYMENT_SUCCESS': {
        const subId = subPayload?.subscription_id;
        const payment = payload.data?.payment;
        if (!subId) {
          return NextResponse.json({ status: 'ok' });
        }

        const paymentId = payment?.cf_payment_id || `sub_pay_${subId}_${timestamp}`;
        const isNew = await recordWebhookEvent(paymentId, subId, eventType, payload);
        if (!isNew) {
          return NextResponse.json({ status: 'already_processed' });
        }

        const amountPaise = typeof payment?.payment_amount === 'number'
          ? Math.round(payment.payment_amount * 100)
          : undefined;
        const currency = payment?.payment_currency === 'USD' ? 'USD' : ('INR' as Currency);

        await handleSubscriptionRenewalPaid({
          cfSubscriptionId: subId,
          workspaceId: subPayload?.subscription_tags?.workspace_id,
          amountPaise,
          currency,
        });

        return NextResponse.json({ status: 'ok' });
      }

      case 'SUBSCRIPTION_PAYMENT_FAILED': {
        const subId = subPayload?.subscription_id;
        const payment = payload.data?.payment;
        if (subId) {
          const dedupeKey = `${payment?.cf_payment_id || subId}:sub_failed:${timestamp}`;
          const isNew = await recordWebhookEvent(dedupeKey, subId, eventType, payload);
          if (isNew) {
            await markSubscriptionPastDueWithGrace({
              cfSubscriptionId: subId,
              workspaceId: subPayload?.subscription_tags?.workspace_id,
              reason: payment?.payment_message || 'AutoPay recurring charge failed',
            });
          }
        }
        return NextResponse.json({ status: 'ok' });
      }

      case 'SUBSCRIPTION_PAYMENT_CANCELLED':
      case 'SUBSCRIPTION_CANCELLED': {
        const subId = subPayload?.subscription_id;
        if (subId) {
          const isNew = await recordWebhookEvent(`sub_cancel:${subId}:${timestamp}`, subId, eventType, payload);
          if (isNew) {
            const existing = await findSubscriptionByCfId(subId);
            if (existing) {
              await cancelSubscription(existing.workspace_id, false);
            }
          }
        }
        return NextResponse.json({ status: 'ok' });
      }

      case 'PAYMENT_FAILED_WEBHOOK':
      case 'PAYMENT_FAILED': {
        const payment = payload.data.payment;
        const order = payload.data.order;

        if (payment?.cf_payment_id && order?.order_id) {
          await recordWebhookEvent(
            payment.cf_payment_id,
            order.order_id,
            eventType,
            payload
          );
          await markOrderFailed(order.order_id);
        }

        return NextResponse.json({ status: 'ok' });
      }

      case 'PAYMENT_USER_DROPPED_WEBHOOK':
      case 'PAYMENT_USER_DROPPED': {
        logger.info('User dropped payment', {
          orderId: payload.data?.order?.order_id,
        });
        return NextResponse.json({ status: 'ok' });
      }

      case 'REFUND_STATUS_WEBHOOK':
      case 'REFUND_SUCCESS_WEBHOOK':
      case 'PAYMENT_REFUNDED': {
        const orderId = payload.data?.order?.order_id || payload.data?.refund?.order_id;
        const refundStatus = payload.data?.refund?.refund_status;
        if (refundStatus && refundStatus !== 'SUCCESS') {
          return NextResponse.json({ status: 'ok' });
        }

        const paymentId =
          payload.data?.refund?.cf_refund_id ||
          payload.data?.payment?.cf_payment_id ||
          `refund_${orderId || 'unknown'}`;

        if (orderId) {
          const isNew = await recordWebhookEvent(
            `${paymentId}:refund`,
            orderId,
            eventType,
            payload
          );

          if (isNew) {
            await markOrderRefunded(orderId);
          }
        }

        return NextResponse.json({ status: 'ok' });
      }

      default: {
        logger.info('Unhandled webhook event type', { eventType });
        return NextResponse.json({ status: 'ok' });
      }
    }
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error('Webhook processing error', {
      error: err,
      eventType,
      orderId: payload.data?.order?.order_id,
    });

    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

export const dynamic = 'force-dynamic';
