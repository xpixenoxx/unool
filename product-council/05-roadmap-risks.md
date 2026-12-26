# 05 — Change Queue, 2027 Scenarios, Pre-Mortem & Risk Register

> **`PROMPT12` Sync Note (2026-12-26):** `CQ-01`..`CQ-05` (`2fda84e`), `CQ-06`..`CQ-11` (`7ca2184`), and `UX-01` (`cd0ce71`) are **DONE & VERIFIED locally** (NOT pushed or deployed). Top active launch blockers: (1) Meta App Review **`instagram_business_manage_messages` & `pages_manage_engagement` = NOT APPROVED** (`E-34`), (2) live `unool.co/dashboard` deploy drift (`E-35`), (3) `CASHFREE_SUBSCRIPTIONS_ENABLED=false` & Journey 1/5 open items, and (4) `followGatePolicy.ts` vs `BANNED_ROBOTIC_PHRASES` conflict. See [`09-launch-readiness.md`](./09-launch-readiness.md) & [`07-sharktank-session.md`](./07-sharktank-session.md).

---

## 1. Ordered Change Queue & Implementation Outcomes (`council/2026-12-26-audit-and-fixes`)

| ID | Priority | Finding | Concrete Change | Verification & Result | Commit / Rollback |
| --- | --- | --- | --- | --- | --- |
| **CQ-01** | High | `/u/[subdomain]` had no `generateMetadata` (broken share cards, no canonical, no `noindex` on unlisted/private) (`E-10`) | Added `lib/profile/publicProfileMetadata.ts` + exported `generateMetadata` in `app/u/[subdomain]/page.tsx` | `publicProfileMetadata.test.ts` **5/5** (incl. 100 `fast-check` runs), `tsc --noEmit` exit 0, `next lint` exit 0 | `2fda84e` (`git revert 2fda84e`) |
| **CQ-02** | High | `/u/[subdomain]/[slug]` exposed private profile Brand Materials & draft metadata (`E-11`) | Added `lib/profile/brandMaterialsAccess.ts` + enforced `visibility === 'private'` owner guard & `is_published = true` in metadata | `brandMaterialsAccess.test.ts` **3/3**, `tsc --noEmit` exit 0, `next lint` exit 0 | `2fda84e` (`git revert 2fda84e`) |
| **CQ-03** | High | Missing delivered-value activation events & unsanitized PostHog URLs (`E-12`) | Added 4 activation events + `sanitizeAnalyticsUrl` + `sanitizeTelemetryProperties` in `lib/analytics/posthog.ts`; wired `post_published_confirmed` in `PublishService.ts` | `posthogActivation.test.ts` **5/5** (incl. 100 `fast-check` runs), `tsc --noEmit` exit 0, `next lint` exit 0 | `2fda84e` (`git revert 2fda84e`) |
| **CQ-04** | Medium | Hardcoded `16` template count (actual `24`), stale `"Core-4"` root copy, missing `/terms` & `/signin` titles (`E-02`, `E-09`) | Dynamic `TEMPLATE_REGISTRY.length` in `app/templates/page.tsx`; updated `app/layout.tsx` (`metadataBase`, OG/Twitter); added `app/terms/layout.tsx` & `app/signin/layout.tsx` | `tsc --noEmit` exit 0, `next lint` exit 0 | `2fda84e` (`git revert 2fda84e`) |
| **CQ-05** | Medium | Missing fixture-free public smoke/a11y gate & guarded local load script | Installed `@axe-core/playwright@4.14.1` & `fast-check@5.0.1`; created `e2e/public-smoke.spec.ts` & `k6/local-smoke.js` (blocks `unool.co`) | `next lint` exit 0; TruffleHog `0` secrets; Trivy `0` CRITICAL (`axios` 1 pre-existing HIGH); **Playwright run pending local server start** | `2fda84e` (`git revert 2fda84e`) |

### Next Queued Changes (NOT Yet Modified — Awaiting Founder Approval / Next Sprint)
- **CQ-06 (P0 Blocker):** Fix `GET /api/billing/verify` replay + amount/currency + `AUTHENTICATED` + role checks (`E-19`, `E-20`).
- **CQ-07 (P0 Blocker):** Enforce `human_ai_replies_per_month`, `voice_notes_per_month`, `X_METERED_ADDONS` + cap `GroqProvider` `max_tokens` (`E-17`, `E-18`).
- **CQ-08 (P1):** Sanitize `materials[].url` & `primary_cta_url` on `/u/[subdomain]/[slug]` (`E-11`), add `partial_failure` + atomic claim in `PublishService.ts` (`E-22`), harden `instagram/route.ts` (`E-23`).
- **CQ-09 (P1):** Replace `"30+ platforms"` copy, remove 13 ghost keys in `platformLimits.ts`, fix `PricingPageClient.tsx` / `plans/route.ts` drift, update `axios` to `>=1.21.0`.
- **CQ-10 (P1):** Review `cloudflare.config.ts:43` (`PINTEREST_USE_SANDBOX`) and enable hidden Sentry sourcemaps.

---

## 2. 2027 Planning Scenarios & Signposts

| Scenario | Paid Workspaces | Blended ARR | Key Drivers / Signposts | Strategic Move |
| --- | --- | --- | --- | --- |
| **Downside** | 25 | ₹3.0 Lakh | Trial→paid <10%; Zorcha ₹0 holds market; Meta permission delays | Freeze paid ads; trim to core IG+bio storefront; keep infra lean |
| **Base** | 150 (135 Growth + 15 Agency) | ₹23.4 Lakh | Trial→paid ≥20%; Telugu/Hinglish Reels CAC ≤ ₹1,500; D60 retention ≥55% | Trigger **GST REG-01** readiness at ₹16L FY; hire part-time onboarding support |
| **Upside** | 450 (390 Growth + 60 Agency) | ₹75.5 Lakh | Strong word-of-mouth + agency seats + approved LinkedIn/YouTube addons | Expand Agency tier (approvals, white-label reports), trial `promptfoo` evals |

---

## 3. Five-Perspective Pre-Mortem (Why Unool Could Fail in 2027)

1. **Lost Customer:** *"I tried the free plan, hit confusing limits/broken pricing labels, got a robotic reply on a sarcastic Telugu comment, and went back to Zorcha free + WhatsApp."*
2. **Recipient:** *"A seller's automated DM spammed me twice after a viral reel because of a webhook retry race (`E-23`), so I blocked the store."*
3. **Incumbent (Zorcha / ManyChat):** *"We shipped Hinglish presets and WhatsApp follow-ups inside our existing ₹799/mo plan while Unool was still juggling 15 platforms and Reddit approval."*
4. **Platform Partner (Meta):** *"We tightened automated messaging permissions or rate limits after detecting spammy comment-to-DM patterns across third-party tools."*
5. **Operator (Pixenox):** *"Uncapped Groq `gpt-oss-120b` + Whisper bills wiped out a month's revenue after two creators went viral, and a `GET /api/billing/verify` replay exploit gave away free annual access."*

---

## 4. High-Risk Register

| Risk | Likelihood | Impact | Early Warning Signal | Mitigation | Fallback | Proposed Owner |
| --- | --- | --- | --- | --- | --- | --- |
| **Billing verify replay / free-extension exploit (`E-19`, `E-20`)** | High (if live) | Critical | Subscriptions extending without new Cashfree order IDs | CQ-06 immediate patch + regression test | Disable `verify` mutation path; rely solely on signed Cashfree webhook | Engineering Lead |
| **Uncapped AI/Whisper COGS on viral reels (`E-17`, `E-18`)** | High | High | Single workspace > ₹500/mo Groq/Whisper bill | CQ-07 hard runtime quota + `max_tokens` cap + small-model triage | Pause auto-replies over cap and notify creator | Engineering Lead |
| **Meta App Review rejection / API restriction (`E-33`)** | Medium | Critical | Rejection email or 403 spikes on IG webhook replies | Strict spam caps, human-in-the-loop defaults, clean compliance docs | Pivot wedge to publishing + Signal analytics + bio storefront | Founder |
| **Zero switching lift vs. Zorcha ₹0 (`E-26`)** | Medium-High | High | `Exp-2` preference <55% or `Exp-3` trial→paid <10% | Run `Exp-1` & `Exp-2` before ad spend; focus on lost-buyer ROI | Pivot to multi-brand Agency tier (`₹3,999/mo`) | Founder |
| **Dependency CVE (`axios@1.20.0` `CVE-2026-139876`)** | Low-Medium | High | Trivy scan alert | Upgrade `axios` to `>=1.21.0` in CQ-09 | Override in `package.json` | Engineering Lead |
| **GST threshold surprise at ₹20L FY (`E-15`)** | Medium | Medium | FY cumulative receipts hit ₹16L alert | Built-in alert in `lib/config/legal.ts`; ₹11,988/yr stays < ₹15k RBI AutoPay cap post-GST | Pre-register GST REG-01 at ₹16L FY | Founder / CA |

---

## 5. Founder-Gated Decisions (Require Explicit Approval Before Executing)

1. Approve merging `council/2026-12-26-audit-and-fixes` (`2fda84e` + docs commit) into `main` and deploying to Cloudflare Workers.
2. Approve prioritizing **CQ-06** (billing verify fix) & **CQ-07** (AI/Whisper/X quota enforcement) next before turning on `CASHFREE_SUBSCRIPTIONS_ENABLED=true`.
3. Provide aggregate founder facts missing from repo: current active users, paying workspaces, monthly infra bill (Supabase/Upstash/Groq/CF), exact Cashfree fee %, and Meta App Review status for `instagram_business_manage_messages` / `pages_manage_engagement`.
4. Approve ₹10,000–₹20,000 Meta test ad budget **only after** `Exp-1` / `Exp-2` pass and CQ-06/CQ-07 are live.
