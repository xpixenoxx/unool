import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  INSTAGRAM_FIRST_COMMENT_MAX_CHARS,
  sanitizeInstagramFirstComment,
  validateInstagramFirstComment,
} from '../firstComment';

const mockFetchWithRetry = vi.fn();

vi.mock('@/lib/utils/retry', () => ({
  fetchWithRetry: (...args: unknown[]) => mockFetchWithRetry(...args),
}));

vi.mock('@/lib/platforms/apiVersions', () => ({
  API_VERSIONS: { instagram: 'v21.0' },
}));

describe('Instagram first comment helpers & posting', () => {
  beforeEach(() => {
    mockFetchWithRetry.mockReset();
  });

  it('sanitizes whitespace, blanks, and caps at 2,200 chars', () => {
    expect(sanitizeInstagramFirstComment(undefined)).toBeUndefined();
    expect(sanitizeInstagramFirstComment('   ')).toBeUndefined();
    expect(sanitizeInstagramFirstComment('  Hello IG!  ')).toBe('Hello IG!');

    const over = 'x'.repeat(INSTAGRAM_FIRST_COMMENT_MAX_CHARS + 50);
    expect(sanitizeInstagramFirstComment(over)?.length).toBe(INSTAGRAM_FIRST_COMMENT_MAX_CHARS);
  });

  it('validates comment length', () => {
    expect(validateInstagramFirstComment('')).toBeNull();
    expect(validateInstagramFirstComment('a'.repeat(INSTAGRAM_FIRST_COMMENT_MAX_CHARS))).toBeNull();
    expect(validateInstagramFirstComment('a'.repeat(INSTAGRAM_FIRST_COMMENT_MAX_CHARS + 1))).toContain(
      '2,200'
    );
  });

  it('posts Instagram first comment via Graph API /comments endpoint', async () => {
    mockFetchWithRetry.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: 'comment-123' }),
    });

    const { postFirstComment } = await import('@/lib/platforms/firstComment');
    await postFirstComment('ig-token', 'media-456', 'First comment!', 'instagram');

    expect(mockFetchWithRetry).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetchWithRetry.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.instagram.com/v21.0/media-456/comments');
    expect(init.method).toBe('POST');
    expect(String(init.body)).toContain('message=First+comment%21');
    expect(String(init.body)).toContain('access_token=ig-token');
  });
});
