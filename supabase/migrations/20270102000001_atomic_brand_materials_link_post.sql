-- =============================================================================
-- Migration: Atomic Brand & Materials Linked Post Append RPC
-- Eliminates parallel publish race conditions when Instagram, Facebook, and
-- Threads finish publishing simultaneously and attach their platformPostId to
-- the same brand_materials_pages row's theme.linked_posts JSONB array.
-- Safety: 100% additive, row-locked per workspace, service_role only.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.append_brand_materials_linked_post(
  p_workspace_id uuid,
  p_slug text,
  p_media_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_slug text;
  v_clean_media_id text;
  v_page_id uuid;
  v_theme jsonb;
  v_existing jsonb;
  v_already_linked boolean;
BEGIN
  v_clean_slug := regexp_replace(
    regexp_replace(lower(btrim(COALESCE(p_slug, ''))), '^/+', ''),
    '[^a-z0-9\-_]',
    '',
    'g'
  );
  v_clean_media_id := btrim(COALESCE(p_media_id, ''));

  IF p_workspace_id IS NULL OR v_clean_slug = '' OR v_clean_media_id = '' THEN
    RETURN false;
  END IF;

  SELECT id, COALESCE(theme, '{}'::jsonb)
  INTO v_page_id, v_theme
  FROM public.brand_materials_pages
  WHERE workspace_id = p_workspace_id
    AND slug = v_clean_slug
  LIMIT 1
  FOR UPDATE;

  IF v_page_id IS NULL THEN
    RETURN false;
  END IF;

  v_existing := CASE
    WHEN jsonb_typeof(v_theme->'linked_posts') = 'array' THEN v_theme->'linked_posts'
    ELSE '[]'::jsonb
  END;

  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_existing) AS elem
    WHERE (jsonb_typeof(elem) = 'string' AND btrim(elem #>> '{}') = v_clean_media_id)
       OR (jsonb_typeof(elem) = 'object' AND btrim(COALESCE(elem->>'id', '')) = v_clean_media_id)
  ) INTO v_already_linked;

  IF v_already_linked THEN
    RETURN true;
  END IF;

  UPDATE public.brand_materials_pages
  SET theme = jsonb_set(
        v_theme,
        '{linked_posts}',
        jsonb_build_array(v_clean_media_id) || v_existing,
        true
      ),
      updated_at = now()
  WHERE id = v_page_id
    AND workspace_id = p_workspace_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.append_brand_materials_linked_post(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_brand_materials_linked_post(uuid, text, text) TO service_role;
