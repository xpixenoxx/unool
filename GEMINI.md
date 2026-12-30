# Unool Automatic Security & Agent Rules

Unool (`d:\unool\unool`) is in a production hardening and growth phase (Next.js 15 / React 19 / Vinext Cloudflare Workers / Supabase / Upstash Redis / Cashfree PG / AI SDK). Always enforce these rules automatically without waiting to be asked:

## 1. Automatic Skill Routing

- **Security Diff Review (`security-diff-review`)**: Automatically load and apply `.agents/skills/security-diff-review/SKILL.md` whenever reviewing, finishing, or preparing to commit/deploy changes touching:
  - Authentication, sessions, or OAuth callbacks (`lib/auth/**`, `app/signin/**`, `app/api/auth/**`)
  - Payments, coupons, billing, or webhooks (`cashfree`, `qstash`, `app/api/**/webhook*`)
  - Database schema, migrations, or Row-Level Security (`supabase/migrations/**`, `*.sql` — also load `supabase-postgres-best-practices`)
  - AI prompts, tool-calling routes, or external URL fetchers (`@ai-sdk/*`, server `fetch`)
  - Cloudflare Worker config or secrets (`wrangler*`, `vite.config.ts`, `.env*`)
- **Deep Codebase / Subsystem Security Audit (`security-audit`)**: Load `.agents/skills/security-audit/SKILL.md` (`cloudflare/security-audit-skill`) in **Guidance mode** for targeted security design questions and **Full audit mode** when asked for an audit, pen-test, or comprehensive security review.
- **Skill & MCP Supply-Chain Gate (`skill-inspector`)**: Before installing, enabling, or executing any new third-party skill (`SKILL.md`), repo automation, or MCP server, load `.agents/skills/skill-inspector/SKILL.md` and scan it with `skillspector scan <path> --no-llm --format json` (never pass `--output` on Windows). Reject on `REJECT` verdict.
- **Automated CLI Scanners (`security-scanners`)**: Load `.agents/skills/security-scanners/SKILL.md` and run `npm run security:check` inside `d:\unool\unool` after dependency updates (`package.json` / `package-lock.json`), secret/config refactors, or pre-release verification.

## 2. Hard Security Invariants for Unool

1. **Zero Secret Exposure**: Never read and echo raw secret values from `.env.local` or `.env.cloudflare.json` into chat, logs, tests, or client bundles (`NEXT_PUBLIC_*`).
2. **RLS & Service-Role Discipline**: Every new Supabase table in `supabase/migrations/` must enable Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) with explicit tenant/user policies. Any server code using `SUPABASE_SERVICE_ROLE_KEY` must explicitly scope queries by verified `user_id` or `workspace_id`.
3. **Webhook & Callback Integrity**: Every inbound webhook (Cashfree, QStash, social platforms) must verify cryptographic signatures before parsing business state, and every OAuth callback must validate `state` and constrain redirect targets to same-origin relative paths.
