# 09 — Cross-Functional Launch Readiness, Domain Roster & Release Gate (`PROMPT12`)

> **Two Separate Gates Principle:** Release readiness (**Launch Gate**) and investor conviction (**Investment Gate**, see `07-sharktank-session.md`) are strictly separated. Even 5/5 `INVEST` votes cannot override an open release blocker.

---

## 1. Launch Gate Verdict

- **Status:** **`BLOCKED`** *(for public production launch & paid Meta ad traffic of the IG DM automation wedge)*
- **Release Candidate Commit (Isolated Local Branch):** `council/2026-12-26-audit-and-fixes` @ **`cd0ce71`** *(base `main @ 9cf3775`; **NOT pushed, NOT deployed**)*
- **What IS Ready Inside the Release Candidate:** Billing verify hardening (`CQ-06`), runtime AI/voice quota guards + Groq `max_tokens <= 4000` cap (`CQ-07`), brand-materials XSS sanitization + honest partial-failure/atomic claim + IG webhook HMAC/500 hardening (`CQ-08`), single-source copy/pricing alignment + `axios >= 1.21.0` (`Trivy 0 CRITICAL / 0 HIGH`) (`CQ-09`), Pinterest sandbox documentation (`CQ-10`), `"Check DM"` campaign guard (`CQ-11`), and 3 UX-reopen safety fixes (`cd0ce71`: ungrounded COD/stock check, `autoStopOnLowQuality` default `true`, trial label `for 7 days`, `support@unool.co`/`/refund`, empty-audio message).
- **Exact External & Prod Blockers Holding Launch Gate at `BLOCKED`:**
  1. **Meta App Review (`E-33` / Dec 18, 2026 screenshot):** `instagram_business_manage_messages` and `pages_manage_engagement` = **NOT APPROVED**. Status of `instagram_business_manage_comments` & `pages_read_engagement` unconfirmed (cropped out of screenshot).
  2. **Production Deploy Drift (live `unool.co/dashboard` screenshot):** Live prod still displays `Broadcast Network: All 27 | Connected 1 | Not connected 26` with 7 `"Needs reconnect"` & ghost tiles (`Dribbble`, `Whop`) instead of the clean 15-adapter branch build.
  3. **Open UX / Checkout Gaps (`11-end-user-experience.md`):** Pricing→Signup drops currency/cycle; OAuth errors bounced to `/signin` swallowed; `BillingClient.tsx` hardcodes `INR`; `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false` (`lib/config/schema.ts:187`); `followGatePolicy.ts` conflicts with `BANNED_ROBOTIC_PHRASES`; soft-404 HTTP `200` on `/u/<missing>` (`loading.tsx` streaming).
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
5. **"How do I export or delete my account/data?"** → Direct to **Dashboard → Settings → Account → Export Data / Delete Account** (requires typing `DELETE`; multi-member workspaces must transfer ownership first).
