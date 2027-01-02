import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { dbCalls, mockState } = vi.hoisted(() => ({
  dbCalls: [] as Array<{ table: string; op: string; payload?: unknown }>,
  mockState: {
    adminUsers: [
      { id: '11111111-1111-4111-8111-111111111111', role: 'admin' },
      { id: '22222222-2222-4222-8222-222222222222', role: 'super_admin' },
    ] as Array<{ id: string; role: string }>,
    insertError: null as { message: string } | null,
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        order: () => chain,
        limit: () => {
          dbCalls.push({ table, op: 'select' });
          if (table === 'admin_users') {
            return Promise.resolve({ data: mockState.adminUsers, error: null });
          }
          return Promise.resolve({ data: [], error: null });
        },
        insert: (payload: unknown) => {
          dbCalls.push({ table, op: 'insert', payload });
          return Promise.resolve({ error: mockState.insertError });
        },
      };
      return chain;
    },
  },
}));

import {
  classifyOperationalError,
  redactSecretsFromDiagnostic,
  sanitizeUserFacingError,
  sanitizeVariantErrorForUser,
} from '@/lib/errors/operationalErrorGuard';
import {
  reportOperationalErrorToAdminAudit,
  resetSystemAuditLoggerCacheForTests,
  setSystemAuditLoggerEnabledInTests,
} from '@/lib/admin/systemAuditLogger';

const WORKSPACE_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe('operationalErrorGuard — classification & user-facing sanitization', () => {
  it('classifies Groq / LLM rate limits, model failures, and missing API keys as app-side', () => {
    const rateLimit = classifyOperationalError(
      'Groq API error (429): Rate limit reached for model openai/gpt-oss-120b on tokens per minute (TPM): Limit 8000',
      { provider: 'groq', statusCode: 429 }
    );
    expect(rateLimit.isAppSide).toBe(true);
    expect(rateLimit.action).toBe('system_ai_rate_limit');
    expect(rateLimit.detectedProvider).toBe('groq');

    const modelUnavailable = classifyOperationalError(
      'The model `qwen/qwen3.8-27b` does not exist or you do not have access to it. model_not_found'
    );
    expect(modelUnavailable.isAppSide).toBe(true);
    expect(modelUnavailable.action).toBe('system_ai_model_unavailable');

    const missingKey = classifyOperationalError('GROQ_API_KEY not configured in environment variables');
    expect(missingKey.isAppSide).toBe(true);
    expect(missingKey.action).toBe('system_ai_config_error');
  });

  it('classifies platform rate limits, trial sandbox restrictions, token errors, and 5xx infra failures as app-side', () => {
    const metaLimit = classifyOperationalError(
      'Meta Graph API error: {"error":{"message":"(#4) Application request limit reached","code":4}}',
      { provider: 'instagram', statusCode: 429 }
    );
    expect(metaLimit.isAppSide).toBe(true);
    expect(metaLimit.action).toBe('system_platform_rate_limit');

    const ytQuota = classifyOperationalError('YouTube API error: quotaExceeded', {
      provider: 'youtube',
      statusCode: 403,
    });
    expect(ytQuota.isAppSide).toBe(true);
    expect(ytQuota.action).toBe('system_platform_rate_limit');

    const pinterestTrial = classifyOperationalError(
      'Permission denied (403): {"code":29,"message":"Apps with Trial access may not create Pins in production https://api.pinterest.com - use API Sandbox https://api-sandbox.pinterest.com instead."}'
    );
    expect(pinterestTrial.isAppSide).toBe(true);
    expect(pinterestTrial.action).toBe('system_platform_rate_limit');

    const decryptErr = classifyOperationalError('Failed to decrypt access token for connection');
    expect(decryptErr.isAppSide).toBe(true);
    expect(decryptErr.action).toBe('system_platform_token_error');
    expect(decryptErr.requiresUserReconnect).toBe(false);

    const oauthExpired = classifyOperationalError(
      'OAuthException: Error validating access token: Session has expired (#190)',
      { provider: 'facebook', statusCode: 401 }
    );
    expect(oauthExpired.isAppSide).toBe(true);
    expect(oauthExpired.action).toBe('system_platform_token_error');
    expect(oauthExpired.requiresUserReconnect).toBe(true);

    const upstream502 = classifyOperationalError('Server error: 502 Bad Gateway', { statusCode: 502 });
    expect(upstream502.isAppSide).toBe(true);
    expect(upstream502.action).toBe('system_dispatch_failure');
  });

  it('keeps genuine user-side validation errors as user_side (not app-side)', () => {
    const duplicate = classifyOperationalError('Duplicate post is detected');
    expect(duplicate.isAppSide).toBe(false);
    expect(duplicate.action).toBeNull();

    const boardMissing = classifyOperationalError('Pinterest requires a Board selection before publishing.');
    expect(boardMissing.isAppSide).toBe(false);
    expect(boardMissing.action).toBeNull();
  });

  it('never leaks provider names, model IDs, TPM, decryption, sandbox, or raw JSON in sanitizeUserFacingError', () => {
    const appSideSamples = [
      'Groq API error (429): Rate limit reached for model openai/gpt-oss-120b on TPM',
      'All Groq fallback models failed: llama-3.1-8b-instant',
      'GROQ_API_KEY not configured',
      'Failed to decrypt access token',
      'Permission denied (403): {"code":29,"message":"Apps with Trial access may not create Pins in production https://api.pinterest.com - use API Sandbox https://api-sandbox.pinterest.com instead."}',
      '{"error":{"message":"(#4) Application request limit reached","type":"OAuthException","code":4}}',
      'YouTube publish failed: 403 Forbidden - quotaExceeded',
      'PGRST204: Could not find column in Supabase schema cache',
    ];

    for (const raw of appSideSamples) {
      for (const surface of ['publish', 'ai', 'sync', 'automation', 'general'] as const) {
        const safe = sanitizeUserFacingError(raw, { surface, platform: 'instagram' });
        expect(safe).not.toMatch(
          /groq|openai|anthropic|gpt-oss|llama-|qwen|tpm|groq_api_key|decrypt|trial access|api-sandbox|quotaexceeded|application request limit|oauthexception|pgrst|supabase|\{/i
        );
        expect(safe.length).toBeGreaterThan(10);
      }
    }
  });

  it('preserves clean user-side actionable errors while stripping raw JSON Details tails', () => {
    const igAspect = sanitizeUserFacingError(
      'Instagram rejected the image format or aspect ratio (must be JPEG between 4:5 and 1.91:1). Details: {"error":{"code":36003,"error_subcode":2207009}}',
      { surface: 'publish', platform: 'instagram' }
    );
    expect(igAspect).toBe(
      'Instagram rejected the image format or aspect ratio (must be JPEG between 4:5 and 1.91:1). Re-upload or republish from Studio to auto-convert it.'
    );

    const userReconnect = sanitizeUserFacingError('OAuthException: Session has expired', {
      surface: 'publish',
      platform: 'facebook',
    });
    expect(userReconnect).toBe(
      'Your Facebook connection needs to be refreshed — please reconnect it in Channels and try again.'
    );

    const variantObj = sanitizeVariantErrorForUser(
      { code: 'API_ERROR', message: 'Failed to decrypt access token' },
      'linkedin'
    );
    expect(variantObj.message).not.toMatch(/decrypt/i);
    expect(variantObj.message).toContain('Temporary delivery delay while publishing to LinkedIn');
  });

  it('redacts raw secrets, API keys, and tokens from diagnostic strings', () => {
    const raw =
      'Auth failed with Bearer eyJhbGciOiJIUzI1NiJ9.secret and key gsk_1234567890abcdefXYZ and sk-proj-1234567890abcdef and EAABsbCS1iHgBO1234567890abcdef?access_token=my_secret_tok GROQ_API_KEY=topsecret';
    const redacted = redactSecretsFromDiagnostic(raw);
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(redacted).not.toContain('gsk_1234567890abcdefXYZ');
    expect(redacted).not.toContain('sk-proj-1234567890abcdef');
    expect(redacted).not.toContain('EAABsbCS1iHgBO1234567890abcdef');
    expect(redacted).not.toContain('my_secret_tok');
    expect(redacted).not.toContain('topsecret');
    expect(redacted).toContain('Bearer [REDACTED]');
    expect(redacted).toContain('gsk_[REDACTED]');
  });
});

describe('reportOperationalErrorToAdminAudit', () => {
  beforeEach(() => {
    dbCalls.length = 0;
    mockState.insertError = null;
    resetSystemAuditLoggerCacheForTests();
    setSystemAuditLoggerEnabledInTests(true);
  });

  afterEach(() => {
    setSystemAuditLoggerEnabledInTests(false);
    resetSystemAuditLoggerCacheForTests();
  });

  it('writes app-side operational incidents to admin_audit_log using cached super_admin ID and redacts secrets', async () => {
    const logged = await reportOperationalErrorToAdminAudit({
      provider: 'groq',
      model: 'openai/gpt-oss-120b',
      statusCode: 429,
      service: 'groq_chat_completion',
      workspaceId: WORKSPACE_UUID,
      rawError:
        'Groq API error (429): Rate limit reached on TPM with key gsk_liveSecretKey1234567890',
    });

    expect(logged).toBe(true);
    const inserts = dbCalls.filter((c) => c.table === 'admin_audit_log' && c.op === 'insert');
    expect(inserts).toHaveLength(1);
    const row = inserts[0].payload as Record<string, unknown>;
    expect(row.admin_user_id).toBe('22222222-2222-4222-8222-222222222222');
    expect(row.action).toBe('system_ai_rate_limit');
    expect(row.target_type).toBe('workspace');
    expect(row.target_id).toBe(WORKSPACE_UUID);

    const metadata = row.metadata as Record<string, unknown>;
    expect(metadata.systemGenerated).toBe(true);
    expect(metadata.provider).toBe('groq');
    expect(metadata.model).toBe('openai/gpt-oss-120b');
    expect(metadata.statusCode).toBe(429);
    expect(String(metadata.rawError)).not.toContain('gsk_liveSecretKey1234567890');
    expect(String(metadata.rawError)).toContain('gsk_[REDACTED]');
  });

  it('deduplicates repeated identical incidents within the 5-minute window and reuses cached admin_users lookup', async () => {
    const first = await reportOperationalErrorToAdminAudit({
      provider: 'instagram',
      platform: 'instagram',
      service: 'ig_outbound_comment_reply',
      workspaceId: WORKSPACE_UUID,
      rawError: 'OAuthException (#4): Application request limit reached',
    });
    const duplicate = await reportOperationalErrorToAdminAudit({
      provider: 'instagram',
      platform: 'instagram',
      service: 'ig_outbound_comment_reply',
      workspaceId: WORKSPACE_UUID,
      rawError: 'OAuthException (#4): Application request limit reached',
    });

    expect(first).toBe(true);
    expect(duplicate).toBe(false);

    const adminLookups = dbCalls.filter((c) => c.table === 'admin_users');
    const inserts = dbCalls.filter((c) => c.table === 'admin_audit_log' && c.op === 'insert');
    expect(adminLookups).toHaveLength(1);
    expect(inserts).toHaveLength(1);
  });

  it('sets target_type=system and target_id=null when workspaceId is missing or non-UUID', async () => {
    const logged = await reportOperationalErrorToAdminAudit({
      provider: 'openai',
      model: 'gpt-4o-mini',
      statusCode: 503,
      service: 'openai_chat_completion',
      workspaceId: 'not-a-valid-uuid',
      rawError: 'OpenAI API error (503): Service overloaded',
    });

    expect(logged).toBe(true);
    const inserts = dbCalls.filter((c) => c.table === 'admin_audit_log' && c.op === 'insert');
    expect(inserts).toHaveLength(1);
    const row = inserts[0].payload as Record<string, unknown>;
    expect(row.target_type).toBe('system');
    expect(row.target_id).toBeNull();
  });

  it('does NOT write pure user-side validation errors to admin_audit_log', async () => {
    const logged = await reportOperationalErrorToAdminAudit({
      platform: 'linkedin',
      service: 'publish_variant',
      workspaceId: WORKSPACE_UUID,
      rawError: 'Duplicate post is detected',
    });

    expect(logged).toBe(false);
    expect(dbCalls.filter((c) => c.table === 'admin_audit_log')).toHaveLength(0);
  });
});
