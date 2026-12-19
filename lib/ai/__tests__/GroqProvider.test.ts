import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { GroqProvider } from '../providers/GroqProvider';
import { PostAdapter, AdaptedPostSchema } from '../PostAdapter';

const { mockGenerateWithFallback } = vi.hoisted(() => ({
  mockGenerateWithFallback: vi.fn(),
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

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('appends concrete "content" schema when prompt lacks explicit keys and enforces max_tokens >= 3200 for reasoning models', async () => {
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
    expect(sentBody!.max_tokens).toBe(3200);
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
    expect(sentBodies[1].max_tokens).toBe(3200);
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
