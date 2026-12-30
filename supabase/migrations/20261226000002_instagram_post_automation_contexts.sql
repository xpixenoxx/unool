-- Post-Specific Context Intelligence for Instagram Comment Automation
-- Each Instagram post or Reel has its own mandatory context before AI comment automation can run.

CREATE TABLE IF NOT EXISTS public.instagram_post_automation_contexts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  social_account_id UUID REFERENCES public.platform_connections(id) ON DELETE SET NULL,
  platform TEXT NOT NULL DEFAULT 'instagram' CHECK (platform = 'instagram'),
  platform_media_id TEXT NOT NULL,
  post_context TEXT NOT NULL DEFAULT '',
  automation_enabled BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_ig_post_context_workspace_media UNIQUE (workspace_id, platform_media_id),
  CONSTRAINT chk_ig_post_context_required_when_enabled
    CHECK (automation_enabled = false OR length(btrim(post_context)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_ig_post_contexts_workspace_enabled
  ON public.instagram_post_automation_contexts (workspace_id, platform_media_id)
  WHERE automation_enabled = true;

CREATE INDEX IF NOT EXISTS idx_ig_post_contexts_workspace_updated
  ON public.instagram_post_automation_contexts (workspace_id, updated_at DESC);

ALTER TABLE public.instagram_post_automation_contexts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_full_access_ig_post_contexts" ON public.instagram_post_automation_contexts;
CREATE POLICY "service_role_full_access_ig_post_contexts"
  ON public.instagram_post_automation_contexts FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "workspace_members_ig_post_contexts" ON public.instagram_post_automation_contexts;
CREATE POLICY "workspace_members_ig_post_contexts"
  ON public.instagram_post_automation_contexts FOR ALL
  TO authenticated
  USING (
    workspace_id IN (
      SELECT workspace_id FROM public.workspace_members WHERE user_id = auth.uid()
    )
  )
  WITH CHECK (
    workspace_id IN (
      SELECT workspace_id FROM public.workspace_members WHERE user_id = auth.uid()
    )
  );
