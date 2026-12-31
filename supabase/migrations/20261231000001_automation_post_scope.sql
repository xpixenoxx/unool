-- Migration: Add per-post automation scope (all posts vs selected posts)
-- across Instagram, Facebook, and Threads automation config tables.

-- 1. Instagram automation config
ALTER TABLE public.instagram_automation_config
  ADD COLUMN IF NOT EXISTS post_scope TEXT NOT NULL DEFAULT 'all'
    CHECK (post_scope IN ('all', 'selected')),
  ADD COLUMN IF NOT EXISTS selected_post_ids TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.instagram_automation_config ENABLE ROW LEVEL SECURITY;

-- 2. Facebook automation config
DO $$
BEGIN
  IF to_regclass('public.facebook_automation_config') IS NOT NULL THEN
    ALTER TABLE public.facebook_automation_config
      ADD COLUMN IF NOT EXISTS post_scope TEXT NOT NULL DEFAULT 'all'
        CHECK (post_scope IN ('all', 'selected')),
      ADD COLUMN IF NOT EXISTS selected_post_ids TEXT[] NOT NULL DEFAULT '{}';

    ALTER TABLE public.facebook_automation_config ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;

-- 3. Threads automation config
DO $$
BEGIN
  IF to_regclass('public.threads_automation_config') IS NOT NULL THEN
    ALTER TABLE public.threads_automation_config
      ADD COLUMN IF NOT EXISTS post_scope TEXT NOT NULL DEFAULT 'all'
        CHECK (post_scope IN ('all', 'selected')),
      ADD COLUMN IF NOT EXISTS selected_post_ids TEXT[] NOT NULL DEFAULT '{}';

    ALTER TABLE public.threads_automation_config ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;
