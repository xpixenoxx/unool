import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getCurrentAuth: vi.fn(),
  requireWorkspaceRole: vi.fn(),
  findOrderByCfOrderId: vi.fn(),
  markOrderPaid: vi.fn(),
  markOrderFailed: vi.fn(),
  getOrderPayments: vi.fn(),
  getOrder: vi.fn(),
  getCashfreeSubscription: vi.fn(),
}));

vi.mock('@/lib/auth/server', () => ({ getCurrentAuth: mocks.getCurrentAuth }));
vi.mock('@/lib/auth/workspaceAccess', () => ({ requireWorkspaceRole: mocks.requireWorkspaceRole }));
vi.mock('@/lib/billing/subscription', () => ({
  findOrderByCfOrderId: mocks.findOrderByCfOrderId,
  markOrderPaid: mocks.markOrderPaid,
  markOrderFailed: mocks.markOrderFailed,
}));
vi.mock('@/lib/billing/cashfree', () => ({
  getOrderPayments: mocks.getOrderPayments,
  getOrder: mocks.getOrder,
  getCashfreeSubscription: mocks.getCashfreeSubscription,
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { GET } from '../route';

function req(orderId = 'ord_123') {
  return new NextRequest(`http://localhost:3000/api/billing/verify?orderId=${encodeURIComponent(orderId)}`);
}

describe('GET /api/billing/verify security & idempotency (CQ-06)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentAuth.mockResolvedValue({ userId: 'u-1', workspaceId: 'ws-1' });
    mocks.requireWorkspaceRole.mockResolvedValue({ allowed: true, membership: { role: 'owner' } });
    mocks.findOrderByCfOrderId.mockResolvedValue({
      cf_order_id: 'ord_123',
      workspace_id: 'ws-1',
      plan_id: 'pro',
      billing_cycle: 'monthly',
      amount_paise: 119900,
      currency: 'INR',
      status: 'PENDING',
      metadata: {},
    });
    mocks.getOrderPayments.mockResolvedValue([]);
    mocks.getOrder.mockResolvedValue(null);
    mocks.markOrderPaid.mockResolvedValue({ success: true, alreadyProcessed: false });
  });

  it('rejects non-owner/admin members with 403', async () => {
    mocks.requireWorkspaceRole.mockResolvedValue({ allowed: false });
    const res = await GET(req());
    expect(res.status).toBe(403);
    expect(mocks.findOrderByCfOrderId).not.toHaveBeenCalled();
  });

  it('returns PAID idempotently without re-calling markOrderPaid on already-PAID orders', async () => {
    mocks.findOrderByCfOrderId.mockResolvedValue({
      cf_order_id: 'ord_123',
      workspace_id: 'ws-1',
      plan_id: 'pro',
      billing_cycle: 'monthly',
      amount_paise: 119900,
      currency: 'INR',
      status: 'PAID',
      cf_payment_id: 'pay_1',
    });

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.status).toBe('PAID');
    expect(mocks.markOrderPaid).not.toHaveBeenCalled();
  });

  it('rejects payment amount mismatch with 409 without activating', async () => {
    mocks.getOrderPayments.mockResolvedValue([
      {
        cf_payment_id: 'pay_tampered',
        payment_status: 'SUCCESS',
        payment_amount: 1, // ₹1 instead of ₹1,199
        payment_currency: 'INR',
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(409);
    expect(mocks.markOrderPaid).not.toHaveBeenCalled();
  });

  it('rejects payment currency mismatch with 409 without activating', async () => {
    mocks.getOrderPayments.mockResolvedValue([
      {
        cf_payment_id: 'pay_wrong_cur',
        payment_status: 'SUCCESS',
        payment_amount: 1199,
        payment_currency: 'USD',
      },
    ]);

    const res = await GET(req());
    expect(res.status).toBe(409);
    expect(mocks.markOrderPaid).not.toHaveBeenCalled();
  });

  it('does NOT treat pre-capture AUTHENTICATED subscription as paid', async () => {
    mocks.findOrderByCfOrderId.mockResolvedValue({
      cf_order_id: 'sub_abc',
      workspace_id: 'ws-1',
      plan_id: 'pro',
      billing_cycle: 'monthly',
      amount_paise: 119900,
      currency: 'INR',
      status: 'PENDING',
      metadata: {},
    });
    mocks.getCashfreeSubscription.mockResolvedValue({
      cf_subscription_id: 'cf_sub_1',
      subscription_status: 'AUTHENTICATED',
      plan_details: { plan_currency: 'INR', plan_recurring_amount: 1199 },
    });

    const res = await GET(req('sub_abc'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.status).toBe('PENDING');
    expect(mocks.markOrderPaid).not.toHaveBeenCalled();
  });

  it('activates PENDING order when Cashfree payment amount and currency match exactly', async () => {
    mocks.getOrderPayments.mockResolvedValue([
      {
        cf_payment_id: 'pay_ok',
        payment_status: 'SUCCESS',
        payment_amount: 1199,
        payment_currency: 'INR',
        payment_method: { upi: { upi_id: 'test@upi' } },
      },
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.status).toBe('PAID');
    expect(mocks.markOrderPaid).toHaveBeenCalledWith('ord_123', 'pay_ok', 'upi');
  });
});
