import { describe, expect, it } from 'vitest';
import {
  MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH,
  normalizeCustomCommentTemplates,
  normalizeCustomCommentTemplatesConfig,
  padCustomCommentTemplates,
  pickRandomCustomCommentTemplate,
  shouldUseCustomCommentTemplate,
} from '../customCommentTemplates';

describe('customCommentTemplates', () => {
  it('normalizeCustomCommentTemplates trims, strips control chars, drops blanks, caps at 3 and 300 chars', () => {
    const longText = 'A'.repeat(MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH + 50);
    const result = normalizeCustomCommentTemplates([
      '  Hello\u0000 world!  ',
      '   ',
      longText,
      'Third reply',
      'Fourth ignored',
    ]);

    expect(result).toHaveLength(3);
    expect(result[0]).toBe('Hello world!');
    expect(result[1]).toHaveLength(MAX_CUSTOM_COMMENT_TEMPLATE_LENGTH);
    expect(result[2]).toBe('Third reply');
  });

  it('padCustomCommentTemplates preserves slot positions across 3 fields', () => {
    expect(padCustomCommentTemplates(['One', '', 'Three'])).toEqual(['One', '', 'Three']);
    expect(padCustomCommentTemplates(undefined)).toEqual(['', '', '']);
  });

  it('normalizeCustomCommentTemplatesConfig supports snake_case and camelCase', () => {
    expect(
      normalizeCustomCommentTemplatesConfig({
        custom_comment_replies_enabled: true,
        custom_comment_reply_templates: ['A', 'B'],
      })
    ).toEqual({ enabled: true, templates: ['A', 'B'] });

    expect(
      normalizeCustomCommentTemplatesConfig({
        customCommentRepliesEnabled: true,
        customCommentReplyTemplates: ['C'],
      })
    ).toEqual({ enabled: true, templates: ['C'] });
  });

  it('shouldUseCustomCommentTemplate allows only positive & link_request when enabled with templates and intent active', () => {
    const base = {
      customCommentRepliesEnabled: true,
      customCommentReplyTemplates: ['Reply 1'],
      autoReplyPositive: true,
      autoReplyLinkRequests: true,
    };

    expect(shouldUseCustomCommentTemplate({ ...base, classification: 'positive' })).toBe(true);
    expect(shouldUseCustomCommentTemplate({ ...base, classification: 'link_request' })).toBe(true);

    // Other classifications stay AI-handled / flagged
    expect(shouldUseCustomCommentTemplate({ ...base, classification: 'question' })).toBe(false);
    expect(shouldUseCustomCommentTemplate({ ...base, classification: 'purchase_intent' })).toBe(false);
    expect(shouldUseCustomCommentTemplate({ ...base, classification: 'negative' })).toBe(false);
    expect(shouldUseCustomCommentTemplate({ ...base, classification: 'spam' })).toBe(false);
    expect(shouldUseCustomCommentTemplate({ ...base, classification: 'harmful' })).toBe(false);

    // Disabled toggle or empty templates
    expect(
      shouldUseCustomCommentTemplate({ ...base, classification: 'positive', customCommentRepliesEnabled: false })
    ).toBe(false);
    expect(
      shouldUseCustomCommentTemplate({ ...base, classification: 'positive', customCommentReplyTemplates: ['   '] })
    ).toBe(false);

    // Respects corresponding intent toggle
    expect(
      shouldUseCustomCommentTemplate({ ...base, classification: 'positive', autoReplyPositive: false })
    ).toBe(false);
    expect(
      shouldUseCustomCommentTemplate({ ...base, classification: 'link_request', autoReplyLinkRequests: false })
    ).toBe(false);
  });

  it('pickRandomCustomCommentTemplate avoids immediately repeating recentReplies[0] when >=2 templates exist', () => {
    expect(pickRandomCustomCommentTemplate([])).toBeNull();
    expect(pickRandomCustomCommentTemplate(['Only one'])).toBe('Only one');

    const pool = ['Template One', 'Template Two'];
    for (let i = 0; i < 20; i += 1) {
      expect(pickRandomCustomCommentTemplate(pool, ['template   one'])).toBe('Template Two');
    }
  });
});
