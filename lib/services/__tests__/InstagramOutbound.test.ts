/**
 * InstagramOutbound.test.ts
 *
 * Comprehensive tests for the fixed Instagram outbound communication system.
 * Covers Phases 1 & 2: comment replies and direct messages.
 *
 * All Meta API calls are mocked — no real Instagram DMs or comments are sent.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  InstagramCommentAutomation,
  DEFAULT_AUTOMATION_CONFIG,
  type AutomationConfig,
} from '../InstagramCommentAutomation';

// ─── Mock dependencies ────────────────────────────────────────────────────────

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/ai/providers/GroqProvider', () => ({
  GroqProvider: class {
    async generateObject() {
      return { ok: false, error: new Error('Not needed for outbound tests') };
    }
  },
}));

// ─── Mock fetchWithRetry ──────────────────────────────────────────────────────

const mockFetch = vi.fn();

vi.mock('@/lib/utils/retry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/utils/retry')>();
  return {
    ...actual,
    fetchWithRetry: (...args: Parameters<typeof mockFetch>) => mockFetch(...args),
  };
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeJsonResponse(data: object, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeErrorResponse(status: number, body = 'Error'): Response {
  return new Response(body, { status });
}

/** Simulates fetchWithRetry throwing (as it does for 4xx/5xx) */
function makeThrowingError(status: number, message: string) {
  const err = Object.assign(new Error(message), { name: 'APIError', statusCode: status });
  return err;
}

const INSTAGRAM_LOGIN_TOKEN = 'IGqxABCDEFGHIJKLMNOP'; // graph.instagram.com
const FB_BUSINESS_TOKEN = 'EAABwzLixnjYBO';            // graph.facebook.com

const baseConfig: AutomationConfig = {
  ...DEFAULT_AUTOMATION_CONFIG,
  enabled: true,
  linkUrl: 'https://unool.com/u/testbrand',
};

// ─── Phase 1: Public comment reply tests ─────────────────────────────────────

describe('postPublicReply', () => {
  let automation: InstagramCommentAutomation;

  beforeEach(() => {
    vi.clearAllMocks();
    automation = new InstagramCommentAutomation('mock-groq-key');
  });

  it('uses graph.instagram.com for Instagram Login tokens', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'reply_123' }));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Great post!'
    );

    expect(result).toEqual({ replyId: 'reply_123' });
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('graph.instagram.com');
    expect(calledUrl).not.toContain('graph.facebook.com');
  });

  it('uses graph.facebook.com for Facebook Business Login tokens', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'reply_456' }));

    const result = await automation.postPublicReply(
      FB_BUSINESS_TOKEN,
      'media_456',
      'comment_789',
      'Great post!'
    );

    expect(result).toEqual({ replyId: 'reply_456' });
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('graph.facebook.com');
    expect(calledUrl).not.toContain('graph.instagram.com');
  });

  it('tags the commenter with @username when commenterUsername is provided', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'reply_tagged' }));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Check your DMs!',
      'hamster.1397359'
    );

    expect(result).toEqual({ replyId: 'reply_tagged' });
    const callUrl = mockFetch.mock.calls[0][0];
    const callOptions = mockFetch.mock.calls[0][1];
    expect(callUrl).toContain('comment_789/replies');
    expect(new URL(callUrl).searchParams.get('message')).toBe('@hamster.1397359 Check your DMs!');
    expect(new URLSearchParams(callOptions.body).get('message')).toBe('@hamster.1397359 Check your DMs!');
  });

  it('does NOT duplicate @username if already present at start of reply', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'reply_already_tagged' }));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      '@hamster.1397359 Check your DMs!',
      'hamster.1397359'
    );

    expect(result).toEqual({ replyId: 'reply_already_tagged' });
    const callUrl = mockFetch.mock.calls[0][0];
    expect(new URL(callUrl).searchParams.get('message')).toBe('@hamster.1397359 Check your DMs!');
  });

  it('does NOT fall back to media comments edge when comment-level replies endpoint fails', async () => {
    // When replying to a comment, falling back to /{mediaId}/comments creates an unthreaded root
    // comment on the post. When comment/replies fails, it must return null and NOT touch media/comments.
    mockFetch.mockRejectedValueOnce(makeThrowingError(403, 'Permission denied'));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Great post!'
    );

    expect(result).toBeNull();
    // Exactly 1 call was made to comment/replies; no fallback call to media/comments was made
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('comment_789/replies');
  });

  it('returns null and logs on Meta 400 Bad Request without falling back to media', async () => {
    const { logger } = await import('@/lib/logger');
    mockFetch.mockRejectedValueOnce(makeThrowingError(400, 'Bad request: {"error":{"code":190,"type":"OAuthException"}}'));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Reply text'
    );

    expect(result).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalled();
  });

  it('returns null and logs on Meta 401 Unauthorized (expired token)', async () => {
    const { logger } = await import('@/lib/logger');
    mockFetch.mockRejectedValueOnce(makeThrowingError(401, 'Token expired'));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Reply text'
    );

    expect(result).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalled();
  });

  it('returns null on Meta 403 (missing permission)', async () => {
    mockFetch.mockRejectedValueOnce(makeThrowingError(403, 'Permission denied'));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Reply text'
    );

    expect(result).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('posts to media comments edge ONLY when no commentId is provided', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'root_media_comment_123' }));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      '', // No commentId — standalone post comment
      'First comment on post!'
    );

    expect(result).toEqual({ replyId: 'root_media_comment_123' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('media_456/comments');
  });

  it('skips test_ prefixed commentIds to avoid accidental API calls', async () => {
    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'test_media',
      'test_comment',
      'Reply text'
    );

    // Both are test_ prefixed — should return null without any fetch calls
    expect(result).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('uses the current API version (v21.0) in the endpoint URL', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'reply_v21' }));

    await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Reply text'
    );

    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('v21.0');
  });

  it('marks auto_replied as true only after confirmed Meta response', async () => {
    // The function returns { replyId } only on actual success from the API.
    // Callers set auto_replied=true based on this return value.
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'confirmed_reply' }));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Reply'
    );

    // Only trust the result object as confirmation
    expect(result).not.toBeNull();
    expect(result?.replyId).toBe('confirmed_reply');
  });

  it('returns null on Meta 500 Server Error', async () => {
    mockFetch
      .mockRejectedValueOnce(makeThrowingError(500, 'Internal server error'))
      .mockRejectedValueOnce(makeThrowingError(500, 'Internal server error'));

    const result = await automation.postPublicReply(
      INSTAGRAM_LOGIN_TOKEN,
      'media_456',
      'comment_789',
      'Reply text'
    );

    expect(result).toBeNull();
  });
});

// ─── Phase 2: Direct message tests ───────────────────────────────────────────

describe('sendPrivateMessage', () => {
  let automation: InstagramCommentAutomation;

  beforeEach(() => {
    vi.clearAllMocks();
    automation = new InstagramCommentAutomation('mock-groq-key');
  });

  it('sends DM via graph.instagram.com for Instagram Login tokens', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ message_id: 'msg_123' }));

    const result = await automation.sendPrivateMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_id_111',
      'recipient_igsid_222',
      'Hello from UNOOL!'
    );

    expect(result).toEqual({ messageId: 'msg_123' });
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('graph.instagram.com');
  });

  it('sends DM via graph.facebook.com for Facebook Business Login tokens', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ message_id: 'msg_456' }));

    const result = await automation.sendPrivateMessage(
      FB_BUSINESS_TOKEN,
      'ig_user_id_111',
      'recipient_igsid_222',
      'Hello!'
    );

    expect(result).toEqual({ messageId: 'msg_456' });
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('graph.facebook.com');
  });

  it('places access_token in the JSON body, not Authorization header', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ message_id: 'msg_789' }));

    await automation.sendPrivateMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_id_111',
      'recipient_222',
      'Test message'
    );

    const callOptions = mockFetch.mock.calls[0][1];
    const bodyParsed = JSON.parse(callOptions.body);
    expect(bodyParsed.access_token).toBe(INSTAGRAM_LOGIN_TOKEN);
    // Should NOT use Authorization header
    expect(callOptions.headers?.Authorization).toBeUndefined();
  });

  it('returns null on 401 expired token and logs structured error', async () => {
    const { logger } = await import('@/lib/logger');
    mockFetch.mockRejectedValueOnce(makeThrowingError(401, 'Token expired'));

    const result = await automation.sendPrivateMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_id_111',
      'recipient_222',
      'Test message'
    );

    expect(result).toBeNull();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Failed to send Instagram DM'),
      expect.objectContaining({ errorType: 'APIError', httpStatus: 401 })
    );
  });

  it('returns null on 403 missing messaging permission', async () => {
    mockFetch.mockRejectedValueOnce(makeThrowingError(403, 'Missing instagram_business_manage_messages'));

    const result = await automation.sendPrivateMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_id_111',
      'recipient_222',
      'Test'
    );

    expect(result).toBeNull();
  });
});

describe('sendPrivateReplyToComment', () => {
  let automation: InstagramCommentAutomation;

  beforeEach(() => {
    vi.clearAllMocks();
    automation = new InstagramCommentAutomation('mock-groq-key');
  });

  it('sends private reply via correct host for Instagram Login token', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'private_msg_123' }));

    const result = await automation.sendPrivateReplyToComment(
      INSTAGRAM_LOGIN_TOKEN,
      'comment_id_999',
      'Private reply message'
    );

    expect(result).toEqual({ messageId: 'private_msg_123' });
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('graph.instagram.com');
    expect(calledUrl).toContain('/messages');
    const calledBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(calledBody.recipient).toEqual({ comment_id: 'comment_id_999' });
    expect(calledBody.message).toEqual({ text: 'Private reply message' });
  });

  it('skips test_ prefixed commentIds', async () => {
    const result = await automation.sendPrivateReplyToComment(
      INSTAGRAM_LOGIN_TOKEN,
      'test_comment_id',
      'Message'
    );

    expect(result).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns null on 400 (comment older than 7 days or already replied)', async () => {
    mockFetch.mockRejectedValueOnce(
      makeThrowingError(400, '{"error":{"code":100,"type":"OAuthException","error_subcode":2018267}}')
    );

    const result = await automation.sendPrivateReplyToComment(
      INSTAGRAM_LOGIN_TOKEN,
      'old_comment_id',
      'Private message'
    );

    expect(result).toBeNull();
  });
});

describe('sendDmForComment', () => {
  let automation: InstagramCommentAutomation;

  beforeEach(() => {
    vi.clearAllMocks();
    automation = new InstagramCommentAutomation('mock-groq-key');
  });

  it('uses ONLY the Private Replies API (no ordinary DM fallback)', async () => {
    // Private reply fails
    mockFetch.mockRejectedValueOnce(makeThrowingError(400, 'Private reply failed'));

    const result = await automation.sendDmForComment(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_111',
      'comment_id_999',
      'recipient_igsid_222',
      'DM message'
    );

    // Must return null — NOT fall back to ordinary DM
    expect(result).toBeNull();
    // Should only have called once (private_replies), NOT twice (which would indicate DM fallback)
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('/messages');
    const calledBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(calledBody.recipient).toEqual({ comment_id: 'comment_id_999' });
  });

  it('succeeds when private reply API accepts the request', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ id: 'private_dm_success' }));

    const result = await automation.sendDmForComment(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_111',
      'comment_id_999',
      undefined,
      'DM message'
    );

    expect(result).toEqual({ messageId: 'private_dm_success' });
  });
});

describe('sendQuickReplyMessage', () => {
  let automation: InstagramCommentAutomation;

  beforeEach(() => {
    vi.clearAllMocks();
    automation = new InstagramCommentAutomation('mock-groq-key');
  });

  it('uses correct host based on token type', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ message_id: 'qr_msg_123' }));

    await automation.sendQuickReplyMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_111',
      'recipient_222',
      'Choose an option:',
      [{ title: 'Option A', payload: 'OPTION_A' }]
    );

    const calledUrl: string = mockFetch.mock.calls[0][0];
    expect(calledUrl).toContain('graph.instagram.com');
  });

  it('falls back to plain text DM when quick replies are rejected', async () => {
    mockFetch
      .mockRejectedValueOnce(makeThrowingError(400, 'Quick replies not supported'))
      .mockResolvedValueOnce(makeJsonResponse({ message_id: 'plain_msg_456' }));

    const result = await automation.sendQuickReplyMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_111',
      'recipient_222',
      'Text message',
      [{ title: 'Option A', payload: 'OPTION_A' }]
    );

    expect(result).toEqual({ messageId: 'plain_msg_456' });
    // Second call should be to the messages endpoint (plain DM)
    const secondUrl: string = mockFetch.mock.calls[1][0];
    expect(secondUrl).toContain('/messages');
  });
});

describe('sendButtonTemplateMessage', () => {
  let automation: InstagramCommentAutomation;

  beforeEach(() => {
    vi.clearAllMocks();
    automation = new InstagramCommentAutomation('mock-groq-key');
  });

  it('sends button template payload with postback button to graph.instagram.com', async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse({ message_id: 'btn_msg_123' }));

    const result = await automation.sendButtonTemplateMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_111',
      'recipient_222',
      'Are you following @creator yet?',
      [{ type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' }]
    );

    expect(result).toEqual({ messageId: 'btn_msg_123' });
    const [calledUrl, calledInit] = mockFetch.mock.calls[0];
    expect(calledUrl).toContain('graph.instagram.com');
    const parsed = JSON.parse(calledInit.body as string);
    expect(parsed.recipient).toEqual({ id: 'recipient_222' });
    expect(parsed.message.attachment.type).toBe('template');
    expect(parsed.message.attachment.payload).toEqual({
      template_type: 'button',
      text: 'Are you following @creator yet?',
      buttons: [{ type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' }],
    });
  });

  it('falls back to quick replies when button template is rejected', async () => {
    mockFetch
      .mockRejectedValueOnce(makeThrowingError(400, 'Button template not supported'))
      .mockResolvedValueOnce(makeJsonResponse({ message_id: 'qr_fallback_123' }));

    const result = await automation.sendButtonTemplateMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_111',
      'recipient_222',
      'Are you following @creator yet?',
      [{ type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' }]
    );

    expect(result).toEqual({ messageId: 'qr_fallback_123' });
    const parsedFallback = JSON.parse(mockFetch.mock.calls[1][1].body as string);
    expect(parsedFallback.message.quick_replies).toEqual([
      { content_type: 'text', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' },
    ]);
  });

  it('falls back to plain text DM when both button template and quick replies are rejected', async () => {
    mockFetch
      .mockRejectedValueOnce(makeThrowingError(400, 'Button template not supported'))
      .mockRejectedValueOnce(makeThrowingError(400, 'Quick replies not supported'))
      .mockResolvedValueOnce(makeJsonResponse({ message_id: 'plain_fallback_789' }));

    const result = await automation.sendButtonTemplateMessage(
      INSTAGRAM_LOGIN_TOKEN,
      'ig_user_111',
      'recipient_222',
      'Are you following @creator yet?',
      [{ type: 'postback', title: "I've Followed!", payload: 'CONFIRM_FOLLOW' }]
    );

    expect(result).toEqual({ messageId: 'plain_fallback_789' });
    expect(mockFetch).toHaveBeenCalledTimes(3);
    const parsedPlain = JSON.parse(mockFetch.mock.calls[2][1].body as string);
    expect(parsedPlain.message).toEqual({ text: 'Are you following @creator yet?' });
  });
});

// ─── API version tests ────────────────────────────────────────────────────────

describe('API version routing', () => {
  it('resolveInstagramApiHost returns instagram host for all IG-prefixed tokens (IGqx, IGdid, IGAA, IGQ)', async () => {
    const { resolveInstagramApiHost } = await import('@/lib/platforms/apiVersions');
    expect(resolveInstagramApiHost('IGqxTESTTOKEN')).toBe('https://graph.instagram.com');
    expect(resolveInstagramApiHost('IGdidTESTTOKEN')).toBe('https://graph.instagram.com');
    expect(resolveInstagramApiHost('IGAABTESTTOKEN')).toBe('https://graph.instagram.com');
    expect(resolveInstagramApiHost('IGQTESTTOKEN')).toBe('https://graph.instagram.com');
  });

  it('resolveInstagramApiHost returns facebook host for EAA tokens', async () => {
    const { resolveInstagramApiHost } = await import('@/lib/platforms/apiVersions');
    expect(resolveInstagramApiHost('EAABwzLixnjYBO')).toBe('https://graph.facebook.com');
  });

  it('API_VERSIONS.instagram is v21.0 (not deprecated v20.0)', async () => {
    const { API_VERSIONS } = await import('@/lib/platforms/apiVersions');
    expect(API_VERSIONS.instagram).toBe('v21.0');
  });
});

describe('subscribeAccountToWebhook fallback without messaging scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('falls back to comments-only subscription when messages fields are rejected (missing instagram_business_manage_messages)', async () => {
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes('messages')) {
        throw new Error('HTTP 403: Missing instagram_business_manage_messages permission');
      }
      return makeJsonResponse({ success: true }, 200);
    });

    const subscribed = await InstagramCommentAutomation.subscribeAccountToWebhook(
      'IGqxNON_TESTER_TOKEN',
      '17841400000000999'
    );

    expect(subscribed).toBe(true);
    const successfulCallUrl = String(mockFetch.mock.calls.at(-1)?.[0] ?? '');
    expect(successfulCallUrl).toContain('subscribed_fields=comments');
    expect(successfulCallUrl).not.toContain('messages');
  });
});

describe('classifyAndGenerateReply Threads public-only prompt', () => {
  it('uses a Threads-native prompt grounded in parent post context and disables DMs', async () => {
    const automation = new InstagramCommentAutomation('mock-groq-key');
    const mockGenerateObject = vi.fn().mockResolvedValueOnce({
      ok: true,
      value: {
        classification: 'question',
        confidence: 0.91,
        suggestedReply: 'For that recipe, baking at 180C for 25 minutes keeps the crumb tender—are you using a convection oven?',
        suggestedDM: 'Should be stripped on Threads',
        threadHook: 'Are you using a convection oven?',
        leadScore: 1,
        shouldAutoReply: true,
        shouldSendDM: true,
        shouldFlagForReview: false,
        reasoning: 'Answers the question using parent post context.',
      },
    });
    (automation as unknown as { groq: { generateObject: typeof mockGenerateObject } }).groq.generateObject =
      mockGenerateObject;

    const result = await automation.classifyAndGenerateReply(
      {
        commentId: 'mention_1',
        mediaId: 'root_1',
        text: '@dino_saur2926 how long does this bake?',
        username: 'baker_alice',
        timestamp: '2026-12-19T09:00:00Z',
      },
      'Original Threads post by @baker_alice: "Testing my sourdough banana bread recipe."',
      {
        ...DEFAULT_AUTOMATION_CONFIG,
        platform: 'threads',
        eventType: 'mention',
        linkUrl: 'https://example.com/recipe',
      },
      []
    );

    const promptSent = String(mockGenerateObject.mock.calls[0]?.[0] ?? '');
    expect(promptSent).toContain('Meta Threads public engagement engine');
    expect(promptSent).not.toContain('autonomous Instagram engagement engine');
    expect(promptSent).toContain('Testing my sourdough banana bread recipe.');
    expect(promptSent).toContain('PUBLIC ONLY — NO DMs');
    expect(result.shouldSendDM).toBe(false);
    expect(result.suggestedDM).toBeNull();
  });
});

