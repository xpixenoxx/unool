export const POST_CONTEXT_REQUIRED_ERROR =
  'Context is required for reliable AI-generated replies. Please provide post context before enabling automation.';

export const POST_CONTEXT_LABEL = 'Post Context (Optional)';

export const POST_CONTEXT_DESCRIPTION =
  'Optional: describe what this post or Reel is about (product details, features, services, pricing, or announcements). When provided, the AI refers to this context first when replying; if left blank, comment automation works normally using the post caption and your brand settings.';

export const POST_CONTEXT_PLACEHOLDER =
  'Example: This Reel demonstrates our electric juicer. It supports apples, oranges, and carrots. It features cold-press technology, a separate pulp container, and easy cleaning. Our product is priced at ₹3,499 and comes with a one-year warranty.';

export const MAX_POST_CONTEXT_LENGTH = 4000;

export interface PostAutomationContextRecord {
  id: string;
  workspace_id: string;
  user_id: string;
  social_account_id: string | null;
  platform: 'instagram';
  platform_media_id: string;
  post_context: string;
  automation_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export function normalizePostContext(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  return raw.trim();
}

export function validatePostContextForAutomation(
  postContext: string | null | undefined,
  automationEnabled: boolean
):
  | { valid: true; trimmedContext: string }
  | { valid: false; error: string } {
  const trimmedContext = normalizePostContext(postContext);

  if (trimmedContext.length > MAX_POST_CONTEXT_LENGTH) {
    return {
      valid: false,
      error: `Post context must be ${MAX_POST_CONTEXT_LENGTH} characters or fewer.`,
    };
  }

  if (automationEnabled && trimmedContext.length === 0) {
    return {
      valid: false,
      error: POST_CONTEXT_REQUIRED_ERROR,
    };
  }

  return {
    valid: true,
    trimmedContext,
  };
}
