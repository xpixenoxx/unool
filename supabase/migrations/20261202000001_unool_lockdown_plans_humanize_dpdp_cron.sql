-- ============================================================
-- Unool Lockdown Migration (STAGED IN GIT — APPLY AFTER META REVIEW MERGE)
--
-- 1. Anti-"Check DM" Human Starter toggle on instagram_campaigns
-- 2. Soft-delete audit column + partial index on posts
-- 3. Sync public.plans to Starter ('spark') / Growth ('pro') / Agency ('studio')
--    and mark legacy 'creator' grandfathered (is_active = false)
-- 4. Update pg_cron schedules with Vault-backed Authorization Bearer header
--    for publish-scheduled-posts & dpdp-retention-purge
-- ============================================================

-- 1. Campaign humanize_opening toggle (defaults ON)
ALTER TABLE IF EXISTS public.instagram_campaigns
  ADD COLUMN IF NOT EXISTS humanize_opening BOOLEAN NOT NULL DEFAULT true;

-- 2. Immutable deleted_at audit column on posts
ALTER TABLE IF EXISTS public.posts
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_posts_workspace_deleted_at
  ON public.posts (workspace_id, deleted_at)
  WHERE deleted_at IS NOT NULL;

-- 3. Sync plans catalog (INR figures stored in features JSONB in paise; USD in cents)
INSERT INTO public.plans (
  id,
  name,
  description,
  price_monthly_usd,
  price_yearly_usd,
  features,
  limits,
  is_active,
  sort_order,
  created_at,
  updated_at
)
VALUES
  (
    'spark',
    'Starter',
    'Free forever — publish on 2 channels & test real human AI replies.',
    0,
    0,
    '{
      "price_monthly_inr": 0,
      "price_yearly_inr": 0,
      "price_annual_monthly_inr": 0,
      "is_publicly_listed": true,
      "template_count": 5,
      "badge_removal": false,
      "dm_concierge": false,
      "dm_concierge_full": false,
      "lead_scoring": false,
      "follow_to_unlock": true,
      "flightplan_ai": false,
      "first_comment": false,
      "content_humanizer": false,
      "auto_hide_spam": false,
      "csv_export": false,
      "custom_domain": false,
      "white_label": false,
      "api_access": false,
      "approval_workflows": false,
      "priority_support": false,
      "campaigns_engine": true,
      "audience_vault": false,
      "adaptive_ai_voice": false,
      "x_addon": false
    }'::jsonb,
    '{
      "posts_per_month": 15,
      "channels": 2,
      "ai_credits_per_month": 20,
      "ig_comments_per_month": 1000,
      "linkedin_comments_per_month": 0,
      "human_ai_replies_per_month": 30,
      "voice_notes_per_month": 5,
      "team_seats": 1,
      "brand_voices": 0,
      "analytics_retention_days": 30,
      "workspaces": 1,
      "template_count": 5
    }'::jsonb,
    true,
    0,
    NOW(),
    NOW()
  ),
  (
    'pro',
    'Growth',
    'Kill "Check DM" bot spam. Publish everywhere & close in your real voice.',
    1900,
    18000,
    '{
      "price_monthly_inr": 119900,
      "price_yearly_inr": 1198800,
      "price_annual_monthly_inr": 99900,
      "trial_inr": 9900,
      "trial_usd": 100,
      "trial_days": 7,
      "is_publicly_listed": true,
      "template_count": 23,
      "badge_removal": true,
      "dm_concierge": true,
      "dm_concierge_full": true,
      "lead_scoring": true,
      "follow_to_unlock": true,
      "flightplan_ai": true,
      "first_comment": true,
      "content_humanizer": true,
      "auto_hide_spam": true,
      "csv_export": true,
      "custom_domain": true,
      "white_label": false,
      "api_access": false,
      "approval_workflows": false,
      "priority_support": true,
      "campaigns_engine": true,
      "audience_vault": true,
      "adaptive_ai_voice": true,
      "x_addon": false
    }'::jsonb,
    '{
      "posts_per_month": 300,
      "channels": 12,
      "ai_credits_per_month": 150,
      "ig_comments_per_month": -1,
      "linkedin_comments_per_month": 0,
      "human_ai_replies_per_month": 2500,
      "voice_notes_per_month": 150,
      "team_seats": 3,
      "brand_voices": 5,
      "analytics_retention_days": 365,
      "workspaces": 1,
      "template_count": 23
    }'::jsonb,
    true,
    1,
    NOW(),
    NOW()
  ),
  (
    'studio',
    'Agency',
    'Multi-brand command center for agencies managing up to 5 client brands.',
    5900,
    58800,
    '{
      "price_monthly_inr": 499900,
      "price_yearly_inr": 4798800,
      "price_annual_monthly_inr": 399900,
      "is_publicly_listed": true,
      "template_count": 23,
      "badge_removal": true,
      "dm_concierge": true,
      "dm_concierge_full": true,
      "lead_scoring": true,
      "follow_to_unlock": true,
      "flightplan_ai": true,
      "first_comment": true,
      "content_humanizer": true,
      "auto_hide_spam": true,
      "csv_export": true,
      "custom_domain": true,
      "white_label": true,
      "api_access": true,
      "approval_workflows": true,
      "priority_support": true,
      "campaigns_engine": true,
      "audience_vault": true,
      "adaptive_ai_voice": true,
      "x_addon": false
    }'::jsonb,
    '{
      "posts_per_month": 1500,
      "channels": -1,
      "ai_credits_per_month": 600,
      "ig_comments_per_month": -1,
      "linkedin_comments_per_month": 0,
      "human_ai_replies_per_month": 12500,
      "voice_notes_per_month": 750,
      "team_seats": 10,
      "brand_voices": -1,
      "analytics_retention_days": 365,
      "workspaces": 5,
      "template_count": 23
    }'::jsonb,
    true,
    2,
    NOW(),
    NOW()
  ),
  (
    'creator',
    'Creator (Legacy)',
    'Grandfathered legacy tier — hidden from new checkouts.',
    900,
    9000,
    '{
      "price_monthly_inr": 79900,
      "price_yearly_inr": 799000,
      "price_annual_monthly_inr": 66600,
      "is_publicly_listed": false,
      "template_count": 23,
      "badge_removal": true,
      "dm_concierge": true,
      "dm_concierge_full": false,
      "lead_scoring": false,
      "follow_to_unlock": true,
      "flightplan_ai": false,
      "first_comment": false,
      "content_humanizer": false,
      "auto_hide_spam": true,
      "csv_export": false,
      "custom_domain": false,
      "white_label": false,
      "api_access": false,
      "approval_workflows": false,
      "priority_support": false,
      "campaigns_engine": true,
      "audience_vault": true,
      "adaptive_ai_voice": false,
      "x_addon": false
    }'::jsonb,
    '{
      "posts_per_month": -1,
      "channels": 4,
      "ai_credits_per_month": 150,
      "ig_comments_per_month": 500,
      "linkedin_comments_per_month": 0,
      "human_ai_replies_per_month": 250,
      "voice_notes_per_month": 25,
      "team_seats": 1,
      "brand_voices": 1,
      "analytics_retention_days": 90,
      "workspaces": 1,
      "template_count": 23
    }'::jsonb,
    false,
    99,
    NOW(),
    NOW()
  )
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  price_monthly_usd = EXCLUDED.price_monthly_usd,
  price_yearly_usd = EXCLUDED.price_yearly_usd,
  features = EXCLUDED.features,
  limits = EXCLUDED.limits,
  is_active = EXCLUDED.is_active,
  sort_order = EXCLUDED.sort_order,
  updated_at = NOW();

-- 4. Update pg_cron HTTP triggers to authenticate with Vault-backed CRON_SECRET
-- Prerequisite in Production Supabase Dashboard -> Vault: store secret named 'cron_secret'
-- matching Cloudflare Worker CRON_SECRET environment variable.
DO $$
DECLARE
  v_secret TEXT;
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NOT NULL AND to_regclass('cron.job') IS NOT NULL THEN
    SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets
    WHERE name = 'cron_secret'
    LIMIT 1;

    IF v_secret IS NOT NULL AND length(trim(v_secret)) > 0 THEN
      IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'publish-scheduled-posts') THEN
        PERFORM cron.unschedule('publish-scheduled-posts');
      END IF;

      PERFORM cron.schedule(
        'publish-scheduled-posts',
        '*/2 * * * *',
        format(
          $cmd$
          SELECT net.http_get(
            url := 'https://unool.co/api/cron/publish-scheduled',
            headers := jsonb_build_object('Authorization', %L),
            timeout_milliseconds := 30000
          );
          $cmd$,
          'Bearer ' || v_secret
        )
      );

      IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dpdp-retention-purge') THEN
        PERFORM cron.unschedule('dpdp-retention-purge');
      END IF;

      PERFORM cron.schedule(
        'dpdp-retention-purge',
        '0 2 * * *',
        format(
          $cmd$
          SELECT net.http_post(
            url := 'https://unool.co/api/cron/dpdp-retention-purge',
            headers := jsonb_build_object('Authorization', %L),
            timeout_milliseconds := 30000
          );
          $cmd$,
          'Bearer ' || v_secret
        )
      );
    ELSE
      RAISE NOTICE 'Vault secret "cron_secret" not configured yet — skipping pg_cron header rebind.';
    END IF;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron/vault setup skipped cleanly: %', SQLERRM;
END $$;
