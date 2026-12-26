# 11 — End-User Experience Review, Local Automated Evidence & Pending Human Validation (`PROMPT12`)

> **Strict Evidence Separation:** This document separates **(A) Automated Browser/Load Checks** executed locally on `http://localhost:3000`, **(B) Independent Agent Code/UI Walkthrough** (`0393b3a6-803d-479e-bc94-e6cef17c15d4`, who did NOT implement the flows), and **(C) Pending Real-Human Validation** (0 real participant sessions or ₹99 cohorts executed yet — zero fabricated quotes).

---

## 1. Automated Local Checks (Executed on Branch `council/2026-12-26-audit-and-fixes` @ `7ca2184`)

### A. Playwright + `@axe-core/playwright` (`e2e/public-smoke.spec.ts`, Chromium Desktop + Mobile 390×844)
- **Browser binary:** Installed to `D:\unool\.cache\ms-playwright` (preserving `C:` disk space).
- **Target:** Local `npm run dev` (`http://localhost:3000`) — **never production `unool.co`**.
- **Result: `8/9` PASSED, `1/9` FAILED (Real Soft-404 Finding)**
  - `PASS` `/`, `/pricing`, `/privacy`, `/terms`, `/signin`, `/templates`: all returned HTTP `200`, distinct `<title>`, visible `h1`/`main`, **0 uncaught `pageerror`s**, **0 `5xx` responses**.
  - `PASS` Mobile 390×844 overflow check (`/`, `/pricing`, `/signin`): **0 horizontal overflow**.
  - `PASS` `@axe-core/playwright` WCAG 2.0 A/AA scan (`/pricing`, `/signin`, `/terms`): **0 critical violations**. *(Note: automated axe checks catch ~30–40% of a11y issues; manual keyboard/screen-reader passes remain pending.)*
  - `FAIL` `/u/nonexistent-smoke-profile-xyz-2026`: Expected HTTP `404`, received **HTTP `200`** while rendering `"Profile Not Found"` (`app/u/[subdomain]/not-found.tsx`).
    - **Root Cause Confirmed:** `app/u/[subdomain]/loading.tsx` + `app/loading.tsx` trigger Next.js 15 streaming Suspense, committing HTTP `200` headers before `notFound()` executes inside `app/u/[subdomain]/page.tsx`.
    - **Impact:** Soft-404 for search crawlers / SEO hygiene; human users still see `"Profile Not Found"` with `noindex` metadata (`CQ-01`). **Disposition:** Kept test honest (not weakened); queued for dedicated SSR streaming fix.

### B. `k6/local-smoke.js` (`http://localhost:3000`, 2 VUs, 12s — Dev Mode)
| Run | Checks Passed | Error Rate | Avg | Min | Median | p90 | p95 | Max | Threshold (`p95 < 1500ms`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cold compile (1st hit) | `10/10` (`100%`) | `0.00%` | `3.23s` | `598.66ms` | `2.80s` | `6.61s` | `6.62s` | `6.63s` | Crossed (lazy Next dev compile) |
| Warm routes (2nd run) | `20/20` (`100%`) | `0.00%` | `1.16s` | `685.54ms` | `972.74ms` | `1.65s` | `2.23s` | `2.24s` | Crossed (dev server, NOT prod edge) |

*Note: Machine timings on local `next dev` cannot represent Cloudflare Workers edge production latency or human participant task times.*

---

## 2. Independent End-User UX Walkthrough — All 6 Journeys (`0393b3a6-803d-479e-bc94-e6cef17c15d4`)

| # | Person & Task | Before Verdict | Observed Friction / Defects (Exact File:Line) | Action Taken / After Status (`cd0ce71`) |
| --- | --- | --- | --- | --- |
| 1 | **First-time seller on mobile (390×844)** | **FAIL — REOPEN** | Pricing→Signup drops currency/cycle (`unool_signup_plan` in `app/signup/page.tsx:98` never read); OAuth errors bounced to `/signin` suppressed (`app/signin/page.tsx:93-102`); Settings toast lasts 6s only; live prod shows `All 27 \| Connected 1` + ghost tiles; `BillingClient.tsx` said `23` templates | `BillingClient.tsx` `23→24` **fixed (`cd0ce71`)**; signup handoff, OAuth banner & prod deploy sync remain **OPEN blockers** |
| 2 | **Creator handling synthetic IG enquiries** (`"PP?"`, `"COD available?"`, Hinglish/Telugu `"Anna ee saree rate entha, COD undha?"`, unclear `audio/mp4`, missing price) | **FAIL — REOPEN** *(Most Consequential)* | (a) `autoStopOnLowQuality` defaulted **`false`** (`route.ts:2527`) disabling hallucination hard-stops; (b) `aiReplyQuality.ts:210-238` checked prices/codes only — **NOT** invented `"COD available"` / `"in stock"` / `"ships today"` promises; (c) empty voice note (`route.ts:1613`) told creators to *"enable Voice Note Transcription"* even when already enabled; (d) `followGatePolicy.ts:21-60` overwrites replies lacking `"check your dm"` with `'Check your DM! Sent the link over 📩'`; (e) no live quota meters for `human_ai_replies_per_month` / `voice_notes_per_month` | **(a), (b), (c) FIXED & RETESTED in commit `cd0ce71`** (`tsc` exit 0, `next lint` exit 0, Vitest `3/3` files `42/42` tests passed!). **(d) & (e) remain OPEN** (`followGatePolicy.test.ts` explicitly asserts `/check your dm/i` — needs founder policy alignment before modifying!) |
| 3 | **Recipient opening DM or profile** | **PASS WITH FRICTION** | OG/XSS/private guards solid (`brandMaterialsAccess.ts`, `publicProfileMetadata.ts`); `STOP` signal respected. Friction: no visible opt-out hint in outbound DMs; no provider receipt ID vs simulated badge on live comment rows (`AutomationClient.tsx:1795-1835`) | Logged in `09-launch-readiness.md` backlog (post-Meta-approval polish) |
| 4 | **Returning publisher / team member** | **PASS WITH FRICTION** | Backend CQ-08 skips already-`published` variants & sets parent `'failed'`. Friction: `PostInspectorDrawer.tsx:145-158` swallows retry errors silently; `ComposerClient.tsx:440-450` doesn't lock already-published variants; no autosave/`beforeunload`; no explicit IANA TZ label beside `datetime-local` | Logged as P1 UX hardening backlog before broad publishing launch |
| 5 | **Buyer managing a plan** | **FAIL — REOPEN** | (a) Trial checkout modal rendered **`₹99 / month`** / **`₹99 / year`** (`BillingClient.tsx:1915-1922`); (b) zero `support@unool.co` or `/refund` link across 2,839 lines of `BillingClient.tsx`; (c) Checkout hardcodes `currency: 'INR'` & defaults `monthly` vs Pricing `annual`; (d) `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false` (`lib/config/schema.ts:187`) while copy promises AutoPay mandates | **(a) & (b) FIXED in commit `cd0ce71`** (now renders `for 7 days` when `activeCheckout.isTrial`, added `support@unool.co` & `/refund` link). **(c) & (d) remain OPEN** until USD checkout & live AutoPay flag are enabled |
| 6 | **Constrained device / leaving service** | **PASS WITH FRICTION** | Active deletion (`AccountTab.tsx:271-306`), export, and multi-member `409` protection work cleanly; form ARIA attributes present. Friction: dead `DangerZoneTab.tsx:29-32` omits `{ confirmation: 'DELETE' }`; fallback delete list omits newer tables (`workspace_contacts`, `instagram_campaigns`, `campaign_enrollments`, `tracked_links`, `ai_reply_feedback`); mobile privacy TOC hidden below `lg` | Logged for cleanup / FK-cascade verification |

---

## 3. Most Consequential Failed Journey — Before & After Retest

- **Journey:** #2 — Creator handling synthetic Instagram enquiries (`"PP?"`, `"COD available?"`, Hinglish/Telugu `"Anna ee saree rate entha, COD undha?"`, muffled voice note, empty `allowedFactsText`).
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

- **Recruitment criteria:** 10–15 Indian Instagram sellers/creator-brands (Tier-1/2/3, mix of English, Hinglish, and Telugu/Tamil) + 5 current Zorcha or Linktree users. At least 60% arriving on mid-range Android Chrome (390×844) over 4G.
- **Neutral task script (no menu hints):**
  1. *"Imagine you saw Unool shared by another seller. Looking at your phone, explain what it does, what it costs, and whether you'd try it."*
  2. *"Pick the plan that fits your store and show how you'd start."*
  3. *"A customer commented 'PP?' and another sent a voice note asking about COD in Hinglish. Show how you would review or change what Unool replies."*
  4. *"If one social post fails while another succeeds, explain what happened and how you'd fix only the failed one."*
  5. *"Show how you'd check your usage limit, cancel your plan, or delete your account."*
- **Scoring sheet (per participant):** Unassisted completion (`0/1`), abandonment step, errors/misunderstandings, time on task (separate from machine timings), confidence (`1–5`), current workaround comparison, willingness to pay `₹999/mo` (`yes/maybe/no` + price anchor), and top reason to return / leave.
