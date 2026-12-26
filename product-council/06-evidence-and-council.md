# 06 — Evidence Register, 20-Repo Shortlist & Investment Council Record

> **`PROMPT14` Sync Note (2026-12-26):** Updated executable inventory (`55` pages, `198` APIs, `156` tests, `78` migrations, `7` crons, `10` webhooks, `26` admin APIs) recorded in [`coverage-matrix.json`](./coverage-matrix.json). Historical `E-17`..`E-22` gaps were resolved in `7ca2184` → `cd0ce71` → `e4118ce` → **`016a313`** (Verifier `f209f5fd`: `READY TO MERGE`). Current 5-Shark panel (`0/5 PASS`, deltas recorded) lives in [`07-sharktank-session.md`](./07-sharktank-session.md).

---

## 1. Shared Evidence Register

| ID | Claim | Source (Path / URL / Commit) | Date Observed | Env / Segment | Evidence Type | Confidence | Caveat / Contrary Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E-01 | Unool has 55 App Router `page.tsx` routes, 198 API `route.ts` routes, and 78 Supabase migrations on `main @ 9cf3775` | `d:\unool\unool` (`Get-ChildItem`) | 2026-12-26 | Local repo | Direct observation | High | File count ≠ live/verified feature count |
| E-02 | `https://unool.co` (`/`, `/pricing`, `/privacy`, `/terms`, `/signin`, `/templates`) all return HTTP 200 passively | Passive PowerShell `Invoke-WebRequest` | 2026-12-26 | Production public | Direct observation | High | `/terms` and `/signin` inherited homepage `<title>` before CQ-04 |
| E-03 | `https://firstsited.com/launch/ivzdaq9e/unool-one-link-one-click` redirected to anti-bot challenge (`/__challenge`) | Passive GET check | 2026-12-26 | External site | Blocked / External | High | **Not bypassed** per policy; launch copy verified only via search snippet (`E-04`) |
| E-04 | Search snippet links Unool's "One Link. One Click. Everywhere" tagline to cross-publishing across "30+ platforms" | `search_web` (`firstsited.com` / `unool.co`) | 2026-12-26 | External index | External report | Medium | Contradicted by codebase (`E-07`: only 15 adapters incl. `manual`) |
| E-05 | Stack uses Next.js `^15.5.18`, React `^19.3.1`, Vinext `1.4.6`, `@vinext/cloudflare 1.4.0`, Supabase, Upstash Redis/QStash, Cashfree PG `^6.0.6`, Sentry | `package.json`, `cloudflare.config.ts`, `vite.config.ts` | 2026-12-26 | Local repo | Direct observation | High | No `wrangler.toml`/`.jsonc`; uses `cloudflare.config.ts` |
| E-06 | Pre-existing `npm` peer mismatch: `vite@8.3.0` requires `@types/node >=22.12.0` while repo pins `22.10.0` + `vitest@2.1.9` | `npm install` `ERESOLVE` output | 2026-12-26 | Local repo | Direct observation | High | Required `--legacy-peer-deps` to install `@axe-core/playwright` + `fast-check` |
| E-07 | `SUPPORTED_PLATFORMS` contains **15** channels including `manual`; Discord promoted to `core` (`7c1b147`); Reddit limited to profile text posting (`9cf3775`) | `lib/platforms/index.ts:57-185` | 2026-12-26 | Local repo | Direct observation | High | `platformLimits.ts` still retains 13 ghost keys without adapters |
| E-08 | Multilingual Instagram comment automation suite passes **28/28** tests (`commentIntentEngine.test.ts`) | Vitest run on `9cf3775` | 2026-12-26 | Local mocked tests | Measured data | High | Mocked LLM/unit tests; not live production precision/conversion |
| E-09 | `TEMPLATE_REGISTRY` contains **24** templates | `components/profile/templates/registry.ts` | 2026-12-26 | Local repo | Direct observation | High | Contradicts `16` in `app/templates/page.tsx` and `23` in `plans.ts` |
| E-10 | `app/u/[subdomain]/page.tsx` lacked `generateMetadata` (missing OG/Twitter/canonical/`noindex`) prior to CQ-01 | `app/u/[subdomain]/page.tsx` | 2026-12-26 | Local repo | Direct observation | High | Fixed in CQ-01 |
| E-11 | `app/u/[subdomain]/[slug]/page.tsx` queried `profiles` via `supabaseAdmin` without checking `visibility === 'private'` and omitted `is_published = true` in `generateMetadata` | `app/u/[subdomain]/[slug]/page.tsx:21-38,70-74` | 2026-12-26 | Local repo | Direct observation | High | Fixed in CQ-02; `materials[].url` sanitization remains open follow-up |
| E-12 | `lib/analytics/posthog.ts` lacked delivered-value activation events and sent unsanitized `$current_url` query strings prior to CQ-03 | `lib/analytics/posthog.ts` | 2026-12-26 | Local repo | Direct observation | High | Fixed in CQ-03 |
| E-13 | `publicProfilePayload.ts` properly gates `email` on `showEmail === true`, sanitizes links/proofs/avatars, nulls `customCss`, and excludes private profiles from ISR cache | `lib/profile/publicProfilePayload.ts:299,346` | 2026-12-26 | Local repo (Subagent B) | Direct observation | High | Minor: still exposes internal UUIDs (`userId`/`workspaceId`) & raw `seo.image` |
| E-14 | Reddit hardening (`9cf3775`) enforces least-privilege scopes, configurable `User-Agent`, rate-limit backoff, upstream token revocation, and external AI exclusion | `lib/platforms/RedditAdapter.ts`, `lib/services/reddit/cleanup.ts`, `lib/analytics/exploreInsights.ts` | 2026-12-26 | Local mocked tests (34/34) | Direct observation | High | Blocked from commercial live launch pending Reddit written approval |
| E-15 | Pricing: Starter `₹0` (1,000 IG comments), Growth `₹1,199/mo` / `₹999/mo` annual (`₹11,988/yr`, `₹99` 7d trial), Agency `₹4,999/mo` / `₹3,999/mo` annual; `GST_ENABLED = false` | `lib/billing/plans.ts:82-270` | 2026-12-26 | Local repo (Subagent A) | Direct observation | High | `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false` (`lib/config/schema.ts:187`) |
| E-16 | Pricing/copy drift across `PricingPageClient.tsx`, `app/api/billing/plans/route.ts`, `switch-from-zorcha/page.tsx`, and `app/page.tsx` (`"30+ platforms"`, inconsistent Zorcha quotes, unverified testimonials) | Subagent A audit | 2026-12-26 | Local repo | Direct observation | High | Erodes buyer trust; quick copy fix |
| E-17 | `human_ai_replies_per_month`, `voice_notes_per_month`, and `X_METERED_ADDONS` have **no runtime quota enforcement or checkout wiring** | Subagent A search across `lib/` & `app/` | 2026-12-26 | Local repo | Direct observation | High | Only `ig_comments_per_month` is enforced (and `-1` unlimited on Growth/Agency) |
| E-18 | `InstagramCommentAutomation.ts` runs up to 3 uncached LLM calls/comment; `GroqProvider.ts` sets `max_tokens >= 6000` on `gpt-oss-120b`; `voiceTranscriber.ts` accepts 10 MB audio uncached | `GroqProvider.ts:107-120`, `voiceTranscriber.ts:12,97,131` | 2026-12-26 | Local repo (Subagent A) | Direct observation | High | Exact `$`/comment cost still unknown — requires prod token logging |
| E-19 | **P0 Release Blocker:** `GET /api/billing/verify` calls `markOrderPaid()` even when `dbOrder.status === 'PAID'`, recomputing `periodEnd` from `Date.now()` (infinite extension risk) | `app/api/billing/verify/route.ts:42-50`, `lib/billing/subscription.ts:151-194,705-717` | 2026-12-26 | Local repo (Subagent B) | Direct observation | High | Must patch + add failing-first regression test before live billing push |
| E-20 | **P0 Release Blocker:** `GET /api/billing/verify` omits Cashfree amount/currency check against `dbOrder`, treats `AUTHENTICATED` as paid, and lacks owner/admin role check | `app/api/billing/verify/route.ts:37,71-116` | 2026-12-26 | Local repo (Subagent B) | Direct observation | High | Must patch alongside E-19 |
| E-21 | `cloudflare.config.ts:43` pins `PINTEREST_USE_SANDBOX: "true"` in production worker bindings; `vite.config.ts:8-13` disables sourcemaps | `cloudflare.config.ts:43`, `vite.config.ts:8-13` | 2026-12-26 | Local repo (Subagent B) | Direct observation | High | Confirm if intentional before Pinterest prod launch |
| E-22 | `PublishService.ts` sets parent `'published'` if *any* variant succeeds (masks partial failure) and lacks atomic claim (concurrent double-publish risk for non-YouTube) | `lib/services/PublishService.ts:607-611,677-678` | 2026-12-26 | Local repo (Subagent B) | Direct observation | High | ScheduleService also falls back silently to UTC on invalid TZ |
| E-23 | `app/api/webhooks/instagram/route.ts` parses JSON before rejecting invalid HMAC, checks 9 candidate secrets, uses non-atomic dedup, and returns 200 on top-level throw | `app/api/webhooks/instagram/route.ts:106-142,246-249,328-341` | 2026-12-26 | Local repo (Subagent B) | Direct observation | High | Signature comparison itself IS `timingSafeEqual` fail-closed |
| E-24 | Zero cohort retention, paid-conversion, churn, or CAC metrics exist inside the repo | Codebase search & Subagent A | 2026-12-26 | Local repo | Unknown / Missing | High | Founder must supply aggregate dashboard/Cashfree metrics |
| E-25 | ManyChat 2026 pricing: Free $0 (25 active contacts); Essential $14/mo annual ($17 mo, 250 contacts); Pro $29/mo annual ($39 mo, 2,500 contacts) + overages | `search_web` (`manychat.com`, `setsmart.io`) | 2026-12-26 | External market | External report | Medium-High | Re-verify official page before quoting in ads |
| E-26 | Zorcha 2026 pricing: Free ₹0 (unlimited basic DMs, 8% sales fee); Pro ₹799/mo annual / ₹1,199/mo monthly (5% fee); Ultimate ₹1,999/mo annual (3% fee) | `search_web` (`zorcha.com`) | 2026-12-26 | External market | External report | Medium-High | Unool's switch page quotes inconsistent prices (`E-16`) |
| E-27 | Linktree 2026 pricing: Free $0; Starter $7/mo annual ($9 mo); Pro $14/mo annual ($17 mo); Premium $30/mo annual ($35 mo) | `search_web` | 2026-12-26 | External market | External report | Medium-High | Global USD benchmarks |
| E-28 | Buffer 2026 pricing: Free $0 (3 ch); Essentials $5/ch/mo annual ($6 mo); Team $10/ch/mo annual ($12 mo) | `search_web` | 2026-12-26 | External market | External report | Medium-High | Per-channel pricing |
| E-29 | Metricool 2026 pricing: Free $0 (1 brand, no X/LI); Starter $20/mo annual ($25 mo, 5 brands); Advanced $53/mo annual ($67 mo, 15 brands) | `search_web` | 2026-12-26 | External market | External report | Medium-High | Per-brand pricing |
| E-30 | Postiz (`gitroomhq/postiz-app`): AGPL-3.0, ~44k stars | `search_web` (GitHub) | 2026-12-26 | External OSS | External report | High | Strong benchmark for adapter patterns; avoid copying AGPL code |
| E-31 | BCG India Creator Economy report: 2–2.5M monetized creators (>1k followers); 8–10% monetize consistently; $350B–$400B influenced spend | `search_web` (`bcg.com`, `pib.gov.in`) | 2026-12-26 | External market | External report | Medium-High | Macro context only; bottom-up SOM constrained by reach |
| E-32 | Unicommerce D2C report: Tier-2/3 cities drive ~66% of new Indian D2C orders | `search_web` (`indiatimes.com`, `unicommerce.com`) | 2026-12-26 | External market | External report | Medium-High | Supports Hinglish/regional focus |
| E-33 | Meta/LinkedIn/Reddit platform approval dependencies (Reddit closed self-serve `prefs/apps`; commercial pre-approval required) | Prior session audit + `search_web` (`support.reddithelp.com`) | 2026-12-25/26 | External policy | External report | High | Single-point-of-failure risk for Meta DM wedge |
| E-34 | Founder's Dec 18, 2026 Meta App Review portal screenshot confirms **`instagram_business_manage_messages` and `pages_manage_engagement` = NOT APPROVED** (10 other IG/Page/Threads scopes Approved; `instagram_business_manage_comments` & `pages_read_engagement` not visible in crop) | Uploaded screenshot (`2026-12-18 06:21 IST`) | 2026-12-26 | Meta Portal | Direct observation | High | Hard Launch Gate blocker for live IG DM wedge (`09-launch-readiness.md`) |
| E-35 | Live `unool.co/dashboard` screenshot shows deploy drift: `Broadcast Network: All 27 \| Connected 1 \| Not connected 26` with 7 `"Needs reconnect"` tiles incl. ghost `Dribbble` & `Whop` | Uploaded live dashboard screenshot | 2026-12-26 | Production UI | Direct observation | High | Must deploy clean 15-adapter branch build to resolve |
| E-36 | Code remediation commits `7ca2184` (CQ-06..CQ-11) & `cd0ce71` (UX reopen fixes) verified: `tsc` 0, `lint` 0, Vitest `12/12` (`95/95`) + UX retest `3/3` (`42/42`), Trivy `0 CRITICAL / 0 HIGH` (`axios >= 1.21.0`), TruffleHog `0` secrets | `council/2026-12-26-audit-and-fixes` @ `cd0ce71` | 2026-12-26 | Local repo | Measured data | High | NOT pushed or deployed to production yet |
| E-37 | Local Playwright + `@axe-core/playwright` (`e2e/public-smoke.spec.ts`, Chromium): **`8/9` passed** (`0` mobile overflow, `0` critical WCAG); `1/9` failed (`/u/<missing>` soft-404 HTTP 200 due to `loading.tsx` streaming) | Local `http://localhost:3000` | 2026-12-26 | Local dev | Measured data | High | Soft-404 tracked in `11-end-user-experience.md` |
| E-38 | Local `k6/local-smoke.js` (`localhost:3000`, 2 VUs, 12s): Cold `10/10` (`avg 3.23s`, `p95 6.62s`); Warm `20/20` (`0.00%` err, `avg 1.16s`, `p95 2.23s` dev mode) | Local `http://localhost:3000` | 2026-12-26 | Local dev | Measured data | High | Dev-server latency ≠ CF Workers prod edge latency |
| E-39 | Visible 5-Shark SharkTank session (`07-sharktank-session.md`): R1 **`0 INVEST · 2 CONDITIONAL · 3 PASS`** → R2 Final **`0 INVEST · 0 CONDITIONAL · 5 PASS`** (`FORGE` corrected `₹15Cr→₹1.5Cr`; `LEDGER` flipped on `₹799/mo` free-drag math) | 5 independent subagent IDs | 2026-12-26 | Simulation / Panel | Independent review | High | Separate from Launch Gate (`BLOCKED`) |

---

## 2. All 20 GitHub Shortlist Candidates Disposition Table

| # | Repository | Stars / Maintenance Signal | License | Stack & Security Fit | Existing Unool Alternative | Disposition | Reason |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `voyager67/SharkTank` | Personal portfolio repo | Unclear / varies | Concept-only | `.agents/skills/startup-pitch-sharks/` | **use existing** | Unool already carries a tailored 5-Shark skill; avoided untrusted re-import |
| 2 | `Pikaswelt/antigravity-subagents` | Community Antigravity bundle | Apache-2.0 / MIT varies | Includes agent generator (excluded per prompt) | Native `invoke_subagent` (`research`) | **skip** | Prompt explicitly excludes agent generators; native subagents cover need |
| 3 | `msitarzewski/agency-agents` | Active AI persona collection | MIT | Prompt/skill briefs only | Native subagents + existing skills | **reference** | Useful role-brief ideas; no runtime install required |
| 4 | `Norbert-Brett/gemini-founder-skill` | Personal dev repo | Unverified | Unverified script/prompt | Structured customer discovery plan | **skip** | Missing/unverified license & fit; prefer real interviews |
| 5 | `github/spec-kit` | Active official GitHub SDD toolkit | MIT | Markdown/CLI workflow templates | `00-execution-ledger.md` + Change Queue | **reference** | Reused spec→task→acceptance-test pattern without bulk install |
| 6 | `LinkStackOrg/LinkStack` | ~4k stars | **AGPL-3.0** | PHP/Laravel standalone app | Unool `/u/[subdomain]` (Next.js) | **skip** | Wrong stack & AGPL-3.0 copyleft incompatibility for closed SaaS |
| 7 | `gitroomhq/postiz-app` | ~44k stars, active | **AGPL-3.0** | Full-stack TS scheduler | Unool `PublishService` + adapters | **reference** | Benchmark UX/failure states only; **do not copy AGPL code** |
| 8 | `dubinc/dub.link` | ~25.4k stars, active | **AGPL-3.0** (core) | Full-stack link attribution SaaS | Unool `/api/analytics/track` + referrals | **reference** | Benchmark link attribution metrics; do not copy AGPL code |
| 9 | `reactive-resume/reactive-resume` | ~46.7k stars, active | MIT | Standalone resume builder | Unool bio/portfolio templates | **reference** | Benchmark portability/export UX; not core wedge |
| 10 | `TypeCellOS/BlockNote` | ~10.5k stars, active | MPL-2.0 / **GPL-3.0 (XL)** | Heavy rich-text editor | Existing Studio composer | **skip** | Editor is not the bottleneck for DM closing; avoids bundle bloat |
| 11 | `PostHog/posthog` | ~41.8k stars, active | MIT core (`ee/` commercial) | Full analytics platform | `lib/analytics/posthog.ts` (already wired!) | **use existing** | Hardened URL/PII sanitization & activation events in CQ-03 |
| 12 | `microsoft/playwright` | ~103.5k stars, active | Apache-2.0 | Already installed (`@playwright/test@1.61.1`) | `playwright.config.ts` + `e2e/` | **use existing** | Added `e2e/public-smoke.spec.ts` |
| 13 | `dequelabs/axe-core` | ~8.1k stars, active | MPL-2.0 | **Installed `@axe-core/playwright@4.14.1`** | None prior | **adopt** | Added automated WCAG 2.0 AA checks inside `e2e/public-smoke.spec.ts` |
| 14 | `GoogleChrome/lighthouse-ci` | ~7.2k stars, active | Apache-2.0 | Already installed (`@lhci/cli@0.16.1`) | `npm run lhci` | **use existing** | Ready for CI perf gating on local/staging builds |
| 15 | `grafana/k6` | ~32.6k stars, active | AGPL-3.0 (CLI tool, not linked in app) | Already installed (`C:\Program Files\k6\k6.exe`) | None prior | **use existing** | Added local-only guarded `k6/local-smoke.js` |
| 16 | `semgrep/semgrep` | ~18.5k stars, active | LGPL-2.1 | Not in local PATH (configured in `scripts/security-check.mjs`) | `npm run security:sast` (CI) | **reference** | Keep for CI; not installed locally in this Windows shell |
| 17 | `aquasecurity/trivy` | ~41.3k stars, active | Apache-2.0 | Installed via WinGet | `npm run security:deps` | **use existing** | Executed against `package-lock.json` after npm install |
| 18 | `promptfoo/promptfoo` | ~28.9k stars, active | MIT | Node CLI eval harness (recommended Phase 2) | `commentIntentEngine.test.ts` (28 tests) | **trial (Phase 2)** | Best future AI eval harness for Hinglish/regional prompt regression |
| 19 | `confident-ai/deepeval` | ~20.5k stars, active | Apache-2.0 | Python-only | TypeScript Vitest + future `promptfoo` | **skip** | Wrong runtime stack; promptfoo fits TS/Node cleanly |
| 20 | `HypothesisWorks/hypothesis` | ~9.5k stars, active | MPL-2.0 | Python-only; **installed TS equivalent `fast-check@5.0.1` (MIT)** | None prior | **adopt (TS equiv.)** | Added property-based fuzz tests for OG URLs, private metadata & PostHog sanitization |

---

## 3. Actual Agents, Subagents & Skills Used

- **Coordinator (Orchestrator):** Single accountable session coordinator (exact backend model ID not introspectable inside runtime; recorded honestly as dual-phase plan/execute session).
- **Independent Read-Only Subagents (`invoke_subagent`, type `research`, separate contexts):**
  1. `Investment Committee Skeptic` (`77580820-053b-4350-8004-b8d756537dbe`) — independently audited billing, pricing drift, LLM COGS, competitors, and bloat.
  2. `Engineering & Trust Auditor` (`936caccb-05e8-4109-9a96-1cd247f83bc3`) — independently audited profile SSR, publishing, scheduling, webhooks, billing verify, and Cloudflare config.
- **Sequential Orchestrator Passes (One-model synthesis — NOT claimed as independent):** Lenses 1, 3, 4, and 7 + final cross-examination synthesis.
- **Skills Applied:** `security-diff-review` (diff audit across auth/public/analytics/publish changes) and `gravitas` invariants (read-before-edit, fresh post-edit verification, explicit uncertainty).

---

## 4. Seven Individual Lens Verdicts (First-Pass)

| Lens | Run Type | Verdict | Confidence | Strongest Evidence | Top Objections | What Changes Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **1. Market & Timing** | Orchestrator | **IN** | Medium | `E-31`, `E-32` (BCG 2–2.5M creators, Tier-2/3 66% D2C) | Only 8–10% monetize consistently; crowded SaaS noise | Clear evidence regional sellers won't pay ₹799+/mo |
| **2. Customer & Retention** | **Independent Subagent A** | **INSUFFICIENT EVIDENCE** | High | `E-24` (zero cohort/churn data), `E-15` (generous Starter ₹0) | Unverified testimonials; micro-creators stay free forever; copy drift | D60 retention ≥55% + ₹99→paid ≥20% |
| **3. Product & Experience** | Orchestrator | **CONDITIONAL** | High | `E-08` (28/28 automation tests), `E-09` (24 templates), `E-10`–`E-12` (fixed) | `"30+"` vs `15` channels; partial-failure masking (`E-22`); broken share cards fixed now | Close partial-publish + copy alignment |
| **4. Revenue & Pricing** | Orchestrator | **CONDITIONAL** | Medium-High | `E-15` (₹11,988/yr < RBI ₹15k cap; 0% GST window) | Starter gives 1,000 IG DMs free; pricing drift across files (`E-16`) | Tighten Starter cap + single-source pricing |
| **5. Finance & Risk** | **Independent Subagent A** | **OUT** *(at current enforcement state)* | High | `E-17` (unenforced quotas), `E-18` (3× uncached LLM, `max_tokens>=6000`), `E-19`–`E-20` (billing verify bugs) | Viral reel destroys margin; billing replay bug; Meta single point of failure | Enforce quotas + fix billing verify + measure COGS ≥65% GM |
| **6. Competition & Defensibility** | **Independent Subagent A** | **CONDITIONAL** | Medium-High | `E-25`–`E-29` (Zorcha ₹0/₹799, ManyChat, Buffer, Metricool) | Thin prompt moat; inconsistent competitor quotes; incumbent bundling | Blind quality win + real DM conversion lift |
| **7. Distribution & Execution** | Orchestrator | **CONDITIONAL** | Medium | Strong Hinglish/Telugu demo fit + viral Starter footer (`E-13`) | Founder bandwidth stretched across 15 channels + Reddit/LinkedIn reviews; zero CAC data | Focus on IG sellers + measure real CAC in `Exp-3` |

---

## 5. Cross-Examination & Unresolved Dissent

1. **Customer vs. Product Differentiation:**
   - *Objection (Subagent A):* "Unool's 7-layer human engine sounds great internally, but there is zero proof buyers prefer it enough to switch from Zorcha ₹0."
   - *Response (Coordinator):* Agreed — `Exp-1` (interviews) and `Exp-2` (blind side-by-side scoring) are gated ahead of paid Meta scale. Product claims cannot substitute for buyer behavior.
2. **Distribution vs. Obtainable Market:**
   - *Objection:* "SOM assumes 150 paying workspaces in 2027, yet `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false` and billing verify has P0 replay bugs."
   - *Response:* Updated verdict to `CONDITIONAL` — **zero** paid acquisition until P0 billing fixes (`E-19`, `E-20`) and live Cashfree subscriptions are verified.
3. **Finance vs. Starter Tier & AI Spend:**
   - *Objection (Subagent A):* "Offering 1,000 IG comments/mo free + unmetered AI/Whisper exposes Pixenox to unbounded Groq bills."
   - *Response:* Adopted hard quota enforcement + LLM token capping as Action #2 in `01-decision.md`.
4. **Engineering vs. Platform Commitments:**
   - *Objection (Subagent B & prior Reddit audit):* "Marketing promises `30+` platforms while Reddit lacks commercial approval, X requires an unwired paid add-on, and `cloudflare.config.ts` pins Pinterest sandbox."
   - *Response:* Immediately aligned root metadata and template count (CQ-04); full removal of `"30+"` claims and ghost `platformLimits.ts` keys scheduled in roadmap.
5. **Unresolved Dissent:**
   - *Subagent A's `OUT` verdict on Finance & Risk* stands **unresolved** until runtime AI/Whisper/X quotas and `GET /api/billing/verify` fixes are actually merged and verified by failing-first regression tests. Coordinator did **not** average it away into an overall `IN`.
