import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin';
import { adminRepository } from '@/lib/repositories/supabase/SupabaseAdminRepository';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  GST_ENABLED,
  GST_MANDATORY_THRESHOLD_INR,
  GST_READINESS_ALERT_INR,
} from '@/lib/config/legal';

function getCurrentIndianFyBounds(now: Date): { fyLabel: string; fyStartIso: string } {
  // Indian Financial Year runs April 1 to March 31 IST (UTC+05:30).
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const istYear = ist.getUTCFullYear();
  const istMonth = ist.getUTCMonth(); // 0 = Jan, 3 = April
  const startYear = istMonth >= 3 ? istYear : istYear - 1;
  // April 1 00:00:00 IST == March 31 18:30:00 UTC
  const fyStartUtc = new Date(Date.UTC(startYear, 2, 31, 18, 30, 0, 0));
  return {
    fyLabel: `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`,
    fyStartIso: fyStartUtc.toISOString(),
  };
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request, 'payments');
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(request.url);
  const days = parseInt(searchParams.get('days') || '30', 10);

  try {
    const { fyLabel, fyStartIso } = getCurrentIndianFyBounds(new Date());
    const [metrics, fyPaidRes] = await Promise.all([
      adminRepository.getRevenueMetrics(Number.isFinite(days) ? days : 30),
      supabaseAdmin
        .from('payment_orders')
        .select('amount_paise, currency')
        .eq('status', 'PAID')
        .gte('created_at', fyStartIso),
    ]);

    const fyOrders = (fyPaidRes.data || []) as Array<{ amount_paise: number | null; currency?: string | null }>;
    const fyRevenuePaise = fyOrders
      .filter((o) => !o.currency || o.currency.toUpperCase() === 'INR')
      .reduce((sum, o) => sum + (o.amount_paise || 0), 0);
    const fyRevenueInr = Math.round(fyRevenuePaise / 100);

    return NextResponse.json({
      ...metrics,
      fyLabel,
      fyStartIso,
      fyRevenuePaise,
      fyRevenueInr,
      gstThresholdInr: GST_MANDATORY_THRESHOLD_INR,
      gstAlertThresholdInr: GST_READINESS_ALERT_INR,
      gstReadinessAlert: fyRevenueInr >= GST_READINESS_ALERT_INR,
      gstEnabled: GST_ENABLED,
    });
  } catch (error) {
    console.error('Admin revenue metrics error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch revenue metrics' },
      { status: 500 }
    );
  }
}
