import type { Metadata } from 'next';
import { PricingPageClient } from './PricingPageClient';
import { config } from '@/lib/config/schema';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Unool pricing: one bill',
  description:
    'Unool replaces Zorcha, Buffer, Linktree and Taplio. Profile page, publishing, Instagram automation and LinkedIn growth, for one flat price.',
  openGraph: {
    title: 'Unool pricing: one bill',
    description:
      'Unool replaces Zorcha, Buffer, Linktree and Taplio. Profile page, publishing, Instagram automation and LinkedIn growth, for one flat price.',
    type: 'website',
  },
};

export default function PricingPage() {
  return (
    <PricingPageClient
      subscriptionsEnabled={Boolean(config.CASHFREE_SUBSCRIPTIONS_ENABLED)}
    />
  );
}
