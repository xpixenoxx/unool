-- Add optional per-platform metadata JSONB column to post_variants
-- Used initially for Pinterest Pin options (boardId, boardSectionId, title, link, altText, coverImageUrl)
ALTER TABLE post_variants
  ADD COLUMN IF NOT EXISTS platform_metadata JSONB;
