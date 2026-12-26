# 07 — Visible 5-Shark SharkTank Investment Session (`PROMPT14` + Historical `PROMPT12`)

> **Source Personas:** Installed & SkillSpector-scanned (`0/100 LOW SAFE`) upstream `voyager67/SharkTank` (`main @ 1f6a5db94d7b`, MIT) skills under `.agents/skills/`: `mint-revenue-shark`, `magnet-customer-shark`, `ledger-numbers-shark`, `razor-competition-shark`, `forge-founder-shark`, orchestrated under `the-sharks`.  
> **Execution Independence (`PROMPT14` Wave 2):** **5 fresh, separate read-only `research` subagents** launched in parallel (`5 ≤ 7` investment worker cap) strictly *after* Wave 1 Technical Verifier (`f209f5fd`) completed. Round 1 opening verdicts were saved **before** sharing any Shark's view with another. Round 2 cross-examination was dispatched via `send_message` to the exact same 5 subagent conversation IDs.  
> **Simulation Notice:** All verdicts are simulated investor practice exercises — **NOT** real investment advice or binding offers. The **Investment Gate** is strictly separate from the **Launch Gate** (`09-launch-readiness.md`).

---

## Current Run — `PROMPT14` (`council/2026-12-26-audit-and-fixes` @ `016a313`)

### 1. Scoreboard Summary (`DEAL METER`) & Deltas vs. `PROMPT12`

| Shark | `PROMPT14` Subagent ID | `PROMPT12` Final (`cd0ce71`) | `PROMPT14` R1 *(Indep.)* | `PROMPT14` R2 Final | Delta vs. `PROMPT12` |
| --- | --- | --- | --- | --- | --- |
| **MINT** (Revenue) | `35170eba-f8e0-4372-b08d-dcd923187e87` | `PASS` (`3/10`) | `PASS` (`4/10`) | **`PASS` (`4/10`)** | **`+1 pt`**, verdict held |
| **MAGNET** (Customers) | `bf4a3616-6080-4436-8eb7-35e62451549e` | `PASS` (`2/10`) | `PASS` (`3/10`) | **`PASS` (`3/10`)** | **`+1 pt`**, verdict held |
| **LEDGER** (Numbers) | `06ff8ede-4859-4368-8ede-6b57a814abcf` | `PASS` (`3/10`) | `PASS` (`3/10`) | **`PASS` (`3/10`)** | **`0`**, verdict held |
| **RAZOR** (Competition) | `e7cfbd0d-b164-4aeb-9c8e-61768afbcc0b` | `PASS` (`7/10` to pass) | `PASS` (`6/10` to pass) | **`PASS` (`6/10` to pass)** | **`−1 pt` conviction to pass**, verdict held |
| **FORGE** (Execution) | `bd054fdc-ebcf-4028-855a-c0baf4cd131d` | `PASS` (`7/10` to pass) | `PASS` (`6/10` to pass) | **`PASS` (`7/10` to pass)** | **`0`** *(R2 flipped `6→7` back up!)* |

- **Round 1 Opening Vote Count:** **`0 INVEST · 0 CONDITIONAL · 5 PASS`**
- **Round 2 Final Vote Count:** **`0 INVEST · 0 CONDITIONAL · 5 PASS`** (`DEAL METER: 0/5`)
- **KILL SHOT:** Shipping cleaner local branches (`e4118ce`, `016a313`) cannot substitute for **Meta `instagram_business_manage_messages` approval**, **clean production deployment** (`unool.co` still drifted `All 27`), **live AutoPay (`CASHFREE_SUBSCRIPTIONS_ENABLED=false`)**, **measured all-in `₹/reply` COGS (incl. retries & blocked drafts)**, and **real paying Indian IG seller cohorts (`0` interviews / `0` `₹99` trials)**.

### 2. Round 1 Key Findings (Independent — Saved Before Sharing)
- **MINT (`35170eba`, `PASS 4/10`):** Credits margin/checkout integrity & `₹11,988/yr < ₹15k` UPI AutoPay cap; flags residual unconditional AutoPay wording (`PricingPageClient.tsx:70,74,137`, `BillingClient.tsx:1519-1520`) and `+25%` premium over Zorcha `₹799/mo`. *Hardest Q:* Which exact paying persona picks Unool at `₹999/mo` over Zorcha `₹799/mo` today and stays in Month 3?
- **MAGNET (`bf4a3616`, `PASS 3/10`):** Credits cleaner onboarding/checkout continuity & `10ms` prod speed; flags zero named prospects, `1,000` free Starter comments cannibalization, and zero Sheets/CRM sync. *Hardest Q:* Name the exact 25 Indian IG seller accounts you'll DM this week and unassisted minutes to first real reply.
- **LEDGER (`06ff8ede`, `PASS 3/10`):** Verified reconciled `03` §2 table math **and caught 6 errors/omissions** (now applied to `03-economics-distribution.md`!): GM vs CM label conflation (`68.2%` CM / `81.3%` GM; `83.7%` CM / `89.8%` GM; downside `−₹2.39`), missing post-GST payback/BE (`26→36` Growth, `48→79` Zorcha), free-tier drag (`₹81.32/paying user` @ 5% conv → Growth BE `36→45`, Zorcha BE `79→138`, Zorcha @ 2% = `−₹18.96`), earlier GST cliff (`140` monthly / `155` blended / `167` annual), `₹99` trial headroom (`₹18.53`), and unmetered retry/blocked-draft tokens.
- **RAZOR (`e7cfbd0d`, `PASS 6/10` to pass):** Credits anti-slop/commercial-safety integrity & stack-consolidation math vs global SaaS; flags **Zorcha Free (`₹0` unlimited DMs, Meta-Verified Partner)**, fast-follow copy risk, and `"0% cut"` fulfillment parity nuance. *Hardest Q:* What do your first 20 sellers actually pay for today?
- **FORGE (`bd054fdc`, `PASS 6/10` to pass):** Credits verification speed (`016a313` `READY TO MERGE`); flags builder's loop outrunning live deploy & undisclosed founder/team hours, bus factor, runway, and support SLA.

### 3. Round 2 Cross-Examination Highlights & Verdict Shifts
- **MINT (`PASS 4/10` held):** Concedes Starter drag & earlier GST cliffs (`140`/`155`); rejects `₹799/mo` or `₹499–₹699` tier. **Single move:** Hold Growth `₹999/mo` yr / `₹1,199/mo` mo, slash Starter (`≤200` comments, `10` AI, `0` voice), pass 18% GST *on top* post-`₹20L` (`₹14,145.84/yr < ₹15k` cap).
- **MAGNET (`PASS 3/10` held):** Concedes Indian sellers sit on Zorcha Free/Meta Business Suite (not Buffer+Linktree+ManyChat). **Single Day-1 outreach bet:** Telugu/Hinglish ethnic-wear & thrift sellers triggered by voice-note + `"PP?"`/`"COD?"` triage (Sheets/CRM is a Week-2+ retention gap, not Day-1 pitch).
- **LEDGER (`PASS 3/10` held):** Computed Starter-cut (`100` comments, `5` AI, `0` voice) @ `₹0.12/reply`: drag falls `−86.5%` (`₹84.17 → ₹11.40/paying user`), leaving blended Growth `₹1,079` post-GST at **`₹397.01` CM (`43.4%`, BE `38`)** and annual-only `₹999` at **`₹331.63` CM (`39.2%`, BE `46`)** — survives on paper once retries/blocked drafts are metered!
- **RAZOR (`PASS 6/10` to pass held):** Concedes 6–12 mo counter-positioning window vs ManyChat/Buffer, holds firm that Zorcha copies Indic voice/anti-slop inside 30–90 days because higher DM conversion grows Zorcha's `8%/5%/3%` take-rate.
- **FORGE (`PASS 7/10` to pass — flipped `+1` back up!):** Concedes rapid local-only perfectionism without deploying `unool.co` or talking to 1 seller is an execution red flag. Issues **7-day feature-freeze mandate**: D1 gate 4 AutoPay lines & deploy `016a313`; D2 Meta status + 1 live `₹99` cycle; D3–D7 contact 15 named sellers (`₹0` ads), run ≥5 live pilots logging cost/reply, disclose hours/runway/SLA.

### 4. Unresolved Dissent Preserved
1. **Should code hygiene move investor score before telemetry?** `MINT`/`MAGNET` moved `+1` (and `RAZOR` `−1` to pass); `LEDGER` (`0`) & `FORGE` (reverted `6→7` to pass) argue zero score movement before live COGS/deploy/customer contact.
2. **Day-1 outreach hook vs. Sheets/CRM sync:** `MAGNET` bets on regional voice-note + COD/stock triage first; `RAZOR` warns Zorcha Free + missing Sheets/CRM sync blocks switching.
3. **GST post-`₹20L`:** `MINT` favors passing +18% GST on top (`₹14,145.84/yr`); `LEDGER` stress-tests GST-absorbed prices (`₹914.41`/`₹677.12` net) pending WTP proof.
4. **`"0% cut"` comparison:** `RAZOR` flags apples-to-oranges risk vs Zorcha's `8%/5%/3%` digital-product fee until Unool's native fulfillment parity is verified.

---

## Historical Run — `PROMPT12` (`cd0ce71`, 2026-12-26)
- Subagent IDs: `MINT` `4e99ce32`, `MAGNET` `158f1758`, `LEDGER` `aae7140f`, `RAZOR` `0013a2b5`, `FORGE` `530374c5`.
- Round 1: `0 INVEST · 2 CONDITIONAL · 3 PASS`. Round 2 Final: **`0 INVEST · 0 CONDITIONAL · 5 PASS`** (`MINT 3/10`, `MAGNET 2/10`, `LEDGER 3/10`, `RAZOR 7/10 to pass`, `FORGE 7/10 to pass` — corrected `₹15Cr → ₹1.5Cr` post-money).
