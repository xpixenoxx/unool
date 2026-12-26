# 10 — Candidate-Level Skill Audit, Security Scan & Installation Manifest (`PROMPT12`)

> Every named repository from Section 2 (20 repos) **plus** the 2 new `PROMPT12` references (`ankush-poonia007/CoFoundr` and `petrkindlmann/qa-skills`) were inspected at pinned revisions. All third-party skill candidates passed through **`skillspector scan <dir> --no-llm --format json`** (BOM-free Windows capture) AND manual semantic source review per `d:\unool\GEMINI.md` and `.agents/skills/skill-inspector/SKILL.md` before project-local installation. Zero global installs and zero untrusted repository scripts were executed.

---

## 1. Summary of Newly Installed Project-Local Skills

| Skill Name | Upstream Repo & Pinned SHA | License | SkillSpector Score / Rec | Semantic Verdict | Local Path | Discovery Verified | Exercised In |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `mint-revenue-shark` | `voyager67/SharkTank` @ `1f6a5db94d7b` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/mint-revenue-shark/SKILL.md` | Yes (`2437 B`) | Step 6 — Shark 1 subagent |
| `magnet-customer-shark` | `voyager67/SharkTank` @ `1f6a5db94d7b` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/magnet-customer-shark/SKILL.md` | Yes (`2432 B`) | Step 6 — Shark 2 subagent |
| `ledger-numbers-shark` | `voyager67/SharkTank` @ `1f6a5db94d7b` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/ledger-numbers-shark/SKILL.md` | Yes (`2663 B`) | Step 6 — Shark 3 subagent |
| `razor-competition-shark` | `voyager67/SharkTank` @ `1f6a5db94d7b` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/razor-competition-shark/SKILL.md` | Yes (`2701 B`) | Step 6 — Shark 4 subagent |
| `forge-founder-shark` | `voyager67/SharkTank` @ `1f6a5db94d7b` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/forge-founder-shark/SKILL.md` | Yes (`2563 B`) | Step 6 — Shark 5 subagent |
| `the-sharks` | `voyager67/SharkTank` @ `1f6a5db94d7b` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/the-sharks/SKILL.md` | Yes (`7018 B`) | Step 6 — SharkTank orchestrator rules |
| `api-testing` | `petrkindlmann/qa-skills` @ `8dc687df5fe2` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/api-testing/SKILL.md` | Yes (`15006 B`) | Step 3 — CQ-06/CQ-08 API contract tests |
| `risk-based-testing` | `petrkindlmann/qa-skills` @ `8dc687df5fe2` | MIT | `0/100` LOW SAFE (`0` issues) | `APPROVE` | `.agents/skills/risk-based-testing/SKILL.md` | Yes (`21434 B`) | Steps 3–4 — P0/P1 risk prioritization |
| `accessibility-testing` | `petrkindlmann/qa-skills` @ `8dc687df5fe2` | MIT | `10/100` LOW SAFE (`2` MEDIUM `RP1` prose warnings, `0` HIGH/CRITICAL) | `APPROVE` *(guardrail: always use pinned local `@playwright/test`)* | `.agents/skills/accessibility-testing/SKILL.md` | Yes (`18850 B`) | Step 4 — Playwright + axe-core WCAG checks |

> **Flagged & Kept Reference-Only:** `playwright-automation` (`petrkindlmann/qa-skills` @ `8dc687df5fe2`) scored `34/100` MEDIUM CAUTION (`1` benign `AS2` prose example documenting `.mcp.json` snippet + `12` `RP1` unpinned `npx playwright` doc references). Per `skill-inspector` discipline, it was **not** installed and no `@playwright/mcp@latest` or `init-agents` generator was run. Existing `@playwright/test@1.61.1` + `e2e/public-smoke.spec.ts` + `accessibility-testing` cover Unool's needs.

---

## 2. Full 22-Repository Candidate-Level Disposition Table

| # | Repository | Pinned Ref / Status | License | Candidate(s) Inspected | Disposition | Reason / Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `voyager67/SharkTank` | `main @ 1f6a5db94d7b` | MIT | `mint-revenue-shark`, `magnet-customer-shark`, `ledger-numbers-shark`, `razor-competition-shark`, `forge-founder-shark`, `the-sharks` | **installed and exercised** | All 6 scored `0/100` SAFE on SkillSpector; complements local `startup-pitch-sharks` with explicit `FACT/ESTIMATE/ASSUMPTION/UNKNOWN` ledger & per-Shark pass/fail tests |
| 2 | `Pikaswelt/antigravity-subagents` | `main @ 9ceaa4fa74ce` | MIT | `api-craftsman`, `security-auditor`, `test-sentinel`, `ui-ux-stylist`, generator scripts | **out of scope / duplicate** | Agent generator explicitly excluded by `PROMPT12`; role briefs duplicate native `research` subagents & existing `security-*`/`qa-skills` |
| 3 | `msitarzewski/agency-agents` | `main @ 687985bce193` | MIT | `design-persona-walkthrough.md`, `marketing-agentic-search-optimizer.md`, `integrations/antigravity/` | **reference only** | High-star brief library; Antigravity integration is markdown conversion, no distinct runtime capability needed |
| 4 | `Norbert-Brett/gemini-founder-skill` | HTTP `404 Not Found` (GitHub API) | Unknown | Entire repo | **blocked** | Repository returned `404 Not Found` on 2026-12-26; cannot inspect license, source, or safety |
| 5 | `github/spec-kit` | Inspected in `prompt11` | MIT | Spec→task→acceptance-test templates | **reference only** | Reused directly inside `00-execution-ledger.md` Change Queue |
| 6 | `LinkStackOrg/LinkStack` | Inspected in `prompt11` | **AGPL-3.0** | Link-in-bio PHP app | **incompatible** | Wrong runtime stack (PHP/Laravel) & AGPL-3.0 copyleft |
| 7 | `gitroomhq/postiz-app` | Inspected in `prompt11` | **AGPL-3.0** | Publishing UX & adapter failure states | **reference only** | Benchmarked patterns only; zero AGPL code copied |
| 8 | `dubinc/dub.link` | Inspected in `prompt11` | **AGPL-3.0** (core) | Link attribution & analytics UX | **reference only** | Benchmarked attribution design; zero AGPL code copied |
| 9 | `reactive-resume/reactive-resume` | Inspected in `prompt11` | MIT | Profile portability/export UX | **reference only** | Not core IG-DM launch wedge |
| 10 | `TypeCellOS/BlockNote` | Inspected in `prompt11` | MPL-2.0 / GPL-3.0 XL | Rich-text editor package | **out of scope** | Editor is not the DM-closing bottleneck |
| 11 | `PostHog/posthog` | Existing integration | MIT core | `lib/analytics/posthog.ts` | **already present** | Hardened in CQ-03 (`2fda84e`) with activation events & URL sanitization |
| 12 | `microsoft/playwright` | `@playwright/test@1.61.1` | Apache-2.0 | E2E browser runner | **already present** | Exercised in Step 4 (`e2e/public-smoke.spec.ts`) |
| 13 | `dequelabs/axe-core` | `@axe-core/playwright@4.14.1` | MPL-2.0 | WCAG 2.0/2.2 AA runner | **installed and exercised** | Installed in `2fda84e`; exercised in Step 4 |
| 14 | `GoogleChrome/lighthouse-ci` | `@lhci/cli@0.16.1` | Apache-2.0 | Perf/CWV regression CLI | **already present** | Present in `package.json` (`npm run lhci`) |
| 15 | `grafana/k6` | `C:\Program Files\k6\k6.exe` | AGPL-3.0 CLI | Local smoke load runner | **already present** | Exercised in Step 4 (`k6/local-smoke.js` against `localhost:3000` only) |
| 16 | `semgrep/semgrep` | Not in local PATH | LGPL-2.1 | SAST ruleset | **blocked (local PATH)** | Absent in local Windows shell; CI workflow retains SAST config |
| 17 | `aquasecurity/trivy` | Local WinGet binary | Apache-2.0 | Dependency CVE scanner | **already present** | Exercised in Step 3 (`--cache-dir D:\unool\.cache\trivy`) |
| 18 | `promptfoo/promptfoo` | Inspected in `prompt11` | MIT | AI prompt eval harness | **out of scope (Phase 2)** | `commentIntentEngine.test.ts` (28 tests) covers Phase 1; trial Phase 2 on real Hinglish transcripts |
| 19 | `confident-ai/deepeval` | Inspected in `prompt11` | Apache-2.0 | Python LLM eval suite | **incompatible** | Python-only runtime |
| 20 | `HypothesisWorks/hypothesis` | `fast-check@5.0.1` (TS equiv.) | MPL-2.0 / MIT (`fast-check`) | Property-based fuzz testing | **installed and exercised** | Installed in `2fda84e`; expanded to `brandMaterialsAccess.test.ts` in CQ-08 |
| 21 | `ankush-poonia007/CoFoundr` | `main @ e501c30101b2` | MIT | `backend/app/agents/{main_agent,graph,rag_agent,recommendation_agent,web_search_agent}.py` | **incompatible / reference only** | Full Python 3.11 + FastAPI + LangGraph + ChromaDB standalone app (0 stars, last pushed 2026-07-07, no native Agent Skill `SKILL.md` format); architecture pattern noted as reference only |
| 22 | `petrkindlmann/qa-skills` | `main @ 8dc687df5fe2` (379 stars) | MIT | `api-testing`, `risk-based-testing`, `accessibility-testing`, `playwright-automation` (+46 other QA skills) | **installed and exercised** *(3)* / **reference only** *(1)* / **out of scope** *(46)* | `api-testing` (`0/100`), `risk-based-testing` (`0/100`), `accessibility-testing` (`10/100`) installed & verified; `playwright-automation` (`34/100` CAUTION) kept reference-only; remaining 46 skills (Cypress, Appium, SAP, Selenium, etc.) out of scope for Unool's Next.js/Vitest/Playwright stack |

---

## 3. Existing Pre-Installed Unool Skills (Reused Untouched)

`gravitas`, `gravitas-highstakes`, `gravitas-python`, `gravitas-typescript`, `migrate-to-vinext`, `security-audit`, `security-diff-review`, `security-scanners`, `skill-inspector`, `startup-pitch-sharks`.

---

## 4. Rollback Commands (Project-Local Only)

To remove all 9 skills installed in this session without touching any pre-existing skill:

```powershell
$added = @(
  'mint-revenue-shark',
  'magnet-customer-shark',
  'ledger-numbers-shark',
  'razor-competition-shark',
  'forge-founder-shark',
  'the-sharks',
  'api-testing',
  'risk-based-testing',
  'accessibility-testing'
)
foreach ($s in $added) {
  Remove-Item -Recurse -Force "d:\unool\unool\.agents\skills\$s" -ErrorAction SilentlyContinue
}
```

Raw SkillSpector JSON reports saved locally under `D:\unool\.cache\tmp\skillspector-reports\` (outside git repo).
