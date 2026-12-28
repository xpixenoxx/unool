-- =============================================================================
-- Migration: Add post_share (Shared Post DM) to instagram_campaigns checks
-- Date: 2026-12-28
-- Safety: 100% idempotent — ensures trigger_surfaces exists and both CHECK
--         constraints allow 'post_share' alongside 'reel_share'.
-- =============================================================================

ALTER TABLE IF EXISTS public.instagram_campaigns
  ADD COLUMN IF NOT EXISTS trigger_surfaces text[] NOT NULL DEFAULT ARRAY['comment']::text[];

DO $$
BEGIN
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

    ALTER TABLE public.instagram_campaigns
      DROP CONSTRAINT IF EXISTS instagram_campaigns_trigger_surfaces_check;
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
END $$;
