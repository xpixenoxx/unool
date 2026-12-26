# 03 — Economics, Pricing & Distribution

> **`PROMPT12` Sync Note (2026-12-26):** Code fixes `CQ-06` (`GET /api/billing/verify`), `CQ-07` (`human_ai_replies_per_month` & `voice_notes_per_month` runtime guards + Groq `max_tokens <= 4000` cap), and `CQ-09` (`templateCount: 24`, pricing API `annualTotal`/`pricingUsd`, Zorcha/Linktree copy alignment) are **committed in `7ca2184`**. In `07-sharktank-session.md`, `LEDGER` (`aae7140f`) confirmed pre-infra Growth CM = `₹375.42–₹840.42/mo` (annual) vs **`−₹93.74` to `−₹211.86/mo` at Zorcha-parity `₹799/mo` with free-tier drag**. `CASHFREE_SUBSCRIPTIONS_ENABLED` still defaults `false` and real AI token cost/reply remains `UNKNOWN`.

> **Evidence Discipline:** Hardcoded prices/limits are **observed in code** (`lib/billing/plans.ts`, `E-15`). Per-comment LLM cost, infra allocation, Cashfree fees, and CAC are **explicit assumptions/estimates** requiring measurement once live production cohorts run. Zero invented revenue/retention claims.

---

## 1. Current Pricing & Packaging Audit (`lib/billing/plans.ts`, `E-15`, `E-16`)

| Tier (DB ID / Public Name) | Monthly (INR / USD) | Annual (INR / USD) | Trial Offer | Key Code Limits | Drift / Packaging Issue Found |
| --- | --- | --- | --- | --- | --- |
| `spark` / **Starter** | ₹0 / $0 | ₹0 / $0 | None | 15 posts, 2 ch, **1,000 IG comments/mo**, 30 AI replies, 5 voice notes, 0 brand voices | **Too generous on IG comments** (1,000/mo satisfies most micro-creators permanently); `PricingPageClient.tsx` shows `1` brand voice vs. `0` in `plans.ts`. |
| `creator` / *(legacy)* | ₹799 / $9 | ₹7,990 / $90 | None | Unlisted grandfathered; **500 IG comments/mo** | Lower IG comment cap (500) than free Starter (1,000)! Keep strictly hidden. |
| `pro` / **Growth** | ₹1,199 / $19 | **₹999/mo** (₹11,988/yr) / $15/mo ($180/yr) | **₹99 / $1** 7-day trial | 300 posts, 12 ch, `-1` IG comments, 2,500 AI replies, 150 voice notes, 3 seats, 5 voices | **Metred AI/Whisper caps unenforced in runtime** (`E-17`); `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false`; `plans/route.ts` omits `annualTotal`/`pricingUsd`. |
| `studio` / **Agency** | ₹4,999 / $59 | ₹3,999/mo (₹47,988/yr) / $49/mo ($588/yr) | None | 1,500 posts, `-1` ch, `-1` IG comments, 12,500 AI replies, 750 voice notes, 10 seats, 5 workspaces | `PricingPageClient.tsx` lists `25` channels / `10` voices vs. `-1` unlimited in `plans.ts`. |
| **X Metered Add-On** | +₹499 (Growth) / +₹999 (Agency) | N/A | None | 20–45 link posts, 150–350 text posts | **Zero checkout wiring** in billing routes (`E-17`); keep marked unavailable or wire before advertising. |

- **RBI UPI AutoPay Ceiling Note (Observed good design):** ₹11,988/yr stays safely below RBI's ₹15,000 frictionless e-mandate ceiling **even after adding 18% GST** (`₹14,145.84/yr`, `E-15`).
- **GST Exemption Signpost (`lib/config/legal.ts`):** `GST_ENABLED = false` under Notification No. 10/2017–Integrated Tax (< ₹20,00,000 FY aggregate turnover). Readiness alert configured at **₹16,00,000 FY**. At **167 annual Growth subscribers** (`₹11,988 × 167 = ₹20,01,996`), GST REG-01 becomes mandatory and effective price to non-GST-registered creators jumps +18% (or margin drops ~15.25% if GST-inclusive).

---

## 2. Unit Economics Model — Growth Tier (Per Paying Workspace / Month)

> **Formulas:**
> - `Gross Profit = ARPU - (Cashfree Fee + LLM/Whisper COGS + Metered API COGS + Variable Infra)`
> - `Contribution Margin = Gross Profit - Variable Support Cost`
> - `CAC Payback (months) = CAC / Contribution Margin`
> - `Break-Even Paying Workspaces = Monthly Fixed Stack / Contribution Margin`

| Line Item (Monthly INR / Growth Workspace) | Downside *(Viral / Uncapped)* | Base *(Capped & Cached)* | Upside *(Efficient Routing)* | Basis |
| --- | --- | --- | --- | --- |
| **Blended Monthly ARPU (0% GST today)** | ₹999 | ₹1,079 *(60% annual, 40% mo)* | ₹1,150 *(low discounting)* | Observed code prices (`E-15`) |
| **Payment Gateway Fee (Cashfree ~2% + GST on fee)** | ₹24 | ₹26 | ₹27 | Estimate (verify actual Cashfree contract) |
| **LLM COGS (Comment Classification + Reply + De-Slop)** | **₹420** *(10k comments × 3 uncached calls)* | **₹85** *(2.5k capped, single-pass + cached)* | **₹40** *(small-model triage + big-model reply)* | Assumption — **MUST measure in prod!** |
| **Whisper Audio Transcription (10 MB / note)** | ₹90 *(high audio volume)* | ₹25 *(capped 150 notes)* | ₹12 | Assumption — verify Groq/CF pricing |
| **Variable Infra (Supabase/Upstash/QStash/R2 share)** | ₹65 | ₹35 | ₹20 | Estimate |
| **Gross Profit / Margin %** | **₹400 (40.0%)** | **₹908 (84.2%)** | **₹1,051 (91.4%)** | Derived |
| **Variable Support (WA/Email/Meta token help)** | ₹250 *(high-touch onboarding)* | ₹120 | ₹60 | Estimate (founder time valued) |
| **Contribution Margin (CM)** | **₹150 (15.0%)** | **₹788 (73.0%)** | **₹991 (86.2%)** | Derived |
| **Assumed Blended CAC** | ₹3,500 *(cold Meta ads)* | ₹1,500 *(Reels + referrals)* | ₹600 *(organic + creator referrals)* | Assumption (test via `Exp-3`) |
| **CAC Payback (months)** | **23.3 months** *(unsustainable!)* | **1.9 months** | **0.6 months** | Derived |
| **Break-Even Workspaces** *(assuming ₹15k/mo fixed infra)* | **100 workspaces** | **19 workspaces** | **15 workspaces** | Fixed ₹15k/mo estimate (verify!) |
| **Sensitivity: Post-GST (if absorbed in price, -15.25%)** | **₹0 / Negative CM!** | **₹623 CM (68% GM)** | **₹816 CM (81% GM)** | Signpost at ₹20L FY |

> **Critical Insight for Founder:** Unool's Growth tier is **structurally profitable ONLY if** (a) hard `human_ai_replies_per_month` & `voice_notes_per_month` quotas are enforced, (b) `GroqProvider`'s `max_tokens >= 6000` default isn't triggered 3× per comment on viral reels (`E-18`), and (c) blended CAC stays **≤ ₹1,500–₹2,000**. Without caps, a single viral creator destroys unit economics.

---

## 3. Distribution Path: First 10 & First 100 Paying Customers

### First 10 Paying Customers (Weeks 1–4 · Zero Ad Spend)
- **Channel:** Founder direct outreach (IG DMs + WhatsApp + email) to **50–80 active Indian IG sellers/coaches** (prioritize Telugu/AP/Telangana & Hinglish niches where regional warmth wins fastest).
- **Hook:** *"Send me 1 reel with 20+ unanswered 'PP?'/'price?' comments — I'll show you how Unool replies in natural Telugu/Hinglish with zero 'Check DM' spam."*
- **Target Conversion:** 50 outreach → 15 live demos → 10 paying founding users (`₹999/mo` or `₹99` 7-day trial → paid).
- **Learning Goal:** Watch every single onboarding live (record time-to-first-reply, Meta OAuth drop-offs, and actual LLM cost per workspace!).

### First 100 Paying Customers (Months 2–6 · Controlled Repeatable Loop)
1. **Telugu & Hinglish 25s Meta Reels Ads** (exact scripts created in session; run **only after** P0 billing fixes + quota enforcement + `Exp-1`/`Exp-2` pass). Start at ₹1,000/day capped test.
2. **Built-in Viral Footer Loop (Zero CAC):** Free Starter public profiles (`u/<handle>`) carry the Unool badge linked with the creator's referral code (`publicProfilePayload.ts:212-222` — already built!).
3. **"Switch from Zorcha / ManyChat" Honest Comparison Pages:** Fix the stale pricing discrepancies first (`E-16`) so search/comparison visitors trust Unool immediately.
4. **Agency Wedge (10–15 Agencies = 50–100+ client accounts):** Sell `Agency (₹3,999/mo annual)` once `Growth` retention is proven — each agency brings multiple workspaces under one sales touch.

---

## 4. Leading Unknowns to Measure First (Change the Recommendation)

| Unknown Variable | Why It Flips the Decision | How to Measure |
| --- | --- | --- |
| **Real LLM + Whisper COGS per 1,000 IG comments** | Determines whether ₹999/mo yields 80% GM or 20% GM | Log exact prompt/completion tokens & audio seconds into `ai_usage` table per workspace for 14 days |
| **Actual ₹99 Trial → Paid Conversion Rate** | <10% breaks paid Meta CAC payback | `trial_99_started` → `paid_autopay_activated` cohort via PostHog + Supabase `subscriptions` |
| **Day-30 & Day-60 Retention (Paying Cohort)** | Determines whether Unool is a leaky novelty or sticky ops tool | Cohort query on workspaces with `human_reply_delivered` in Days 1–7 and Days 30–37 |
| **Blended Meta Ad CAC (Telugu vs. English)** | Caps safe paid growth budget | Track UTM campaign → `signup_completed` → `paid_autopay_activated` |
