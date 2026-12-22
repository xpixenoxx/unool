-- Additive migration: multilingual conversational preferences on existing
-- instagram_automation_config table (no new tables required).

ALTER TABLE public.instagram_automation_config
  ADD COLUMN IF NOT EXISTS response_language TEXT NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS response_style TEXT NOT NULL DEFAULT 'natural_code_mixed',
  ADD COLUMN IF NOT EXISTS writing_script TEXT NOT NULL DEFAULT 'match_customer';
