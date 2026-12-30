-- =============================================================================
-- Migration: Unool Discord AI Community Management Engine
-- Date: 2026-12-28
-- Safety: 100% additive / idempotent (IF NOT EXISTS, safe pg_cron/vault guards).
-- Security: Every table enforces workspace_id + guild_id tenant isolation with
--           RLS using (SELECT auth.uid()) per Supabase best practices.
-- Note: Uses PostgreSQL native tsvector + GIN indexes (no pgvector dependency).
-- =============================================================================

-- 1. Server-level Discord AI Configuration
CREATE TABLE IF NOT EXISTS public.discord_ai_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  guild_name TEXT,
  enabled BOOLEAN NOT NULL DEFAULT false,
  operating_mode TEXT NOT NULL DEFAULT 'suggestion'
    CHECK (operating_mode IN ('auto', 'suggestion', 'monitoring')),
  confidence_threshold NUMERIC(4,3) NOT NULL DEFAULT 0.720
    CHECK (confidence_threshold >= 0.000 AND confidence_threshold <= 1.000),

  -- Source A: Community Identity & Preferences
  community_name TEXT NOT NULL DEFAULT '',
  community_purpose TEXT NOT NULL DEFAULT '',
  community_category TEXT NOT NULL DEFAULT 'General'
    CHECK (community_category IN ('Gaming', 'Developer', 'Education', 'Business', 'Product', 'General', 'Other')),
  community_description TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'helpful and friendly',
  communication_style TEXT NOT NULL DEFAULT 'balanced'
    CHECK (communication_style IN ('casual', 'balanced', 'professional')),
  response_language TEXT NOT NULL DEFAULT 'English',
  response_length TEXT NOT NULL DEFAULT 'short'
    CHECK (response_length IN ('short', 'medium', 'detailed')),
  use_emojis BOOLEAN NOT NULL DEFAULT false,

  -- Community Rules
  allowed_content TEXT NOT NULL DEFAULT '',
  restricted_content TEXT NOT NULL DEFAULT '',
  promotion_policy TEXT NOT NULL DEFAULT '',
  spam_policy TEXT NOT NULL DEFAULT '',
  moderation_instructions TEXT NOT NULL DEFAULT '',

  -- Feature Toggles (9 independent modules)
  auto_reply_enabled BOOLEAN NOT NULL DEFAULT true,
  contextual_replies_enabled BOOLEAN NOT NULL DEFAULT true,
  faq_automation_enabled BOOLEAN NOT NULL DEFAULT true,
  moderation_enabled BOOLEAN NOT NULL DEFAULT true,
  conversation_summaries_enabled BOOLEAN NOT NULL DEFAULT true,
  unanswered_detection_enabled BOOLEAN NOT NULL DEFAULT true,
  community_assistant_enabled BOOLEAN NOT NULL DEFAULT true,
  onboarding_enabled BOOLEAN NOT NULL DEFAULT false,
  moderator_assistant_enabled BOOLEAN NOT NULL DEFAULT true,

  -- Safety, Confidence & Rate Limits
  low_confidence_behavior TEXT NOT NULL DEFAULT 'clarify'
    CHECK (low_confidence_behavior IN ('clarify', 'suggest_channel', 'escalate', 'silent')),
  support_channel_id TEXT,
  auto_delete_high_severity BOOLEAN NOT NULL DEFAULT false,
  human_takeover_minutes INTEGER NOT NULL DEFAULT 30
    CHECK (human_takeover_minutes >= 0 AND human_takeover_minutes <= 1440),
  unanswered_wait_minutes INTEGER NOT NULL DEFAULT 30
    CHECK (unanswered_wait_minutes >= 5 AND unanswered_wait_minutes <= 1440),
  context_window_messages INTEGER NOT NULL DEFAULT 12
    CHECK (context_window_messages >= 3 AND context_window_messages <= 40),
  max_replies_per_hour_server INTEGER NOT NULL DEFAULT 30
    CHECK (max_replies_per_hour_server >= 1 AND max_replies_per_hour_server <= 200),
  max_replies_per_hour_channel INTEGER NOT NULL DEFAULT 12
    CHECK (max_replies_per_hour_channel >= 1 AND max_replies_per_hour_channel <= 100),

  -- Onboarding Configuration
  welcome_channel_id TEXT,
  welcome_message_template TEXT NOT NULL DEFAULT '',
  recommended_channels JSONB NOT NULL DEFAULT '[]'::jsonb,
  onboarding_links JSONB NOT NULL DEFAULT '[]'::jsonb,

  -- Model override (optional, uses Unool default AI provider if null)
  ai_model TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_discord_ai_configs_ws_guild UNIQUE (workspace_id, guild_id)
);

CREATE INDEX IF NOT EXISTS idx_discord_ai_configs_enabled
  ON public.discord_ai_configs (workspace_id, guild_id)
  WHERE enabled = true;

-- 2. Channel-level Discord AI Configuration & Sync Cursor
CREATE TABLE IF NOT EXISTS public.discord_channel_ai_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  channel_name TEXT,
  connection_id UUID REFERENCES public.platform_connections(id) ON DELETE SET NULL,
  ai_enabled BOOLEAN NOT NULL DEFAULT false,
  context_authorized BOOLEAN NOT NULL DEFAULT false,
  operating_mode TEXT
    CHECK (operating_mode IS NULL OR operating_mode IN ('auto', 'suggestion', 'monitoring')),
  enabled_features JSONB NOT NULL DEFAULT '{}'::jsonb,
  channel_instructions TEXT NOT NULL DEFAULT '',
  authorized_context_sources JSONB NOT NULL DEFAULT '["messages", "pins", "faqs", "knowledge"]'::jsonb,
  last_processed_message_id TEXT,
  last_synced_at TIMESTAMPTZ,
  human_takeover_until TIMESTAMPTZ,
  human_takeover_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_discord_channel_ai_configs_ws_guild_ch UNIQUE (workspace_id, guild_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_discord_channel_ai_configs_lookup
  ON public.discord_channel_ai_configs (workspace_id, guild_id, ai_enabled, context_authorized);

-- 3. Administrator-curated FAQs (with native PostgreSQL full-text search)
CREATE TABLE IF NOT EXISTS public.discord_faqs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  keywords TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  source_url TEXT,
  category TEXT NOT NULL DEFAULT 'General',
  enabled BOOLEAN NOT NULL DEFAULT true,
  verified BOOLEAN NOT NULL DEFAULT true,
  usage_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(question, '') || ' ' || coalesce(answer, '') || ' ' || coalesce(category, ''))
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_discord_faqs_ws_guild_enabled
  ON public.discord_faqs (workspace_id, guild_id)
  WHERE enabled = true;

CREATE INDEX IF NOT EXISTS idx_discord_faqs_search_vector
  ON public.discord_faqs USING GIN (search_vector);

-- 4. External & Pinned Knowledge Sources
CREATE TABLE IF NOT EXISTS public.discord_knowledge_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL
    CHECK (source_type IN ('url', 'document', 'faq_doc', 'guide', 'pinned_messages')),
  source_url TEXT,
  channel_id TEXT,
  raw_content TEXT,
  content_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'indexing', 'indexed', 'failed')),
  chunk_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_indexed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_discord_knowledge_sources_ws_guild
  ON public.discord_knowledge_sources (workspace_id, guild_id, created_at DESC);

-- 5. Knowledge Chunks for Tenant-Isolated RAG (tsvector + GIN)
CREATE TABLE IF NOT EXISTS public.discord_knowledge_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id UUID NOT NULL REFERENCES public.discord_knowledge_sources(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  search_vector TSVECTOR GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(content, ''))
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_discord_knowledge_chunks_ws_guild
  ON public.discord_knowledge_chunks (workspace_id, guild_id, source_id);

CREATE INDEX IF NOT EXISTS idx_discord_knowledge_chunks_search_vector
  ON public.discord_knowledge_chunks USING GIN (search_vector);

-- 6. Idempotent Processing Audit Logs
CREATE TABLE IF NOT EXISTS public.discord_ai_processing_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  discord_message_id TEXT NOT NULL,
  author_id TEXT,
  author_username TEXT,
  message_excerpt TEXT,
  processing_status TEXT NOT NULL DEFAULT 'received'
    CHECK (processing_status IN ('received', 'skipped', 'classified', 'processed', 'failed')),
  skip_reason TEXT,
  detected_intent TEXT,
  classification JSONB NOT NULL DEFAULT '{}'::jsonb,
  selected_action TEXT,
  confidence NUMERIC(4,3),
  model_used TEXT,
  latency_ms INTEGER,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_discord_ai_processing_logs_msg UNIQUE (workspace_id, discord_message_id)
);

CREATE INDEX IF NOT EXISTS idx_discord_ai_proc_logs_ws_guild_time
  ON public.discord_ai_processing_logs (workspace_id, guild_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_discord_ai_proc_logs_rate_limit
  ON public.discord_ai_processing_logs (workspace_id, guild_id, channel_id, selected_action, created_at DESC);

-- 7. AI Responses & Suggestions Queue
CREATE TABLE IF NOT EXISTS public.discord_ai_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  connection_id UUID REFERENCES public.platform_connections(id) ON DELETE SET NULL,
  discord_message_id TEXT NOT NULL,
  author_id TEXT,
  author_username TEXT,
  original_message TEXT NOT NULL DEFAULT '',
  message_jump_url TEXT,
  response_type TEXT NOT NULL DEFAULT 'auto_reply'
    CHECK (response_type IN ('auto_reply', 'contextual_reply', 'faq_answer', 'assistant_answer', 'onboarding_welcome', 'clarification', 'escalation')),
  generated_response TEXT NOT NULL,
  edited_response TEXT,
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence NUMERIC(4,3),
  grounding_score NUMERIC(4,3),
  safety_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'auto_published', 'approved_published', 'rejected', 'dismissed', 'failed', 'monitoring_only')),
  published_message_id TEXT,
  model_used TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_discord_ai_responses_msg UNIQUE (workspace_id, discord_message_id)
);

CREATE INDEX IF NOT EXISTS idx_discord_ai_responses_ws_guild_status
  ON public.discord_ai_responses (workspace_id, guild_id, approval_status, created_at DESC);

-- 8. AI Moderation Review Queue
CREATE TABLE IF NOT EXISTS public.discord_moderation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  connection_id UUID REFERENCES public.platform_connections(id) ON DELETE SET NULL,
  discord_message_id TEXT NOT NULL,
  author_id TEXT,
  author_username TEXT,
  original_message TEXT NOT NULL DEFAULT '',
  message_jump_url TEXT,
  violation_category TEXT NOT NULL
    CHECK (violation_category IN (
      'spam', 'repeated_messages', 'harassment', 'abusive_language',
      'hate_speech', 'suspicious_link', 'scam_attempt',
      'unwanted_self_promotion', 'advertising_violation', 'custom_rule_violation'
    )),
  severity TEXT NOT NULL DEFAULT 'medium'
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  matched_rule TEXT,
  ai_explanation TEXT NOT NULL DEFAULT '',
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  suggested_action TEXT NOT NULL DEFAULT 'flag_for_review'
    CHECK (suggested_action IN ('flag_for_review', 'notify_moderators', 'suggested_warning', 'suggest_delete', 'auto_deleted', 'escalate')),
  suggested_warning TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'approved_deleted', 'rejected', 'dismissed', 'resolved')),
  moderator_decision TEXT,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_discord_moderation_events_msg_cat UNIQUE (workspace_id, discord_message_id, violation_category)
);

CREATE INDEX IF NOT EXISTS idx_discord_mod_events_ws_guild_status
  ON public.discord_moderation_events (workspace_id, guild_id, review_status, severity, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_discord_mod_events_channel_time
  ON public.discord_moderation_events (workspace_id, guild_id, channel_id, created_at DESC);

-- 9. Unanswered Questions Tracker
CREATE TABLE IF NOT EXISTS public.discord_unanswered_questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  connection_id UUID REFERENCES public.platform_connections(id) ON DELETE SET NULL,
  discord_message_id TEXT NOT NULL,
  author_id TEXT,
  author_username TEXT,
  question_text TEXT NOT NULL,
  question_summary TEXT,
  message_jump_url TEXT,
  asked_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_response'
    CHECK (status IN (
      'awaiting_response', 'suggested_available', 'answered_by_community',
      'answered_by_ai', 'escalated', 'resolved'
    )),
  suggested_answer TEXT,
  resolved_by_message_id TEXT,
  resolved_by_username TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_discord_unanswered_msg UNIQUE (workspace_id, discord_message_id)
);

CREATE INDEX IF NOT EXISTS idx_discord_unanswered_ws_guild_status
  ON public.discord_unanswered_questions (workspace_id, guild_id, status, asked_at DESC);

-- 10. Community Intelligence Insights (Summaries, Digests, Trending, Moderator Reports)
CREATE TABLE IF NOT EXISTS public.discord_community_insights (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  channel_id TEXT,
  insight_type TEXT NOT NULL
    CHECK (insight_type IN ('channel_summary', 'daily_digest', 'trending_topics', 'moderator_report', 'recurring_issues')),
  period_label TEXT NOT NULL DEFAULT '24h',
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  structured_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  message_count INTEGER NOT NULL DEFAULT 0,
  model_used TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_discord_insights_ws_guild_type
  ON public.discord_community_insights (workspace_id, guild_id, insight_type, created_at DESC);

-- 11. Member AI Opt-Outs (preserves moderation & security controls)
CREATE TABLE IF NOT EXISTS public.discord_member_opt_outs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  guild_id TEXT NOT NULL,
  discord_user_id TEXT NOT NULL,
  discord_username TEXT,
  reason TEXT,
  opted_out_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_discord_opt_outs_ws_guild_user UNIQUE (workspace_id, guild_id, discord_user_id)
);

CREATE INDEX IF NOT EXISTS idx_discord_opt_outs_ws_guild
  ON public.discord_member_opt_outs (workspace_id, guild_id);

-- =============================================================================
-- Row-Level Security (RLS) on all 11 tables
-- Uses (SELECT auth.uid()) for single-evaluation planner caching.
-- =============================================================================
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'discord_ai_configs',
    'discord_channel_ai_configs',
    'discord_faqs',
    'discord_knowledge_sources',
    'discord_knowledge_chunks',
    'discord_ai_processing_logs',
    'discord_ai_responses',
    'discord_moderation_events',
    'discord_unanswered_questions',
    'discord_community_insights',
    'discord_member_opt_outs'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);

    EXECUTE format('DROP POLICY IF EXISTS "service_role_full_access_%s" ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "service_role_full_access_%s" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);',
      tbl, tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS "workspace_members_%s" ON public.%I;', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "workspace_members_%s" ON public.%I FOR ALL TO authenticated ' ||
      'USING (workspace_id IN (SELECT workspace_id FROM public.workspace_members WHERE user_id = (SELECT auth.uid()))) ' ||
      'WITH CHECK (workspace_id IN (SELECT workspace_id FROM public.workspace_members WHERE user_id = (SELECT auth.uid())));',
      tbl, tbl
    );
  END LOOP;
END $$;

-- =============================================================================
-- Optional pg_cron schedule: discord-ai-sync (every 5 minutes)
-- Safe guard mirrors 20261227000001_daily_wins_digest_pg_cron.sql
-- =============================================================================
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
    RAISE NOTICE 'Skipping discord-ai-sync pg_cron schedule: pg_cron or pg_net not enabled';
    RETURN;
  END IF;

  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE NOTICE 'Skipping discord-ai-sync pg_cron schedule: vault.decrypted_secrets unavailable';
    RETURN;
  END IF;

  SELECT decrypted_secret
    INTO v_secret
    FROM vault.decrypted_secrets
   WHERE name = 'cron_secret'
   ORDER BY created_at DESC
   LIMIT 1;

  IF v_secret IS NULL OR length(trim(v_secret)) = 0 THEN
    RAISE NOTICE 'Skipping discord-ai-sync pg_cron schedule: Vault secret cron_secret not set';
    RETURN;
  END IF;

  SELECT jobid INTO v_existing_job_id FROM cron.job WHERE jobname = 'discord-ai-sync' LIMIT 1;
  IF v_existing_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing_job_id);
  END IF;

  PERFORM cron.schedule(
    'discord-ai-sync',
    '*/5 * * * *',
    format(
      'SELECT net.http_post(url := %L, headers := jsonb_build_object(''Content-Type'', ''application/json'', ''Authorization'', %L), body := ''{}''::jsonb, timeout_milliseconds := 55000) AS request_id;',
      'https://unool.co/api/cron/discord-ai-sync',
      'Bearer ' || v_secret
    )
  );
END $$;
