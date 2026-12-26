# 01 — Executive Decision Brief: Unool

**Date:** 2026-12-26 · **Base Commit:** `main @ 9cf3775` · **Isolated Branch:** `council/2026-12-26-audit-and-fixes` · **Council Verdict:** **`CONDITIONAL` (Narrow Wedge + Release Blocker Hardening)** · **Confidence:** Medium-High on product/engineering reality; **Low / Insufficient Evidence** on PMF, willingness-to-pay, and retention until real cohort & billing data are captured.

---

## 1. The Verdict in One Paragraph

**Do not invest in horizontal "30+ platform" expansion, new templates, or broad paid acquisition right now.** Unool already contains substantial real engineering — 55 pages, 198 API routes, 78 Supabase migrations, a Cloudflare Vinext deployment pipeline, an Anti-"Check DM" multilingual Instagram automation engine (`commentIntentEngine.test.ts` 28/28 green), and Cashfree billing plumbing (`E-01`, `E-08`, `E-14`). However, **the listing promise ("One Link + One Click") and homepage claim ("30+ platforms") outrun verified runtime reality** (`15` adapters incl. `manual`, with Reddit gated pending commercial approval, `E-07`, `E-11`), **two P0 billing verification bugs allow infinite plan/trial extension and amount-mismatch bypass** (`E-19`, `E-20`), **AI/Whisper/X metered quotas are unenforced** (`E-17`), and **zero retention, CAC, or paid-conversion data exists in the repository** (`E-24`).

**Decision:** Commit to a **narrow winning wedge** only after closing the P0 release blockers and enforcing AI unit-economics caps.

---

## 2. The Narrowest Winning Wedge

| Element | Committed Specification |
| --- | --- |
| **Target Segment** | **Instagram-first Indian creators, coaches, and D2C/social sellers** (1,000–100,000 followers; Tier-1/2/3 cities) receiving **100+ comments/DMs/week** in English, Hinglish, or regional languages (Telugu, Hindi, Tamil, etc.). |
| **Core Job-to-be-Done** | Turn high-intent reel comments (`"PP?"`, `"COD?"`, `"price?"`, Hinglish voice notes) into **human-sounding, brand-safe replies and DMs that close leads/orders** — without looking like a `"Check DM 🚀"` bot — paired with a fast bio storefront link (`yourname.unool.co`) and core cross-posting (IG + Threads + FB + LinkedIn). |
| **Urgent Trigger Moment** | A reel takes off (100–2,000+ comments/DMs), replies pile up overnight, `"Check DM"` spam triggers annoyed replies or missed COD/price inquiries, and the seller loses warm buyers before replying manually. |
| **Minimum Sellable Workflow** | 1) Connect IG Business (`OAuth`) → 2) Configure **1 human-voice Comment-to-DM campaign** (with brand facts, outbound link allowlist, & hard reply/voice caps) → 3) Launch fast bio link (`u/<handle>`) with OG card & CTA click tracking → 4) Review **attributed DMs, leads, and conversions** in Signal. |
| **Defensible Advantage (Hypothesis to Prove)** | **Regional/Hinglish conversational intelligence + Whisper voice-note triage + Anti-"Check DM" De-Slop quality gate** combined with **0% commission on creator storefront/links** and **₹999/mo annual / ₹1,199/mo monthly UPI AutoPay** (staying below RBI's ₹15,000 mandate cap). |
| **Pricing Hypothesis** | Keep **Growth** at **₹999/mo annual (₹11,988/yr)** / **₹1,199/mo monthly** with **₹99 7-day trial** (once Cashfree subscriptions + verify fixes are live). **Tighten Starter (`₹0`)** from 1,000 IG comment DMs/mo down to a true trial/proof cap (e.g., 100–150 IG automated replies/mo) so micro-sellers graduate when a reel hits volume (`E-15`, `E-26`). |
| **First Reachable Channel** | **Direct founder outreach + Telugu/Hinglish Instagram Reels demos** showing side-by-side `"Check DM"` bot vs. Unool natural reply on real creator scenarios, targeting 30–50 active Indian IG sellers/coaches for paid 30-day pilots (`03-economics-distribution.md`). |
| **Explicit Stop-Doing List** | Stop claiming `"30+ platforms"`; stop maintaining/adding to 13 ghost platform keys in `platformLimits.ts`; pause Reddit expansion (blocked pending commercial approval); pause building new bio templates (already **24** in `TEMPLATE_REGISTRY` vs. `16` displayed); stop investing in Labs channels (`mastodon`, `bluesky`, `devto`, `hashnode`) until Growth hits 50+ paying retained workspaces. |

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
