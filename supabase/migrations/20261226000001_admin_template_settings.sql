-- Admin-controlled Magic Link (subdomain) profile template visibility & global fallback
-- Single-row settings table with resilient fallback in lib/profile/templateVisibility.ts

CREATE TABLE IF NOT EXISTS public.admin_template_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  enabled_template_ids TEXT[] NOT NULL,
  fallback_template_id TEXT NOT NULL DEFAULT 'lone',
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT admin_template_settings_singleton CHECK (id = 'default'),
  CONSTRAINT admin_template_settings_non_empty CHECK (cardinality(enabled_template_ids) >= 1)
);

ALTER TABLE public.admin_template_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access on admin_template_settings" ON public.admin_template_settings;
DROP POLICY IF EXISTS "Authenticated users can read admin_template_settings" ON public.admin_template_settings;
DROP POLICY IF EXISTS "Anon users can read admin_template_settings" ON public.admin_template_settings;

CREATE POLICY "Service role full access on admin_template_settings"
  ON public.admin_template_settings FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE POLICY "Authenticated users can read admin_template_settings"
  ON public.admin_template_settings FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "Anon users can read admin_template_settings"
  ON public.admin_template_settings FOR SELECT
  TO anon
  USING (true);
