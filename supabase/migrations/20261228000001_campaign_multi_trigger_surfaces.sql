-- =============================================================================
-- Migration: Multi-select Trigger Surfaces on instagram_campaigns
-- Date: 2026-12-28
-- Safety: 100% additive (IF NOT EXISTS), backfills from trigger_surface.
-- =============================================================================

ALTER TABLE IF EXISTS public.instagram_campaigns
  ADD COLUMN IF NOT EXISTS trigger_surfaces text[] NOT NULL DEFAULT ARRAY['comment']::text[];

-- Backfill existing campaigns whose trigger_surfaces wasn't populated yet
UPDATE public.instagram_campaigns
SET trigger_surfaces = ARRAY[trigger_surface]
WHERE trigger_surfaces IS NULL
   OR cardinality(trigger_surfaces) = 0
   OR (cardinality(trigger_surfaces) = 1 AND trigger_surfaces[1] = 'comment' AND trigger_surface <> 'comment');

DO $$
BEGIN
  IF to_regclass('public.instagram_campaigns') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM pg_constraint
       WHERE conname = 'instagram_campaigns_trigger_surfaces_check'
         AND conrelid = 'public.instagram_campaigns'::regclass
     ) THEN
    ALTER TABLE public.instagram_campaigns
      ADD CONSTRAINT instagram_campaigns_trigger_surfaces_check
      CHECK (
        cardinality(trigger_surfaces) >= 1
        AND trigger_surfaces <@ ARRAY[
          'comment',
          'story_reply',
          'story_mention',
          'live_comment',
          'dm_keyword',
          'ad_referral',
          'reel_share',
          'post_share'
        ]::text[]
      );
  END IF;

  IF to_regclass('public.instagram_campaigns') IS NOT NULL THEN
    ALTER TABLE public.instagram_campaigns
      DROP CONSTRAINT IF EXISTS instagram_campaigns_trigger_surface_check;
    ALTER TABLE public.instagram_campaigns
      ADD CONSTRAINT instagram_campaigns_trigger_surface_check
      CHECK (
        trigger_surface IN (
          'comment',
          'story_reply',
          'story_mention',
          'live_comment',
          'dm_keyword',
          'ad_referral',
          'reel_share',
          'post_share'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_ig_campaigns_ws_surfaces
  ON public.instagram_campaigns USING gin (trigger_surfaces)
  WHERE is_active = true;
