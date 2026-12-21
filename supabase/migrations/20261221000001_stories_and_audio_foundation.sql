-- ============================================================================
-- Migration: 20261221000001_stories_and_audio_foundation.sql
-- Purpose:
--   1. Create story_media_assets (source, audio, sticker, rendered outputs)
--   2. Create story_drafts (multi-destination Story drafts & reusable templates)
--   3. Create story_slides (versioned editable layer documents + audio config)
--   4. Create story_publish_jobs (idempotent per-slide, per-destination tracking)
--   5. Enable strict workspace-scoped RLS using private.is_workspace_member()
--   6. Seed feature flags: stories_enabled=true, instagram_audio_api_enabled=false
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── 1. story_media_assets ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.story_media_assets (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('source', 'audio', 'sticker', 'rendered')),
  r2_key TEXT NOT NULL,
  url TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (file_size_bytes >= 0),
  width INT CHECK (width IS NULL OR width > 0),
  height INT CHECK (height IS NULL OR height > 0),
  duration_seconds NUMERIC(8,2) CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  license_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  rights_confirmed_at TIMESTAMPTZ,
  rights_confirmed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_story_media_assets_workspace
  ON public.story_media_assets (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_story_media_assets_workspace_kind
  ON public.story_media_assets (workspace_id, kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_story_media_assets_expires
  ON public.story_media_assets (expires_at)
  WHERE expires_at IS NOT NULL;

-- ── 2. story_drafts ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.story_drafts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT 'Untitled Story',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN (
      'draft',
      'rendering',
      'ready',
      'scheduled',
      'publishing',
      'published',
      'partially_published',
      'failed',
      'manual_required'
    )
  ),
  selected_destinations JSONB NOT NULL DEFAULT '[]'::jsonb,
  brand_style JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_post_id UUID REFERENCES public.posts(id) ON DELETE SET NULL,
  scheduled_at TIMESTAMPTZ,
  qstash_message_id TEXT,
  is_template BOOLEAN NOT NULL DEFAULT false,
  template_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_story_drafts_workspace
  ON public.story_drafts (workspace_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_story_drafts_workspace_templates
  ON public.story_drafts (workspace_id, is_template, updated_at DESC)
  WHERE is_template = true;

CREATE INDEX IF NOT EXISTS idx_story_drafts_due_scheduled
  ON public.story_drafts (scheduled_at)
  WHERE status = 'scheduled';

CREATE INDEX IF NOT EXISTS idx_story_drafts_source_post
  ON public.story_drafts (source_post_id)
  WHERE source_post_id IS NOT NULL;

-- ── 3. story_slides ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.story_slides (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  story_draft_id UUID NOT NULL REFERENCES public.story_drafts(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  order_index INT NOT NULL DEFAULT 0 CHECK (order_index >= 0),
  source_media_asset_id UUID REFERENCES public.story_media_assets(id) ON DELETE SET NULL,
  source_media_url TEXT,
  source_media_type TEXT NOT NULL DEFAULT 'none' CHECK (source_media_type IN ('image', 'video', 'none')),
  canvas_width INT NOT NULL DEFAULT 1080 CHECK (canvas_width > 0),
  canvas_height INT NOT NULL DEFAULT 1920 CHECK (canvas_height > 0),
  aspect_ratio TEXT NOT NULL DEFAULT '9:16',
  background_color TEXT NOT NULL DEFAULT '#14110F',
  background_treatment JSONB NOT NULL DEFAULT '{}'::jsonb,
  media_transform JSONB NOT NULL DEFAULT '{}'::jsonb,
  duration_seconds NUMERIC(6,2) NOT NULL DEFAULT 5.00 CHECK (duration_seconds > 0 AND duration_seconds <= 60),
  transition JSONB NOT NULL DEFAULT '{"type":"none","durationMs":300}'::jsonb,
  schema_version INT NOT NULL DEFAULT 1,
  layers JSONB NOT NULL DEFAULT '[]'::jsonb,
  audio_config JSONB,
  rendered_asset_id UUID REFERENCES public.story_media_assets(id) ON DELETE SET NULL,
  rendered_url TEXT,
  rendered_mime_type TEXT,
  render_status TEXT NOT NULL DEFAULT 'idle' CHECK (render_status IN ('idle', 'rendering', 'ready', 'failed')),
  render_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_story_slides_draft_order
  ON public.story_slides (story_draft_id, order_index ASC);

CREATE INDEX IF NOT EXISTS idx_story_slides_workspace
  ON public.story_slides (workspace_id);

CREATE INDEX IF NOT EXISTS idx_story_slides_source_asset
  ON public.story_slides (source_media_asset_id)
  WHERE source_media_asset_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_story_slides_rendered_asset
  ON public.story_slides (rendered_asset_id)
  WHERE rendered_asset_id IS NOT NULL;

-- ── 4. story_publish_jobs ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.story_publish_jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  story_draft_id UUID NOT NULL REFERENCES public.story_drafts(id) ON DELETE CASCADE,
  story_slide_id UUID NOT NULL REFERENCES public.story_slides(id) ON DELETE CASCADE,
  destination TEXT NOT NULL CHECK (destination IN ('instagram_story', 'facebook_story')),
  platform_connection_id UUID REFERENCES public.platform_connections(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'queued', 'publishing', 'published', 'failed', 'manual_required', 'cancelled')
  ),
  idempotency_key TEXT NOT NULL UNIQUE,
  scheduled_at TIMESTAMPTZ,
  qstash_message_id TEXT,
  attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  platform_media_id TEXT,
  platform_permalink TEXT,
  response_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_code TEXT,
  error_message TEXT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_story_publish_jobs_draft
  ON public.story_publish_jobs (story_draft_id, destination, status);

CREATE INDEX IF NOT EXISTS idx_story_publish_jobs_workspace
  ON public.story_publish_jobs (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_story_publish_jobs_slide
  ON public.story_publish_jobs (story_slide_id);

CREATE INDEX IF NOT EXISTS idx_story_publish_jobs_connection
  ON public.story_publish_jobs (platform_connection_id)
  WHERE platform_connection_id IS NOT NULL;

-- ── 5. Row Level Security (strict workspace isolation) ───────────────────────
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'story_media_assets',
    'story_drafts',
    'story_slides',
    'story_publish_jobs'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', tbl);

    EXECUTE format('DROP POLICY IF EXISTS "Service role full access %s" ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "Service role full access %s" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
      tbl, tbl
    );

    EXECUTE format('DROP POLICY IF EXISTS "Workspace members access %s" ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "Workspace members access %s" ON public.%I FOR ALL TO authenticated USING (private.is_workspace_member(workspace_id)) WITH CHECK (private.is_workspace_member(workspace_id))',
      tbl, tbl
    );
  END LOOP;
END $$;

-- ── 6. Seed feature flags safely ─────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.admin_feature_flags') IS NOT NULL THEN
    INSERT INTO public.admin_feature_flags (flag_key, flag_value, updated_by, updated_at)
    VALUES
      ('stories_enabled', true, 'migration:20261221000001', now()),
      ('instagram_audio_api_enabled', false, 'migration:20261221000001', now())
    ON CONFLICT (flag_key) DO NOTHING;
  END IF;
END $$;
