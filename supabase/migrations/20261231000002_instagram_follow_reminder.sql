-- Add Soft Follow Reminder controls to Instagram automation config.
-- Unlike require_follow_for_dm (Force-Follow), follow_reminder_enabled delivers
-- the requested link immediately and displays a non-blocking, dismissible
-- follow reminder (popup modal on Unool links + one-time closeable DM reminder
-- for non-followers).
-- Existing RLS policies on public.instagram_automation_config remain enforced.

ALTER TABLE public.instagram_automation_config
  ADD COLUMN IF NOT EXISTS follow_reminder_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS follow_reminder_message TEXT;
