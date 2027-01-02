import { describe, it, expect } from 'vitest';
import { formatPlatformError } from '../utils';

describe('formatPlatformError', () => {
  it('converts raw LinkedIn 422 duplicate post error to human-friendly guidance', () => {
    const rawLinkedInError =
      'LinkedIn publish failed: 422 Unprocessable Entity - {"errorDetailType":"com.linkedin.common.error.BadRequest","message":"com.linkedin.content.common.exception.BadRequestResponseException: Content is a duplicate of urn:li:share:7519277834922758145","errorDetails":{"inputErrors":[{"description":"Duplicate post is detected","input":{},"code":"DUPLICATE_POST"}]},"status":422}';

    const formatted = formatPlatformError(rawLinkedInError);
    expect(formatted).toContain('Duplicate post detected');
    expect(formatted).toContain('LinkedIn does not allow publishing identical content within a short period');
  });

  it('hides app-side token decryption errors from end-user UI', () => {
    const rawDecryptionError = 'Failed to decrypt access token. Please reconnect account.';
    const formatted = formatPlatformError(rawDecryptionError);
    expect(formatted).not.toMatch(/decrypt/i);
    expect(formatted).toContain('Temporary delivery delay while publishing');
  });

  it('hides app-side Pinterest trial/sandbox errors from end-user UI', () => {
    const rawPinterestError =
      'Permission denied (403): {"code":29,"message":"Apps with Trial access may not create Pins in production https://api.pinterest.com - use API Sandbox https://api-sandbox.pinterest.com instead."}';

    const formatted = formatPlatformError(rawPinterestError);
    expect(formatted).not.toMatch(/Trial access|api-sandbox/i);
    expect(formatted).toContain('Temporary delivery delay while publishing to Pinterest');
  });

  it('converts user OAuth token expiry into clean account reconnection guidance', () => {
    const formatted = formatPlatformError('Instagram OAuthException: Session has expired');
    expect(formatted).not.toMatch(/OAuthException/i);
    expect(formatted).toContain('Your Instagram connection needs to be refreshed');
    expect(formatted).toContain('Channels');
  });

  it('hides Groq / AI model / platform rate-limit internals from end-user UI', () => {
    expect(formatPlatformError('Groq API error (429): Rate limit reached for model openai/gpt-oss-120b on TPM')).not.toMatch(
      /groq|gpt-oss|429|tpm/i
    );
    expect(formatPlatformError('Application request limit reached (#4)')).not.toMatch(
      /Application request limit|#4/i
    );
  });

  it('returns default fallback when error is null or undefined', () => {
    expect(formatPlatformError(null)).toBe('Publishing failed. Please reconnect account or verify permissions.');
    expect(formatPlatformError(undefined)).toBe('Publishing failed. Please reconnect account or verify permissions.');
  });
});
