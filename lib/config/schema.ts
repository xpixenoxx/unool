import { z } from 'zod';

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  NEXT_PUBLIC_APP_URL: z.string().url().optional().default('http://localhost:3000'),
  SUPABASE_URL: z.string().url().optional().default('http://localhost:54321'),
  SUPABASE_ANON_KEY: z.string().optional().default('test-anon-key'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default('test-service-key'),
  SUPABASE_PROJECT_ID: z.string().optional().default('local'),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  AI_DEFAULT_MODEL: z.string().default('claude-3-5-haiku-20241022'),
  AI_OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  AI_MAX_TOKENS_PER_REQUEST: z.coerce.number().default(4000),
  AI_DAILY_TOKEN_BUDGET: z.coerce.number().default(50000),
  RATE_LIMIT_AI_PER_MIN: z.coerce.number().default(20),
  RATE_LIMIT_PUBLISH_PER_MIN: z.coerce.number().default(10),
  RATE_LIMIT_AUTH_PER_HOUR: z.coerce.number().default(5),
  // Upstash Redis (for rate limiting, OAuth state, etc.) - use REST API URL from .env.local
  UPSTASH_REDIS_REST_URL: z.string().url().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),

  QSTASH_URL: z.string().url().optional(),
  QSTASH_TOKEN: z.string().optional(),
  QSTASH_CURRENT_SIGNING_KEY: z.string().optional(),
  QSTASH_NEXT_SIGNING_KEY: z.string().optional(),

  MAGIC_LINK_EXPIRY_MINUTES: z.coerce.number().default(15),

  // Resend API Key for magic links
  RESEND_API_KEY: z.string().optional(),

  // Encryption key for token encryption (32-byte base64, required in production)
  ENCRYPTION_KEY: z.string().optional(),
  // Optional pre-derived AES-256 key (base64, 32 bytes) for key version 1 — avoids PBKDF2 CPU cost on Workers Free
  ENCRYPTION_DERIVED_KEY_V1: z.string().optional(),
  ENCRYPTION_KEY_VERSION: z.coerce.number().default(1),

  // Dev auth bypass
  DEV_AUTH_BYPASS: z.coerce.boolean().optional().default(false),
  // Dev mock arc for visual testing (requires DEV_AUTH_BYPASS=true)
  DEV_MOCK_ARC: z.coerce.boolean().optional().default(false),

  // OTP security
  OTP_PEPPER: z.string().optional(),
  RATE_LIMIT_OTP_GEN_PER_HOUR: z.coerce.number().default(5),
  RATE_LIMIT_OTP_VERIFY_PER_15MIN: z.coerce.number().default(10),

  // Sentry
  SENTRY_DSN: z.union([z.string().url(), z.literal('')]).optional(),

  // LinkedIn OAuth
  LINKEDIN_CLIENT_ID: z.string().optional(),
  LINKEDIN_CLIENT_SECRET: z.string().optional(),
  LINKEDIN_REDIRECT_URI: z.string().url().optional(),

  // Threads OAuth
  THREADS_CLIENT_ID: z.string().optional(),
  THREADS_CLIENT_SECRET: z.string().optional(),
  THREADS_REDIRECT_URI: z.string().url().optional(),

  // Facebook OAuth (Meta Graph API)
  FACEBOOK_CLIENT_ID: z.string().optional(),
  FACEBOOK_CLIENT_SECRET: z.string().optional(),
  FACEBOOK_REDIRECT_URI: z.union([z.string().url(), z.literal('')]).optional(),

  // Instagram OAuth
  INSTAGRAM_CLIENT_ID: z.string().optional(),
  INSTAGRAM_CLIENT_SECRET: z.string().optional(),
  INSTAGRAM_REDIRECT_URI: z.string().url().optional(),
  // Optional external rendering worker URL (FFmpeg / Remotion service) for server-side Story rendering
  STORY_RENDER_SERVICE_URL: z.union([z.string().url(), z.literal('')]).optional(),

  // X (Twitter) OAuth
  X_CLIENT_ID: z.string().optional(),
  X_CLIENT_SECRET: z.string().optional(),
  X_REDIRECT_URI: z.string().url().optional(),

  // Pinterest OAuth
  PINTEREST_CLIENT_ID: z.string().optional(),
  PINTEREST_CLIENT_SECRET: z.string().optional(),
  PINTEREST_REDIRECT_URI: z.string().url().optional(),
  PINTEREST_USE_SANDBOX: z.coerce.boolean().default(false),

  // YouTube OAuth
  YOUTUBE_CLIENT_ID: z.string().optional(),
  YOUTUBE_CLIENT_SECRET: z.string().optional(),
  YOUTUBE_REDIRECT_URI: z.string().url().optional(),

  // Reddit OAuth
  REDDIT_CLIENT_ID: z.string().optional(),
  REDDIT_CLIENT_SECRET: z.string().optional(),
  REDDIT_REDIRECT_URI: z.string().url().optional(),
  REDDIT_USER_AGENT: z.string().optional(),
  REDDIT_SUBREDDIT_PUBLISHING_ENABLED: z.coerce.boolean().default(false),
  REDDIT_REMOTE_DELETE_ENABLED: z.coerce.boolean().default(false),
  REDDIT_REPOST_ENABLED: z.coerce.boolean().default(false),
  REDDIT_AI_ANALYSIS_PERMITTED: z.coerce.boolean().default(false),

  // Discord OAuth & AI Interactions
  DISCORD_CLIENT_ID: z.string().optional(),
  DISCORD_CLIENT_SECRET: z.string().optional(),
  DISCORD_REDIRECT_URI: z.string().url().optional(),
  DISCORD_BOT_TOKEN: z.string().optional(),
  DISCORD_PUBLIC_KEY: z.string().optional(),

  // Dribbble OAuth
  DRIBBBLE_CLIENT_ID: z.string().optional(),
  DRIBBBLE_CLIENT_SECRET: z.string().optional(),
  DRIBBBLE_REDIRECT_URI: z.string().url().optional(),

  // Whop OAuth
  WHOP_CLIENT_ID: z.string().optional(),
  WHOP_CLIENT_SECRET: z.string().optional(),
  WHOP_REDIRECT_URI: z.string().url().optional(),

  // Kick OAuth
  KICK_CLIENT_ID: z.string().optional(),
  KICK_CLIENT_SECRET: z.string().optional(),
  KICK_REDIRECT_URI: z.string().url().optional(),

  // MeWe Developer API
  MEWE_CLIENT_ID: z.string().optional(),
  MEWE_APP_ID: z.string().optional(),
  MEWE_API_KEY: z.string().optional(),
  MEWE_CLIENT_SECRET: z.string().optional(),
  MEWE_REDIRECT_URI: z.string().url().optional(),

  // Webhook secrets
  LINKEDIN_WEBHOOK_SECRET: z.string().optional(),
  X_WEBHOOK_SECRET: z.string().optional(),
  // Meta platform webhook secrets — each Meta app has its own App Secret
  INSTAGRAM_WEBHOOK_SECRET: z.string().optional(),   // Instagram app secret (App ID: 1641543683580039)
  FACEBOOK_WEBHOOK_SECRET: z.string().optional(),    // Facebook/main Meta app secret (App ID: 2577316406036871)
  THREADS_WEBHOOK_SECRET: z.string().optional(),     // Threads app secret (App ID: 1669649600933861)
  // Legacy alias — kept for backwards compat, not used directly by code
  META_WEBHOOK_SECRET: z.string().optional(),
  META_WEBHOOK_VERIFY_TOKEN: z.string().optional(),  // Shared verify token for Instagram & Facebook webhook handshake
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: z.string().optional(),

  // Groq API (for AI generation and automation)
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().optional(),
  AI_GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),

  // Security hardening
  ENABLE_HSTS: z.coerce.boolean().default(true),
  CSP_REPORT_URI: z.string().url().optional(),
  ALLOWED_ORIGINS: z.string().optional().default(''),

  // -------------------------------------------------------------------
  // Cloudflare R2 Storage (replaces Supabase Storage)
  // Get these from Cloudflare Dashboard → R2 → Manage R2 API Tokens
  // -------------------------------------------------------------------
  CF_R2_ACCOUNT_ID: z.string().optional(),
  CF_R2_ACCESS_KEY_ID: z.string().optional(),
  CF_R2_SECRET_ACCESS_KEY: z.string().optional(),
  // Default bucket name (used for both post-media and avatars unless overridden)
  CF_R2_BUCKET_NAME: z.string().optional(),
  // Per-bucket overrides (optional)
  CF_R2_MEDIA_BUCKET_NAME: z.string().optional(),
  CF_R2_AVATARS_BUCKET_NAME: z.string().optional(),
  // Public CDN base URLs for R2 (each bucket has a unique URL)
  CF_R2_MEDIA_PUBLIC_URL: z.string().url().optional(),
  CF_R2_AVATARS_PUBLIC_URL: z.string().url().optional(),

  // Cloudflare Custom Hostnames (Cloudflare for SaaS custom domains)
  CLOUDFLARE_ZONE_ID: z.string().optional(),
  CLOUDFLARE_API_TOKEN: z.string().optional(),
  CUSTOM_DOMAIN_CNAME_TARGET: z.string().optional().default('cname.unool.co'),

  // Cloudflare AI Gateway & Edge KV (`unool-ai-gateway` / `unool-edge-kv`)
  CLOUDFLARE_AI_GATEWAY_URL: z.union([z.string().url(), z.literal('')]).optional(),
  CLOUDFLARE_AI_GATEWAY_TOKEN: z.string().optional(),
  CLOUDFLARE_AI_GATEWAY_ID: z.string().optional().default('unool-ai-gateway'),
  CLOUDFLARE_EDGE_KV_ID: z.string().optional().default('8c835d0ac38f4e11af7b1010329119b6'),

  // -------------------------------------------------------------------
  // Cashfree Payment Gateway
  // Sandbox: https://sandbox.cashfree.com/pg
  // Production: https://api.cashfree.com/pg
  // -------------------------------------------------------------------
  CASHFREE_APP_ID: z.string().optional(),
  CASHFREE_SECRET_KEY: z.string().optional(),
  CASHFREE_WEBHOOK_SECRET: z.string().optional(),
  CASHFREE_API_URL: z.string().url().optional().default('https://sandbox.cashfree.com/pg'),
  CASHFREE_MODE: z.enum(['sandbox', 'production']).optional().default('sandbox'),
  CASHFREE_SUBSCRIPTIONS_ENABLED: z.coerce.boolean().optional().default(false),

  // Cron & Telemetry
  CRON_SECRET: z.string().optional(),
  NEXT_PUBLIC_POSTHOG_KEY: z.string().optional(),
  NEXT_PUBLIC_POSTHOG_HOST: z.string().url().optional(),

  // Vercel API (for custom domain management)
  VERCEL_TOKEN: z.string().optional(),
  VERCEL_PROJECT_ID: z.string().optional(),
  VERCEL_TEAM_ID: z.string().optional(),
});

export type Config = z.infer<typeof configSchema>;

// Helper to ignore placeholder values so a stale placeholder in SUPABASE_URL or SUPABASE_ANON_KEY
// never shadows a valid NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY.
function isPlaceholderEnvValue(val: string | undefined): boolean {
  if (!val) return true;
  const v = val.trim();
  return (
    v === '' ||
    v.includes('your-project.supabase.co') ||
    v === 'your-anon-key' ||
    v === 'your-service-role-key' ||
    v === 'your-project-id'
  );
}

export function pickValidEnv(...candidates: Array<string | undefined>): string | undefined {
  for (const c of candidates) {
    if (!isPlaceholderEnvValue(c)) {
      return c!.trim();
    }
  }
  for (const c of candidates) {
    if (c && c.trim().length > 0) {
      return c.trim();
    }
  }
  return undefined;
}

// Pre-process env matching NEXT_PUBLIC vars if server counterparts are missing
// Also map legacy META_* env vars to THREADS_* (env files historically used META_ prefix for Threads OAuth)
function buildConfig(): Config {
  const env = {
    ...process.env,
    SUPABASE_URL: pickValidEnv(process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL),
    SUPABASE_ANON_KEY: pickValidEnv(process.env.SUPABASE_ANON_KEY, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    SUPABASE_SERVICE_ROLE_KEY: pickValidEnv(process.env.SUPABASE_SERVICE_ROLE_KEY),
    // Threads OAuth: support THREADS_*, META_*, and APP_ID variants
    THREADS_CLIENT_ID: process.env.THREADS_CLIENT_ID || process.env.META_CLIENT_ID || process.env.THREADS_APP_ID || process.env.META_APP_ID,
    THREADS_CLIENT_SECRET: process.env.THREADS_CLIENT_SECRET || process.env.META_CLIENT_SECRET || process.env.THREADS_APP_SECRET || process.env.META_APP_SECRET,
    THREADS_REDIRECT_URI: process.env.THREADS_REDIRECT_URI || process.env.META_REDIRECT_URI,
    // Facebook OAuth: support FACEBOOK_CLIENT_ID, FACEBOOK_APP_ID, META_CLIENT_ID, META_APP_ID variants
    FACEBOOK_CLIENT_ID: process.env.FACEBOOK_CLIENT_ID || process.env.FACEBOOK_APP_ID || process.env.META_CLIENT_ID || process.env.META_APP_ID,
    FACEBOOK_CLIENT_SECRET: process.env.FACEBOOK_CLIENT_SECRET || process.env.FACEBOOK_APP_SECRET || process.env.META_CLIENT_SECRET || process.env.META_APP_SECRET,
    FACEBOOK_REDIRECT_URI: process.env.FACEBOOK_REDIRECT_URI || process.env.META_REDIRECT_URI,
    FACEBOOK_WEBHOOK_SECRET: process.env.FACEBOOK_WEBHOOK_SECRET || process.env.META_WEBHOOK_SECRET,
    // Instagram OAuth: support INSTAGRAM_CLIENT_ID, INSTAGRAM_APP_ID, META_CLIENT_ID, META_APP_ID variants
    INSTAGRAM_CLIENT_ID: process.env.INSTAGRAM_CLIENT_ID || process.env.INSTAGRAM_APP_ID || process.env.META_CLIENT_ID || process.env.META_APP_ID,
    INSTAGRAM_CLIENT_SECRET: process.env.INSTAGRAM_CLIENT_SECRET || process.env.INSTAGRAM_APP_SECRET || process.env.META_CLIENT_SECRET || process.env.META_APP_SECRET,
    INSTAGRAM_REDIRECT_URI: process.env.INSTAGRAM_REDIRECT_URI || process.env.META_REDIRECT_URI,
    // Instagram / Meta Webhook: support both INSTAGRAM_* and META_* env var names interchangeably
    META_WEBHOOK_SECRET: process.env.META_WEBHOOK_SECRET || process.env.INSTAGRAM_WEBHOOK_SECRET,
    META_WEBHOOK_VERIFY_TOKEN: process.env.META_WEBHOOK_VERIFY_TOKEN || process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN,
    INSTAGRAM_WEBHOOK_SECRET: process.env.INSTAGRAM_WEBHOOK_SECRET || process.env.META_WEBHOOK_SECRET,
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || process.env.META_WEBHOOK_VERIFY_TOKEN,
  };
  return configSchema.parse(env);
}

export const config: Config = buildConfig();

// Augment NodeJS.ProcessEnv for type safety
declare global {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface ProcessEnv extends Config { }
}