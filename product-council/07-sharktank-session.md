# 07 — Visible 5-Shark SharkTank Investment Session (`PROMPT12`)

> **Source Personas:** Installed & SkillSpector-scanned (`0/100 LOW SAFE`) upstream `voyager67/SharkTank` (`main @ 1f6a5db94d7b`, MIT) skills under `.agents/skills/`: `mint-revenue-shark`, `magnet-customer-shark`, `ledger-numbers-shark`, `razor-competition-shark`, `forge-founder-shark`, orchestrated under `the-sharks`.  
> **Execution Independence:** **5 separate read-only `research` subagents** launched in parallel (`5 ≤ 7` investment worker cap). Round 1 opening verdicts were saved **before** revealing any other Shark's response. Round 2 cross-examination was relayed via `send_message` to the exact same 5 subagent conversation IDs.  
> **Simulation Notice:** All verdicts and illustrative terms below are simulated investor practice exercises — **NOT** real investment advice or binding offers. The **Investment Gate** is strictly separate from the **Launch Gate** (`09-launch-readiness.md`).

---

## 1. Scoreboard Summary (`DEAL METER`)

| Shark | Real Subagent Conversation ID | Round 1 Opening *(Independent)* | Round 2 Final *(Post-Debate)* | Direction |
| --- | --- | --- | --- | --- |
| **MINT** (Revenue) | `4e99ce32-022d-43d7-b64e-9cb5a91c3fc4` | **`PASS`** (3/10) | **`PASS`** (3/10) | Held |
| **MAGNET** (Customers) | `158f1758-a652-4a89-9c7b-b65a56e02362` | **`PASS`** (2/10) | **`PASS`** (2/10) | Held |
| **LEDGER** (Numbers) | `aae7140f-3762-416d-87e5-b837e0f66777` | **`CONDITIONAL`** (4/10) | **`PASS`** (3/10) | **Flipped ↓** *(Zorcha-parity math)* |
| **RAZOR** (Competition) | `0013a2b5-f8e5-4f3c-9a01-f258a82941ce` | **`PASS`** (8/10 to pass) | **`PASS`** (7/10 to pass) | Held *(softened slightly vs ManyChat)* |
| **FORGE** (Execution) | `530374c5-b6f2-4e9c-b52a-c07efd8c5438` | **`CONDITIONAL`** (4/10) | **`PASS`** (7/10 to pass) | **Flipped ↓** *(corrected `₹15Cr→₹1.5Cr` & branch vs prod)* |

- **Round 1 Opening Vote Count:** **`0 INVEST · 2 CONDITIONAL · 3 PASS`**
- **Round 2 Final Vote Count:** **`0 INVEST · 0 CONDITIONAL · 5 PASS`** (`DEAL METER: 0/5`)
- **KILL SHOT (Single Unproven Assumption Most Likely to Kill Unool):** Monetizing an India Instagram DM-automation wedge at `₹999/mo` annual (`+25%` vs Meta-approved Zorcha Pro `₹799/mo`) while **`instagram_business_manage_messages` is NOT approved** (Dec 18 screenshot), `CASHFREE_SUBSCRIPTIONS_ENABLED` defaults `false`, live prod serves drifted `All 27` / ghost tiles, and **`0` human interviews or ₹99 cohorts exist**.

---

## 2. Explicit 7-Lens Investment Committee Mapping

| Committee Lens | Primary Owner / Source | Run Type |
| --- | --- | --- |
| 1. Market & Timing | `Rival Research Challenger` (`ce404fe8-1638-42f6-8be1-62add77cad71`) + `RAZOR` + Coordinator | Independent + 1-model synthesis |
| 2. Customer & Retention | **`MAGNET`** (`158f1758-a652-4a89-9c7b-b65a56e02362`) | Independent subagent |
| 3. Product & Experience | **`Independent End-User UX Reviewer`** (`0393b3a6-803d-479e-bc94-e6cef17c15d4`) | Independent subagent |
| 4. Revenue & Pricing | **`MINT`** (`4e99ce32-022d-43d7-b64e-9cb5a91c3fc4`) | Independent subagent |
| 5. Finance & Risk | **`LEDGER`** (`aae7140f-3762-416d-87e5-b837e0f66777`) | Independent subagent |
| 6. Competition & Defensibility | **`RAZOR`** (`0013a2b5-f8e5-4f3c-9a01-f258a82941ce`) | Independent subagent |
| 7. Distribution & Execution | **`FORGE`** (`530374c5-b6f2-4e9c-b52a-c07efd8c5438`) | Independent subagent |

---

## 3. Shared Evidence-Backed Pitch Packet Provided Identically to All 5 Sharks

- **Entity & Tax Status:** Pixenox Solutions Private Limited (India; GST-exempt `< ₹20L` FY under Notification No. 10/2017; 0% GST today).
- **Pricing (`lib/billing/plans.ts`):** Starter `₹0` (1,000 IG comments, 30 AI replies, 5 voice notes, 2 ch, 15 posts) · Growth `₹1,199/mo` / `₹999/mo` yr (`₹11,988/yr < ₹15k` UPI AutoPay cap; `₹99` / `$1` 7-day trial; 2,500 AI replies, 150 voice notes, 300 posts, 12 ch, 0% cut) · Agency `₹4,999/mo` / `₹3,999/mo` yr (`₹47,988/yr`) · X optional pack (`₹499`/`₹999`, unwired).
- **Engineering Fixes Verified (`2fda84e`, `7ca2184`, `cd0ce71`):** CQ-01..CQ-11 + 3 UX reopen fixes; `tsc --noEmit` exit 0; `next lint` exit 0; Vitest `12/12` (`95/95`) + UX retest `3/3` (`42/42`); Trivy `0 CRITICAL / 0 HIGH` (`axios >= 1.21.0`); TruffleHog `0` secrets; Playwright+axe local `8/9` (`0` overflow, `0` critical WCAG; `1/9` `/u/<missing>` soft-404 HTTP 200 due to `loading.tsx`); warm `k6` `20/20` (`0.00%` err, avg `1.16s`, p95 `2.23s` dev mode).
- **UX Evidence (`11-end-user-experience.md`):** Journeys 1/2/5 reopened (`cd0ce71` patched Journey 2 COD/stock/default-stop/empty-audio + Journey 5 trial label `for 7 days` & `support@unool.co`/`/refund`); Journeys 3/4/6 `PASS WITH FRICTION`; `0` human interviews / `0` paid trials.
- **Market Evidence (`12-research-review.md`):** Zorcha (`₹0` / `₹799/mo` yr, Meta partner, 4.0–4.6★), ManyChat (`$29/mo` yr + overages, G2 `4.5★` vs TP `2.1–2.2★`), Meta Business Suite (native free limits), Linktree India (`~₹500–₹740/mo`), Buffer (`$5–$6/ch/mo`).
- **Hard Blockers:** Dec 18 Meta screenshot (`instagram_business_manage_messages` & `pages_manage_engagement` = **NOT APPROVED**), live `unool.co/dashboard` deploy drift (`All 27 | Connected 1`), zero cohort/CAC/retention data, Pinterest sandbox, Reddit pending, `CASHFREE_SUBSCRIPTIONS_ENABLED=false`.

---

## 4. Round 1 Opening Critiques & Toughest Questions *(Saved Independently Before Debate)*

1. **MINT (`4e99ce32`, `PASS`, 3/10):** Strongest observation = `₹11,988/yr` fits UPI AutoPay + `cd0ce71` fixed `₹99 for 7 days` + `/refund`. *Toughest Question:* *"Why will an Indian Instagram seller pay ₹200/mo more annually for Unool (`₹999/mo`) than Meta-approved Zorcha Pro (`₹799/mo`) when Unool cannot yet legally send their core automated DMs?"*
2. **MAGNET (`158f1758`, `PASS`, 2/10):** Strongest observation = rapid trust fixes (`"Check DM"` guard, COD/stock, OG/XSS, skip published variant on retry). *Toughest Question:* *"Name the first 25 Indian IG accounts you can reach this week, the one pain making them choose Unool over Zorcha's ₹0/₹799 plan, and exact signup→first-live-reply time without founder hand-holding?"*
3. **LEDGER (`aae7140f`, `CONDITIONAL`, 4/10):** Formula check @ Growth (`ASSUMPTION` 2.36% Cashfree, `₹135–₹600/mo` Groq/Whisper @ cap): Annual pre-infra CM = **`₹375.42–₹840.42/mo` (37.6%–84.1%)**; Monthly = **`₹570.70–₹1,035.70/mo` (47.6%–86.4%)**; post-₹20L GST-incl Annual = `₹223.03–₹688.03/mo`. *Toughest Question:* *"What is your actual measured ₹ cost per delivered Human AI reply (including reasoning tokens + retries) and total fixed monthly cash burn?"*
4. **RAZOR (`0013a2b5`, `PASS`, 8/10 to pass):** Strongest observation = flat quotas beat ManyChat overages + Journey 2/3 trust rigor. Flags live `All 27` drift & `followGatePolicy.ts` contradiction. *Toughest Question:* *"Once Meta approves DMs, why will an Indian seller leave Zorcha's ₹0/₹799 official-partner product (or manual WhatsApp) to pay +25% more without Sheets/CRM sync?"*
5. **FORGE (`530374c5`, `CONDITIONAL`, 4/10):** Strongest observation = fast, honest remediation speed (`CQ-01..CQ-11` + `cd0ce71`). *Toughest Question:* *"What exact 14-day sequence clears Meta review, ships the clean wedge to prod, and puts 10 paying Indian IG sellers live—without touching a secondary feature?"* *(Note: Round 1 illustrative offer contained a 10× math error `₹15L / 10% = ₹15Cr`, explicitly corrected to **`₹1.5Cr` post-money** in Round 2!)*

---

## 5. Round 2 Cross-Examination Debate & Verdict Changes

- **MINT → Holds `PASS` (3/10):** Pushes back on RAZOR (`₹799/mo` cut collapses GST-inclusive CM at high AI cost to `~₹53/mo` pre-infra/CAC) and LEDGER (spreadsheet CM means nothing with 0 renewals & `CASHFREE_SUBSCRIPTIONS_ENABLED=false`).
- **MAGNET → Holds `PASS` (2/10):** Sticks with **IG thrift/ethnic-wear sellers** over agencies (`₹3,999/mo`) for Round 1 outreach because agencies won't risk 5 brands on `7 "Needs reconnect"` tiles & swallowed Journey 4 retry errors. Rejects noisy split-price testing before proving single-offer switching demand.
- **LEDGER → Flips `CONDITIONAL` → `PASS` (3/10):** Recomputed **Zorcha-parity `₹799/mo` annual (`₹9,588/yr`)**:

  | Scenario (`₹799/mo`, Cashfree `₹18.86`, AI+Voice `₹135–₹600`) | Before Free Drag | After 5% Free Drag (`19:1`, `₹38–₹152`) |
  | --- | --- | --- |
  | **0% GST (`₹799`)** | `₹180.14–₹645.14` (`22.5%–80.7%`) | `₹28.14–₹607.14` (`3.5%–76.0%`) |
  | **18% GST-incl (`₹677.12` net)** | `₹58.26–₹523.26` (`8.6%–77.3%`) | **`−₹93.74` to `₹485.26`** |

  At 2% paid conversion (`49:1` drag `₹98–₹392`), even 0% GST goes **`−₹211.86/mo`**. Free Starter AI/voice leaves zero margin buffer at `₹799`.
- **RAZOR → Holds `PASS` (7/10 to pass):** Credits LEDGER that flat quotas + UPI AutoPay `< ₹15k` beat **ManyChat**'s overage anger — **rebuts** that in India the binding rival is **Zorcha**, Whisper voice notes are copyable in weeks, and Sheets/CRM parity + age-restricted Reel UX are Zorcha's verified buyer complaints.
- **FORGE → Flips `CONDITIONAL` → `PASS` (7/10 to pass):** Explicitly corrects **`₹15L ÷ 10% = ₹1.5Cr` post-money** (not `₹15Cr`). Agrees local commits ≠ execution in front of paying customers while Meta is unapproved, prod is drifted, AutoPay is off, and team/runway are undisclosed.

### Unresolved Dissent Preserved
1. **Price Strategy:** `MINT` warns against cutting to `₹799/mo` before measuring real AI cost/reply; `RAZOR` insists `+25%` over Zorcha fails without Sheets/CRM sync or switching proof.
2. **Primary Wedge Hook:** `MAGNET` favors testing Hinglish `"PP?"`/`"COD?"` thrift/ethnic-wear sellers; `RAZOR` argues Sheets/CRM sync beats voice-note tone as the real switching trigger.

---

## 6. Prioritized Re-Pitch Fix List (Linked to Implementation Ledger)

- [x] `CQ-06` Billing verify replay, amount/currency match, `ACTIVE`-only sub, role check *(fixed `7ca2184`)*
- [x] `CQ-07` Runtime AI/voice quotas + Groq `max_tokens ≤ 4000` cap *(fixed `7ca2184`)*
- [x] `CQ-08` XSS brand materials, honest partial publish/atomic claim, IG webhook HMAC-first & 500 *(fixed `7ca2184`)*
- [x] `CQ-09` Single-source `24` templates, `14+` channels, ghost `platformLimits`, removed fake testimonials, `axios >= 1.21.0` (`Trivy 0/0`) *(fixed `7ca2184`)*
- [x] `CQ-10` Documented `PINTEREST_USE_SANDBOX: "true"` pin *(fixed `7ca2184`)*
- [x] `CQ-11` Blocked `"Check DM"` / `"link in DM"` / `"sent you a DM"` in `campaignExecutor.ts` *(fixed `7ca2184`)*
- [x] `UX-Reopen` `autoStopOnLowQuality` default `true`, COD/stock hallucination checks, empty-audio message, trial label `for 7 days`, `support@unool.co` + `/refund` *(fixed `cd0ce71`)*
- [ ] **External Blocker:** Obtain Meta App Review approval for `instagram_business_manage_messages` & `pages_manage_engagement` (and verify `instagram_business_manage_comments` / `pages_read_engagement`)
- [ ] **Deploy Drift:** Deploy clean 15-adapter build to `unool.co` (remove `All 27`, 7 reconnects, ghost `Dribbble`/`Whop`)
- [ ] **Billing/Onboarding:** Fix Pricing→Signup currency/cycle handoff, `/signin` OAuth error banner, USD checkout, and enable `CASHFREE_SUBSCRIPTIONS_ENABLED=true` after live test
- [ ] **Policy Alignment:** Resolve `followGatePolicy.ts` `"Check your DM!"` vs `BANNED_ROBOTIC_PHRASES` conflict
- [ ] **SEO/UX Polish:** Fix `/u/<missing>` streaming soft-404 (`loading.tsx`), `PostInspectorDrawer` retry error toast, Composer autosave/TZ label, and add Sheets/CRM export
- [ ] **Real-World Proof (Pass/Fail Gates):** Log 10,000 real replies (`≤ ₹0.10/reply`), recruit 20–50 real IG sellers (`₹0` ads), achieve `≥ 20%–30%` `₹99`→paid conversion & `D30/D60` retention, and disclose founder/team/burn before re-pitching (`PITCH AGAIN`).
