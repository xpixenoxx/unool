# 12 — Deepened Market Research, Benchmarks & Rival Review (`PROMPT12`)

> **`RELEASE CANDIDATE` Neutral Positioning Note (2026-12-26):** Hypotheses below reflect testable alternatives across creator, small-business, educator, B2B, and agency segments — **no vertical, apparel/retail category, geography, or language is predetermined without real user evidence (`0` interviews / `0` paid cohorts)**.

> **Research depth disclosure:** Conducted with multi-pass `search_web` queries opening original/primary sources where accessible, first-party codebase & founder-provided portal screenshots, and an **adversarial Rival Research Challenger** (`ce404fe8-1638-42f6-8be1-62add77cad71`, separate read-only `research` subagent). Live third-party dashboards requiring auth (`firstsited.com/__challenge`, private Meta App Review portal beyond uploaded screenshots, PostHog/Cashfree prod consoles) remain outside direct agent access and are marked honestly.

---

## 1. Pre-Search Decision Questions Table

| Decision | Leading Hypothesis | Strongest Competing Explanation | Evidence That Would Disprove Hypothesis | Action Triggered by Result |
| --- | --- | --- | --- | --- |
| **Target segment** | Indian Instagram sellers & creator-brands (Tier-1/2/3, Hinglish/regional) need automated enquiry closing | They stay on WhatsApp + manual DMs or Zorcha `₹0`, while B2B/solo LinkedIn founders or agencies pay faster | `< 20%` of ₹99 trial sellers convert at `₹999/mo` or rank DM tone behind Sheets/CRM sync | If seller WTP fails, pivot wedge to **India-localized flat-rate publishing** or **agency white-label** |
| **Why someone would switch** | Fatigue with robotic `"Check DM 🚀"` replies + viral-Reel contact overages (ManyChat) | Buyers switch mainly for **free tier / lower price / CRM sync / reliable scheduling**, NOT reply naturalness | Blind preference test `< 65%` favoring Unool replies over Zorcha default templates | Re-position around predictable flat-rate quota + Hinglish voice notes + zero contact overages |
| **Reason to return (retention)** | Weekly/daily comment→DM lead capture + scheduled multi-channel posts create sticky habit | One-time link-in-bio setup causes Day-30 abandonment once novelty ends | Day-60 paid retention `< 55%` on active sellers | Cut bio-template bloat from onboarding; center activation on **first confirmed reply/post** |
| **Willingness to pay (`₹999–₹1,199/mo`)** | Sellers pay `₹999/mo` annual (`₹11,988/yr < ₹15k` UPI AutoPay cap) to replace multiple tools | Zorcha `₹0` basic / `₹799/mo` Pro + Linktree India `₹500–₹740/mo` undercut Unool's bundle | `₹99` 7-day trial → paid conversion `< 20%` (`n >= 20`) | Test `₹699–₹799/mo` or narrow free Starter (`100`–`250` IG comments/mo) |
| **Recipient trust** | Humanized contextual replies + private/unlisted profile guards earn buyer replies | Automated DMs feel invasive or fail on age-restricted/missing-price posts | Recipient spam/block reports `> 2%` or invented price/COD promises in synthetic tests | Require explicit verified-facts grounding + human handoff on ambiguous/missing-price DMs |
| **Channel feasibility** | Meta Graph API approves IG DM/comment sending; Pinterest/Reddit follow | **Meta denies `instagram_business_manage_messages`**, blocking the entire flagship DM wedge | Dec 18, 2026 screenshot **confirms `instagram_business_manage_messages` & `pages_manage_engagement` = NOT approved** | **BLOCK IG DM launch claims** until Meta grants Live/Advanced Access + 10 non-admin E2E checks |
| **Recurring costs (AI/Whisper)** | Groq + Cloudflare Workers AI keep GM `>= 65%` at `₹999/mo` | Uncapped 3× LLM calls + `max_tokens >= 6000` + 10 MB Whisper audio invert GM on viral Reels | Live per-workspace AI+Whisper COGS drops GM `< 50%` at 5,000 comments/mo | CQ-07 runtime quotas + `max_tokens` cap (`<= 4000`) + mandatory prod token-cost telemetry |
| **Launch scope** | Narrow to IG enquiry + Core-4 publishing + 24 bio profiles | Attempting 15–27 platforms + Reddit + Pinterest + LinkedIn reviews simultaneously stalls shipping | Live prod shows `All 27 | Connected 1` with 7 `"Needs reconnect"` & ghost tiles (`Dribbble`, `Whop`) | Redeploy synced build showing only live authorized channels; shadow Pinterest/Reddit until approved |

---

## 2. First-Party Evidence & Telemetry Audit

| Source | Coverage / Date | Direct Observation | Gaps, Bias & Missing Instrumentation |
| --- | --- | --- | --- |
| Codebase (`d:\unool\unool`) | `main @ 9cf3775` → `council/2026-12-26-audit-and-fixes` | 55 `page.tsx`, 198 API routes, 78 migrations, 15 `SUPPORTED_PLATFORMS` (incl. `manual`), 24 `TEMPLATE_REGISTRY` templates | Zero cohort retention, paid-conversion, churn, or CAC datasets inside repo (`E-24`) |
| PostHog (`lib/analytics/posthog.ts`) | Hardened in CQ-03 (`2fda84e`) | Added 4 delivered-value events (`post_published_confirmed`, etc.) + URL/PII sanitization | Historical funnel before CQ-03 lacks clean activation events — **cannot infer zero usage from missing events** |
| **Founder Screenshot #1** (Meta App Review Submission) | Uploaded prior / Dec 2026 | Pending review: `pages_show_list`, `read_insights`, `threads_delete` | Portal timestamps not visible on image 1; image 2 confirms `pages_show_list` subsequently Approved |
| **Founder Screenshot #2** (Meta Permissions Status) | Timestamp visible: `2026-12-18 06:21 IST` | **Approved (10):** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`, `pages_read_user_content`, `pages_manage_posts`, `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `threads_manage_insights`, `threads_manage_replies`. **Not approved (2):** **`instagram_business_manage_messages`**, **`pages_manage_engagement`** | Status of `instagram_business_manage_comments` & `pages_read_engagement` (requested in code) NOT visible in screenshot crop — must verify in Meta portal |
| **Founder Screenshot #3** (Live `unool.co/dashboard`) | Dec 2026 live browser | Displays `Broadcast Network: All 27 | Connected 1 | Not connected 26` — `Instagram` connected; `Mastodon`, `Slack`, `Telegram`, `Dribbble`, `Pinterest`, `Discord`, `Whop` show `"Needs reconnect"` | Proves **production deploy drift** from `main` (which has 15 adapters) and exposes ghost tiles (`Dribbble`, `Whop`) to real users |
| **Founder Screenshot #4** (Instagram Explore Insights Spec) | Dec 2026 | Specifies AI-generated post performance/pattern/period-delta analysis + followers gained/lost | Requires verified `instagram_business_manage_insights` live data (permission IS approved) |
| External Launch Listing (`firstsited.com`) | 2026-12-26 | Redirected to anti-bot `/__challenge` | **Not bypassed**; snippet only (`E-04`) shows stale `"30+ platforms"` claim |

---

## 3. Multi-Pass Dated Search Trail & Two-Independent-Streams Check

| Pass | Query / Source (2026-12-26) | URLs Opened / Returned | Key Claim Verified | Stream Count & Quality |
| --- | --- | --- | --- | --- |
| 1 — Direct pricing | `ManyChat Instagram pricing 2025 2026 official pro plan limits` | `manychat.com`, `setsmart.io`, `getkanal.com`, `creatorflow.so` | Pro `$29/mo` annual (`$39` mo) for 2,500 active contacts; overage `$0.038–$0.05/contact`; Free capped at 25 active contacts | **2+ streams** (official + independent trackers) — High |
| 1 — Direct pricing | `Zorcha Instagram automation pricing India official reviews complaints` | `zorcha.com`, `trustpilot.com`, `thedmflow.com`, `reachlee.co`, `tryunlockdm.com` | Free `₹0` (unlimited basic DMs, 15k AI credits); Pro `₹799/mo` yr / `₹1,199/mo` mo (150k AI credits); Ultimate `₹1,999/mo` yr; Trustpilot `4.0–4.6★` | **2+ streams** (official + Trustpilot/reviewers) — High |
| 1 — Direct pricing | `Linktree Pro pricing India 2025 2026 Buffer Essentials pricing official` | `buffer.com`, `echai.ventures`, `u2l.ai`, `chirpy.me`, `crosspublish.com` | Buffer Essentials `$5/ch/mo` yr (`$6` mo); Linktree India Pro `~₹500/mo` yr (`~₹740/mo` mo; global `$14–$17/mo`) | **2+ streams** (Buffer official + India localized tracker; **flag:** re-verify live Linktree INR checkout screen) |
| 2 — Native baseline | `"Meta Business Suite" Instagram Saved Replies FAQ Instant Reply limits official help center 2025 2026` | `facebook.com` Help Center, `metricool.com`, `heyy.to`, `commentkeyword.com` | Saved Replies = manual; Instant Reply = 1× first DM only (NO comment/story triggers); FAQs = static buttons; keyword rules desktop-only; 24h window & `750 calls/hr` cap | **2+ streams** (Meta official + third-party docs) — High |
| 3 — Contrary evidence | `ManyChat complaints churn pricing overage contact limit Reddit Trustpilot 2025 2026` | `reddit.com`, `trustpilot.com`, `kayako.com`, `creatorflow.so`, `coachful.co` | G2 `4.5/5` vs Trustpilot `2.1–2.2/5` gap driven by viral-Reel "Active Contacts" overages & slow billing support; migration to `n8n`/Make/flat-rate tools | **2+ streams** (Trustpilot + Reddit threads; note convenience-sample bias — **not** prevalence estimate) |
| 3 — Contrary evidence | `Zorcha Instagram DM automation issues bugs complaints Reddit Trustpilot India 2025 2026` | `zorcha.com` docs, `trustpilot.com`, `theprint.in`, `reeldrop.io` | Age-restricted Reels block Meta API DM triggers (documented by Zorcha itself); setup friction; regional slang intent misses; Trustpilot 1★ reviews on gated paid tiers | **2+ streams** (Zorcha official docs + Trustpilot/Reddit; modest review sample size) |
| 3 — Contrary evidence | `Linktree vs Beacons vs Stan Store vs Buffer switching complaints pricing 2025 2026` | `builtbyfoundry.io`, `suprpal.com`, `linke.ro`, `scheduler.social`, `hokai.io` | Linktree Pro 0% fee on newer plans + price-hike frustration; Beacons 9% fee on Free/`$10` (`$30+` 0%); Stan Store `$29/mo` no free tier; Buffer per-channel cost creep | **2+ streams** (multiple comparison/official trackers) |

*Single-source / caveat flags:* Exact Linktree India checkout INR fluctuates with FX/GST; Zorcha Trustpilot sample is modest (no claim of market-wide share); Reddit/Trustpilot threads reflect **vocal dissatisfied users (selection bias)**, not random-sample churn rates.

---

## 4. Matched Job Benchmarks (Separated by Customer Job)

| Job Category | Tool / Alternative | Region / Billing / Limits | Setup & Delivery Evidence | Where Unool Wins / Loses |
| --- | --- | --- | --- | --- |
| **IG Enquiry Handling** | **Zorcha** (Direct India rival) | India · `₹0` basic (15k AI) / `₹799/mo` yr (`₹1,199` mo) · official Meta API | Documented + Trustpilot 4.0–4.6★ | **Unool Loses Today:** `instagram_business_manage_messages` NOT approved; +25% annual price; no Sheets/CRM sync. *Potential win post-approval:* Hinglish voice notes + flat pricing |
| **IG Enquiry Handling** | **ManyChat** (Direct global rival) | Global USD · `$29/mo` yr (`$39` mo) for 2,500 active contacts + overages | Documented + G2 4.5★ / TP 2.1★ | **Unool Opportunity:** Flat fee avoids viral-Reel overage shocks — *blocked until Meta approval + live quota enforcement* |
| **IG Enquiry Handling** | **Meta Business Suite** (Native free) | Free · manual Saved Replies, 1× Instant Reply, static FAQs, desktop-only rules | Documented (Meta Help) | **Unool Wins (post-approval):** Comment→DM, story replies, multi-turn Q&A, voice notes — none supported natively |
| **Multi-Channel Publishing** | **Buffer** (Direct) | Global USD · Free 3 ch · `$5–$6/ch/mo` | Documented (official) | **Unool Loses Today:** Live dashboard shows `All 27` / 7 `"Needs reconnect"` + ghost tiles; partial-failure masking (now fixed on branch CQ-08, not deployed); Reddit/Pinterest pending |
| **Multi-Channel Publishing** | **Metricool** (Direct) | Global USD · Free 1 brand · `$20/mo` yr (5 brands) | Documented | **Unool Loses Today:** Less mature analytics parity until Explore insights ships cleanly |
| **Bio Link / Presence** | **Linktree Pro** (Direct) | India `~₹500–₹740/mo` · Global `$14–$17/mo` · 0% Linktree fee (new plans) | Documented + trackers | **Unool Loses on Price/Trust** for pure link lists (`₹999` vs `₹500–₹740`); **Wins** on 24 studio templates + integrated IG/publishing bundle *when live* |
| **Bio Link / Presence** | **Beacons / Stan Store** (Adjacent) | Beacons `$0/$10` (9% fee), `$30+` (0%) · Stan `$29/mo` (0%, no free tier) | Documented | **Unool Wins** vs Beacons 9% fee once sales scale; **Loses** to Stan Store's proven checkout UX (no verified GMV on Unool yet) |

*Timing note:* Competitor setup timings are marked **unknown** (not measured directly in this session; zero invented timings).

---

## 5. Adversarial Rival-Reviewer Challenge (`ce404fe8-1638-42f6-8be1-62add77cad71`)

- **Strongest Rival Conclusion:** *"Unool is not currently an Instagram DM-automation challenger priced above Zorcha — it is a half-authorized, over-promised publishing dashboard attempting to charge a 25% annual premium (`₹999/mo` vs. Zorcha's `₹799/mo`) for a flagship DM/voice-triage wedge it cannot legally execute in production."*
- **4 Disconfirming Points Raised:**
  1. `instagram_business_manage_messages` & `pages_manage_engagement` are **NOT approved** (Dec 18 screenshot), and `instagram_business_manage_comments` / `pages_read_engagement` statuses are missing from the screenshot crop.
  2. Zorcha underprices Unool by 25% annually with official Meta partner status; Zorcha's real complaints are age-restricted Reels, AI credit depletion, and gated CRM/Sheets sync — **not** proven to be `"Check DM"` tone annoyance.
  3. Live `unool.co/dashboard` displays `All 27 | Connected 1 | Not connected 26` with ghost tiles (`Dribbble`, `Whop`) & `"Needs reconnect"` noise — severe deploy drift & credibility damage.
  4. Zero cohort/CAC/GMV data + previously unguarded billing/LLM costs (note: CQ-06/CQ-07/CQ-08/CQ-09 are **now fixed on `council/2026-12-26-audit-and-fixes`**, but **NOT deployed to production** and **Meta approval remains external**).

---

## 6. Resulting Decisions Triggered by Research

1. **Hold ALL paid Meta ads & `₹99` DM-automation launch push** until Meta approves `instagram_business_manage_messages` (and `instagram_business_manage_comments` / `pages_read_engagement` are verified in portal).
2. **Immediately update production deploy roadmap** to replace the live `All 27` dashboard with the clean `15`-adapter branch build (zero ghost `Dribbble`/`Whop` tiles) and shadow `Pinterest` (sandbox) + `Reddit` (pending commercial approval).
3. **Add Sheets/CRM export & age-restricted Reel clear error messaging** to the post-approval backlog — directly addressing Zorcha's verified user complaints instead of relying solely on "Anti-Check DM" messaging.
4. **Preserve pricing hypothesis (`₹999/mo` annual, `₹1,199/mo` mo) strictly as a provisional test**, paired with a cheaper alternative (`₹799/mo` or narrower Starter) for `Exp-3` once Meta approves DM messaging.
