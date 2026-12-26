# 11 — End-User Experience Review, Local Automated Evidence & Pending Human Validation (`PROMPT14-RC`)

> **Neutral Positioning Note (2026-12-26):** Test scenarios and recruitment notes below are **segment-neutral (`PENDING REAL-USER EVIDENCE`)** — zero apparel, retail, or single-language vertical is assumed validated.

> **Strict Evidence Separation:** This document separates **(A) Production-Mode Automated Browser/Load Checks** executed locally on `http://localhost:3000` (`next build && next start`), **(B) Independent Agent Code/UI Walkthrough** (`0393b3a6-803d-479e-bc94-e6cef17c15d4` from `PROMPT12`, re-verified against `PROMPT14` fixes at `016a313`), and **(C) Pending Real-Human Validation** (`0` real participant sessions or `₹99` cohorts executed yet — zero fabricated quotes).

---

## 1. Automated Local Checks — Current `PROMPT14` (`e4118ce` / `016a313`, Production Mode)

### A. Playwright + `@axe-core/playwright` (`e2e/public-smoke.spec.ts`, Chromium Desktop + Mobile 390×844)
- **Target:** Local **production-mode** server (`npm run build && npm run start` on `http://localhost:3000`) — **never production `unool.co`**.
- **Result: `9/9` PASSED (`5.5s`, `PLAYWRIGHT_EXIT=0`)**
  - `PASS` `/`, `/pricing`, `/privacy`, `/terms`, `/signin`, `/templates`: all HTTP `200`, distinct `<title>`, visible `h1`/`main`, **0 `pageerror`s**, **0 `5xx`**.
  - `PASS` Mobile 390×844 overflow check (`/`, `/pricing`, `/signin`): **0 horizontal overflow**.
  - `PASS` `@axe-core/playwright` WCAG 2.0 A/AA (`/pricing`, `/signin`, `/terms`): **0 critical violations** *(manual keyboard/screen-reader AT walkthrough still pending)*.
  - `PASS` **`/u/nonexistent-smoke-profile-xyz-2026`:** Returned true **`HTTP/1.1 404 Not Found`**, **`Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`** (NO `public` cache header!), `HAS_NOINDEX=True` on all `meta[name="robots"]` tags, and `HAS_HOME_SKELETON=False`!
    - *Root causes fixed in `e4118ce`:* removed both `app/u/[subdomain]/loading.tsx` AND root `app/loading.tsx` (which forced root streaming HTTP `200`), and removed blanket `/u/:path*` `Cache-Control: public, max-age=300, s-maxage=600` from `next.config.js` (privacy fix preventing CDN caching of private profiles).

### B. `k6/local-smoke.js` (`http://localhost:3000`, `2 VUs, 12s` — Production Mode vs. Prior Dev Mode)
| Run | Checks Passed | Error Rate | Avg | Min | Median | p90 | p95 | Max | Threshold (`p95 < 1500ms`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Prod RC Run (`e8cd01b`, incl. dynamic `/pricing`)** | **`120/120` (`100%`)** | **`0.00%`** | `7.14ms` | `505.4µs` | `5.03ms` | `16.60ms` | **`21.36ms`** | `29.45ms` | **`PASS` (`EXIT 0`)** |
| **Prod Cold (`e4118ce`)** | **`120/120` (`100%`)** | **`0.00%`** | `5.79ms` | `2.25ms` | `4.98ms` | `9.35ms` | **`10.00ms`** | `17.79ms` | **`PASS` (`EXIT 0`)** |
| **Prod Warm (`e4118ce`)** | **`120/120` (`100%`)** | **`0.00%`** | `5.16ms` | `505.8µs` | `4.44ms` | `9.05ms` | **`9.97ms`** | `18.84ms` | **`PASS` (`EXIT 0`)** |
| *Historical Dev Cold (`7ca2184`)* | `10/10` (`100%`) | `0.00%` | `3.23s` | `598.66ms` | `2.80s` | `6.61s` | `6.62s` | `6.63s` | Crossed (lazy `next dev` compile) |
| *Historical Dev Warm (`7ca2184`)* | `20/20` (`100%`) | `0.00%` | `1.16s` | `685.54ms` | `972.74ms` | `1.65s` | `2.23s` | `2.24s` | Crossed (lazy `next dev` compile) |

*Mystery resolved:* The `PROMPT12` `2.23s` warm p95 was strictly Next.js dev-server compilation overhead; per-route production curl timings (3 samples each) were `3.4ms–25.2ms` across `/`, `/pricing`, `/privacy`, `/terms`, `/templates`, `/switch-from-zorcha`, `/switch-from-linktree`. *(Local Node timings still do not replace live Cloudflare Workers edge latency.)*

### C. `PROMPT14` Journey Fixes Closed Since `cd0ce71` (`e4118ce` & `016a313`)
- **Journey #1 (Mobile buyer):** Pricing→Signup passes `cycle` & `currency`, `unool_signup_intent` consumed once on Billing mount, `/signin` displays safe JSX `role="status"` OAuth error banner.
- **Journey #2 (Creator IG enquiries):** Closed `QSTASH-01` & `QSTASH-02` + reservation leak + sync webhook fail-closed parity; `aiReplyQuality.ts` hard-stops unverified COD/stock/shipping strictly from `allowedFactsText` regardless of `autoStopOnLowQuality`; **`followGatePolicy.ts` & `campaignMatcher.ts` replaced `"Check your DM"` with natural inbox copy** (matching `followGatePolicy.test.ts` `7/7` updated expectations!); `AutomationClient.tsx` shows live `role="status"` AI/voice quota meter.
- **Journey #4 (Returning publisher):** `PostInspectorDrawer.tsx` surfaces inline `retryError` (`role="alert"`) **scoped strictly to the failed `variantId`** and cleared on post switch (`016a313`); `ComposerClient.tsx` locks `'published'` variants and shows explicit browser IANA timezone. *(Autosave/`beforeunload` & `'published'` tab badge remain backlog.)*
- **Journey #5 (Buyer managing plan):** `INR`/`USD` toggle wired to `create-order`; `/api/billing/plans` exposes boolean `subscriptionsEnabled`; checkout modal renders **`'7-Day One-Time Trial Pass'`** & non-AutoPay copy when `!subscriptionsEnabled` (`016a313`). *(Gate remaining unconditional AutoPay wording in `PricingPageClient.tsx:70,74,137` & `BillingClient.tsx:1519-1520`.)*

---

## 2. Independent End-User UX Walkthrough — All 6 Journeys (`0393b3a6-803d-479e-bc94-e6cef17c15d4`)

| # | Person & Task | Before Verdict | Observed Friction / Defects (Exact File:Line) | Action Taken / After Status (`cd0ce71`) |
| --- | --- | --- | --- | --- |
| 1 | **First-time seller on mobile (390×844)** | **FAIL — REOPEN** | Pricing→Signup drops currency/cycle (`unool_signup_plan` in `app/signup/page.tsx:98` never read); OAuth errors bounced to `/signin` suppressed (`app/signin/page.tsx:93-102`); Settings toast lasts 6s only; live prod shows `All 27 \| Connected 1` + ghost tiles; `BillingClient.tsx` said `23` templates | `BillingClient.tsx` `23→24` **fixed (`cd0ce71`)**; signup handoff, OAuth banner & prod deploy sync remain **OPEN blockers** |
| 2 | **Account owner handling synthetic inbound IG enquiries** (generic price/delivery questions, multilingual text, unclear `audio/mp4`, missing facts — *neutral synthetic test case, not vertical PMF evidence*) | **FAIL — REOPEN** *(Historical `PROMPT12`)* | (a) `autoStopOnLowQuality` defaulted **`false`**; (b) `aiReplyQuality.ts` checked prices/codes only — **NOT** invented delivery/stock/payment promises; (c) empty voice note gave misleading advice; (d) `followGatePolicy.ts` used `"Check your DM!"`; (e) no live quota meters | **ALL (a)–(e) CLOSED (`cd0ce71` → `e4118ce` → `016a313` → `e8cd01b`)**: fail-closed quota holds in `finally` (sync + QStash + voice), UTC monthly resets, unconditional commercial grounding, natural inbox copy (`followGatePolicy.ts`, `campaignMatcher.ts`), `AutomationClient` quota meter! |
| 3 | **Recipient opening DM or profile** | **PASS WITH FRICTION** | OG/XSS/private guards solid (`brandMaterialsAccess.ts`, `publicProfileMetadata.ts`); `STOP` signal respected. Friction: no visible opt-out hint in outbound DMs; no provider receipt ID vs simulated badge on live comment rows (`AutomationClient.tsx:1795-1835`) | Logged in `09-launch-readiness.md` backlog (post-Meta-approval polish) |
| 4 | **Returning publisher / team member** | **PASS WITH FRICTION** | Backend CQ-08 skips already-`published` variants & sets parent `'failed'`. Friction: `PostInspectorDrawer.tsx:145-158` swallows retry errors silently; `ComposerClient.tsx:440-450` doesn't lock already-published variants; no autosave/`beforeunload`; no explicit IANA TZ label beside `datetime-local` | Logged as P1 UX hardening backlog before broad publishing launch |
| 5 | **Buyer managing a plan** | **FAIL — REOPEN** | (a) Trial checkout modal rendered **`₹99 / month`** / **`₹99 / year`** (`BillingClient.tsx:1915-1922`); (b) zero `support@unool.co` or `/refund` link across 2,839 lines of `BillingClient.tsx`; (c) Checkout hardcodes `currency: 'INR'` & defaults `monthly` vs Pricing `annual`; (d) `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false` (`lib/config/schema.ts:187`) while copy promises AutoPay mandates | **(a) & (b) FIXED in commit `cd0ce71`** (now renders `for 7 days` when `activeCheckout.isTrial`, added `support@unool.co` & `/refund` link). **(c) & (d) remain OPEN** until USD checkout & live AutoPay flag are enabled |
| 6 | **Constrained device / leaving service** | **PASS WITH FRICTION** | Active deletion (`AccountTab.tsx:271-306`), export, and multi-member `409` protection work cleanly; form ARIA attributes present. Friction: dead `DangerZoneTab.tsx:29-32` omits `{ confirmation: 'DELETE' }`; fallback delete list omits newer tables (`workspace_contacts`, `instagram_campaigns`, `campaign_enrollments`, `tracked_links`, `ai_reply_feedback`); mobile privacy TOC hidden below `lg` | Logged for cleanup / FK-cascade verification |

---

## 3. Most Consequential Failed Journey — Before & After Retest

- **Journey:** #2 — Account owner handling synthetic Instagram enquiries (price/payment/shipping/multilingual/audio/missing-facts test fixture — *synthetic QA scenario only*).
- **Before (`7ca2184`):** Out-of-the-box `autoStopOnLowQuality: false` let hallucinated prices/codes pass without hard stop; `"COD available"` / `"in stock"` / `"free shipping"` claims had zero grounding check; empty-audio failures gave misleading *"enable Voice Note Transcription"* advice.
- **Change Applied (`cd0ce71`):**
  1. `app/api/webhooks/instagram/route.ts`: defaulted `autoStopOnLowQuality` to `true`, and branched voice-note triage message on `automationConfig.voiceNoteTranscriptionEnabled`.
  2. `lib/services/automation/aiReplyQuality.ts`: extended `findUnverifiedFactClaims` to catch ungrounded COD / Cash on Delivery, `in stock`, `ships today`, `same-day delivery`, and `free shipping` promises.
  3. `app/dashboard/billing/BillingClient.tsx`: fixed `₹99 for 7 days` trial label, `24 studio templates`, and added `support@unool.co` + `/refund`.
- **After Retest (`cd0ce71`):**
  - `npm run typecheck`: **exit 0**
  - `npx.cmd next lint --file lib/services/automation/aiReplyQuality.ts --file app/api/webhooks/instagram/route.ts --file app/dashboard/billing/BillingClient.tsx`: **exit 0**
  - `npx.cmd vitest run --maxWorkers=1 --minWorkers=1 lib/services/automation/__tests__/aiReplyQuality.test.ts lib/services/automation/__tests__/commentIntentEngine.test.ts app/api/webhooks/instagram/__tests__/route.security.test.ts`: **3/3 files, 42/42 tests PASSED**.
- **Remaining Open Conflict on Journey #2:** `lib/services/automation/followGatePolicy.ts` vs `BANNED_ROBOTIC_PHRASES` in `campaignExecutor.ts:110` (`followGatePolicy.test.ts` explicitly expects `/check your dm/i`). Requires founder policy call: either permit `"Check your DM"` specifically for verified-follower link dispatch OR replace both code & `followGatePolicy.test.ts` with `"inbox"` wording.

---

## 4. Pending Real-Human Validation Protocol (NOT Executed Yet)

**Status:** `PENDING` (`0` real human interviews, `0` live ₹99 trials, `0` real screen-reader sessions).

- **Recruitment criteria (neutral multi-segment hypothesis test):** 10–15 active social-account operators across mixed segments (solo creators, educators/coaches, small online/service businesses, B2B teams, and agencies), mixed languages, and mobile Android Chrome (390×844) over 4G.
- **Neutral task script (no menu hints):**
  1. *"Imagine you saw Unool shared by a peer. Looking at your phone, explain what it does, what it costs, and whether you'd try it."*
  2. *"Pick the plan that fits your workflow and show how you'd start."*
  3. *"A follower asked a pricing/availability question and another sent a voice note with missing facts. Show how you would review or change what Unool replies."*
  4. *"If one social post fails while another succeeds, explain what happened and how you'd fix only the failed one."*
  5. *"Show how you'd check your usage limit, cancel your plan, or delete your account."*
- **Scoring sheet (per participant):** Unassisted completion (`0/1`), abandonment step, errors/misunderstandings, time on task (separate from machine timings), confidence (`1–5`), current workaround comparison, willingness to pay `₹999/mo` (`yes/maybe/no` + price anchor), and top reason to return / leave.
