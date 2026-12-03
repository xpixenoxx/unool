import type { Metadata } from 'next';
import { SwitchFromPageClient } from '../_shared/SwitchFromPageClient';

export const metadata: Metadata = {
  title: 'Switch from Linktree to Unool — 23 Studio Profiles + Human DM AI at ₹999/mo',
  description:
    'Linktree Pro charges ₹1,250/mo for a button list with zero automation and zero publishing. Unool Growth gives you 23 interactive studio profiles + Anti-"Check DM" Instagram automation + Core-4 scheduling from ₹999/mo (7-day trial for ₹99).',
  keywords: [
    'linktree alternative india',
    'linktree vs unool',
    'switch from linktree',
    'better link in bio india',
    'linktree competitor',
    'beacons alternative india',
    'creator profile alternative linktree',
  ],
  openGraph: {
    title: 'Unool vs Linktree — Interactive Studio Profiles + Human AI DMs from ₹999/mo',
    description:
      'Your audience deserves more than a static button list. Switch from Linktree to Unool — test 7 days for ₹99.',
    type: 'website',
  },
};

export default function SwitchFromLinktreePage() {
  return (
    <SwitchFromPageClient
      from="linktree"
      fromDisplayName="Linktree"
      fromMonthlyPrice="₹1,250"
      fromPlanName="Linktree Pro"
      headline="Your audience deserves more than a button list."
      subheadline="Linktree Pro charges ₹1,250/mo for a static page with zero automation and zero scheduling. Unool Growth gives you 23 custom-built profile experiences, Anti-“Check DM” Instagram AI, and Core-4 publishing from ₹999/mo (or test 7 days for ₹99)."
      painPoints={[
        {
          icon: '🔗',
          title: 'Button list — not a brand',
          desc: 'Every Linktree looks identical. Your visitors immediately spot a generic template.',
        },
        {
          icon: '💸',
          title: '₹1,250/mo with 0% automation',
          desc: 'Linktree cannot reply to comments, understand DMs, transcribe voice notes, or qualify buyers.',
        },
        {
          icon: '📅',
          title: 'No content publishing',
          desc: 'Still paying Buffer or Hootsuite on top? Unool schedules Instagram, LinkedIn, Threads & Facebook together.',
        },
        {
          icon: '📉',
          title: 'Cold clicks without DM capture',
          desc: 'Most buyers ask questions in comments before clicking bio. Unool converts them directly inside DMs.',
        },
      ]}
      gains={[
        {
          icon: '🎨',
          title: '23 studio persona templates',
          desc: 'Tactile, bento, editorial, and interactive layouts tailored to creators, founders, and agencies — with 0% sales fee.',
        },
        {
          icon: '💬',
          title: '7-Layer Anti-“Check DM” AI',
          desc: 'Turns reel comments into natural, unique human conversations that convert links and answer product questions.',
        },
        {
          icon: '🎙️',
          title: 'Whisper Hinglish Voice Triage',
          desc: 'Instantly understands Hinglish voice notes and follows up naturally in DM.',
        },
        {
          icon: '📣',
          title: 'Core-4 Multi-Platform Studio',
          desc: 'Write once and schedule natively to Instagram, LinkedIn, Threads, Facebook, YouTube, and 8 Labs beta channels.',
        },
        {
          icon: '🔒',
          title: 'In-DM Verified Follow-to-Unlock',
          desc: 'Grow followers effortlessly by verifying Instagram follows inside DMs before releasing exclusive links.',
        },
        {
          icon: '🌐',
          title: 'Custom domain + Badge removal',
          desc: 'Connect your own domain cleanly on Growth at ₹999/mo annual (₹1,199/mo monthly) with a ₹99 7-day trial.',
        },
      ]}
      testimonialQuote="I used to send traffic to a plain Linktree list while manually replying to comments at midnight. Switching to Unool gave me a showcase site AND automated human DM replies for less than Linktree + Buffer."
      testimonialAuthor="Priya M., Lifestyle Creator, Bangalore"
      comparisonRows={[
        { feature: '23 Interactive studio bio templates', from: 'partial', unool: true },
        { feature: 'Custom domain + badge removal', from: true, unool: true },
        { feature: 'Anti-"Check DM" human IG automation', from: false, unool: true },
        { feature: '7-Layer AI DM closer + Voice Notes', from: false, unool: true },
        { feature: 'Core-4 multi-platform publishing', from: false, unool: true },
        { feature: 'In-DM verified Follow-to-Unlock', from: false, unool: true },
        { feature: '7-Day UPI AutoPay Trial', from: false, unool: '₹99 ($1)' },
        { feature: 'Monthly price (India annual equiv.)', from: '₹1,250', unool: '₹999/mo' },
      ]}
    />
  );
}
