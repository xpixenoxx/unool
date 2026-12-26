# 02 — Market, Customers, Competitors & Validation Plan

> **`RELEASE CANDIDATE` Neutral Positioning Note (2026-12-26):** Segment rankings below are **unvalidated hypotheses (`PENDING REAL-USER EVIDENCE`)**, not locked targets. Earlier drafts/simulations mentioned specific retail categories (e.g., apparel/coaching) or geographies as examples only — **no industry, language, channel, or vertical is predetermined**. Do **not** alter pricing or free-tier limits based solely on simulated assumptions. Test across segments with a neutral screener first (`01-decision.md`).

> **`PROMPT12` Sync Note (2026-12-26):** See [`12-research-review.md`](./12-research-review.md) for the deepened multi-pass search trail, Meta Business Suite native baseline, ManyChat G2 (`4.5★`) vs Trustpilot (`2.1–2.2★`) gap, Zorcha complaints (age-restricted Reels, AI credits, gated Sheets/CRM sync), Linktree India localized pricing (`~₹500–₹740/mo`), and the adversarial `Rival Research Challenger` (`ce404fe8-1638-42f6-8be1-62add77cad71`) critique. External experiments remain **`PENDING`** (`0` live interviews / `0` paid trials).

---

## 1. Customer Segment Ranking (4 Plausible Segments)

| Rank | Segment | User vs. Buyer | Urgent Trigger | Incumbent Workflow | Urgency / Freq | WTP | Access | Disqualifiers |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **1 (Primary Wedge)** | **Indian Instagram-First Sellers, Coaches & D2C Micro-Brands** (1k–100k followers, English/Hinglish/regional) | Owner/founder is both user & buyer (or small 2–3 person team) | Viral reel or active ad campaign floods comments/DMs with `"PP?"`, `"COD?"`, size/price questions & voice notes | Zorcha Free/Pro, ManyChat, or manual VA replying overnight + WhatsApp | Very High / Daily | ₹799–₹1,199/mo (higher if proven order recovery) | High (Telugu/Hinglish Reels ads, IG outreach, creator groups) | Sub-100 comments/mo hobbyists; zero product/lead offer |
| **2 (Secondary)** | **Small Indian Social / Performance Agencies** (3–15 client brands) | Account manager uses; agency owner buys | Managing Hinglish DM replies, approvals & monthly reporting across 5+ client IG accounts | Metricool/Buffer + separate ManyChat seats per client (cost explodes per seat/brand) | High / Daily | ₹3,999–₹4,999/mo (saves per-client seats) | Medium (founder LinkedIn/X outreach, agency Slack/WA groups) | Agencies wanting TikTok/full ad-buying suites Unool lacks |
| **3 (Defer)** | **Solo B2B Founders / Creators (Personal Brand & LinkedIn)** | Founder is user & buyer | Launching product, posting consistently on LinkedIn + X, needing a clean portfolio link | LinkedIn native + Buffer/Typefully + Linktree | Medium / 2–4x/wk | ₹0–₹799/mo (low urgency for DMs) | Medium | Unool lacks LinkedIn Community Management prod tier & X is paid add-on (`E-07`) |
| **4 (Skip Now)** | **General Link-in-Bio / Portfolio Job Seekers** | Individual | Applying to jobs or putting 5 links in IG bio | Linktree Free, Notion, Bento, Reactive Resume | Low / One-time setup | ₹0 (extreme churn) | High (SEO) | Zero repeat weekly trigger; high free-tier expectations (`E-27`) |

---

## 2. Strategic Options Comparison

| Option | Customer Value | Time to Learn | Engineering Effort | Recurring Cost Risk | Platform Dependency | Reversibility | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **A. Keep current broad offer** (`"30+ platforms"` + 24 templates + Reddit + Labs) | Diluted; promise > reality hurts trust | Slow (noisy attribution) | High (15+ adapters, 24 themes) | High (LLM/Whisper + support) | Very High (Meta + X + LinkedIn + Reddit) | Medium | **Reject** |
| **B. Narrow wedge (Recommended)** — IG Hinglish/regional Human DM Closing + Bio Storefront + Core Publishing | Sharp, measurable ROI (leads/orders saved) | **Fast (2–4 weeks)** | Low-Medium (fix billing + quotas + honesty) | Controlled once capped | High (Meta IG/FB/Threads) | **High** (dormant code stays intact) | **Adopt** |
| **C. Pivot to pure Agency multi-brand SaaS** | High ARPU (`₹3,999–₹4,999/mo`) | Medium (6–8 weeks sales cycle) | High (approvals, SLA, white-label polish) | Medium | High | Medium | **Phase 2 after Segment 1 proof** |
| **D. Defer investment pending evidence** | Zero new user value | Fast only if founder interviews run immediately | Zero | Minimal | N/A | Very High | **Partial** (hold paid ads until P0 fixes + interviews) |

---

## 3. Dated Competitor Matrix (Observed December 2026 via Official / Public Pricing Pages)

| Tool | Primary Job | Free Tier | Entry Paid Tier | Growth / Pro Tier | India Payment / Localization | Strengths vs. Unool | Weaknesses vs. Unool |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **ManyChat** (`E-25`) | IG/FB/WhatsApp DM automation | $0 (25 active contacts, 4 automations) | Essential: **$14/mo annual ($17/mo monthly)**, 250 contacts | Pro: **$29/mo annual ($39/mo monthly)**, 2,500 contacts + overages | USD pricing; weak Hinglish/regional voice-note nuance | Market leader, mature Meta partner, huge template library | Expensive in INR at 2,500+ contacts; contact overages; botty default templates |
| **Zorcha** (`E-26`) | India IG/FB DM automation + bio links + digital sales | **₹0** (unlimited basic automations/DMs/contacts, 8% sales fee) | Pro: **₹799/mo annual (₹1,199/mo monthly)**, 5% sales fee | Ultimate: **₹1,999/mo annual (₹2,999/mo monthly)**, 3% sales fee | **INR, UPI/Cashfree, GSTIN invoices** | Aggressive free tier kills casual upgrades; entrenched India brand | Takes **1–8% transaction fee** on digital sales; no native multi-channel publishing/analytics studio |
| **Linktree** (`E-27`) | Link-in-bio + basic creator commerce | $0 (branding stays, 28d analytics) | Starter: **$7/mo annual ($9/mo)** | Pro: **$14/mo annual ($17/mo)** · Premium: **$30/mo annual ($35/mo)** | USD; global SEO habit | Dominant bio-link brand, instant recognition, 0% Linktree fee on Pro | Weak DM automation & zero multi-channel scheduling on lower tiers |
| **Buffer** (`E-28`) | Multi-channel scheduling | $0 (3 channels, 10 queued posts/channel) | Essentials: **$5/ch/mo annual ($6/mo)** | Team: **$10/ch/mo annual ($12/mo)** | USD; per-channel billing | Extremely reliable scheduler, calm UX, high trust | No IG comment-to-DM closing; costs climb fast per channel (`5 ch = $25–$50/mo`) |
| **Metricool** (`E-29`) | Multi-brand analytics + scheduling | $0 (1 brand, 20 posts/mo, no X/LI) | Starter: **$20/mo annual ($25/mo)** for 5 brands | Advanced: **$53/mo annual ($67/mo)** for 15 brands | USD/EUR | Best-in-class analytics/reporting per brand for agencies | Weak conversational Hinglish/regional DM closing; add-on costs for X/automation |
| **Postiz** (`E-30`) | Open-source scheduling (`AGPL-3.0`) | Self-hostable (infra cost) | Cloud SaaS (external — exact Dec 2026 pricing not fetched) | Unknown (verify before citing) | Global OSS | Large OSS community (~44k stars), fast channel velocity | Setup/ops burden if self-hosted; no India UPI / Hinglish DM closing wedge |
| **Unool (Actual Code)** (`E-01`, `E-07`, `E-15`) | Hinglish/regional Human DM closing + bio profile + multi-channel studio | **Starter: ₹0** (15 posts, 2 ch, 1,000 IG DMs, 30 AI replies, 5 voice notes) | **Growth: ₹999/mo annual (₹1,199/mo monthly)**, ₹99 7-day trial | **Agency: ₹3,999/mo annual (₹4,999/mo monthly)**, 5 workspaces | **INR, Cashfree UPI AutoPay, 0% GST (below ₹20L FY)** | Unifies Human Hinglish/regional DM + Whisper voice triage + 0% fee bio storefront + multi-channel studio | Unproven retention/PMF; billing/quota bugs; marketing copy drift (`30+` vs `15`) |

> **Honest Positioning Fix Required:** Unool's `/pricing` and `/switch-from-zorcha` pages must cite **Zorcha accurately** (`₹799/mo annual / ₹1,199/mo monthly + 5% sales fee`, not inconsistent `₹999` vs `₹1,199` figures) and delete unverified testimonials (`E-16`).

---

## 4. Bottom-Up 2027 TAM / SAM / SOM (India Focus)

> **Top-down cross-check (external reports, `E-31`, `E-32`):** BCG estimates **2–2.5M** monetized Indian creators (>1k followers) influencing **$350B–$400B** in annual spending (only **8–10%**, i.e., **~160k–250k**, monetize consistently). Unicommerce reports Tier-2/3 cities drive **~66%** of new Indian D2C orders.

| Layer | Definition & Formula | Units (Accounts) | Avg. Annual Revenue / Account | Annual Market Value (INR) | Evidence Type |
| --- | --- | --- | --- | --- | --- |
| **TAM** | Indian monetized creators + D2C/social sellers actively selling via IG/WA/social (`2.0–2.5M` creators × `15–20%` commercial activity + `~200k` active IG D2C/coach sellers) | **500,000 – 700,000** | ₹11,988/yr (`₹999 × 12`, Growth annual) | **₹600 Cr – ₹840 Cr/yr** | Estimate grounded in BCG `E-31` |
| **SAM** | Reachable subset with ≥100 IG comments/DMs/week, comfortable paying INR SaaS via UPI, operating in English/Hinglish/major regional languages (`~12%` of TAM) | **60,000 – 84,000** | ₹11,988/yr | **₹72 Cr – ₹101 Cr/yr** | Assumption (validate via Exp-1) |
| **SOM — 2027 Downside** | Small organic + founder outreach reach (Meta review delays or weak trial→paid) | **25 paying workspaces** | ₹11,988/yr (blended) | **₹3.0 Lakh ARR** | Planning scenario |
| **SOM — 2027 Base** | Steady Reels demos + Telugu/Hinglish Meta ads post-P0 fixes + referrals (`~0.2%` of SAM) | **150 paying workspaces** (135 Growth + 15 Agency) | ~₹15,588/yr blended | **₹23.4 Lakh ARR** *(Note: crosses ₹20L GST threshold!)* | Planning scenario |
| **SOM — 2027 Upside** | Strong creator word-of-mouth + agency tier traction (`~0.6%` of SAM) | **450 paying workspaces** (390 Growth + 60 Agency) | ~₹16,788/yr blended | **₹75.5 Lakh ARR** *(GST mandatory)* | Planning scenario |

---

## 5. Validation Evidence Ladder & Executable Experiments

*(All external experiments are **`pending`** until real human responses/transactions are recorded — simulated results are excluded from PMF and market sizing.)*

### Experiment 1 — Problem & Switching-Trigger Interviews (`Exp-1`, Status: `pending`)
- **Hypothesis:** At least 12/20 active Indian IG sellers/coaches (≥100 comments/DMs/week) report lost revenue or reputation damage from `"Check DM"` bot replies **or** unanswered Hinglish/regional voice notes, and pay ≥₹799/mo today for tools.
- **Target Cohort & Recruitment:** 20 Indian IG creators/D2C sellers/coaches (10 Telugu/South India, 10 Hindi/Hinglish Pan-India) recruited via direct IG DMs & founder network.
- **Offer & Script (Founder Review):** *"Hey `<name>`, building Unool (Pixenox Solutions). Not pitching — running a 10-min study on how you handle 'PP?' / 'price?' comments & Hinglish voice DMs on busy reels. Can I share 2 anonymous before/after examples for your honest blunt take?"*
- **Window & Thresholds:** 10 days. **Pass:** ≥12/20 name a real lost-buyer/time pain + ≥6/20 agree to a 30-day live test. **Fail:** <6/20 care about reply quality vs. Zorcha ₹0 keyword triggers. **Cost:** ₹0 (founder time). **Decision on Fail:** Pivot away from "anti-Check DM tone" toward pure lead/order recovery or agency workflows.

### Experiment 2 — Blind Side-by-Side Quality Test vs. Zorcha/ManyChat (`Exp-2`, Status: `pending`)
- **Hypothesis:** Real Indian buyers rate Unool's contextual Hinglish/Telugu replies significantly higher in trust & intent-to-buy than `"Check DM"` generic templates.
- **Cohort:** 15–20 real sellers/buyers scoring 10 anonymized comment→DM pairs (blind A/B order).
- **Metric & Threshold:** Preference share + "Would reply/buy" rating (1–5). **Pass:** ≥70% prefer Unool replies AND ≥+0.8 mean trust score lift. **Fail:** <55% preference (tone doesn't meaningfully differentiate). **Cost:** ₹0–₹500.

### Experiment 3 — ₹99 7-Day Trial → Paid Conversion Cohort (`Exp-3`, Status: `pending`, **Blocked until P0 billing fixes + Cashfree Subscriptions live**)
- **Hypothesis:** Driven by Telugu + English 25s Meta Reels ads (`unool.co`), activated trial users convert to paid Growth (`₹999/₹1,199`) at ≥20% and retain at Day-30 ≥60%.
- **Recruitment & Budget:** ₹10,000–₹20,000 controlled Meta test spend (needs explicit founder approval!).
- **Primary Events:** `ig_oauth_connected` → `human_reply_delivered` → `trial_99_started` → `paid_autopay_activated` → Day-30 active repeat reply.
- **Window & Thresholds:** 45 days (14d acquisition + 30d renewal). **Pass:** ≥20% trial→paid AND blended CAC ≤ ₹2,000 (≤ 2 mo payback). **Inconclusive:** <20 trials started. **Fail:** <10% trial→paid or CAC > ₹4,000.
