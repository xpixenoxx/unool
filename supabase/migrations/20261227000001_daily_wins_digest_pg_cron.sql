-- =============================================================================
-- Migration: Morning "While You Slept" Daily Wins Digest — Indexes & pg_cron
-- Date: 2026-12-27
-- Safety: 100% additive / idempotent (IF NOT EXISTS, safe pg_cron/vault guards).
-- =============================================================================

-- 1. Partial indexes for fast real-time digest queries
CREATE INDEX IF NOT EXISTS idx_ig_auto_config_daily_digest_enabled
  ON public.instagram_automation_config (workspace_id)
  WHERE enabled = true AND daily_digest_enabled = true;

CREATE INDEX IF NOT EXISTS idx_ws_contacts_ws_last_dm_at
  ON public.workspace_contacts (workspace_id, last_dm_at DESC)
  WHERE last_dm_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ws_contacts_ws_consent_at
  ON public.workspace_contacts (workspace_id, consent_at DESC)
  WHERE consent_at IS NOT NULL;

-- 2. pg_cron job: daily-wins-digest (every 30 minutes to support half-hour IANA timezones e.g. Asia/Kolkata)
DO $$
DECLARE
  v_secret text;
  v_has_cron boolean;
  v_has_net boolean;
  v_existing_job_id bigint;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') INTO v_has_cron;
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') INTO v_has_net;

  IF NOT (v_has_cron AND v_has_net) THEN
    RAISE NOTICE 'Skipping daily-wins-digest pg_cron schedule: pg_cron or pg_net not enabled';
    RETURN;
  END IF;

  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE NOTICE 'Skipping daily-wins-digest pg_cron schedule: vault.decrypted_secrets unavailable';
    RETURN;
  END IF;

  SELECT decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets
   WHERE name = 'cron_secret'
   ORDER BY created_at DESC
   LIMIT 1;

  IF v_secret IS NULL OR length(trim(v_secret)) = 0 THEN
    RAISE NOTICE 'Skipping daily-wins-digest pg_cron schedule: Vault secret cron_secret not set';
    RETURN;
  END IF;

  SELECT jobid INTO v_existing_job_id FROM cron.job WHERE jobname = 'daily-wins-digest' LIMIT 1;
  IF v_existing_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing_job_id);
  END IF;

  PERFORM cron.schedule(
    'daily-wins-digest',
    '*/30 * * * *',
    format(
      'SELECT net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'', ''application/json'', ''Authorization'', %L), body := ''{}''::jsonb, timeout_milliseconds := 55000) AS request_id;',
      'https://unool.co/api/cron/daily-wins-digest',
      'Bearer ' || v_secret
    )
  );
END $$;
