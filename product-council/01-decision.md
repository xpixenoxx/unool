# 01 — Executive Decision Brief: Unool

**Date:** 2026-12-26 · **Base Commit:** `main @ 9cf3775` · **Isolated Branch:** `council/2026-12-26-audit-and-fixes` @ **`e8cd01b`** *(commits: `2fda84e`, `27aa360`, `7ca2184`, `cd0ce71`, `6beda28`, `e4118ce`, `016a313`, `51ee0c8`, **`e8cd01b`**)*  
**Two Separate Gates (`PROMPT14-RC`):**
- **Branch Technical Gate (`08-final-verification.md`):** **`READY FOR STAGING`** *(full repo Vitest `151/155` files / `1,042/1,047` tests w/ 4 pre-existing unrelated drift files logged; `tsc`/`lint`/Trivy `0/0`/TruffleHog `0` secrets; Playwright `public-smoke` **`9/9`**, `AUTH-02` **`passed`**, `AUTH-01 Part A` **`passed`**; prod `k6` incl. dynamic `/pricing` **`120/120`, `0.00%` err, `p95=21.36ms`**).*
- **Launch Gate (`09-launch-readiness.md`):** **`BLOCKED`** *(external Meta App Review `instagram_business_manage_messages` & `pages_manage_engagement` NOT approved per Dec 18 screenshot; live `unool.co/dashboard` deploy drift `All 27 | Connected 1`; `CASHFREE_SUBSCRIPTIONS_ENABLED=false`; zero real human validation cohorts).*
- **Investment Gate (`07-sharktank-session.md`):** **`0 INVEST · 0 CONDITIONAL · 5 PASS`** *(historical simulated practice review — NOT evidence of vertical PMF).*

---

## 1. Whole-Product Neutral Evaluation (No Predetermined Vertical)

Unool ships as an **integrated three-pillar product**:
1. **Public Profile, Templates & Brand Materials** (`/u/[subdomain]`, `24` templates, true HTTP `404` & private `no-store` caching).
2. **Multi-Channel Publishing & Scheduling** (`15` adapters incl. `manual`, partial-failure recovery, published-variant lock & badge, explicit IANA TZ).
3. **Multilingual Human-Tone Automation & Signal Analytics** (fail-closed quota enforcement, UTC monthly resets, fact-grounded commercial guards, inbox handoff copy, DPDP erasure across all SignalDM tables).

**Evidence-Based Positioning Status (`PENDING REAL-USER EVIDENCE`):** Previous drafts and simulated Shark rounds explored illustrative segments (such as retail/ecommerce, coaching, agencies, and B2B founders) and specific languages/regions — **none of those verticals, industries, or geographies is validated by real Unool customer data yet** (`0` interviews, `0` paid trial cohorts, `0` retention cohorts). Do **not** change existing pricing (`lib/billing/plans.ts`) or free-tier limits based solely on simulated assumptions. Prioritize a primary customer segment only after running a neutral multi-segment screener and live trial cohort (`02-market-customers.md`).

---

## 2. Segment Hypotheses (Pending Real-User Validation — No Predetermined Vertical)

> *Note:* Table below holds neutral, testable segment hypotheses only. Any specific business category or language cited in earlier drafts (`PROMPT12`/`PROMPT14`) is **unvalidated** until real participant evidence exists.

| Element | Current Hypothesis (Test First — Do Not Lock Without Evidence) |
| --- | --- |
| **Candidate Segments** | Solo creators, educators/coaches, small online/service businesses, B2B professionals, and multi-brand social agencies managing public profiles, multi-channel posts, and recurring inbound enquiries. |
| **Core Integrated Job** | Combine a shareable profile/brand-materials page (`yourname.unool.co`), reliable multi-channel publishing with partial-failure recovery, and fact-grounded multilingual automation in one workspace. |
| **Evidence Gap** | **`0` real interviews, `0` paid trials, `0` retention cohorts.** Pricing & free-tier limits remain unchanged (`lib/billing/plans.ts` untouched) pending real customer testing. |
| **Explicit Stop-Doing List** | Stop claiming `"30+ platforms"`; keep shadowed channels (`Pinterest` sandbox, `Reddit` pending, `X` add-on unwired) clearly labeled; avoid building vertical-specific features before testing across segments. |

---

## 3. Strongest Alternative Considered

- **Alternative:** *Multi-channel scheduling & analytics SaaS competing with Buffer / Metricool / Postiz across 15+ networks.*
- **Why Rejected Now:** Buffer (`$5–$6/channel/mo`), Metricool (`$20/mo` annual for 5 brands), and open-source Postiz (`AGPL-3.0`) already dominate generic scheduling with mature APIs and years of reliability trust (`E-28`, `E-29`, `E-30`). Unool cannot win a horizontal feature-count race against well-funded incumbents while running unapproved/beta channels (Reddit, X pay-per-use, unverified LinkedIn org tiers).

---

## 4. Biggest Existential Threats

1. **Billing / Revenue Integrity Bugs (Immediate, Code-Confirmed):** `GET /api/billing/verify` can infinitely extend access on an already-`PAID` order and lacks Cashfree amount/currency verification (`E-19`, `E-20`).
2. **Unbounded AI / Whisper COGS (Immediate, Code-Confirmed):** Default `GroqProvider` sets `max_tokens >= 6000` on `openai/gpt-oss-120b` with up to 3 uncached LLM calls per comment and unmetered 10 MB Whisper audio transcriptions (`E-17`, `E-18`). A single viral reel (10k–20k comments) can destroy contribution margin.
3. **Platform Policy Concentration (Structural):** Meta App Review rejections, API changes, or DM-window restrictions (`instagram_business_manage_messages` / `pages_manage_engagement`) can disable Unool's core wedge overnight (`E-33`).
4. **Zero Proven Retention Against Zorcha ₹0 / ₹799 (Commercial):** Zorcha offers ₹0 unlimited basic IG DMs and ₹799/mo annual Pro in INR via UPI/Cashfree (`E-26`). Unool must prove higher reply-to-lead/order conversion — not just "nicer prompts" — to justify ₹999–₹1,199/mo.

---

## 5. Top 5 Actions (Dependency Order)

1. **Fix P0 Billing Verify Bugs & Pin `PINTEREST_USE_SANDBOX` Audit** *(Owner: Engineering · Effort: 0.5–1 day)* — Guard `GET /api/billing/verify` against re-extending `PAID` orders, verify Cashfree `payment_amount`/`currency` === `dbOrder`, stop treating `AUTHENTICATED` as paid, add role check, and confirm `cloudflare.config.ts:43` sandbox setting (`E-19`, `E-20`, `E-21`).
2. **Enforce Hard Runtime Quotas for AI Replies, Whisper Voice Notes & X Add-On + Single-Source Pricing** *(Owner: Engineering · Effort: 1–2 days)* — Gate `human_ai_replies_per_month`, `voice_notes_per_month`, and `X_METERED_ADDONS` server-side; cap `GroqProvider` reasoning tokens per comment; align `PricingPageClient.tsx` / `app/api/billing/plans/route.ts` / `app/page.tsx` (`15` real adapters, `24` templates, real Growth/Agency limits) (`E-16`, `E-17`, `E-18`).
3. **Ship Council Branch Fixes (`council/2026-12-26-audit-and-fixes`) After Review** *(Owner: Founder + Eng · Effort: < 1 hour)* — Includes public profile SEO/OG/`noindex`, private Brand Materials guard on `/u/[subdomain]/[slug]`, privacy-safe activation telemetry, dynamic template count, and Playwright+axe smoke spec (`04-product-engineering.md`).
4. **Fix Publish Honesty & Webhook Idempotency** *(Owner: Engineering · Effort: 2–3 days)* — Add `partial_failure` parent status + atomic claim in `PublishService.ts`, move `JSON.parse` after HMAC rejection in `app/api/webhooks/instagram/route.ts`, use atomic DB dedup, and return 5xx on transient errors (`E-22`, `E-23`).
5. **Run the 30-Day 20-Seller Paid Pilot & Problem Interviews** *(Owner: Founder · Effort: 4 weeks)* — Recruit 20 active Indian IG sellers/coaches (including Zorcha/ManyChat users) to prove conversion lift, Day-30 repeat usage, and ₹99 → ₹999/₹1,199 paid conversion (`02-market-customers.md`).

### One Action to Start Immediately
**Patch `app/api/billing/verify/route.ts` + `lib/billing/subscription.ts` with regression tests covering (a) replay of an old `PAID` trial order and (b) Cashfree amount/currency mismatch** before enabling `CASHFREE_SUBSCRIPTIONS_ENABLED=true` or scaling paid Meta ads.

---

## 6. Conditions That Would Reverse This Decision

- **Reverse from `CONDITIONAL` → `IN` (Scale Distribution):** P0 billing & quota blockers closed; verified Day-60 paying cohort retention **≥ 55%**; ₹99 trial → paid conversion **≥ 20%**; measured per-workspace gross margin **≥ 65%** at 5,000 comments/mo; blind pilot confirms higher reply-to-lead conversion vs. Zorcha/ManyChat.
- **Reverse from `CONDITIONAL` → `PIVOT / OUT`:** After 30-day pilot with 20 qualified Indian IG sellers, **< 15%** pay/renew at ₹799–₹1,199/mo, **OR** sellers report basic keyword DMs (Zorcha ₹0) convert identically to Unool's 7-layer human engine, **OR** Meta permanently rejects required messaging permissions.

**Linked Deliverables:** [00-execution-ledger.md](file:///d:/unool/unool/product-council/00-execution-ledger.md) · [02-market-customers.md](file:///d:/unool/unool/product-council/02-market-customers.md) · [03-economics-distribution.md](file:///d:/unool/unool/product-council/03-economics-distribution.md) · [04-product-engineering.md](file:///d:/unool/unool/product-council/04-product-engineering.md) · [05-roadmap-risks.md](file:///d:/unool/unool/product-council/05-roadmap-risks.md) · [06-evidence-and-council.md](file:///d:/unool/unool/product-council/06-evidence-and-council.md)
