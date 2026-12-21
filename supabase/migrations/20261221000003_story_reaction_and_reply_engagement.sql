-- Additive migration: per-story reaction & context-aware story reply configuration
-- Also adds an index to quickly match inbound Instagram Story webhook reply_to.story.id
-- to the published Unool story draft/slide context.

ALTER TABLE public.story_drafts
  ADD COLUMN IF NOT EXISTS engagement_config JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_story_publish_jobs_workspace_platform_media
  ON public.story_publish_jobs (workspace_id, platform_media_id)
  WHERE platform_media_id IS NOT NULL;
