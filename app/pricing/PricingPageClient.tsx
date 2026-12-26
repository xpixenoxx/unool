'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import './pricing.css';
import { LEGAL_ENTITY_DUAL } from '@/lib/config/legal';

const inr = (n: number) => '₹' + n.toLocaleString('en-IN');

const BILLS: [string, string, number][] = [
  ['Zorcha / LinkDM', 'Instagram bot DMs only', 1199],
  ['Buffer Essentials', '4 publishing channels', 1800],
  ['Beacons / Linktree', 'Bio storefront + links', 1250],
  ['Whisper + Voice VA', 'Manual Hinglish voice triage', 2250],
];

const BASELINE_STACK_TOTAL = BILLS.reduce((sum, [, , price]) => sum + price, 0); // ₹6,499

const PLAN_LABELS = [
  'Workspaces',
  'Persona Bio Templates',
  'Publishing Channels',
  'Scheduled Posts / mo',
  'Studio AI Credits / mo',
  'Keyword DM Triggers',
  '7-Layer Human AI Replies',
  'Whisper Hinglish Voice Notes',
  'Buyer Intent & Lead Vault',
  'Brand Voice DNA',
  'Analytics & Seats',
  'Branding & Commission',
];

interface PlanData {
  id: string;
  n: string;
  t: string;
  m: [number, number]; // [monthly, annualMonthly] in INR
  u: [number, number]; // [monthly, annualMonthly] in USD
  annualTotalInr?: number;
  trialOffer?: string;
  r: string[];
}

const PLANS_FALLBACK: PlanData[] = [
  {
    id: 'spark',
    n: 'Starter',
    t: 'Free forever · test your setup',
    m: [0, 0],
    u: [0, 0],
    r: [
      '1 · name.unool.co',
      '5 starter templates',
      '2 Core channels',
      '15 / mo',
      '20 / mo',
      '1,000 / mo (Anti-"Check DM" openers)',
      '30 / mo',
      '5 / mo',
      'Basic inbox',
      '1 profile',
      '30 days · 1 seat',
      'Made with Unool badge · 0% sales cut',
    ],
  },
  {
    id: 'pro',
    n: 'Growth',
    t: 'Most popular · ₹99 7-day trial pass',
    m: [1199, 999],
    u: [19, 15],
    annualTotalInr: 11988,
    trialOffer: '₹99 ($1) 7-day trial pass',
    r: [
      '1 · custom domain included',
      'All 24 studio templates',
      '12 channels (Core 4 + Creator Labs)',
      '300 / mo + FlightPlan AI',
      '150 / mo',
      'Unlimited',
      '2,500 / mo',
      '150 / mo',
      '0–3 buyer intent scoring + CSV export',
      '5 Brand Voice DNAs',
      '1 year · 3 team seats',
      'Badge removed · 0% sales cut',
    ],
  },
  {
    id: 'studio',
    n: 'Agency',
    t: 'For creator studios & multi-brand teams',
    m: [4999, 3999],
    u: [59, 49],
    annualTotalInr: 47988,
    r: [
      '5 client workspaces',
      'All 24 persona themes',
      'Unlimited (Core + Labs)',
      '1,500 / mo',
      '600 / mo',
      'Unlimited',
      '12,500 / mo',
      '750 / mo',
      'Full CRM Lead Vault + Webhooks',
      'Unlimited Brand Voice DNAs',
      '1 year · 10 seats + RBAC',
      'White-label + custom domains · 0% cut',
    ],
  },
];

const COMPETITOR_NAMES = ['Unool Growth', 'Zorcha Pro', 'LinkDM Pro', 'Buffer + Linktree'];
const COMPETITOR_PRICES = ['₹999/mo (annual)', '₹799/mo annual · ₹1,199/mo mo', '₹1,699/mo est.', '₹1,500–₹2,200+/mo est.'];

const buildComparisons = (subsEnabled: boolean): [string, string, string][] => [
  ['Anti-"Check DM 🚀" Human Openers', 'Unique contextual openers instead of flagged bot phrases', 'ynnn'],
  ['7-Layer Multi-Turn Human DM Engine', 'Handles price, COD, sizes, & objections naturally', 'yppn'],
  ['Hinglish / Regional Voice Note Triage', 'Groq Whisper auto-understands audio DMs', 'ynnn'],
  ['Core-4 Publishing + FlightPlan AI', 'IG, LinkedIn, Threads, Facebook + 8 Labs beta channels', 'ynny'],
  ['24 Interactive Studio Bio Templates', 'Zero-percent commission on creator links & drops', 'ypnp'],
  ['In-DM Verified Follow-to-Unlock', 'Delivers exclusive links only after confirmed IG follow', 'yyyn'],
  [
    subsEnabled ? 'Under RBI ₹15k UPI AutoPay Annual' : 'Under RBI ₹15k Annual Ceiling',
    subsEnabled
      ? '₹11,988/yr settles cleanly on single-tap UPI AutoPay'
      : '₹11,988/yr fits below RBI ₹15k ceiling (one-time checkout today; AutoPay off)',
    'yynn',
  ],
  ['Commercial Invoice (0% GST Today)', 'No surprise 18% checkout tax while GST-exempt', 'yynn'],
];

const STATUS_MAP: Record<string, [string, number]> = {
  y: ['Full', 100],
  p: ['Partial', 50],
  n: ['Not offered', 0],
};

const calcPoints = (comparisons: [string, string, string][], toolIdx: number) =>
  comparisons.reduce((acc, row) => acc + (row[2][toolIdx] === 'y' ? 1 : row[2][toolIdx] === 'p' ? 0.5 : 0), 0);

const buildFaqs = (subsEnabled: boolean): [string, string][] => [
  [
    'How does the ₹99 ($1) 7-day trial work?',
    subsEnabled
      ? 'Start full Growth features for ₹99 (or $1 globally) for 7 days via Cashfree UPI AutoPay or card mandate. Cancel anytime in Billing before Day 7 to owe nothing further.'
      : 'Start full Growth features for ₹99 (or $1 globally) with a one-time 7-day trial pass via Cashfree. Recurring AutoPay mandates are not enabled yet, so you will not be auto-charged.',
  ],
  [
    'Why does Unool avoid "Check DM 🚀" comment replies?',
    'Instagram throttles repetitive "Check DM 🚀" / "Link in DM" spam and followers ignore obvious bots. Unool generates unique, contextual human comment replies alongside natural DM conversations that convert buyers safely.',
  ],
  [
    'What payment methods do you accept?',
    subsEnabled
      ? 'UPI AutoPay, cards, and net banking via Cashfree in INR with zero FX markup. International USD cards are also supported.'
      : 'UPI, cards, and net banking via Cashfree in INR with zero FX markup (one-time checkout; AutoPay mandates not enabled yet). International USD cards are also supported.',
  ],
  [
    'Is X (Twitter) included in every plan?',
    'X API v2 charges per tweet/link. To keep Growth and Starter affordable without subsidizing heavy X volume, X publishing uses an optional Metered Add-On (₹499/mo on Growth or ₹999/mo on Agency). Core Channels (Instagram, LinkedIn, Threads, Facebook, YouTube, Pinterest & Discord) + 6 Creator Labs channels are built in.',
  ],
  [
    'Is GST added at checkout?',
    'No. Pixenox Solutions Private Limited is currently below the ₹20,00,000 FY GST threshold (0% GST collected under Notification No. 10/2017–Integrated Tax). The price you see is exact, billed with a Commercial Invoice / Bill of Supply.',
  ],
  [
    'What happens to Growth Annual (₹11,988/yr) under RBI payment guidelines?',
    subsEnabled
      ? 'RBI e-mandate single-tap UPI AutoPay covers recurring charges up to ₹15,000. At ₹999/mo billed annually (₹11,988/yr), Growth Annual stays safely under the ₹15,000 UPI AutoPay cap.'
      : 'Growth Annual is ₹11,988/yr, safely under RBI’s ₹15,000 single-tap recurring ceiling for when recurring mandates are enabled. Today checkout processes as a one-time payment with zero auto-renewal.',
  ],
];

export function PricingPageClient({
  subscriptionsEnabled: initialSubscriptionsEnabled = false,
}: {
  subscriptionsEnabled?: boolean;
}) {
  const [subscriptionsEnabled, setSubscriptionsEnabled] = useState<boolean>(initialSubscriptionsEnabled);
  const COMPARISONS = buildComparisons(subscriptionsEnabled);
  const FAQS = buildFaqs(subscriptionsEnabled);
  const [cancelled, setCancelled] = useState<Set<number>>(new Set());
  const [displayedTotal, setDisplayedTotal] = useState<number>(BASELINE_STACK_TOTAL);
  const targetTotalRef = useRef<number>(BASELINE_STACK_TOTAL);
  const totalAnimFrameRef = useRef<number | null>(null);

  const [cur, setCur] = useState<'INR' | 'USD'>('INR');
  const [per, setPer] = useState<'m' | 'a'>('a');
  const [onPlan, setOnPlan] = useState<number>(1); // Growth highlighted by default
  const [planPrices, setPlanPrices] = useState<number[]>([0, 999, 3999]);
  const planAnimFramesRef = useRef<(number | null)[]>([null, null, null]);

  const [who, setWho] = useState<number>(1);
  const [barsFilled, setBarsFilled] = useState<boolean>(false);
  const sbRef = useRef<HTMLDivElement | null>(null);
  const [openFaqs, setOpenFaqs] = useState<Set<number>>(new Set());
  const [plans, setPlans] = useState<PlanData[]>(PLANS_FALLBACK);

  useEffect(() => {
    fetch('/api/billing/plans?country=IN', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.plans?.length) return;
        const mapped: PlanData[] = [];
        for (const p of data.plans as Array<{
          id: string;
          name: string;
          isFreeTier: boolean;
          pricing: { monthly: number; annualMonthly: number; annualTotal: number };
          pricingUsd?: { monthly: number; annualMonthly: number };
        }>) {
          const fb = PLANS_FALLBACK.find((f) => f.id === p.id);
          if (!fb) continue;
          mapped.push({
            ...fb,
            n: p.name || fb.n,
            m: [
              p.isFreeTier ? 0 : Math.round(p.pricing.monthly / 100),
              p.isFreeTier ? 0 : Math.round(p.pricing.annualMonthly / 100),
            ],
            u: p.pricingUsd
              ? [
                  p.isFreeTier ? 0 : Math.round(p.pricingUsd.monthly / 100),
                  p.isFreeTier ? 0 : Math.round(p.pricingUsd.annualMonthly / 100),
                ]
              : fb.u,
            annualTotalInr: p.pricing.annualTotal ? Math.round(p.pricing.annualTotal / 100) : fb.annualTotalInr,
          });
        }
        if (typeof data.subscriptionsEnabled === 'boolean') {
          setSubscriptionsEnabled(data.subscriptionsEnabled);
        }
        if (mapped.length >= 3) setPlans(mapped);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const origBg = document.body.style.backgroundColor;
    const origColor = document.body.style.color;
    document.body.style.backgroundColor = '#0a0a0a';
    document.body.style.color = '#f5f7fa';
    return () => {
      document.body.style.backgroundColor = origBg;
      document.body.style.color = origColor;
    };
  }, []);

  const tweenTotalTo = (toVal: number) => {
    const fromVal = targetTotalRef.current;
    targetTotalRef.current = toVal;
    if (fromVal === toVal) return;

    if (totalAnimFrameRef.current) cancelAnimationFrame(totalAnimFrameRef.current);

    const t0 = performance.now();
    const duration = 700;

    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / duration);
      const ease = 1 - Math.pow(1 - k, 3);
      setDisplayedTotal(Math.round(fromVal + (toVal - fromVal) * ease));
      if (k < 1) {
        totalAnimFrameRef.current = requestAnimationFrame(step);
      }
    };
    totalAnimFrameRef.current = requestAnimationFrame(step);
  };

  const flip = (index: number, forceState?: boolean) => {
    setCancelled((prev) => {
      const next = new Set(prev);
      if (forceState !== undefined) {
        if (forceState) next.add(index);
        else next.delete(index);
      } else {
        if (next.has(index)) next.delete(index);
        else next.add(index);
      }

      let newTotal = next.size ? 999 : 0;
      BILLS.forEach((b, i) => {
        if (!next.has(i)) newTotal += b[2];
      });
      tweenTotalTo(newTotal);
      return next;
    });
  };

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      [0, 1, 2, 3].forEach((i) => flip(i, true));
      return;
    }

    const timers = [0, 1, 2, 3].map((i) =>
      setTimeout(() => {
        flip(i, true);
      }, 1100 + i * 550)
    );
    return () => {
      timers.forEach((t) => clearTimeout(t));
      if (totalAnimFrameRef.current) cancelAnimationFrame(totalAnimFrameRef.current);
    };
  }, []);

  const diff = BASELINE_STACK_TOTAL - displayedTotal;
  let msgContent: React.ReactNode = null;
  if (!cancelled.size) {
    msgContent = 'Disconnected bot & bio tools cost ₹6,499/mo.';
  } else if (diff > 0) {
    msgContent = (
      <>
        You keep <em>{inr(diff)}</em> a month. That’s {Math.round((diff / BASELINE_STACK_TOTAL) * 100)}% less — with human AI replies included.
      </>
    );
  } else {
    msgContent = 'Unool Growth is ₹999/mo (annual) — or try 7 days for ₹99.';
  }

  useEffect(() => {
    plans.forEach((p, i) => {
      const targetVal = cur === 'INR' ? p.m[per === 'a' ? 1 : 0] : p.u[per === 'a' ? 1 : 0];
      const fromVal = planPrices[i] ?? targetVal;
      if (fromVal === targetVal) return;

      if (planAnimFramesRef.current[i]) {
        cancelAnimationFrame(planAnimFramesRef.current[i]!);
      }

      const t0 = performance.now();
      const duration = 500;
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / duration);
        const ease = 1 - Math.pow(1 - k, 3);
        const curr = Math.round(fromVal + (targetVal - fromVal) * ease);
        setPlanPrices((prev) => {
          const next = [...prev];
          next[i] = curr;
          return next;
        });
        if (k < 1) {
          planAnimFramesRef.current[i] = requestAnimationFrame(step);
        }
      };
      planAnimFramesRef.current[i] = requestAnimationFrame(step);
    });

    return () => {
      planAnimFramesRef.current.forEach((frame) => {
        if (frame) cancelAnimationFrame(frame);
      });
    };
  }, [cur, per, plans]);

  const fmtCurrency = (val: number) => (cur === 'INR' ? inr(val) : '$' + val);

  useEffect(() => {
    if (!sbRef.current) return;
    if (!('IntersectionObserver' in window)) {
      setBarsFilled(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setBarsFilled(true);
          observer.disconnect();
        }
      },
      { threshold: 0.4 }
    );
    observer.observe(sbRef.current);
    return () => observer.disconnect();
  }, []);

  const toggleFaq = (index: number) => {
    setOpenFaqs((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const winsCount = COMPARISONS.filter((r) => r[2][who] !== 'y').length;
  const tiesCount = COMPARISONS.length - winsCount;

  return (
    <div className="pricing-page">
      <header className="hero">
        <div className="w">
          <nav>
            <Link className="logo c" href="/">
              unool
            </Link>
            <span>
              <a href="#plans">Plans</a>
              <Link href="/templates">Templates</Link>
              <Link className="btn" href="/signup?plan=pro&trial=true">
                Try 7 days · ₹99
              </Link>
            </span>
          </nav>

          <h1 className="c">
            <span className="l1">One</span> <span className="l2">engine.</span>
          </h1>

          <div className="hg">
            <p>
              Replace rigid &ldquo;Check DM 🚀&rdquo; bots, separate bio-link tools, and pricey schedulers.
              Publish across Core-4 + Creator Labs and convert comments with 7-layer human AI — from ₹999/mo.
            </p>
            <p>Start free on Starter, or test full Growth for 7 days at ₹99 ($1) with zero GST added today.</p>
          </div>

          <div className="rcs" id="rcs">
            {BILLS.map((b, i) => {
              const isCancelled = cancelled.has(i);
              return (
                <button
                  key={b[0]}
                  className={`rc${isCancelled ? ' x' : ''}`}
                  aria-pressed={isCancelled}
                  onClick={() => flip(i)}
                  type="button"
                >
                  <b>{b[0]}</b>
                  <span>{b[1]}</span>
                  <br />
                  <span className="pr c">
                    {inr(b[2])}
                    <small>/mo</small>
                  </span>
                  <i className="stamp" style={{ fontStyle: 'normal' }}>
                    Cancelled
                  </i>
                </button>
              );
            })}
          </div>

          <div className="tot">
            <div>
              <p className="lb">Your monthly stack</p>
              <div className="big c" id="tot">
                {inr(displayedTotal)}
              </div>
            </div>
            <div>
              <p className="msg" id="msg">
                {msgContent}
              </p>
              <a className="btn" href="#plans">
                See the 3 plans
              </a>
            </div>
          </div>

          <p className="hint">Tap any card to cancel it. Tap again to compare.</p>
          <div style={{ height: 'clamp(40px,7vw,90px)' }}></div>
        </div>
      </header>

      <section className="s paper" id="plans">
        <div className="w">
          <div className="ph">
            <div>
              <h2 className="d">Three truthful plans.</h2>
              <p style={{ marginTop: 8, opacity: 0.78, fontSize: 14 }}>
                0% GST added today (Commercial Invoice / Bill of Supply · prices shown are final checkout totals).
              </p>
            </div>
            <div className="tg">
              <div id="perSeg">
                <button
                  aria-pressed={per === 'm'}
                  data-v="m"
                  onClick={() => setPer('m')}
                  type="button"
                >
                  Monthly
                </button>
                <button
                  aria-pressed={per === 'a'}
                  data-v="a"
                  onClick={() => setPer('a')}
                  type="button"
                >
                  Annual<i>Save 17%</i>
                </button>
              </div>
              <div id="curSeg">
                <button
                  aria-pressed={cur === 'INR'}
                  data-v="INR"
                  onClick={() => setCur('INR')}
                  type="button"
                >
                  ₹ INR
                </button>
                <button
                  aria-pressed={cur === 'USD'}
                  data-v="USD"
                  onClick={() => setCur('USD')}
                  type="button"
                >
                  $ USD
                </button>
              </div>
            </div>
          </div>

          <div className="cols" id="cols">
            {plans.map((p, i) => {
              const isSelected = i === onPlan;
              const isFree = !p.m[0];
              const saving = (cur === 'INR' ? p.m[0] - p.m[1] : p.u[0] - p.u[1]) * 12;
              const savingText = isFree
                ? 'No card required'
                : per === 'a'
                  ? `Billed ${cur === 'INR' ? inr(p.m[1] * 12) : '$' + p.u[1] * 12}/yr · saves ${fmtCurrency(saving)}/yr`
                  : p.trialOffer || 'Cancel anytime before renewal';

              return (
                <article
                  key={p.id}
                  className={`col${isSelected ? ' on' : ''}`}
                  onClick={() => setOnPlan(i)}
                >
                  <h3>{p.n}</h3>
                  <p className="tag">{p.t}</p>
                  <div className="px c">
                    <span className="pv">{isFree ? 'Free' : fmtCurrency(planPrices[i] ?? 0)}</span>
                    {!isFree && <small>/ month</small>}
                  </div>
                  <p className="sv">{savingText}</p>
                  <div className="det">
                    <dl>
                      {PLAN_LABELS.map((l, k) => (
                        <div key={l}>
                          <dt>{l}</dt>
                          <dd>{p.r[k]}</dd>
                        </div>
                      ))}
                    </dl>
                    {p.id === 'pro' ? (
                      <Link
                        className="btn"
                        href={`/signup?plan=pro&trial=true&cycle=${per === 'a' ? 'annual' : 'monthly'}&currency=${cur}`}
                      >
                        {cur === 'INR' ? 'Start 7-Day Trial for ₹99 →' : 'Start 7-Day Trial for $1 →'}
                      </Link>
                    ) : (
                      <Link
                        className="btn"
                        href={
                          isFree
                            ? '/signup'
                            : `/signup?plan=${p.id}&cycle=${per === 'a' ? 'annual' : 'monthly'}&currency=${cur}`
                        }
                      >
                        {isFree ? 'Start free on Starter' : `Choose ${p.n}`}
                      </Link>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          <div
            style={{
              marginTop: 24,
              padding: '16px 20px',
              border: '1px solid rgba(17,17,17,0.16)',
              borderRadius: 12,
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 13.5,
            }}
          >
            <div>
              <strong>Optional Metered X (Twitter) Add-On:</strong> Keep Growth affordable without paying for X&apos;s API fees unless you publish there — add X Boost (+₹499/mo on Growth: 20 links / 150 posts; +₹999/mo on Agency: 45 links / 350 posts).
            </div>
            <Link href="/dashboard/billing" style={{ fontWeight: 700, textDecoration: 'underline' }}>
              Manage Add-Ons in Billing →
            </Link>
          </div>
        </div>
      </section>

      <section className="s">
        <div className="w">
          <h2 className="d">Side by side.</h2>
          <p className="lede">
            Why creators leave fixed &ldquo;Check DM 🚀&rdquo; bots and multi-tool stacks for Unool.
          </p>

          <div className="sb" id="sb" ref={sbRef}>
            {COMPETITOR_NAMES.map((name, j) => {
              const score = calcPoints(COMPARISONS, j);
              const isMe = j === 0;
              return (
                <div key={name} className={`sr${isMe ? ' me' : ''}`}>
                  <b>{name}</b>
                  <div className="tr">
                    <i
                      style={{ width: barsFilled ? `${Math.round((score / COMPARISONS.length) * 100)}%` : '0%' }}
                      data-w={Math.round((score / COMPARISONS.length) * 100)}
                    />
                  </div>
                  <div className="sc c">{score}/{COMPARISONS.length}</div>
                </div>
              );
            })}
          </div>

          <div className="vh">
            <h3 className="c">Feature by feature battlecard.</h3>
            <div className="pick" id="pick" role="tablist">
              {COMPETITOR_NAMES.slice(1).map((name, idx) => {
                const compIndex = idx + 1;
                return (
                  <button
                    key={name}
                    role="tab"
                    aria-selected={who === compIndex}
                    onClick={() => setWho(compIndex)}
                    type="button"
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          </div>

          <div id="vs">
            <p className="score c">
              <span>{winsCount}</span> wins, {tiesCount} ties.
            </p>
            <div className="hd">
              <div>Unool Growth vs {COMPETITOR_NAMES[who]}</div>
              <div>Unool</div>
              <div>{COMPETITOR_NAMES[who]}</div>
            </div>

            {COMPARISONS.map((row, rIdx) => {
              const isWin = row[2][who] !== 'y';
              const unoolStatus = row[2][0];
              const compStatus = row[2][who];

              return (
                <div key={rIdx} className={`lr${isWin ? ' win' : ''}`}>
                  <div>
                    {row[0]}
                    {row[1] && <small>{row[1]}</small>}
                  </div>
                  <div className="a1">
                    <span className="st">{STATUS_MAP[unoolStatus][0]}</span>
                    <div className="mt">
                      <i style={{ width: `${STATUS_MAP[unoolStatus][1]}%` }} />
                    </div>
                  </div>
                  <div className={compStatus === 'n' ? 'no' : ''}>
                    <span className="st">{STATUS_MAP[compStatus][0]}</span>
                    <div className="mt">
                      <i style={{ width: `${STATUS_MAP[compStatus][1]}%` }} />
                    </div>
                  </div>
                </div>
              );
            })}

            <div className="lr">
              <div>
                India Monthly Pricing
                <small>
                  {subscriptionsEnabled
                    ? 'Under RBI ₹15,000 UPI AutoPay annual ceiling · 0% GST added today'
                    : 'One-time checkout today (no auto-renewal) · Under RBI ₹15k annual ceiling · 0% GST added today'}
                </small>
              </div>
              <div className="a1">
                <span className="pt c">{COMPETITOR_PRICES[0]}</span>
              </div>
              <div>
                <span className="pt c">{COMPETITOR_PRICES[who]}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="s paper">
        <div className="w">
          <h2 className="d" style={{ marginBottom: '46px' }}>
            Questions.
          </h2>
          <div id="faq">
            {FAQS.map(([q, a], idx) => {
              const isOpen = openFaqs.has(idx);
              return (
                <div
                  key={q}
                  className="q"
                  data-open={isOpen ? 'true' : undefined}
                  {...({ open: isOpen ? '' : undefined } as Record<string, unknown>)}
                >
                  <button aria-expanded={isOpen} onClick={() => toggleFaq(idx)} type="button">
                    {q}
                  </button>
                  <div className="a">
                    <p>{a}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="s end" id="start">
        <div className="w">
          <h2 className="d">Start like a human.</h2>
          <div className="row">
            <p>Start free on Starter or unlock Growth for 7 days at ₹99 ($1).</p>
            <span>
              <Link className="btn" href="/signup?plan=pro&trial=true">
                Start 7-Day Trial · ₹99
              </Link>{' '}
              <Link
                className="btn"
                href="/templates"
                style={{
                  background: 'transparent',
                  color: 'var(--n)',
                  boxShadow: 'inset 0 0 0 2px var(--n)',
                }}
              >
                See 24 templates
              </Link>
            </span>
          </div>
        </div>
      </section>

      <div className="w">
        <footer>
          <span>© 2026 {LEGAL_ENTITY_DUAL} · Prathipadu, Kakinada, AP</span>
          <nav>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/refund">Refund Policy</Link>
            <Link href="/shipping">Shipping</Link>
            <Link href="/contact">Contact</Link>
          </nav>
        </footer>
      </div>
    </div>
  );
}
