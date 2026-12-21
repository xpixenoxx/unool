-- =============================================================================
-- Migration: Signal 2.0 — Account Metrics Snapshots, External Native Media Posts,
--            AI Explore Insights Cache & Daily Snapshot pg_cron Schedule
-- Date: 2026-12-21
-- Safety: 100% additive (IF NOT EXISTS), zero destructive changes, dual RLS.
-- =============================================================================

-- 1. account_metrics_snapshots — Daily account-level follower & reach history
CREATE TABLE IF NOT EXISTS public.account_metrics_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  platform_connection_id uuid NOT NULL REFERENCES public.platform_connections(id) ON DELETE CASCADE,
  platform text NOT NULL,
  snapshot_date date NOT NULL,
  followers_count integer NOT NULL DEFAULT 0,
  follows_count integer,
  media_count integer,
  followers_gained integer NOT NULL DEFAULT 0,
  followers_lost integer NOT NULL DEFAULT 0,
  net_followers integer NOT NULL DEFAULT 0,
  reach integer NOT NULL DEFAULT 0,
  views integer NOT NULL DEFAULT 0,
  profile_views integer NOT NULL DEFAULT 0,
  accounts_engaged integer NOT NULL DEFAULT 0,
  website_clicks integer NOT NULL DEFAULT 0,
  total_interactions integer NOT NULL DEFAULT 0,
  demographics jsonb NOT NULL DEFAULT '{}'::jsonb,
  raw_metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform_connection_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_account_snapshots_ws_date
  ON public.account_metrics_snapshots (workspace_id, snapshot_date DESC, platform);

-- 2. external_media_posts — Native posts published outside Unool (NEVER consumes posts quota)
CREATE TABLE IF NOT EXISTS public.external_media_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  platform_connection_id uuid NOT NULL REFERENCES public.platform_connections(id) ON DELETE CASCADE,
  platform text NOT NULL,
  platform_post_id text NOT NULL,
  media_type text,
  caption text NOT NULL DEFAULT '',
  permalink text,
  thumbnail_url text,
  published_at timestamptz NOT NULL,
  hook_type text,
  hook_score integer,
  word_count integer,
  content_format text,
  engagement jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform_connection_id, platform_post_id)
);

CREATE INDEX IF NOT EXISTS idx_external_media_ws_published
  ON public.external_media_posts (workspace_id, published_at DESC, platform);

-- 3. signal_ai_insights_cache — Grounded AI Explore Insights briefing cache
CREATE TABLE IF NOT EXISTS public.signal_ai_insights_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  cache_key text NOT NULL,
  range text NOT NULL,
  platform text NOT NULL DEFAULT 'all',
  data_hash text NOT NULL,
  analysis jsonb NOT NULL,
  model text,
  generated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, cache_key)
);

CREATE INDEX IF NOT EXISTS idx_signal_ai_cache_ws_expires
  ON public.signal_ai_insights_cache (workspace_id, expires_at DESC);

-- 4. Row-Level Security (Dual: Workspace Owner + Active Members)
ALTER TABLE public.account_metrics_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_media_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_ai_insights_cache ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl text;
BEGIN
  FOR tbl IN
    SELECT unnest(ARRAY[
      'account_metrics_snapshots',
      'external_media_posts',
      'signal_ai_insights_cache'
    ])
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_workspace_access', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (
         workspace_id IN (
           SELECT id FROM public.workspaces WHERE owner_id = auth.uid()
           UNION
           SELECT workspace_id FROM public.workspace_members WHERE user_id = auth.uid() AND COALESCE(status, ''active'') = ''active''
         )
       ) WITH CHECK (
         workspace_id IN (
           SELECT id FROM public.workspaces WHERE owner_id = auth.uid()
           UNION
           SELECT workspace_id FROM public.workspace_members WHERE user_id = auth.uid() AND COALESCE(status, ''active'') = ''active''
         )
       )',
      tbl || '_workspace_access',
      tbl
    );
  END LOOP;
END $$;

-- 5. Daily pg_cron job: analytics-daily-snapshots (01:30 UTC daily)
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
    RAISE NOTICE 'Skipping analytics-daily-snapshots pg_cron schedule: pg_cron or pg_net not enabled';
    RETURN;
  END IF;

  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE NOTICE 'Skipping analytics-daily-snapshots pg_cron schedule: vault.decrypted_secrets unavailable';
    RETURN;
  END IF;

  SELECT decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets
   WHERE name = 'cron_secret'
   ORDER BY created_at DESC
   LIMIT 1;

  IF v_secret IS NULL OR length(trim(v_secret)) = 0 THEN
    RAISE NOTICE 'Skipping analytics-daily-snapshots pg_cron schedule: Vault secret cron_secret not set';
    RETURN;
  END IF;

  SELECT jobid INTO v_existing_job_id FROM cron.job WHERE jobname = 'analytics-daily-snapshots' LIMIT 1;
  IF v_existing_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing_job_id);
  END IF;

  PERFORM cron.schedule(
    'analytics-daily-snapshots',
    '30 1 * * *',
    format(
      'SELECT net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'', ''application/json'', ''Authorization'', %L), body := ''{}''::jsonb) AS request_id;',
      'https://unool.co/api/cron/analytics-snapshots',
      'Bearer ' || v_secret
    )
  );
END $$;
