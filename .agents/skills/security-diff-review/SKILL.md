---
name: security-diff-review
description: >-
  Focused, high-signal security review of pending branch, commit, or PR diffs
  adapted from anthropics/claude-code-security-review. Use automatically before
  merging or shipping code changes touching auth, OAuth callbacks, webhooks,
  payments (Cashfree), Supabase RLS/migrations, API routes, AI prompts/tools,
  or Cloudflare Worker entrypoints, or whenever asked to review changes for
  security bugs.
---

# Security Diff Review (Branch / PR / Working Tree)

Adapted from `anthropics/claude-code-security-review` for Antigravity and tailored for Unool (Next.js 15 / Vinext Cloudflare Workers / Supabase / Upstash Redis / Cashfree PG / AI SDK).

## Objective

Identify **high-confidence (>80% exploitability)** security vulnerabilities newly introduced or exposed by the current diff. Minimize false positives and avoid style/theoretical noise.

## Step 1 — Gather Diff & Context

Run read-only git inspection inside `d:\unool\unool`:

1. `git status --short`
2. `git diff --name-only HEAD` (or `git diff --name-only main...HEAD` when reviewing a branch)
3. Read full diff and surrounding file context (callers, auth helpers in `lib/auth/`, middleware, RLS policies in `supabase/migrations/`).

## Step 2 — High-Priority Categories for Unool

Examine changed files across these trust boundaries:

1. **Authentication, Session & Tenant Isolation (`lib/auth/`, `app/api/`, Supabase)**
   - Missing user/workspace ownership check on API routes or server actions (IDOR / cross-workspace read or write).
   - Unsafe use of `SUPABASE_SERVICE_ROLE_KEY` bypassing Row-Level Security without explicit `user_id` / `workspace_id` filtering.
   - OAuth callback state/CSRF validation bypasses (`app/api/auth/platform/callback/`), open redirects, or token leakage in URLs/logs.
2. **Webhooks, Payments & External Callbacks (Cashfree, Upstash QStash, Social Platforms)**
   - Missing or non-constant-time webhook signature / timestamp verification.
   - Replay or price/plan tampering in checkout, coupon, or billing flows.
3. **Input Validation, Injection & SSRF**
   - SQL injection in raw `pg` queries or unsafe `.or()` / RPC interpolation.
   - SSRF where attacker-controlled input controls host/protocol on server-side `fetch`.
   - Stored/reflected XSS via `dangerouslySetInnerHTML`, unvalidated `javascript:`/`data:` URLs, or unsanitized SVG/HTML uploads to S3/R2.
4. **Secrets & Sensitive Data Exposure**
   - Leaking server secrets (`SUPABASE_SERVICE_ROLE_KEY`, `ENCRYPTION_KEY`, OAuth tokens, Cashfree keys) into `NEXT_PUBLIC_*`, RSC props, API responses, or plaintext logs.
   - Missing encryption at rest when storing third-party platform OAuth tokens.

## Step 3 — Strict False-Positive Filtering (Subagent Verification)

For multiple candidate findings, launch parallel `research` subagents (`invoke_subagent`) to independently try to **disprove** each candidate against these precedents:

- **Exclude** generic DoS/rate-limiting/CPU concerns unless directly requested.
- **Exclude** React JSX expressions that do **not** use `dangerouslySetInnerHTML` or unsafe `href`/`src` schemes.
- **Exclude** missing permission checks in client-only UI components when the backing server route/RLS enforces authorization.
- **Exclude** environment variables or CLI flags requiring attacker control over server deployment configuration.
- **Exclude** test-only fixtures and markdown documentation files.
- Keep only findings with **confidence >= 8/10** and a concrete attacker -> boundary -> impact path.

## Step 4 — Output Format

For each verified finding, output:

```markdown
### [HIGH | MEDIUM] <Category>: `<path/to/file.ts>:<line>` (Confidence: X/10)
- **Boundary Crossed**: <attacker principal -> missing control -> impacted resource>
- **Exploit Scenario**: <concrete request/input sequence>
- **Minimal Fix**: <exact repository-relative code/SQL fix>
```

If no findings survive confidence >= 8/10 filtering, state clearly which changed trust boundaries were checked and confirm no high-confidence vulnerabilities were introduced.
