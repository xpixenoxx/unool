import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  __setCloudflareRuntimeForTests,
  resolveAiGatewayEndpoint,
  runEdgeWaitUntil,
} from '@/lib/cloudflare/edgeBindings';
import {
  appendDmToBurstBuffer,
  drainDmBurstBufferIfLatest,
} from '@/lib/services/automation/dmDebouncer';
import {
  isAllowedMetaAudioUrl,
  isPhoneticTeluguInDevanagari,
  isPhoneticTeluguInUrduOrArabic,
  transcribeInstagramVoiceNote,
} from '@/lib/services/automation/voiceTranscriber';

describe('Cloudflare Edge Bindings, AI Gateway, Edge KV Debouncer & Workers AI Whisper', () => {
  const originalGwUrl = process.env.CLOUDFLARE_AI_GATEWAY_URL;
  const originalGwToken = process.env.CLOUDFLARE_AI_GATEWAY_TOKEN;
  const originalFetch = global.fetch;

  beforeEach(() => {
    __setCloudflareRuntimeForTests(null);
    delete process.env.CLOUDFLARE_AI_GATEWAY_URL;
    delete process.env.CLOUDFLARE_AI_GATEWAY_TOKEN;
  });

  afterEach(() => {
    __setCloudflareRuntimeForTests(null);
    if (originalGwUrl === undefined) delete process.env.CLOUDFLARE_AI_GATEWAY_URL;
    else process.env.CLOUDFLARE_AI_GATEWAY_URL = originalGwUrl;
    if (originalGwToken === undefined) delete process.env.CLOUDFLARE_AI_GATEWAY_TOKEN;
    else process.env.CLOUDFLARE_AI_GATEWAY_TOKEN = originalGwToken;
    global.fetch = originalFetch;
  });

  it('routes through Cloudflare AI Gateway with auth + cache headers when configured, and falls back directly when unset', () => {
    const direct = resolveAiGatewayEndpoint('groq', 'https://api.groq.com/openai/v1');
    expect(direct.viaGateway).toBe(false);
    expect(direct.baseUrl).toBe('https://api.groq.com/openai/v1');
    expect(direct.extraHeaders).toEqual({});

    process.env.CLOUDFLARE_AI_GATEWAY_URL =
      'https://gateway.ai.cloudflare.com/v1/df0d56739b21ba2234a5eac43ea02c60/unool-ai-gateway';
    process.env.CLOUDFLARE_AI_GATEWAY_TOKEN = 'cf_aig_secret_token';

    const proxied = resolveAiGatewayEndpoint('groq', 'https://api.groq.com/openai/v1', {
      cacheTtlSeconds: 300,
    });
    expect(proxied.viaGateway).toBe(true);
    expect(proxied.baseUrl).toBe(
      'https://gateway.ai.cloudflare.com/v1/df0d56739b21ba2234a5eac43ea02c60/unool-ai-gateway/groq'
    );
    expect(proxied.extraHeaders['cf-aig-authorization']).toBe('Bearer cf_aig_secret_token');
    expect(proxied.extraHeaders['cf-aig-cache-ttl']).toBe('300');
  });

  it('coalesces rapid multi-bubble DM bursts natively via Cloudflare Edge KV when Upstash Redis is absent', async () => {
    const store = new Map<string, string>();
    __setCloudflareRuntimeForTests({
      env: {
        UNOOL_EDGE_KV: {
          async get<T = string>(key: string, type?: 'text' | 'json'): Promise<T | null> {
            const raw = store.get(key);
            if (!raw) return null;
            return (type === 'json' ? JSON.parse(raw) : raw) as T;
          },
          async put(key: string, value: string): Promise<void> {
            store.set(key, value);
          },
          async delete(key: string): Promise<void> {
            store.delete(key);
          },
        },
      },
    });

    const a1 = await appendDmToBurstBuffer('ws_1', 'fan_1', 'mid_1', 'Hey!');
    const a2 = await appendDmToBurstBuffer('ws_1', 'fan_1', 'mid_2', 'Saw your reel');
    const a3 = await appendDmToBurstBuffer('ws_1', 'fan_1', 'mid_3', 'How much is Pro?');
    expect(a1.buffered).toBe(true);
    expect(a2.buffered).toBe(true);
    expect(a3.buffered).toBe(true);

    // Earlier worker mid_1 must exit cleanly without replying
    const early = await drainDmBurstBufferIfLatest('ws_1', 'fan_1', 'mid_1', 'Hey!');
    expect(early.shouldProcess).toBe(false);

    // Latest worker mid_3 drains all 3 messages into one combined prompt
    const latest = await drainDmBurstBufferIfLatest('ws_1', 'fan_1', 'mid_3', 'How much is Pro?');
    expect(latest.shouldProcess).toBe(true);
    expect(latest.burstCount).toBe(3);
    expect(latest.mergedText).toBe('Hey!\nSaw your reel\nHow much is Pro?');
  });

  it('falls back to Cloudflare Workers AI Whisper (@cf/openai/whisper-large-v3-turbo) for Instagram voice notes', async () => {
    const mockAiRun = vi.fn().mockResolvedValue({ text: 'Hey can you send me the pricing link?' });
    __setCloudflareRuntimeForTests({
      env: {
        AI: { run: mockAiRun },
      },
    });

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: {
        get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
      },
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6]).buffer,
    }) as unknown as typeof fetch;

    const result = await transcribeInstagramVoiceNote('https://cdn.instagram.com/audio/note.m4a', '');
    expect(result.ok).toBe(true);
    expect(result.provider).toBe('cloudflare_workers_ai');
    expect(result.transcript).toBe('Hey can you send me the pricing link?');
    expect(mockAiRun).toHaveBeenCalledWith(
      '@cf/openai/whisper-large-v3-turbo',
      expect.objectContaining({ audio: expect.any(String) })
    );
  });

  it('uses redirect: manual, follows allowed Meta CDN redirects, and blocks non-Meta SSRF redirects', async () => {
    const mockAiRun = vi.fn().mockResolvedValue({ text: 'Price entha bro?' });
    __setCloudflareRuntimeForTests({
      env: { AI: { run: mockAiRun } },
    });

    const fetchCalls: Array<{
      url: string;
      redirect?: RequestRedirect;
      headers?: Record<string, string>;
    }> = [];
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      fetchCalls.push({
        url: String(url),
        redirect: init?.redirect,
        headers: (init?.headers || {}) as Record<string, string>,
      });
      if (String(url).includes('lookaside.fbsbx.com')) {
        return {
          ok: false,
          status: 302,
          headers: {
            get: (name: string) =>
              name.toLowerCase() === 'location'
                ? 'https://scontent.instagram.com/v/voice-hop.m4a'
                : null,
          },
        } as unknown as Response;
      }
      if (String(url).includes('scontent.instagram.com')) {
        return {
          ok: false,
          status: 302,
          headers: {
            get: (name: string) =>
              name.toLowerCase() === 'location'
                ? 'https://scontent.cdninstagram.com/v/voice-note.m4a'
                : null,
          },
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'content-type' ? 'application/octet-stream' : '16',
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const okRes = await transcribeInstagramVoiceNote(
      'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset=voice1',
      ''
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.transcript).toBe('Price entha bro?');
    expect(fetchCalls).toHaveLength(3);
    expect(fetchCalls[0].redirect).toBe('manual');
    expect(fetchCalls[0].headers?.['User-Agent']).toMatch(/Mozilla\/5\.0/);
    expect(fetchCalls[0].headers?.Accept).toMatch(/audio\/\*/);
    expect(fetchCalls[1].url).toBe('https://scontent.instagram.com/v/voice-hop.m4a');
    expect(fetchCalls[2].url).toBe('https://scontent.cdninstagram.com/v/voice-note.m4a');

    // Now test SSRF redirect block reports rejected host (without leaking query strings)
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 302,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'location' ? 'https://evil.example.com/pwn.m4a?secret=1' : null,
      },
    } as unknown as Response) as unknown as typeof fetch;

    const blockedRes = await transcribeInstagramVoiceNote(
      'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset=voice2',
      ''
    );
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toBe('Blocked redirect to non-Meta audio URL (https://evil.example.com)');
  });

  it('validates expanded Meta audio host allowlist and blocks lookalike/SSRF hosts', () => {
    expect(isAllowedMetaAudioUrl('https://scontent.instagram.com/v/note.m4a')).toBe(true);
    expect(isAllowedMetaAudioUrl('https://lookaside.facebook.com/media/1')).toBe(true);
    expect(isAllowedMetaAudioUrl('https://mmg.whatsapp.net/v/audio.ogg')).toBe(true);
    expect(isAllowedMetaAudioUrl('https://fbcdn-video-a-a.akamaihd.net/v/note.mp4')).toBe(true);

    expect(isAllowedMetaAudioUrl('https://evil.example.com/pwn.m4a')).toBe(false);
    expect(isAllowedMetaAudioUrl('https://evil.akamaihd.net/pwn.m4a')).toBe(false);
    expect(isAllowedMetaAudioUrl('https://cdninstagram.com.evil.com/pwn.m4a')).toBe(false);
    expect(isAllowedMetaAudioUrl('http://cdn.instagram.com/note.m4a')).toBe(false);
    expect(isAllowedMetaAudioUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
  });

  it('retries once with Authorization on initial Meta host after login redirect and strips auth on cross-origin hops', async () => {
    const mockAiRun = vi.fn().mockResolvedValue({ text: 'Yes COD available?' });
    __setCloudflareRuntimeForTests({
      env: { AI: { run: mockAiRun } },
    });

    const recorded: Array<{ url: string; auth?: string }> = [];
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers || {}) as Record<string, string>;
      recorded.push({ url: String(url), auth: headers.Authorization });

      if (String(url).includes('lookaside.fbsbx.com')) {
        if (!headers.Authorization) {
          return {
            ok: false,
            status: 302,
            headers: {
              get: (name: string) =>
                name.toLowerCase() === 'location'
                  ? 'https://www.facebook.com/login/?next=https://lookaside.fbsbx.com'
                  : null,
            },
          } as unknown as Response;
        }
        return {
          ok: false,
          status: 302,
          headers: {
            get: (name: string) =>
              name.toLowerCase() === 'location'
                ? 'https://scontent.cdninstagram.com/v/auth-note.m4a'
                : null,
          },
        } as unknown as Response;
      }

      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const res = await transcribeInstagramVoiceNote(
      'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset=voice3',
      '',
      { metaAccessToken: 'meta_tok_123' }
    );
    expect(res.ok).toBe(true);
    expect(res.transcript).toBe('Yes COD available?');
    expect(recorded).toEqual([
      { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset=voice3', auth: undefined },
      {
        url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset=voice3',
        auth: 'Bearer meta_tok_123',
      },
      { url: 'https://scontent.cdninstagram.com/v/auth-note.m4a', auth: undefined },
    ]);
  });

  it('rejects text/html responses cleanly without invoking Whisper', async () => {
    const mockAiRun = vi.fn();
    __setCloudflareRuntimeForTests({
      env: { AI: { run: mockAiRun } },
    });

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : '100',
      },
      arrayBuffer: async () => new TextEncoder().encode('<html>login</html>').buffer,
    }) as unknown as typeof fetch;

    const res = await transcribeInstagramVoiceNote(
      'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset=voice4',
      ''
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe(
      'Meta returned non-audio content (text/html from https://lookaside.fbsbx.com)'
    );
    expect(mockAiRun).not.toHaveBeenCalled();
  });

  it('delegates background telemetry to Cloudflare waitUntil when running on Workers', async () => {
    const waitUntilSpy = vi.fn();
    __setCloudflareRuntimeForTests({ waitUntil: waitUntilSpy });

    await runEdgeWaitUntil(Promise.resolve('done'));
    expect(waitUntilSpy).toHaveBeenCalledTimes(1);
  });

  it('detects phonetic Telugu written in Devanagari without false-positiving on genuine Hindi', () => {
    expect(isPhoneticTeluguInDevanagari('इंडिया लो आंद्रवन देश की शिप चैस्तारा')).toBe(true);
    expect(isPhoneticTeluguInDevanagari('इंडिया ला अंद्रब्रदेश की शिप्चाहस तारा')).toBe(true);

    expect(isPhoneticTeluguInDevanagari('मुझे इस प्रोडक्ट की कीमत बताइए')).toBe(false);
    expect(isPhoneticTeluguInDevanagari('क्या आप इंडिया में डिलीवरी करते हैं?')).toBe(false);
  });

  it('uses Groq whisper-large-v3 with verbose_json and temperature=0, forwarding non-auto language hints', async () => {
    const groqCalls: Array<{
      model: string | null;
      responseFormat: string | null;
      temperature: string | null;
      language: string | null;
    }> = [];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/audio/transcriptions')) {
        const fd = init?.body as FormData;
        groqCalls.push({
          model: fd.get('model') as string | null,
          responseFormat: fd.get('response_format') as string | null,
          temperature: fd.get('temperature') as string | null,
          language: fd.get('language') as string | null,
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            text: 'ఇండియాలో ఆంధ్రప్రదేశ్‌కి షిప్ చేస్తారా?',
            language: 'telugu',
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const hinted = await transcribeInstagramVoiceNote(
      'https://cdn.instagram.com/audio/te.m4a',
      'groq_test_key',
      { languageHint: 'te' }
    );
    expect(hinted.ok).toBe(true);
    expect(hinted.provider).toBe('groq_whisper');
    expect(groqCalls[0]).toEqual({
      model: 'whisper-large-v3',
      responseFormat: 'verbose_json',
      temperature: '0',
      language: 'te',
    });

    const autoRes = await transcribeInstagramVoiceNote(
      'https://cdn.instagram.com/audio/auto.m4a',
      'groq_test_key',
      { languageHint: 'auto' }
    );
    expect(autoRes.ok).toBe(true);
    expect(groqCalls[1]).toEqual({
      model: 'whisper-large-v3',
      responseFormat: 'verbose_json',
      temperature: '0',
      language: null,
    });
  });

  it('rescues Devanagari phonetic Telugu in auto mode by retrying whisper-large-v3 with language=te', async () => {
    const groqCalls: Array<{ model: string | null; language: string | null }> = [];
    let attempt = 0;

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/audio/transcriptions')) {
        attempt += 1;
        const fd = init?.body as FormData;
        groqCalls.push({
          model: fd.get('model') as string | null,
          language: fd.get('language') as string | null,
        });
        if (attempt === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              text: 'इंडिया लो आंद्रवन देश की शिप चैस्तारा',
              language: 'hindi',
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            text: 'ఇండియాలో ఆంధ్రప్రదేశ్‌కి షిప్ చేస్తారా?',
            language: 'telugu',
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const res = await transcribeInstagramVoiceNote(
      'https://cdn.instagram.com/audio/te-auto.m4a',
      'groq_test_key',
      { languageHint: 'auto' }
    );
    expect(res.ok).toBe(true);
    expect(res.transcript).toBe('ఇండియాలో ఆంధ్రప్రదేశ్‌కి షిప్ చేస్తారా?');
    expect(res.detectedLanguage).toBe('te');
    expect(groqCalls).toEqual([
      { model: 'whisper-large-v3', language: null },
      { model: 'whisper-large-v3', language: 'te' },
    ]);
  });

  it('falls back to whisper-large-v3-turbo when whisper-large-v3 returns HTTP 429 or 500', async () => {
    const modelsTried: Array<string | null> = [];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/audio/transcriptions')) {
        const fd = init?.body as FormData;
        const model = fd.get('model') as string | null;
        modelsTried.push(model);
        if (model === 'whisper-large-v3') {
          return {
            ok: false,
            status: 429,
            text: async () => 'Rate limit exceeded',
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            text: 'Yes we ship worldwide',
            language: 'english',
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const res = await transcribeInstagramVoiceNote(
      'https://cdn.instagram.com/audio/fb.m4a',
      'groq_test_key'
    );
    expect(res.ok).toBe(true);
    expect(res.provider).toBe('groq_whisper');
    expect(res.transcript).toBe('Yes we ship worldwide');
    expect(modelsTried).toEqual(['whisper-large-v3', 'whisper-large-v3-turbo']);
  });

  it('detects phonetic Telugu written in Urdu/Arabic script without false-positiving on genuine Arabic', () => {
    expect(isPhoneticTeluguInUrduOrArabic('اصل بالے دو')).toBe(true);
    expect(isPhoneticTeluguInUrduOrArabic('شرٹس اصل بالے دو')).toBe(true);

    expect(isPhoneticTeluguInUrduOrArabic('مرحبا كم السعر؟')).toBe(false);
    expect(isPhoneticTeluguInUrduOrArabic('هل الشحن متوفر؟')).toBe(false);
  });

  it('rescues Urdu-script phonetic Telugu in auto mode even without a fallbackLanguageHint', async () => {
    const groqCalls: Array<{ model: string | null; language: string | null }> = [];
    let attempt = 0;

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/audio/transcriptions')) {
        attempt += 1;
        const fd = init?.body as FormData;
        groqCalls.push({
          model: fd.get('model') as string | null,
          language: fd.get('language') as string | null,
        });
        if (attempt === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              text: 'شرٹس اصل بالے دو',
              language: 'urdu',
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            text: 'షర్ట్స్ అస్సలు బాలేదు',
            language: 'telugu',
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const res = await transcribeInstagramVoiceNote(
      'https://cdn.instagram.com/audio/ur-te.m4a',
      'groq_test_key',
      { languageHint: 'auto' }
    );
    expect(res.ok).toBe(true);
    expect(res.transcript).toBe('షర్ట్స్ అస్సలు బాలేదు');
    expect(res.detectedLanguage).toBe('te');
    expect(groqCalls).toEqual([
      { model: 'whisper-large-v3', language: null },
      { model: 'whisper-large-v3', language: 'te' },
    ]);
  });

  it('uses fallbackLanguageHint to rescue unsupported/low-confidence auto transcripts without overriding confident English', async () => {
    const groqCalls: Array<{ language: string | null }> = [];
    let attempt = 0;

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/audio/transcriptions')) {
        attempt += 1;
        const fd = init?.body as FormData;
        groqCalls.push({ language: fd.get('language') as string | null });
        if (attempt === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              text: 'Iyalau, Noru',
              language: 'malay',
              segments: [{ avg_logprob: -0.92 }],
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            text: 'అస్సలు బాలేదు',
            language: 'telugu',
            segments: [{ avg_logprob: -0.3 }],
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const rescued = await transcribeInstagramVoiceNote(
      'https://cdn.instagram.com/audio/lowconf.m4a',
      'groq_test_key',
      { languageHint: 'auto', fallbackLanguageHint: 'te' }
    );
    expect(rescued.ok).toBe(true);
    expect(rescued.transcript).toBe('అస్సలు బాలేదు');
    expect(rescued.detectedLanguage).toBe('te');
    expect(groqCalls).toEqual([{ language: null }, { language: 'te' }]);

    // Confident English must NOT be overridden
    const enCalls: Array<{ language: string | null }> = [];
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/audio/transcriptions')) {
        const fd = init?.body as FormData;
        enCalls.push({ language: fd.get('language') as string | null });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            text: "Hey, I'm in Canada.",
            language: 'english',
            segments: [{ avg_logprob: -0.22 }],
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'audio/mp4' : '16'),
        },
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const enRes = await transcribeInstagramVoiceNote(
      'https://cdn.instagram.com/audio/en.m4a',
      'groq_test_key',
      { languageHint: 'auto', fallbackLanguageHint: 'te' }
    );
    expect(enRes.ok).toBe(true);
    expect(enRes.transcript).toBe("Hey, I'm in Canada.");
    expect(enCalls).toEqual([{ language: null }]);
  });
});
