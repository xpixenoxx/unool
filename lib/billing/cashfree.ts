// ============================================================
// CASHFREE API CLIENT — Server-side only (PCI-DSS SAQ-A)
// This file MUST NEVER be imported in client components.
// Raw card PAN/CVV NEVER transit Unool servers — all card & AutoPay
// collection happens via @cashfreepayments/cashfree-js tokenization.
// ============================================================

import crypto from 'crypto';
import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
export type { PlanId, BillingCycle, Currency } from '@/lib/billing/plans';

// ── Types ───────────────────────────────────────────────────────

export interface CashfreeOrderRequest {
  order_id: string;
  order_amount: number;        // In rupees/dollars (decimal, not paise)
  order_currency: string;      // 'INR' or 'USD'
  customer_details: {
    customer_id: string;
    customer_name?: string;
    customer_email: string;
    customer_phone: string;
  };
  order_meta?: {
    return_url?: string;
    notify_url?: string;
    payment_methods?: string;
  };
  order_note?: string;
  order_tags?: Record<string, string>;
}

export interface CashfreeOrderResponse {
  cf_order_id: string;
  order_id: string;
  order_status: string;
  order_token?: string;
  payment_session_id: string;
  order_amount: number;
  order_currency: string;
}

export interface CashfreeSubscriptionRequest {
  subscription_id: string;
  customer_details: {
    customer_id: string;
    customer_name?: string;
    customer_email: string;
    customer_phone: string;
  };
  plan_details: {
    plan_name: string;
    plan_type: 'PERIODIC' | 'ON_DEMAND';
    plan_currency: string;
    plan_recurring_amount: number;
    plan_max_amount: number;
    plan_intervals: number;
    plan_interval_type: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  };
  authorization_details?: {
    authorization_amount: number;
    authorization_amount_refund: boolean;
    payment_methods?: string[];
  };
  subscription_meta?: {
    return_url?: string;
    notification_channel?: Array<'EMAIL' | 'SMS'>;
  };
  subscription_first_charge_time?: string;
  subscription_expiry_time?: string;
  subscription_note?: string;
  subscription_tags?: Record<string, string>;
}

export interface CashfreeSubscriptionResponse {
  cf_subscription_id: string;
  subscription_id: string;
  subscription_status: string;
  subscription_session_id: string;
  plan_details?: {
    plan_name?: string;
    plan_recurring_amount?: number;
    plan_currency?: string;
  };
}

export interface CashfreePayment {
  cf_payment_id: string;
  order_id: string;
  payment_status: 'SUCCESS' | 'FAILED' | 'PENDING' | 'USER_DROPPED' | 'VOID' | 'CANCELLED' | 'NOT_ATTEMPTED';
  payment_amount: number;
  payment_currency: string;
  payment_method?: {
    upi?: { upi_id: string };
    card?: { card_number: string; card_network: string; card_type: string };
    netbanking?: { netbanking_bank_name: string };
    wallet?: { wallet_name: string };
  };
  payment_time?: string;
  payment_message?: string;
}

export interface CashfreeWebhookPayload {
  type: string;
  data: {
    order?: {
      order_id: string;
      order_amount: number;
      order_currency: string;
      order_tags?: Record<string, string>;
    };
    payment?: {
      cf_payment_id: string;
      payment_status: string;
      payment_amount: number;
      payment_currency: string;
      payment_method?: Record<string, unknown>;
      payment_time?: string;
      payment_message?: string;
    };
    subscription?: {
      subscription_id: string;
      cf_subscription_id?: string;
      subscription_status: string;
      plan_id?: string;
      subscription_tags?: Record<string, string>;
    };
    subscription_details?: {
      subscription_id: string;
      cf_subscription_id?: string;
      subscription_status: string;
      subscription_tags?: Record<string, string>;
    };
    refund?: {
      cf_refund_id?: string;
      refund_id?: string;
      order_id?: string;
      refund_status?: string;
      refund_amount?: number;
    };
  };
}

export interface CashfreeSessionActionResponse {
  action?: string;
  data?: {
    url?: string;
    payload?: { qrcode?: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  cf_payment_id?: string;
  payment_status?: string;
  message?: string;
}

// ── API Client ──────────────────────────────────────────────────

function getHeaders(apiVersion: string = '2023-08-01'): Record<string, string> {
  const appId = config.CASHFREE_APP_ID || process.env.CASHFREE_APP_ID;
  const secretKey = config.CASHFREE_SECRET_KEY || process.env.CASHFREE_SECRET_KEY;

  if (!appId || !secretKey) {
    throw new Error('Cashfree API credentials not configured. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY.');
  }

  return {
    'Content-Type': 'application/json',
    'x-client-id': appId,
    'x-client-secret': secretKey,
    'x-api-version': apiVersion,
  };
}

function getBaseUrl(): string {
  return config.CASHFREE_API_URL || process.env.CASHFREE_API_URL || 'https://sandbox.cashfree.com/pg';
}

export function getCashfreeMode(): 'sandbox' | 'production' {
  const url = getBaseUrl();
  return url.includes('sandbox') ? 'sandbox' : 'production';
}

/**
 * Create a payment order on Cashfree.
 * Returns the payment_session_id needed by the Drop-in / Elements SDK.
 */
export async function createOrder(orderRequest: CashfreeOrderRequest): Promise<CashfreeOrderResponse> {
  const url = `${getBaseUrl()}/orders`;

  logger.info('Creating Cashfree order', {
    orderId: orderRequest.order_id,
    amount: orderRequest.order_amount,
    currency: orderRequest.order_currency,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(orderRequest),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    logger.error('Cashfree create order failed', {
      status: response.status,
      body: errorBody,
      orderId: orderRequest.order_id,
    });
    throw new Error(`Cashfree order creation failed: ${response.status} - ${errorBody}`);
  }

  const data = (await response.json()) as CashfreeOrderResponse;
  logger.info('Cashfree order created', {
    orderId: data.order_id,
    cfOrderId: data.cf_order_id,
  });

  return data;
}

/**
 * Create a recurring UPI AutoPay / Card e-mandate subscription on Cashfree Subscriptions API.
 * Supports ₹99 ($1) 7-day trial authorization followed by automatic period billing (< ₹15,000 RBI frictionless limit).
 */
export async function createCashfreeSubscription(
  subRequest: CashfreeSubscriptionRequest
): Promise<CashfreeSubscriptionResponse> {
  const url = `${getBaseUrl()}/subscriptions`;

  logger.info('Creating Cashfree AutoPay subscription', {
    subscriptionId: subRequest.subscription_id,
    recurringAmount: subRequest.plan_details.plan_recurring_amount,
    currency: subRequest.plan_details.plan_currency,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: getHeaders('2025-01-01'),
    body: JSON.stringify(subRequest),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    logger.warn('Cashfree create subscription failed', {
      status: response.status,
      body: errorBody,
      subscriptionId: subRequest.subscription_id,
    });
    throw new Error(`Cashfree subscription creation failed: ${response.status} - ${errorBody}`);
  }

  const data = (await response.json()) as CashfreeSubscriptionResponse;
  logger.info('Cashfree subscription created', {
    subscriptionId: data.subscription_id,
    cfSubscriptionId: data.cf_subscription_id,
    status: data.subscription_status,
  });

  return data;
}

/**
 * Fetch subscription status from Cashfree Subscriptions API.
 */
export async function getCashfreeSubscription(
  subscriptionId: string
): Promise<CashfreeSubscriptionResponse> {
  const url = `${getBaseUrl()}/subscriptions/${encodeURIComponent(subscriptionId)}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: getHeaders('2025-01-01'),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Cashfree get subscription failed: ${response.status} - ${errorBody}`);
  }

  return (await response.json()) as CashfreeSubscriptionResponse;
}

/**
 * Cancel an active UPI AutoPay / e-mandate subscription on Cashfree.
 */
export async function cancelCashfreeSubscription(subscriptionId: string): Promise<void> {
  const url = `${getBaseUrl()}/subscriptions/${encodeURIComponent(subscriptionId)}/manage`;

  const response = await fetch(url, {
    method: 'POST',
    headers: getHeaders('2025-01-01'),
    body: JSON.stringify({
      subscription_id: subscriptionId,
      action: 'CANCEL',
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Cashfree cancel subscription failed: ${response.status} - ${errorBody}`);
  }

  logger.info('Cashfree subscription mandate cancelled', { subscriptionId });
}

/**
 * Fetch payments for an order from Cashfree.
 */
export async function getOrderPayments(orderId: string): Promise<CashfreePayment[]> {
  const url = `${getBaseUrl()}/orders/${encodeURIComponent(orderId)}/payments`;

  const response = await fetch(url, {
    method: 'GET',
    headers: getHeaders(),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    logger.error('Cashfree get payments failed', {
      status: response.status,
      orderId,
    });
    throw new Error(`Cashfree get payments failed: ${response.status} - ${errorBody}`);
  }

  return (await response.json()) as CashfreePayment[];
}

/**
 * Fetch order status from Cashfree.
 */
export async function getOrder(orderId: string): Promise<CashfreeOrderResponse> {
  const url = `${getBaseUrl()}/orders/${encodeURIComponent(orderId)}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: getHeaders(),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Cashfree get order failed: ${response.status} - ${errorBody}`);
  }

  return (await response.json()) as CashfreeOrderResponse;
}

/**
 * Initiate a UPI Collect payment request for an existing order session.
 */
export async function payOrderWithUpi(
  paymentSessionId: string,
  upiId: string
): Promise<CashfreeSessionActionResponse> {
  const url = `${getBaseUrl()}/orders/sessions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      ...getHeaders(),
      'x-client-device': 'desktop',
    },
    body: JSON.stringify({
      payment_session_id: paymentSessionId,
      payment_method: {
        upi: {
          channel: 'collect',
          upi_id: upiId.trim(),
        },
      },
    }),
  });

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!response.ok) {
    const errDetails = data.error_details as Record<string, unknown> | undefined;
    const errorMsg =
      (typeof data.message === 'string' && data.message) ||
      (typeof errDetails?.error_description === 'string' && errDetails.error_description) ||
      (typeof errDetails?.message === 'string' && errDetails.message) ||
      `UPI payment initiation failed (${response.status})`;
    logger.error('Cashfree UPI collect payment failed', {
      status: response.status,
      errorMsg,
    });
    throw new Error(errorMsg);
  }

  return data as CashfreeSessionActionResponse;
}

/**
 * Initiate a UPI QR Code payment request for an existing order session.
 */
export async function payOrderWithQr(
  paymentSessionId: string
): Promise<CashfreeSessionActionResponse> {
  const url = `${getBaseUrl()}/orders/sessions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      ...getHeaders(),
      'x-client-device': 'desktop',
    },
    body: JSON.stringify({
      payment_session_id: paymentSessionId,
      payment_method: {
        upi: {
          channel: 'qrcode',
        },
      },
    }),
  });

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!response.ok) {
    const errDetails = data.error_details as Record<string, unknown> | undefined;
    const errorMsg =
      (typeof data.message === 'string' && data.message) ||
      (typeof errDetails?.error_description === 'string' && errDetails.error_description) ||
      (typeof errDetails?.message === 'string' && errDetails.message) ||
      `QR payment initiation failed (${response.status})`;
    logger.error('Cashfree QR payment failed', {
      status: response.status,
      errorMsg,
    });
    throw new Error(errorMsg);
  }

  return data as CashfreeSessionActionResponse;
}

/**
 * Initiate a Netbanking payment request for an existing order session.
 */
export async function payOrderWithNetbanking(
  paymentSessionId: string,
  netbankingCode: number | string
): Promise<CashfreeSessionActionResponse> {
  const url = `${getBaseUrl()}/orders/sessions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      ...getHeaders(),
      'x-client-device': 'desktop',
    },
    body: JSON.stringify({
      payment_session_id: paymentSessionId,
      payment_method: {
        netbanking: {
          channel: 'link',
          netbanking_code: Number(netbankingCode),
        },
      },
    }),
  });

  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;

  if (!response.ok) {
    const errDetails = data.error_details as Record<string, unknown> | undefined;
    const errorMsg =
      (typeof data.message === 'string' && data.message) ||
      (typeof errDetails?.error_description === 'string' && errDetails.error_description) ||
      (typeof errDetails?.message === 'string' && errDetails.message) ||
      `Netbanking payment initiation failed (${response.status})`;
    logger.error('Cashfree Netbanking payment failed', {
      status: response.status,
      errorMsg,
    });
    throw new Error(errorMsg);
  }

  return data as CashfreeSessionActionResponse;
}

// ── Webhook Signature Verification ──────────────────────────────

/**
 * Verify Cashfree webhook signature using HMAC-SHA256.
 * Returns true if signature is valid and timestamp is not stale.
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string,
  timestamp: string
): boolean {
  const webhookSecret = config.CASHFREE_WEBHOOK_SECRET;

  if (!webhookSecret) {
    logger.error('CASHFREE_WEBHOOK_SECRET not configured');
    return false;
  }

  const webhookTime = parseInt(timestamp, 10);
  const now = Math.floor(Date.now() / 1000);
  const MAX_AGE_SECONDS = 300; // 5 minutes

  if (isNaN(webhookTime) || Math.abs(now - webhookTime) > MAX_AGE_SECONDS) {
    logger.warn('Webhook timestamp too old or invalid', {
      webhookTime,
      now,
      diff: Math.abs(now - webhookTime),
    });
    return false;
  }

  const payload = timestamp + rawBody;
  const expectedSignature = crypto
    .createHmac('sha256', webhookSecret)
    .update(payload)
    .digest('base64');

  const expectedBuf = Buffer.from(expectedSignature);
  const receivedBuf = Buffer.from(signature);
  if (expectedBuf.length !== receivedBuf.length) {
    logger.warn('Webhook signature length mismatch -- rejecting');
    return false;
  }
  const isValid = crypto.timingSafeEqual(expectedBuf, receivedBuf);

  if (!isValid) {
    logger.warn('Webhook signature mismatch');
  }

  return isValid;
}
