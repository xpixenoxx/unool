import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { GroqProvider } from '../providers/GroqProvider';
import { PostAdapter, AdaptedPostSchema } from '../PostAdapter';

const { mockGenerateWithFallback, mockGetWorkersAi } = vi.hoisted(() => ({
  mockGenerateWithFallback: vi.fn(),
  mockGetWorkersAi: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('@/lib/cloudflare/edgeBindings', () => ({
  resolveAiGatewayEndpoint: (_provider: string, baseUrl: string) => ({
    baseUrl,
    extraHeaders: {},
  }),
  getWorkersAi: (...args: unknown[]) => mockGetWorkersAi(...args),
}));

vi.mock('../provider', () => ({
  generateWithFallback: (...args: unknown[]) => mockGenerateWithFallback(...args),
}));

const testSchema = z.object({
  content: z.string().min(1),
  characterCount: z.number().optional().default(0),
  hashtags: z.array(z.string()).default([]),
  mediaSuggestions: z.array(z.string()).default([]),
  firstCommentHint: z.string().nullable().optional(),
});

describe('GroqProvider JSON schema hardening & recovery', () => {
  const originalFetch = globalThis.fetch;
  const originalOpenAiKey = process.env.OPENAI_API_KEY;
  const originalOpenAiModel = process.env.AI_OPENAI_MODEL;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.OPENAI_API_KEY;
    delete process.env.AI_OPENAI_MODEL;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalOpenAiKey !== undefined) process.env.OPENAI_API_KEY = originalOpenAiKey;
    else delete process.env.OPENAI_API_KEY;
    if (originalOpenAiModel !== undefined) process.env.AI_OPENAI_MODEL = originalOpenAiModel;
    else delete process.env.AI_OPENAI_MODEL;
  });

  it('appends concrete "content" schema when prompt lacks explicit keys and caps reasoning max_tokens at 4000 with reasoning_effort=low for gpt-oss', async () => {
    let sentBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Adapted IG post',
                  characterCount: 15,
                  hashtags: ['#BuildInPublic'],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject(
      'Rewrite this post. Return ONLY valid JSON matching the schema.',
      testSchema,
      { maxTokens: 1200 }
    );

    expect(res.ok).toBe(true);
    expect(sentBody).not.toBeNull();
    expect(sentBody!.max_tokens).toBe(1200);
    expect(sentBody!.reasoning_effort).toBe('low');
    const messages = sentBody!.messages as Array<{ role: string; content: string }>;
    const userMessage = messages.find((m) => m.role === 'user')?.content || '';
    expect(userMessage).toContain('"content": string');
    expect(userMessage).toContain('"hashtags": string[]');
  });

  it('recovers directly from failed_generation when Groq returns json_validate_failed with fenced valid JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      headers: new Headers(),
      json: async () => ({
        error: {
          code: 'json_validate_failed',
          message: "Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.",
          failed_generation:
            '```json\n{"content":"Recovered caption","characterCount":17,"hashtags":["#AI"],"mediaSuggestions":[],"firstCommentHint":null}\n```',
        },
      }),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Adapt this post', testSchema, { maxTokens: 2400 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Recovered caption');
      expect(res.value.hashtags).toEqual(['#AI']);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries once without response_format when failed_generation is truncated and normalizes caption -> content', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        return {
          ok: false,
          status: 400,
          headers: new Headers(),
          json: async () => ({
            error: {
              code: 'json_validate_failed',
              message: "Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.",
              failed_generation: '{"caption":"Cut off',
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content:
                  'Sure, here is the JSON:\n{"caption":"Instagram caption normalized","hashtags":["#Tech","#BuildInPublic"],"mediaSuggestions":[]}',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 25, total_tokens: 35 },
        }),
      } as unknown as Response;
    });
    globalThis.fetch = fetchMock;

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Adapt this post', testSchema, { maxTokens: 2400 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Instagram caption normalized');
      expect(res.value.characterCount).toBe('Instagram caption normalized'.length);
      expect(res.value.hashtags).toEqual(['#Tech', '#BuildInPublic']);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentBodies[0].response_format).toEqual({ type: 'json_object' });
    expect(sentBodies[1].response_format).toBeUndefined();
    expect(sentBodies[1].max_tokens).toBe(2400);
    expect(sentBodies[1].reasoning_effort).toBe('low');
  });

  it('falls back to qwen/qwen3.8-27b when gpt-oss returns empty content on initial and retry attempts', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentBodies.push(body);
      if (sentBodies.length <= 2) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            choices: [{ message: { content: '' }, finish_reason: 'length' }],
            usage: { prompt_tokens: 100, completion_tokens: 6000, total_tokens: 6100 },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Instagram caption from qwen fallback',
                  characterCount: 36,
                  hashtags: ['#BuildInPublic'],
                  mediaSuggestions: [],
                  firstCommentHint: 'What shipped cleanly for you this year?',
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 },
        }),
      } as unknown as Response;
    });
    globalThis.fetch = fetchMock;

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Adapt this post for Instagram', testSchema, { maxTokens: 2400 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Instagram caption from qwen fallback');
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sentBodies[2].model).toBe('qwen/qwen3.8-27b');
    expect(sentBodies[2].response_format).toBeUndefined();
    expect(sentBodies[2].reasoning_effort).toBeUndefined();
    expect(sentBodies[2].max_tokens).toBe(2000);
  });

  it('falls through to openai/gpt-oss-20b when qwen/qwen3.8-27b returns 404 model not found / no access', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentBodies.push(body);
      if (sentBodies.length <= 2) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            choices: [{ message: { content: '' }, finish_reason: 'length' }],
            usage: { prompt_tokens: 100, completion_tokens: 6000, total_tokens: 6100 },
          }),
        } as unknown as Response;
      }
      if (body.model === 'qwen/qwen3.8-27b') {
        return {
          ok: false,
          status: 404,
          headers: new Headers(),
          json: async () => ({
            error: {
              code: 'model_not_found',
              message: "The model 'qwen/qwen3.8-27b' does not exist or you do not have access to it.",
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Story reply from gpt-oss-20b fallback',
                  characterCount: 38,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 45, total_tokens: 145 },
        }),
      } as unknown as Response;
    });
    globalThis.fetch = fetchMock;

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Reply to this story', testSchema, { maxTokens: 2000 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Story reply from gpt-oss-20b fallback');
    }
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(sentBodies[2].model).toBe('qwen/qwen3.8-27b');
    expect(sentBodies[3].model).toBe('openai/gpt-oss-20b');
    expect(sentBodies[3].response_format).toBeUndefined();
    expect(sentBodies[3].max_tokens).toBe(4000);
  });

  it('does NOT append social-post content schema when prompt defines Story reply sentiment/suggestedReply schema', async () => {
    let sentBody: Record<string, unknown> | null = null;
    const storySchema = z.object({
      sentiment: z.enum(['positive', 'question', 'neutral', 'negative', 'spam', 'harmful']),
      intent: z.string(),
      suggestedReply: z.string(),
    });

    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  sentiment: 'positive',
                  intent: 'compliment_story_car',
                  suggestedReply: 'Thanks! Glad you liked the car shot 😊',
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-20b');
    const res = await provider.generateObject(
      'Classify Story reply.\nOUTPUT FORMAT — Return ONLY valid JSON:\n{\n  "sentiment": "positive|question",\n  "intent": "string",\n  "suggestedReply": "string"\n}',
      storySchema,
      { maxTokens: 2000 }
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.sentiment).toBe('positive');
      expect(res.value.suggestedReply).toContain('car shot');
    }
    const messages = sentBody!.messages as Array<{ role: string; content: string }>;
    const userMessage = messages.find((m) => m.role === 'user')?.content || '';
    expect(userMessage).not.toContain('"content": string');
    expect(userMessage).not.toContain('"hashtags": string[]');
  });

  it('dynamically caps max_tokens below 6000 for large prompts on gpt-oss reasoning models to stay under Groq 8000 TPM', async () => {
    let sentBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Large prompt handled cleanly',
                  characterCount: 29,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 3200, completion_tokens: 120, total_tokens: 3320 },
        }),
      } as unknown as Response;
    });

    const largePrompt = 'A'.repeat(10_000);
    const systemPrompt = 'System instructions';
    const estimatedPromptTokens = Math.ceil((systemPrompt.length + largePrompt.length) / 3.2) + 120;
    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject(largePrompt, testSchema, {
      systemPrompt,
      maxTokens: 2000,
    });

    expect(res.ok).toBe(true);
    expect(sentBody).not.toBeNull();
    expect(sentBody!.max_tokens).toBeLessThan(6000);
    expect(sentBody!.max_tokens).toBeGreaterThanOrEqual(1200);
    expect(estimatedPromptTokens + Number(sentBody!.max_tokens)).toBeLessThanOrEqual(7400);
  });

  it('falls back to qwen/qwen3.8-27b when gpt-oss returns HTTP 413 TPM request too large', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        return {
          ok: false,
          status: 413,
          headers: new Headers(),
          json: async () => ({
            error: {
              message:
                'Request too large for model `openai/gpt-oss-120b` in organization `org_test` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Requested 8378, please reduce your message size and try again.',
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Fallback response succeeded after 413 TPM',
                  characterCount: 41,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 2300, completion_tokens: 40, total_tokens: 2340 },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment', testSchema, { maxTokens: 2000 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Fallback response succeeded after 413 TPM');
    }
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[0].model).toBe('openai/gpt-oss-120b');
    expect(sentBodies[1].model).toBe('qwen/qwen3.8-27b');
  });

  it('lowers max_tokens below 1200 (floor 400) for ultra-large prompts to stay under Groq 8000 TPM', async () => {
    let sentBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Ultra-large prompt handled',
                  characterCount: 26,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 6600, completion_tokens: 100, total_tokens: 6700 },
        }),
      } as unknown as Response;
    });

    const ultraPrompt = 'B'.repeat(21_000); // ~6,563 + 120 = ~6,683 estimated tokens -> remaining ~717
    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject(ultraPrompt, testSchema, { maxTokens: 2000 });

    expect(res.ok).toBe(true);
    expect(sentBody!.max_tokens).toBeLessThan(1200);
    expect(sentBody!.max_tokens).toBeGreaterThanOrEqual(400);
  });

  it('fails over automatically to OpenAI (gpt-4o-mini) when all Groq models fail', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-openai';
    process.env.AI_OPENAI_MODEL = 'gpt-4o-mini';

    const calls: Array<{ url: string; auth: string; model: string }> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers || {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push({
        url: String(url),
        auth: headers.Authorization || '',
        model: String(body.model || ''),
      });
      if (String(url).includes('api.groq.com')) {
        return {
          ok: false,
          status: calls.length === 1 ? 413 : 404,
          headers: new Headers(),
          json: async () => ({
            error: {
              message:
                calls.length === 1
                  ? 'Request too large on tokens per minute (TPM): Limit 8000'
                  : `The model '${body.model}' does not exist or you do not have access to it.`,
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Answered via OpenAI failover',
                  characterCount: 28,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1500, completion_tokens: 50, total_tokens: 1550 },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('How much?', testSchema, { maxTokens: 2000 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Answered via OpenAI failover');
    }
    const lastCall = calls[calls.length - 1];
    expect(lastCall.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(lastCall.auth).toBe('Bearer sk-test-openai');
    expect(lastCall.model).toBe('gpt-4o-mini');
    expect(calls.some((c) => c.model === 'llama-3.1-8b-instant')).toBe(false);
  });

  it('recovers from Groq "Failed to generate JSON" error and strips <think> blocks from qwen/qwen3.8-27b', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        return {
          ok: false,
          status: 400,
          headers: new Headers(),
          json: async () => ({
            error: {
              code: 'json_validate_failed',
              message: "Failed to generate JSON. Please adjust your prompt. See 'failed_generation' for more details.",
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content:
                  '<think>User asks about {skin tone} suitability.</think>\n{"content":"Best suited for dusky skin tones!","characterCount":33,"hashtags":[],"mediaSuggestions":[],"firstCommentHint":null}',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Does it suit brown skin tone?', testSchema, { maxTokens: 2000 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Best suited for dusky skin tones!');
    }
    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[0].response_format).toEqual({ type: 'json_object' });
    expect(sentBodies[1].response_format).toBeUndefined();
  });

  it('recovers directly from failed_generation when Groq returns "Failed to generate JSON"', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      headers: new Headers(),
      json: async () => ({
        error: {
          message: "Failed to generate JSON. Please adjust your prompt. See 'failed_generation' for more details.",
          failed_generation:
            '{"content":"Recovered from failed_generation","characterCount":32,"hashtags":[],"mediaSuggestions":[],"firstCommentHint":null}',
        },
      }),
    } as unknown as Response);
    globalThis.fetch = fetchMock;

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('How much?', testSchema, { maxTokens: 2000 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Recovered from failed_generation');
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails fast on HTTP 429 with Retry-After: 120 and falls over immediately to qwen/qwen3.8-27b', async () => {
    const sentModels: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentModels.push(String(body.model));
      if (sentModels.length === 1) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '120' }),
          json: async () => ({
            error: {
              message: 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM).',
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Recovered via qwen after 429',
                  characterCount: 28,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
        }),
      } as unknown as Response;
    });

    const start = Date.now();
    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment', testSchema, { maxTokens: 2000 });
    const elapsed = Date.now() - start;

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Recovered via qwen after 429');
    }
    expect(sentModels).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
    expect(elapsed).toBeLessThan(1000);
  });

  it('skips retrying primary model on daily quota (TPD) 429 even with short Retry-After: 2', async () => {
    const sentModels: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentModels.push(String(body.model));
      if (sentModels.length === 1) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '2' }),
          json: async () => ({
            error: {
              message:
                'Rate limit reached for model `openai/gpt-oss-120b` on tokens per day (TPD): Limit 200000, Used 200000.',
            },
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Recovered via qwen after TPD',
                  characterCount: 28,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
        }),
      } as unknown as Response;
    });

    const start = Date.now();
    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment', testSchema, { maxTokens: 2000 });
    const elapsed = Date.now() - start;

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Recovered via qwen after TPD');
    }
    expect(sentModels).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
    expect(elapsed).toBeLessThan(1000);
  });

  it('tries each Groq model at most once on 429 Retry-After: 60 and fails over to OpenAI under 1s', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-openai';
    process.env.AI_OPENAI_MODEL = 'gpt-4o-mini';

    const groqModels: string[] = [];
    let openAiCalls = 0;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      if (String(url).includes('api.groq.com')) {
        groqModels.push(String(body.model));
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '60' }),
          json: async () => ({
            error: { message: 'Rate limit reached (TPM)' },
          }),
        } as unknown as Response;
      }
      openAiCalls += 1;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'OpenAI saved the 429 cascade',
                  characterCount: 28,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 },
        }),
      } as unknown as Response;
    });

    const start = Date.now();
    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment', testSchema, { maxTokens: 2000 });
    const elapsed = Date.now() - start;

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('OpenAI saved the 429 cascade');
    }
    expect(new Set(groqModels).size).toBe(groqModels.length);
    expect(openAiCalls).toBe(1);
    expect(elapsed).toBeLessThan(1000);
  });

  it('skips Groq fallback models on HTTP 401 and goes straight to OpenAI failover', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-openai';
    process.env.AI_OPENAI_MODEL = 'gpt-4o-mini';

    const calls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      calls.push(String(url));
      if (String(url).includes('api.groq.com')) {
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: { message: 'Invalid API Key' } }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'OpenAI handled 401',
                  characterCount: 18,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_bad', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment', testSchema, { maxTokens: 2000 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('OpenAI handled 401');
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('api.groq.com');
    expect(calls[1]).toContain('api.openai.com');

    delete process.env.OPENAI_API_KEY;
    const resNoFallback = await provider.generateObject('Classify comment', testSchema, {
      maxTokens: 2000,
    });
    expect(resNoFallback.ok).toBe(false);
    if (!resNoFallback.ok) {
      expect(resNoFallback.error.message).toContain('Invalid API Key');
    }
    expect(calls).toHaveLength(3);
  });

  it('handles non-JSON HTML 429 body with Retry-After: 90 without SyntaxError retry loop', async () => {
    const sentModels: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentModels.push(String(body.model));
      if (sentModels.length === 1) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '90' }),
          json: async () => {
            throw new SyntaxError('Unexpected token < in JSON at position 0');
          },
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Fallback succeeded after HTML 429',
                  characterCount: 33,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
        }),
      } as unknown as Response;
    });

    const start = Date.now();
    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment', testSchema, { maxTokens: 2000 });
    const elapsed = Date.now() - start;

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Fallback succeeded after HTML 429');
    }
    expect(sentModels).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
    expect(elapsed).toBeLessThan(1000);
  });

  it('stops fallback cascade immediately when shared timeoutMs deadline expires', async () => {
    const sentModels: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentModels.push(String(body.model));
      await new Promise((resolve) => setTimeout(resolve, 120));
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': '60' }),
        json: async () => ({
          error: { message: 'Rate limit reached (TPM)' },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment', testSchema, {
      maxTokens: 2000,
      timeoutMs: 1_550,
    });

    expect(res.ok).toBe(false);
    expect(sentModels).toEqual(['openai/gpt-oss-120b']);
  });

  it('never calls unavailable llama-3.3-70b-versatile, caps allam-2-7b under 6K TPM, and preserves primary error', async () => {
    const calls: Array<{ model: string; maxTokens: number }> = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push({ model: String(body.model), maxTokens: Number(body.max_tokens) });
      if (calls.length === 1) {
        return {
          ok: false,
          status: 413,
          headers: new Headers(),
          json: async () => ({
            error: { message: 'Request too large on TPM: Limit 8000, Requested 8378' },
          }),
        } as unknown as Response;
      }
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': '60' }),
        json: async () => ({
          error: { message: `Rate limit reached for ${body.model}` },
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Classify comment '.repeat(200), testSchema, {
      systemPrompt: 'S'.repeat(3000),
      maxTokens: 2000,
    });

    expect(res.ok).toBe(false);
    expect(calls.some((c) => c.model === 'llama-3.3-70b-versatile')).toBe(false);
    const allamCall = calls.find((c) => c.model === 'allam-2-7b');
    expect(allamCall).toBeDefined();
    expect(allamCall!.maxTokens).toBeLessThanOrEqual(1200);
    if (!res.ok) {
      expect(res.error.message).toContain('Request too large on TPM');
      expect(res.error.message).toContain('allam-2-7b');
    }
  });

  it('fails over cleanly to fallback model when primary model returns HTTP 503', async () => {
    const sentModels: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      sentModels.push(String(body.model));
      if (body.model === 'openai/gpt-oss-120b') {
        return {
          ok: false,
          status: 503,
          headers: new Headers(),
          json: async () => ({ error: { message: 'Service unavailable' } }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  content: 'Recovered after 503',
                  characterCount: 19,
                  hashtags: [],
                  mediaSuggestions: [],
                  firstCommentHint: null,
                }),
              },
              finish_reason: 'stop',
            },
          ],
        }),
      } as unknown as Response;
    });

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Adapt post', testSchema, { maxTokens: 1200 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Recovered after 503');
    }
    expect(sentModels).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
  });

  it('fails over to Cloudflare Workers AI when all Groq models fail and OPENAI_API_KEY is unset', async () => {
    const mockWorkersRun = vi.fn().mockResolvedValue({
      response: JSON.stringify({
        content: 'Recovered via Workers AI',
        characterCount: 24,
        hashtags: [],
        mediaSuggestions: [],
        firstCommentHint: null,
      }),
    });
    mockGetWorkersAi.mockResolvedValueOnce({ run: mockWorkersRun });

    globalThis.fetch = vi.fn().mockImplementation(async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ 'retry-after': '120' }),
      json: async () => ({ error: { message: 'Rate limit exceeded (TPD)' } }),
    }) as unknown as Response);

    const provider = new GroqProvider('gsk_test', 'openai/gpt-oss-120b');
    const res = await provider.generateObject('Adapt post', testSchema, { maxTokens: 1200 });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.content).toBe('Recovered via Workers AI');
    }
    expect(mockWorkersRun).toHaveBeenCalledWith(
      '@cf/meta/llama-3.1-8b-instruct',
      expect.objectContaining({ messages: expect.any(Array) })
    );
  });
});

describe('PostAdapter.adaptForPlatform prompt construction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes explicit JSON schema in user prompt without duplicating systemPrompt and uses maxTokens=2400', async () => {
    mockGenerateWithFallback.mockResolvedValueOnce({
      ok: true,
      value: {
        content: 'We launched 3 AI tools this year — 2 needed quick fixes. Here is what we learned.',
        characterCount: 81,
        hashtags: ['#BuildInPublic', '#AIProduct'],
        mediaSuggestions: ['Before/after architecture diagram'],
        firstCommentHint: 'Which AI workflow broke first for you?',
      },
    });

    const result = await PostAdapter.adaptForPlatform(
      'Our 2026 AI rollout: What we nailed and what slipped',
      'instagram'
    );

    expect(result.ok).toBe(true);
    expect(mockGenerateWithFallback).toHaveBeenCalledTimes(1);
    const [prompt, options, schema] = mockGenerateWithFallback.mock.calls[0];
    expect(String(prompt)).toContain('"content": string');
    expect(String(prompt)).not.toContain('You are a world-class social media strategist');
    expect(options.systemPrompt).toContain('You are a world-class social media strategist');
    expect(options.maxTokens).toBe(2400);
    expect(schema).toBe(AdaptedPostSchema);
  });
});
