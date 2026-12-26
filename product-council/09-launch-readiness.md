# 09 — Cross-Functional Launch Readiness, Domain Roster & Release Gate (`PROMPT14`)

> **Two Separate Gates Principle:** Release readiness (**Launch Gate**) and investor conviction (**Investment Gate**, see `07-sharktank-session.md`) are strictly separated. Even 5/5 `INVEST` votes cannot override an open release blocker.

---

## 1. Launch Gate Verdict

- **Status:** **`BLOCKED`** *(for public production launch & paid Meta ad traffic of the IG DM automation wedge)*
- **Release Candidate Commit (Isolated Local Branch):** `council/2026-12-26-audit-and-fixes` @ **`016a313`** *(atop `e4118ce`, `6beda28`, `cd0ce71`, `7ca2184`, `2fda84e`; base `main @ 9cf3775`; **NOT pushed, NOT deployed**)*
- **Independent Technical Verifier (`f209f5fd-b6c1-40aa-8c99-02ae9cb2930d`):** Branch `016a313` = **`READY TO MERGE`**; Production Launch Gate = **`BLOCKED`** externally.
- **What IS Ready Inside the Release Candidate:** `CQ-01`..`CQ-11`, UX-reopen fixes (`cd0ce71`), QStash/sync fail-closed quota & quality parity (`e4118ce`, `016a313`), unconditional commercial hallucination hard-stops, `"Check your DM"` removed from `followGatePolicy.ts` & `campaignMatcher.ts`, Pricing→Signup `cycle`/`currency` handoff, `INR`/`USD` toggle, truthful `'7-Day One-Time Trial Pass'` copy when `!subscriptionsEnabled`, `/signin` OAuth banner, `AutomationClient` quota meter, variant-scoped `PostInspectorDrawer` retry error, `ComposerClient` `'published'` lock & IANA TZ, true HTTP `404` (`app/loading.tsx` & `app/u/[subdomain]/loading.tsx` removed), `/u/:path*` public cache privacy fix (`next.config.js`), Playwright+axe **`9/9`** (`5.5s`), prod `k6` cold **`p95=10ms`** / warm **`p95=9.97ms`** (`120/120`, `0.00%` err), Vitest **`16/16` (`126/126`)**, Trivy **`0/0`**, TruffleHog **`0` secrets**.
- **Exact External & Prod Blockers Holding Launch Gate at `BLOCKED`:**
  1. **Meta App Review (`E-33` / Dec 18, 2026 screenshot):** `instagram_business_manage_messages` and `pages_manage_engagement` = **NOT APPROVED**. Status of `instagram_business_manage_comments` & `pages_read_engagement` unconfirmed (cropped out of screenshot).
  2. **Production Deploy Drift (live `unool.co/dashboard` screenshot):** Live prod still displays `Broadcast Network: All 27 | Connected 1 | Not connected 26` with 7 `"Needs reconnect"` & ghost tiles (`Dribbble`, `Whop`) instead of the clean 15-adapter branch build.
  3. **Live AutoPay & Residual Copy Leftovers:** `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false` (`lib/config/schema.ts:187`); unconditional AutoPay wording remains in `PricingPageClient.tsx` (`L70`, `L74`, `L137` — note `L127` is GST) and `BillingClient.tsx` (`L1519-1520`).
  4. **Zero Live Human Validation & Telemetry:** `0` real ₹99 trial cohorts, `0` real user interviews, `0` live Groq/Whisper token-cost logs per 1,000 comments.
  5. **Pending Platform Approvals (Shadowed):** Pinterest (`PINTEREST_USE_SANDBOX: "true"` in `cloudflare.config.ts:45`), Reddit commercial Data Access Request pending.

---

## 2. 9-Domain Cross-Functional Roster, Owners, Reviewers & Consolidation Disclosure

> *Role disclosure:* Titles below map actual work performed in this session (Coordinator + independent read-only subagents + founder-owned external gates). No fake permanent team is invented.

| Domain | Accountable Owner | Independent Reviewer | Scope / Key Artifacts | Handoff / Sign-Off Status |
| --- | --- | --- | --- | --- |
| **1. Product & Research** | Coordinator (CEO) | `Rival Research Challenger` (`ce404fe8-1638-42f6-8be1-62add77cad71`) | Wedge, decision questions, matched benchmarks (`01`, `02`, `12`) | **CONDITIONAL** — Meta approval + buyer WTP unverified |
| **2. Design & Accessibility** | Coordinator (UI fixes) | `Independent End-User UX Reviewer` (`0393b3a6-803d-479e-bc94-e6cef17c15d4`) | Mobile 390×844, axe-core WCAG (`0` critical), 6 journeys (`11`) | **PASS WITH FRICTION** — signup/billing/retry gaps logged |
| **3. Go-to-Market & Customer** | Coordinator | Founder (authorization owner) | Positioning, Zorcha/Linktree switching pages, pending `Exp-1`..`Exp-3` (`02`, `03`) | **BLOCKED** — no paid ads until Meta approves DM scope |
| **4. Finance & Operations** | Coordinator | `LEDGER` Shark (`aae7140f-3762-416d-87e5-b837e0f66777`) | Pricing reconciliation, `CQ-06` billing verify, `CQ-07` AI/voice quotas, GST-exempt status (`03`, `07`) | **CONDITIONAL** — code hardened; live COGS & AutoPay unverified |
| **5. Engineering** | Coordinator | `Engineering & Trust Auditor` (`936caccb-05e8-4109-9a96-1cd247f83bc3`) | Commits `2fda84e`, `7ca2184`, `cd0ce71`; `tsc`/`lint`/12+ Vitest suites (`04`) | **READY (branch)** — pending deploy & soft-404 fix |
| **6. Trust, Privacy & Compliance** | Coordinator | `security-diff-review` + TruffleHog + Trivy | HMAC-first webhook, XSS sanitizer, `0` secrets, `0` HIGH/CRITICAL CVEs, DPDP purge, Meta/Reddit policies | **CONDITIONAL** — verify FK cascades on 5 newer tables & Meta scopes |
| **7. Reliability & Release** | Coordinator | Independent Final Release Verifier (`08`) | `k6/local-smoke.js`, `cloudflare.config.ts`, rollout/rollback plan (`09`) | **BLOCKED (prod)** — prod deploy drift + staging AutoPay check pending |
| **8. QA & Independent Reviewer** | Coordinator | Independent Final Release Verifier (`08`) | Risk-based matrix (`risk-based-testing`), Playwright `8/9`, Vitest `95/95` + `42/42` (`08`, `11`) | **CONDITIONAL** — soft-404 + pending real-device/screen-reader QA |
| **9. Customer Success & Support** | Founder (Pixenox Solutions) | `Independent End-User UX Reviewer` | Support links (`support@unool.co`, `/refund`), onboarding & incident runbook below | **READY (runbook drafted)** — live ticket SLA unassigned |

---

## 3. Recorded Cross-Domain Handoffs

1. **Product ↔ GTM:** Aligned on narrow wedge (Indian IG sellers/creators) and removed unverified testimonials + `"30+"` claims (`7ca2184`). *Changed:* Held paid Meta ads pending Dec 18 Meta DM approval.
2. **Finance ↔ Engineering:** Audited billing verify replay/amount/currency (`E-19`/`E-20`) & AI/Whisper cost blowup (`E-17`/`E-18`). *Changed:* Shipped `CQ-06` & `CQ-07` in `7ca2184` with failing-first tests.
3. **Design/UX ↔ Engineering:** Independent UX Reviewer (`0393b3a6`) reopened Journeys 1, 2 & 5. *Changed:* Shipped `cd0ce71` (COD/stock guard, `autoStopOnLowQuality: true`, empty-audio copy, trial `for 7 days` label, support/refund links).
4. **Engineering ↔ Trust/Privacy/QA:** Ran `tsc --noEmit`, `next lint`, Vitest, TruffleHog (`0` secrets), Trivy (`0` vulns after `axios >= 1.21.0`), local Playwright+axe (`8/9`), warm `k6` (`20/20`, `0.00%` error).
5. **Release/Support ↔ Independent Verifier:** Handoff into `08-final-verification.md` (final commit & ledger audit).

---

## 4. Rollout, Shadowing & Rollback Plan (Once Founder Authorizes Deploy)

### Shadowed / Gated Integrations (Keep Off Until Approved)
- **Instagram DM / Comment Auto-Send:** Keep disabled for non-test public accounts until `instagram_business_manage_messages` (+ `instagram_business_manage_comments`) show Approved / Live in Meta App Review.
- **Facebook Page Engagement:** Keep disabled until `pages_manage_engagement` is approved.
- **Pinterest Publishing:** Keep `PINTEREST_USE_SANDBOX: "true"` (`cloudflare.config.ts:45`) until Pinterest Standard Access is approved.
- **Reddit Publishing:** Keep profile text-only & feature-gated pending written commercial approval.
- **X (Twitter):** Base plans include `0` X posts; keep checkout add-on disabled until metered pack wiring is complete.
- **Cashfree AutoPay Mandates:** Flip `CASHFREE_SUBSCRIPTIONS_ENABLED=true` ONLY after 1 real sandbox + 1 ₹99 live end-to-end charge/cancel cycle succeeds.

### Safe Rollout Sequence (Post-Approval)
1. Merge `council/2026-12-26-audit-and-fixes` → `main` via PR (preserves `main @ 9cf3775` rollback base).
2. Deploy to Cloudflare Workers staging/canary (`10%` traffic) and verify `Broadcast Network` displays `15` adapters (zero ghost `Dribbble`/`Whop`).
3. Verify `/api/billing/verify` returns `403` for non-owners and `409` on test mismatch; verify live Groq token usage logs per workspace.
4. Ramp `10% → 50% → 100%` over 48 hours while monitoring thresholds below.

### Health & Automatic Rollback Thresholds
| Signal | Warning | Immediate Rollback Trigger | Rollback Action |
| --- | --- | --- | --- |
| Webhook 5xx rate | `> 1%` (5 min) | `> 3%` (5 min) | Revert Worker deployment to previous version; inspect Sentry/Workers logs |
| Billing verify 409/500 spikes | `> 2` events/hr | Any confirmed wrong-amount activation | Pause checkout CTA, revert commit, reconcile via `payment_orders` |
| Hallucinated/ungrounded DM reply | `1` reported case | `>= 2` confirmed cases | Toggle global `automation_enabled = false` kill switch immediately |
| Per-workspace AI+Whisper cost | `> ₹250/mo` (Growth) | `> ₹400/mo` (Growth) | Enforce tighter `human_ai_replies_per_month` cap or pause Voice Notes |
| Post publish duplicate receipts | `1` case | `>= 2` cases | Pause QStash publish consumer; inspect `claimVariantForPublishing` logs |

**Code Rollback SHAs on Isolated Branch:**
- Revert UX reopen fixes: `git revert cd0ce71`
- Revert CQ-06..CQ-11 fixes: `git revert 7ca2184`
- Revert `prompt11` CQ-01..CQ-05 fixes: `git revert 2fda84e`

---

## 5. Support & Incident Runbook (Top 5 Expected User Questions)

1. **"My Instagram DM automation didn't reply to a comment."** → Check (a) Meta App Review live status for `instagram_business_manage_messages`, (b) whether the Reel is age-restricted (Meta blocks API DMs on age-restricted media), (c) workspace monthly `human_ai_replies_per_month` quota, (d) Triage Queue (`instagram_flagged_dms`) for escalated/ungrounded items.
2. **"Why did my voice note go to manual review?"** → Check (a) `voice_note_transcription_enabled` setting, (b) `voice_notes_per_month` quota (`5` Starter / `150` Growth / `750` Agency), (c) empty/background-noise audio where Whisper returned no transcript.
3. **"One platform published, another failed."** → Explain honest status: parent shows `failed` when ANY destination fails, while successful destinations keep `published` receipts. Click retry on the failed destination only — already-published destinations are automatically skipped (no duplicates).
4. **"I was charged ₹99 — when is my next charge and how do I cancel?"** → Explain 7-day trial terms (`₹99 for 7 days`, then `₹1,199/mo` or `₹11,988/yr` if recurring mandate active; 0% GST Commercial Invoice today). Direct to **Dashboard → Billing → Cancel** (1 click, owner-only) or `support@unool.co` + `/refund`.

---

## 6. Per-Capability Decision Matrix (`READY` / `LIMITED PREVIEW` / `BLOCKED`)

| Capability | Decision | Evidence / Dependency Basis |
| --- | --- | --- |
| **Public Site, Pricing, Legal, Signup/Signin** | **`LIMITED PREVIEW`** | `tsc`/`lint`/Playwright+axe **`9/9`** (`5.5s`, `0` overflow, `0` critical WCAG), prod `k6` cold `p95=10ms` / warm `p95=9.97ms`; Pricing→Signup `cycle`/`currency` intent & `/signin` OAuth banner fixed; prod deploy sync & residual AutoPay wording gate pending |
| **Public Profiles, Templates & Brand Materials (`/u/[subdomain]`)** | **`LIMITED PREVIEW`** | OG/canonical/`noindex`, private slug guard, R2 masking & XSS sanitizer verified; **true `HTTP/1.1 404 Not Found` + `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`** verified in prod build (`016a313`) |
| **Multi-Channel Publishing (Core: IG, Threads, FB, LinkedIn, YouTube, Discord)** | **`LIMITED PREVIEW`** | Partial-failure honest parent `'failed'`, atomic variant claim, **variant-scoped** retry error alert (`016a313`), published-variant lock & explicit IANA TZ fixed; **prod deploy drift (`All 27` vs `15`)** + LinkedIn org tier & Facebook `pages_manage_engagement` pending |
| **Instagram Comment → DM / Voice-Note Automation** | **`BLOCKED`** | Code parity fixed (`aiQuotaGuard` fail-closed + UTC + QStash reservation leak closed in `016a313`, COD/stock always hard-stopped, natural inbox follow-gate & campaign copy; narrow sync hold-window follow-up noted); **BLOCKED externally by Meta `instagram_business_manage_messages` = NOT APPROVED** (`Dec 18` screenshot) |
| **Pinterest Publishing** | **`LIMITED PREVIEW` (Sandbox Only)** | Intentionally pinned `PINTEREST_USE_SANDBOX: "true"` (`cloudflare.config.ts:45`) pending Standard Access |
| **Reddit Publishing & Comment Draft Demo** | **`BLOCKED`** | Profile text-only & feature-gated pending written Reddit commercial Data Access approval |
| **X (Twitter) Metered Add-On** | **`BLOCKED`** | Base plans include `0` X posts; optional metered pack checkout not wired |
| **Billing, Trials & Recurring Subscriptions (Cashfree)** | **`LIMITED PREVIEW` (One-Time INR/USD)** / **`BLOCKED` (AutoPay)** | `CQ-06` verify hardening + `INR`/`USD` toggle + truthful `for 7 days` / no-AutoPay copy fixed; **`CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false`** — no live AutoPay mandates yet |
| **Data Export & Account Deletion (DPDP)** | **`LIMITED PREVIEW`** | Active `AccountTab` flow works w/ `DELETE` confirmation & multi-member `409`; verify FK cascades cover 5 newer automation tables |

---

## 7. Meta Capability Matrix — Instagram Login vs. Facebook Login (`PROMPT14 §6`)

> *Note: December 18, 2026 screenshot is historical; live portal verification is founder-only (no agent portal access).*

| Login Flow | Endpoint / Feature | Requested Permission(s) | Dec 18 Portal State | Test Account vs. Public Availability |
| --- | --- | --- | --- | --- |
| **Instagram Login** (`graph.instagram.com`) | Profile read & OAuth identity | `instagram_business_basic` | **Approved** | Available |
| **Instagram Login** | Publish Reels / images / carousels | `instagram_business_content_publish` | **Approved** | Available |
| **Instagram Login** | Analytics / Explore Insights | `instagram_business_manage_insights` | **Approved** | Available |
| **Instagram Login** | Public comment read/reply | `instagram_business_manage_comments` | **Unconfirmed** *(cropped out of Dec 18 image)* | Verify in Meta Portal before public claim |
| **Instagram Login** | Comment→DM private reply & DM AI | `instagram_business_manage_messages` | **NOT APPROVED** | **Blocked publicly** — tester/admin roles only |
| **Facebook Login** (`graph.facebook.com`) | Page discovery & metadata | `pages_show_list`, `pages_manage_metadata` | **Approved** *(note `pages_show_list` also showed in older pending image)* | Available |
| **Facebook Login** | Publish Page posts | `pages_manage_posts`, `pages_read_user_content` | **Approved** | Available |
| **Facebook Login** | Page Messenger DMs | `pages_messaging` | **Approved** | Available (subject to 24h window) |
| **Facebook Login** | Page comments / engagement | `pages_manage_engagement` | **NOT APPROVED** | **Blocked publicly** |
| **Facebook Login** | Page Insights / Engagement read | `read_insights` *(pending image)*, `pages_read_engagement` *(cropped)* | **Pending / Unconfirmed** | Verify in Meta Portal |
| **Threads API** | Insights & replies / delete | `threads_manage_insights`, `threads_manage_replies` (**Approved**); `threads_delete` (**Pending**) | Mixed | Replies/insights available; delete pending |

**Minimum App Review Recording Script (Before Resubmitting — Do NOT Submit Without Founder Approval):**
1. Show login via Instagram Business Login granting `instagram_business_manage_messages` (clear consent screen).
2. Trigger 1 real comment (`"PP?"` / `"price?"`) from a test buyer account on a public test Reel.
3. Show Unool receiving the webhook, checking brand facts (`allowedFactsText`), blocking invented claims, and sending 1 private reply DM within the 24h window.
4. Show the recipient receiving the DM and typing `"STOP"` → show immediate opt-out respecting consent.
5. Show Disconnect + DPDP Account Deletion (`/dashboard/settings` → Account → Delete) and link to `/privacy`, `/terms`, and Meta data-deletion callback.
