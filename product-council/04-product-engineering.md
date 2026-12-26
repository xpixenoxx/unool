# 04 — Product, Architecture & Engineering Verification

> **`PROMPT14-RC` Sync Note (2026-12-26):** Branch `council/2026-12-26-audit-and-fixes` @ **`e8cd01b`** (atop `016a313` & `e4118ce`) passed `tsc` `0`, `next lint` `0`, Trivy `0/0`, TruffleHog `0` secrets, `SETDATE1_COUNT=0`, `PLANS_UNTOUCHED=True`, full repo Vitest **`151/155` files (`1,042/1,047` tests; 4 pre-existing unrelated drift files logged)**, `npm run build` exit `0` (`137` static pages + dynamic `/pricing`), Playwright (`public-smoke` **`9/9`**, `AUTH-02` **`passed`**, `AUTH-01 Part A` **`passed`**, `5` skipped awaiting `E2E_AUTH_*`, `13` failed in unseeded `public-profile.spec.ts`), and prod `k6` (incl. dynamic `/pricing`) **`120/120`, `0.00%` err, `p95=21.36ms`**. Full repo map lives in [`full-surface-coverage.json`](./full-surface-coverage.json); live `unool.co/dashboard` still reflects deploy drift (`All 27 | Connected 1`, `E-35`). See [`08-final-verification.md`](./08-final-verification.md) & [`09-launch-readiness.md`](./09-launch-readiness.md).

---

## 1. Actual Stack & Trust Boundaries (`E-01`, `E-05`, `E-06`)

- **Runtime & Hosting:** Next.js `^15.5.18` / React `^19.3.1` deployed to **Cloudflare Workers via Vinext `1.4.6` / `@vinext/cloudflare 1.4.0`** (`cloudflare.config.ts` + `vite.config.ts`; no `wrangler.toml`/`.jsonc`).
- **Database & Auth:** Supabase PostgreSQL (**78 migrations**) with SSR auth (`@supabase/ssr`), service-role admin client (`lib/supabase/admin.ts`), and Upstash Redis/QStash (`@upstash/redis`, `@upstash/qstash`).
- **Payments:** Cashfree PG (`cashfree-pg ^6.0.6`, `@cashfreepayments/cashfree-js`) with `GST_ENABLED = false` (`lib/config/legal.ts`).
- **AI Stack:** Groq (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `whisper-large-v3-turbo`), Anthropic/OpenAI/Gemini fallbacks (`lib/ai/`).
- **Surface Inventory:** **55 App Router `page.tsx` pages**, **198 API `route.ts` handlers**, **15 `SUPPORTED_PLATFORMS`** (incl. `manual`), **24 `TEMPLATE_REGISTRY` templates**.
- **Pre-existing Tooling Finding (`E-06`):** `package.json` has a peer conflict between `vite@8.3.0` (`@types/node >=22.12.0`) and pinned `@types/node@22.10.0` + `vitest@2.1.9`, requiring `--legacy-peer-deps` on `npm install`.

---

## 2. Workflow Verification Matrix (Section 6)

| Area | Workflow | Status | Environment / Evidence | Key Finding |
| --- | --- | --- | --- | --- |
| **Presence & First Use** | Root & public pages (`/`, `/pricing`, `/privacy`, `/terms`, `/signin`, `/templates`) | **passed** (passive GET + metadata fixed) | `unool.co` passive 200 OK (`E-02`); CQ-04 commit `2fda84e` | Fixed missing `/terms` & `/signin` titles, stale `"Core-4"` root copy, hardcoded `16` template count (now dynamic `24`) |
| **Presence & First Use** | `/u/[subdomain]` public/unlisted/private SSR & share cards | **passed** (unit + property-tested) | CQ-01 (`2fda84e`), `publicProfileMetadata.test.ts` (5/5, 100 `fast-check` runs) | Fixed missing `generateMetadata`; `private` returns `noindex` with zero leak |
| **Presence & First Use** | `/u/[subdomain]/[slug]` Brand Materials | **passed** (visibility fixed) / **partial** (URL sanitization pending) | CQ-02 (`2fda84e`), `brandMaterialsAccess.test.ts` (3/3); Subagent B `E-11` | Fixed private profile leak & draft metadata leak; `materials[].url` / `primary_cta_url` `sanitizeHref` noted as follow-up |
| **Publishing & Scheduling** | Cross-platform publishing (`PublishService.ts`) | **inspected only** (needs atomic claim + partial status) | Subagent B (`E-22`) | Parent marks `'published'` if *any* variant succeeds; concurrent non-YouTube double-publish risk |
| **Publishing & Scheduling** | Scheduling (`ScheduleService.ts`) | **inspected only** | Subagent B (`E-22`) | Silent UTC fallback on invalid timezone; non-transactional variant delete+insert |
| **Publishing & Scheduling** | Channel truth & approvals (Meta, LinkedIn, Reddit, Discord, X) | **blocked** (external approvals) / **passed** (Reddit mocked 34/34) | `9cf3775`, `lib/platforms/index.ts`, `E-07`, `E-14`, `E-33` | `"30+ platforms"` copy still in `app/page.tsx`; `13` ghost keys in `platformLimits.ts`; Reddit blocked pending commercial approval; `cloudflare.config.ts:43` pins `PINTEREST_USE_SANDBOX: "true"` |
| **Trust & Recovery** | Billing verify (`GET /api/billing/verify`) | **failed** (P0 Release Blocker) | Subagent B (`E-19`, `E-20`) | Re-extends already-`PAID` orders from `Date.now()`; missing amount/currency match; treats `AUTHENTICATED` as paid; lacks role check |
| **Trust & Recovery** | Instagram webhook (`app/api/webhooks/instagram/route.ts`) | **inspected only** (hardening needed) | Subagent B (`E-23`) | Parses JSON before rejecting invalid HMAC; 9 candidate secrets; non-atomic dedup; returns `200` on top-level throw |
| **Trust & Recovery** | Secrets & dependency CVEs | **passed** (0 secrets, 0 CRITICAL) / **1 pre-existing HIGH** | TruffleHog `0` secrets; Trivy `package-lock.json` (`axios@1.20.0` `CVE-2026-139876`) | Zero CVEs introduced by `@axe-core/playwright` or `fast-check`; bump `axios` to `>=1.21.0` |
| **Quality & Performance** | Playwright smoke + `@axe-core/playwright` + local `k6` | **implemented (unexecuted against live server)** | `e2e/public-smoke.spec.ts`, `k6/local-smoke.js` (`2fda84e`) | Ready to run against `npm run dev` / staging (`k6` explicitly blocks `unool.co`) |
| **AI Evaluation & Boundaries** | Multilingual IG intent/sarcasm/De-Slop + Reddit AI boundary | **passed** (local mocked tests) | `commentIntentEngine.test.ts` (28/28), `cleanupAndAiBoundary.test.ts` (5/5) | Zero live prod accuracy/latency benchmark; 3× uncached reasoning calls (`max_tokens >= 6000`) (`E-18`) |
| **Delivery & Operation** | Cloudflare Vinext build/deploy & observability | **inspected only** | `cloudflare.config.ts`, `vite.config.ts` (`E-21`) | Smart placement & traces (20%) enabled; sourcemaps disabled on `rsc`/`ssr`/`client` |

---

## 3. Release Blockers vs. Post-Launch Improvements

### P0 Release Blockers (Fix Before Paid Traffic or `CASHFREE_SUBSCRIPTIONS_ENABLED=true`)
1. **Billing Verify Replay (`E-19`):** `GET /api/billing/verify` must short-circuit idempotently when `dbOrder.status === 'PAID'` without calling `markOrderPaid()` / recomputing `periodEnd` from `Date.now()`.
   - *Failing acceptance check:* Seed a `PAID` 7-day trial order dated 30 days ago; calling `verify?orderId=<id>` must leave `current_period_end` unchanged and must NOT reactivate an expired/cancelled workspace.
2. **Billing Amount/Currency Match & Role Check (`E-20`):** Compare Cashfree `payment_amount`/`order_amount` and `currency` strictly against `dbOrder.amount_paise / 100` and `dbOrder.currency`; do not treat `AUTHENTICATED` (pre-capture) as paid; require workspace `owner`/`admin`.
3. **Unenforced AI/Whisper/X Quotas & `max_tokens` Cap (`E-17`, `E-18`):** Enforce `human_ai_replies_per_month` and `voice_notes_per_month` server-side before invoking Groq/Whisper; cap reasoning `max_tokens` per comment to protect gross margin.
4. **Pinterest Sandbox Binding (`E-21`):** Confirm whether `PINTEREST_USE_SANDBOX: "true"` in `cloudflare.config.ts:43` is intentional; switch to `"false"` only when Pinterest production approval is active.

### P1 Post-Launch / Near-Term Hardening
5. **Sanitize `materials[].url` and `primary_cta_url`** via `sanitizeHref` on `app/u/[subdomain]/[slug]/page.tsx` (`E-11`).
6. **Publish Honesty (`E-22`):** Add `partial_failure` parent status and atomic per-variant claim in `PublishService.ts`; wrap `ScheduleService.ts` variant replacement in an atomic RPC/transaction; validate timezone explicitly.
7. **Instagram Webhook Hardening (`E-23`):** Reject invalid HMAC **before** `JSON.parse`, scope webhook secrets per Meta app endpoint, make event dedup atomic (`INSERT ... ON CONFLICT DO NOTHING`), and return `500` on transient DB errors so Meta retries.
8. **Copy & Dependency Hygiene:** Replace `"30+ platforms"` (`app/page.tsx`, `landingUtils.ts`), remove 13 ghost keys in `platformLimits.ts`, align `PricingPageClient.tsx` + `plans/route.ts` with `plans.ts`, fix `plans.ts` `templateCount` (`24`), and upgrade transitive `axios` to `>=1.21.0` (`CVE-2026-139876`).
9. **Observability & Evaluation:** Enable hidden sourcemaps uploaded to Sentry; trial `promptfoo` (MIT) in Phase 2 for continuous Hinglish/regional prompt regression evaluation.

---

## 4. Delivered-Value Activation Schema (`lib/analytics/posthog.ts`, Commit `2fda84e`)

| Event Name | Trigger | Allowed Properties (Zero PII/Content) | Denominator / Window |
| --- | --- | --- | --- |
| `public_profile_published` | Creator saves profile visibility `public` | `templateId`, `linkCount` | % of `signup_completed` within 24h |
| `public_profile_cta_clicked` | Recipient clicks bio link/CTA | `linkKind`, `hasReferral` | CTR per profile view (7d / 30d) |
| `post_published_confirmed` | **Wired live in `PublishService.ts` (`2fda84e`)** | `platform`, `hasMedia` | % of `signup_completed` within 7d |
| `human_reply_delivered` | Outbound IG/FB/Threads reply confirmed by Graph API | `platform`, `language`, `isVoiceNote` | Primary activation & Day-30 retention metric |

- **Privacy Controls Verified:** `sanitizeAnalyticsUrl()` strips all query strings & fragments (prevents leaking OAuth codes, reset tokens, referral tokens); `sanitizeTelemetryProperties()` strips `email`, `token`, `secret`, `password`, `auth`, `cookie`, `phone`, `caption`, `content`, `dmText`, `message`, `body` (`posthogActivation.test.ts` 5/5 including 100 `fast-check` runs).
