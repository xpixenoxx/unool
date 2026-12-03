import type { Metadata } from 'next';
import { SwitchFromPageClient } from '../_shared/SwitchFromPageClient';

export const metadata: Metadata = {
  title: 'Switch from Zorcha to Unool — Human AI DMs + Multi-Platform Studio at ₹999/mo',
  description:
    'Paying Zorcha ₹1,199/mo for Instagram-only "Check DM" templates? Unool Growth gives you the 7-Layer Anti-"Check DM" Human Conversation Engine, Whisper Hinglish voice triage, Core-4 publishing & 23 studio templates from ₹999/mo (or ₹99 7-day trial).',
  keywords: [
    'zorcha alternative',
    'zorcha vs unool',
    'switch from zorcha',
    'instagram automation india',
    'better than zorcha',
    'manychat alternative india',
    'zorcha competitor',
  ],
  openGraph: {
    title: 'Unool vs Zorcha — Human AI Conversations + Core-4 Publishing from ₹999/mo',
    description:
      'Stop sounding like a "Check DM 🚀" bot. Switch from Zorcha to Unool Growth — start a 7-day trial for ₹99.',
    type: 'website',
  },
};

export default function SwitchFromZorchaPage() {
  return (
    <SwitchFromPageClient
      from="zorcha"
      fromDisplayName="Zorcha"
      fromMonthlyPrice="₹1,199"
      fromPlanName="Zorcha Pro"
      headline="Stop replying “Check DM 🚀” like a bot."
      subheadline="At ₹999/mo (annual) or ₹1,199/mo (monthly) — with a ₹99 7-day trial — Unool Growth replaces Zorcha with human-grade DM conversations, Whisper Hinglish voice triage, Core-4 publishing, and 23 interactive studio bio templates."
      painPoints={[
        {
          icon: '🤖',
          title: 'Repetitive “Check DM 🚀” spam',
          desc: 'Fixed auto-replies look robotic to buyers and risk Instagram spam throttling on viral reels.',
        },
        {
          icon: '🎤',
          title: 'Blind to voice notes & Hinglish',
          desc: 'Zorcha drops audio DMs. Unool transcribes Hinglish & regional voice notes with Whisper and replies like you.',
        },
        {
          icon: '📱',
          title: 'Instagram-only isolation',
          desc: 'Zorcha has zero publishing scheduler — forcing you to pay Buffer or Later ₹1,800+/mo separately.',
        },
        {
          icon: '🎨',
          title: '3 generic bio themes',
          desc: 'Zorcha gives basic link lists. Unool includes 23 studio-grade interactive templates with 0% sales commission.',
        },
      ]}
      gains={[
        {
          icon: '💬',
          title: '7-Layer Anti-“Check DM” Engine',
          desc: 'Unique, context-aware public comment openers + multi-turn human DM closing — never repetitive bot text.',
        },
        {
          icon: '🎙️',
          title: 'Hinglish Voice Note AI',
          desc: 'Groq Whisper decodes customer audio DMs and answers price, sizing, or COD questions automatically.',
        },
        {
          icon: '📣',
          title: 'Core-4 Studio + Labs Publishing',
          desc: 'Write once and schedule natively to Instagram, LinkedIn, Threads, Facebook, YouTube, and 8 beta channels.',
        },
        {
          icon: '🔒',
          title: 'In-DM Verified Follow-to-Unlock',
          desc: 'Verify an Instagram follow right inside the DM flow before sending your link — included even on Starter (₹0).',
        },
        {
          icon: '🌐',
          title: '23 Studio Persona Templates',
          desc: 'Custom domain included on Growth with tactile editorial, bento, and minimalist templates.',
        },
        {
          icon: '💳',
          title: '₹99 7-Day Trial · 0% GST Today',
          desc: 'Test full Growth for ₹99 via Cashfree UPI AutoPay. Annual ₹11,988/yr clears single-tap RBI ₹15k mandates cleanly.',
        },
      ]}
      testimonialQuote="Buyers actually think I am replying to every comment personally. Moving from Zorcha gave us multi-turn DM closing AND scheduled Threads + LinkedIn posts under one bill."
      testimonialAuthor="Rahul S., Creator Commerce Founder, Hyderabad"
      comparisonRows={[
        { feature: 'Anti-"Check DM" human comment openers', from: false, unool: true },
        { feature: '7-Layer multi-turn DM closer + Intent Lab', from: 'partial', unool: true },
        { feature: 'Whisper Hinglish / regional audio DMs', from: false, unool: true },
        { feature: 'Core-4 publishing & FlightPlan AI', from: false, unool: true },
        { feature: '23 Interactive studio bio templates', from: 'partial', unool: true },
        { feature: 'In-DM verified Follow-to-Unlock', from: true, unool: true },
        { feature: '7-Day UPI AutoPay Trial', from: false, unool: '₹99 ($1)' },
        { feature: 'Monthly price (India annual equiv.)', from: '₹999–₹1,199', unool: '₹999/mo' },
      ]}
    />
  );
}
