---
name: security-scanners
description: >-
  Run automated open-source security scanners on Unool: TruffleHog (verified
  secret detection), Trivy (dependency CVEs, lockfiles, and IaC/config
  misconfigurations), Semgrep (SAST rules for TypeScript, Next.js, React, and
  SQL), and NVIDIA SkillSpector (AI skill and MCP supply-chain scanner). Use
  whenever checking dependencies, scanning for leaked secrets, vetting new
  skills/MCP servers, or running pre-release security gates.
---

# Unool Automated Security Scanners

This skill orchestrates the deterministic CLI scanners configured for Unool in `d:\unool\unool`:

| Tool | Source Repo | Purpose in Unool | npm Script / Command |
| :--- | :--- | :--- | :--- |
| **TruffleHog** | `trufflesecurity/trufflehog` | Git history & working-tree secret leak detection | `npm run security:secrets` |
| **Trivy** | `aquasecurity/trivy` | Dependency CVEs (`package-lock.json`), misconfigs & secrets | `npm run security:deps` |
| **Semgrep** | `semgrep/semgrep` | SAST static analysis for Next.js, TypeScript, React, Node & SQL | `npm run security:sast` |
| **SkillSpector** | `NVIDIA/SkillSpector` | Static security & prompt-injection scanner for `.agents/` & MCP | `npm run security:skills` |
| **Unified Gate** | All available local scanners | Runs the full local security check suite | `npm run security:check` |

## Usage Procedure

1. **Run the unified check** from `d:\unool\unool`:
   ```powershell
   Set-Location d:\unool\unool; npm run security:check
   ```
2. **Skill / MCP Vetting (`skillspector`)**:
   Before keeping any new `.agents/skills/*` or MCP server config, run:
   ```powershell
   $report = skillspector scan "d:\unool\unool\.agents\skills\<skill-name>" --no-llm --format json
   ```
   Follow the `skill-inspector` skill rubric (`APPROVE` / `CAUTION` / `REJECT`) and never pass `--output` to `skillspector` on Windows.
3. **Triage & False Positives**:
   - Do **not** blindly suppress scanner alerts. Trace every `HIGH` / `CRITICAL` alert in source first.
   - For dependency CVEs from Trivy, check reachability in production runtime (`app/`, `lib/`) vs dev-only build tooling before bumping major versions.
   - For secret hits from TruffleHog, treat any real credential hit in `.env*` or git history as an immediate rotation event—never print raw secret values in chat.
