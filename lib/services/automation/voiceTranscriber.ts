import { config } from '@/lib/config/schema';
import { logger } from '@/lib/logger';
import { getWorkersAi, resolveAiGatewayEndpoint } from '@/lib/cloudflare/edgeBindings';

export interface VoiceTranscriptionResult {
  ok: boolean;
  transcript: string;
  provider?: 'groq_whisper' | 'cloudflare_workers_ai';
  detectedLanguage?: string;
  error?: string;
}

export interface VoiceTranscriptionOptions {
  metaAccessToken?: string;
  languageHint?: string;
  fallbackLanguageHint?: string;
}

const VALID_WHISPER_LANGUAGES = new Set([
  'en',
  'te',
  'hi',
  'ta',
  'kn',
  'ml',
  'bn',
  'mr',
  'ar',
  'es',
  'pt',
  'fr',
]);

const INDIC_RESCUE_LANGUAGES = new Set(['te', 'hi', 'ta', 'kn', 'ml', 'bn', 'mr']);
const CORE_AUTO_LANGUAGES = new Set(['en', 'te', 'hi', 'ta', 'kn', 'ml', 'bn', 'mr']);

const WHISPER_LANGUAGE_NAME_MAP: Record<string, string> = {
  english: 'en',
  en: 'en',
  telugu: 'te',
  te: 'te',
  hindi: 'hi',
  hi: 'hi',
  tamil: 'ta',
  ta: 'ta',
  kannada: 'kn',
  kn: 'kn',
  malayalam: 'ml',
  ml: 'ml',
  bengali: 'bn',
  bn: 'bn',
  marathi: 'mr',
  mr: 'mr',
  urdu: 'ur',
  ur: 'ur',
  arabic: 'ar',
  ar: 'ar',
};

function normalizeWhisperLanguageHint(raw?: string): string | undefined {
  const code = (raw || '').trim().toLowerCase();
  if (!code || code === 'auto') return undefined;
  return VALID_WHISPER_LANGUAGES.has(code) ? code : undefined;
}

function normalizeWhisperDetectedLanguage(raw?: string): string | undefined {
  const code = (raw || '').trim().toLowerCase();
  if (!code) return undefined;
  return WHISPER_LANGUAGE_NAME_MAP[code] || code;
}

const DEVANAGARI_SCRIPT_REGEX = /[\u0900-\u097F]/;
const ARABIC_URDU_SCRIPT_REGEX = /[\u0600-\u06FF]/;
const PHONETIC_TELUGU_IN_DEVANAGARI_REGEX =
  /(?:चैस्तार|चेस्तार|चेस्तुन्न|चेस्तावा|शिप्चाहस|चेप्पंड|चेप्पु|पंपंड|पंपिंच|कावालि|कावाली|बागुंद|बावुंद|उंदा|उंदि|उंदी|लेदु|लेदू|अवुनु|अवुतुंद|एक्कड|एप्पुडु|एंदुकु|नाकु|नाकू|मीरु|मीरू|नेनु|नेनू|नुव्वु|इक्कड|अक्कड|वस्तुंद|ओस्तुंद|कोन्चेम|चाला|आंद्र|अंद्र)/u;
const TELUGU_LO_PARTICLE_REGEX = /(?:^|\s)लो(?:\s|$)/u;
const TELUGU_LO_CONTEXT_REGEX = /(?:इंडिया|आंध्र|तेलंगाना|हैदराबाद|शिप|डिलीवरी|की|तारा)/u;
const PHONETIC_TELUGU_IN_URDU_ARABIC_REGEX =
  /(?:بالے\s*دو|بالیدو|بالی\s*دو|اصل\s+بال|انڈیا\s*لو|چیستار|چستار|کاوالی|چپندی|باگوندی|لیدو|اوندا|اوندھی|پمپندی|ناکو|میرو|نینو|داریدرام|چیتا|شرٹس\s+اصل)/u;

/**
 * Detects when Whisper auto-detect mislabels spoken Telugu as Hindi and writes
 * Telugu words phonetically in Devanagari script (e.g. "इंडिया लो ... शिप चैस्तारा").
 */
export function isPhoneticTeluguInDevanagari(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed || !DEVANAGARI_SCRIPT_REGEX.test(trimmed)) return false;
  if (PHONETIC_TELUGU_IN_DEVANAGARI_REGEX.test(trimmed)) return true;
  if (TELUGU_LO_PARTICLE_REGEX.test(trimmed) && TELUGU_LO_CONTEXT_REGEX.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Detects when Whisper auto-detect mislabels short spoken Telugu (e.g. "assalu baledu")
 * as Urdu/Arabic script (e.g. "اصل بالے دو" / "شرٹس اصل بالے دو").
 */
export function isPhoneticTeluguInUrduOrArabic(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed || !ARABIC_URDU_SCRIPT_REGEX.test(trimmed)) return false;
  return PHONETIC_TELUGU_IN_URDU_ARABIC_REGEX.test(trimmed);
}

function resolveAutoRescueLanguage(
  primary: { transcript: string; detectedLanguage?: string; avgLogprob?: number },
  fallbackLanguage?: string
): string | undefined {
  if (
    isPhoneticTeluguInDevanagari(primary.transcript) ||
    isPhoneticTeluguInUrduOrArabic(primary.transcript)
  ) {
    return 'te';
  }

  const fallback = normalizeWhisperLanguageHint(fallbackLanguage);
  if (!fallback || !INDIC_RESCUE_LANGUAGES.has(fallback)) {
    return undefined;
  }

  const detected = normalizeWhisperDetectedLanguage(primary.detectedLanguage);
  if (detected === fallback) return undefined;

  // Never override confident English transcripts for bilingual users.
  if (
    detected === 'en' &&
    (primary.avgLogprob === undefined || primary.avgLogprob >= -0.55)
  ) {
    return undefined;
  }

  if (
    detected === 'ur' ||
    detected === 'ar' ||
    (detected && !CORE_AUTO_LANGUAGES.has(detected)) ||
    (primary.avgLogprob !== undefined && primary.avgLogprob < -0.65)
  ) {
    return fallback;
  }

  return undefined;
}

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB safety cap
const AUDIO_FETCH_TIMEOUT_MS = 10_000; // 10s strict SSRF / hang defense
const MAX_REDIRECT_HOPS = 5;

const ALLOWED_META_DOMAINS = [
  'cdninstagram.com',
  'fbsbx.com',
  'fbcdn.net',
  'fbcdn.com',
  'igcdn.com',
  'instagram.com',
  'facebook.com',
  'facebook.net',
  'fb.com',
  'meta.com',
  'whatsapp.net',
] as const;

const META_AKAMAI_HOST_PATTERN =
  /^(?:fbcdn|igcdn|instagram|scontent|video|lookaside|external)[a-z0-9-]*\.akamaihd\.net$/;

const META_AUTH_GATE_DOMAINS = ['facebook.com', 'instagram.com', 'meta.com'] as const;
const META_AUTH_GATE_PATH_PATTERN =
  /^\/(?:login|accounts\/login|unsupportedbrowser|checkpoint|recover|cookie)(?:\/|$)/i;

const BROWSER_AUDIO_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'audio/*, video/mp4, application/octet-stream, */*;q=0.8',
};

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isAllowedMetaAudioUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (ALLOWED_META_DOMAINS.some((domain) => matchesDomain(host, domain))) {
      return true;
    }
    return META_AKAMAI_HOST_PATTERN.test(host);
  } catch {
    return false;
  }
}

function formatSafeUrlHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.hostname}`;
  } catch {
    return 'invalid-url';
  }
}

function isMetaAuthOrGateRedirect(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!META_AUTH_GATE_DOMAINS.some((domain) => matchesDomain(host, domain))) {
      return false;
    }
    return META_AUTH_GATE_PATH_PATTERN.test(parsed.pathname);
  } catch {
    return false;
  }
}

interface MetaAudioFetchResult {
  response?: Response;
  finalUrl: string;
  authGate?: boolean;
  error?: string;
}

async function fetchMetaAudioWithRedirects(
  audioUrl: string,
  accessToken?: string
): Promise<MetaAudioFetchResult> {
  const initialHost = new URL(audioUrl).hostname.toLowerCase().replace(/\.$/, '');
  let currentUrl = audioUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const currentHost = new URL(currentUrl).hostname.toLowerCase().replace(/\.$/, '');
    const headers: Record<string, string> = { ...BROWSER_AUDIO_HEADERS };
    // Never leak Meta access tokens across cross-origin redirect hops.
    if (accessToken && currentHost === initialHost) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    // Cloudflare Workers rejects `redirect: 'error'` without the `fetch_redirect_error`
    // compatibility flag, and Meta's `lookaside.*` URLs commonly 302 to regional CDNs.
    const res = await fetch(currentUrl, {
      signal: AbortSignal.timeout(AUDIO_FETCH_TIMEOUT_MS),
      redirect: 'manual',
      headers,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return {
          finalUrl: currentUrl,
          error: `Audio redirect (${res.status}) missing location header`,
        };
      }
      if (hop === MAX_REDIRECT_HOPS) {
        return {
          finalUrl: currentUrl,
          error: 'Too many redirects fetching audio attachment',
        };
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        return {
          finalUrl: currentUrl,
          error: 'Invalid redirect URL for audio attachment',
        };
      }
      if (!isAllowedMetaAudioUrl(nextUrl)) {
        const fromHost = formatSafeUrlHost(currentUrl);
        const toHost = formatSafeUrlHost(nextUrl);
        logger.warn('Blocked redirect to non-Meta audio URL', {
          fromHost,
          toHost,
          status: res.status,
        });
        return {
          finalUrl: currentUrl,
          error: `Blocked redirect to non-Meta audio URL (${toHost})`,
        };
      }
      if (isMetaAuthOrGateRedirect(nextUrl)) {
        const nextParsed = new URL(nextUrl);
        return {
          finalUrl: nextUrl,
          authGate: true,
          error: `Meta redirected audio URL to auth/gate page (${nextParsed.hostname}${nextParsed.pathname})`,
        };
      }
      currentUrl = nextUrl;
      continue;
    }

    return { response: res, finalUrl: currentUrl };
  }

  return {
    finalUrl: currentUrl,
    error: 'Failed to resolve audio attachment',
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Downloads an Instagram DM audio attachment (Voice Note) from Meta's CDN URL
 * and transcribes it using:
 * 1. Groq Whisper (`whisper-large-v3-turbo`), routed via Cloudflare AI Gateway when configured.
 * 2. Automatic Cloudflare Workers AI (`@cf/openai/whisper-large-v3-turbo`) edge GPU fallback
 *    whenever `env.AI` is bound and Groq is unavailable or rate-limited.
 */
export async function transcribeInstagramVoiceNote(
  audioUrl: string,
  groqApiKeyOverride?: string,
  options?: VoiceTranscriptionOptions
): Promise<VoiceTranscriptionResult> {
  const apiKey = groqApiKeyOverride || config.GROQ_API_KEY || process.env.GROQ_API_KEY;
  const workersAi = await getWorkersAi();

  if (!apiKey && !workersAi) {
    return { ok: false, transcript: '', error: 'GROQ_API_KEY and Cloudflare Workers AI not configured' };
  }
  if (!audioUrl || !isAllowedMetaAudioUrl(audioUrl)) {
    return {
      ok: false,
      transcript: '',
      error: `Blocked non-Meta or invalid audio attachment URL (${formatSafeUrlHost(audioUrl)})`,
    };
  }

  try {
    // Attempt without Authorization first (signed Meta CDN URLs usually succeed directly,
    // and some edge nodes reject unexpected Authorization headers).
    let fetchResult = await fetchMetaAudioWithRedirects(audioUrl);

    const metaAccessToken = options?.metaAccessToken?.trim();
    const shouldRetryWithAuth =
      Boolean(metaAccessToken) &&
      (fetchResult.authGate === true ||
        fetchResult.response?.status === 401 ||
        fetchResult.response?.status === 403);

    if (shouldRetryWithAuth && metaAccessToken) {
      logger.info('Retrying Meta audio fetch with Authorization header', {
        host: formatSafeUrlHost(audioUrl),
        previousStatus: fetchResult.response?.status,
        authGate: Boolean(fetchResult.authGate),
      });
      fetchResult = await fetchMetaAudioWithRedirects(audioUrl, metaAccessToken);
    }

    if (fetchResult.error || !fetchResult.response) {
      return {
        ok: false,
        transcript: '',
        error: fetchResult.error || 'Failed to resolve audio attachment',
      };
    }

    const audioRes = fetchResult.response;
    const finalSafeHost = formatSafeUrlHost(fetchResult.finalUrl);
    if (!audioRes.ok) {
      return {
        ok: false,
        transcript: '',
        error: `Audio fetch failed (${audioRes.status} from ${finalSafeHost})`,
      };
    }

    const rawMime = (audioRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (
      rawMime.startsWith('text/') ||
      rawMime === 'application/json' ||
      rawMime === 'application/xhtml+xml' ||
      rawMime === 'application/xml'
    ) {
      return {
        ok: false,
        transcript: '',
        error: `Meta returned non-audio content (${rawMime} from ${finalSafeHost})`,
      };
    }

    const contentLength = Number(audioRes.headers.get('content-length') || '0');
    if (contentLength > MAX_AUDIO_BYTES) {
      return { ok: false, transcript: '', error: 'Audio exceeds 10MB safety limit' };
    }

    const audioBuffer = await audioRes.arrayBuffer();
    if (audioBuffer.byteLength === 0 || audioBuffer.byteLength > MAX_AUDIO_BYTES) {
      return { ok: false, transcript: '', error: 'Audio payload empty or too large' };
    }

    const headerPreview = new TextDecoder()
      .decode(new Uint8Array(audioBuffer, 0, Math.min(64, audioBuffer.byteLength)))
      .trim()
      .toLowerCase();
    if (headerPreview.startsWith('<!doctype html') || headerPreview.startsWith('<html')) {
      return {
        ok: false,
        transcript: '',
        error: `Meta returned HTML page instead of audio (${finalSafeHost})`,
      };
    }

    let contentType = 'audio/mp4';
    let ext = 'm4a';
    if (rawMime.includes('ogg')) {
      contentType = 'audio/ogg';
      ext = 'ogg';
    } else if (rawMime.includes('mpeg') || rawMime.includes('mp3')) {
      contentType = 'audio/mpeg';
      ext = 'mp3';
    } else if (rawMime.includes('wav')) {
      contentType = 'audio/wav';
      ext = 'wav';
    } else if (rawMime.includes('webm')) {
      contentType = 'audio/webm';
      ext = 'webm';
    } else if (rawMime.includes('flac')) {
      contentType = 'audio/flac';
      ext = 'flac';
    } else {
      // Normalize Meta's `video/mp4` / `application/octet-stream` voice notes for Whisper
      contentType = 'audio/mp4';
      ext = 'm4a';
    }

    const providerErrors: string[] = [];
    const forcedLanguage = normalizeWhisperLanguageHint(options?.languageHint);

    // 1. Primary: Groq Whisper (`whisper-large-v3` 32-layer decoder for accurate
    // Indic/Telugu recognition), falling back to `whisper-large-v3-turbo`.
    if (apiKey) {
      const gw = resolveAiGatewayEndpoint('groq', 'https://api.groq.com/openai/v1', {
        skipCache: true,
      });

      const runGroqWhisper = async (
        model: 'whisper-large-v3' | 'whisper-large-v3-turbo',
        language?: string
      ): Promise<{ transcript: string; detectedLanguage?: string; avgLogprob?: number } | null> => {
        const formData = new FormData();
        formData.append('file', new Blob([audioBuffer], { type: contentType }), `voice-note.${ext}`);
        formData.append('model', model);
        formData.append('response_format', 'verbose_json');
        formData.append('temperature', '0');
        if (language) {
          formData.append('language', language);
        }

        const whisperRes = await fetch(`${gw.baseUrl}/audio/transcriptions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            ...gw.extraHeaders,
          },
          body: formData,
        });

        if (whisperRes.ok) {
          const json = (await whisperRes.json()) as {
            text?: string;
            language?: string;
            segments?: Array<{ avg_logprob?: number }>;
          };
          const transcript = (json?.text || '').trim();
          if (transcript) {
            const logprobs = Array.isArray(json?.segments)
              ? json.segments
                  .map((s) => s?.avg_logprob)
                  .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
              : [];
            const avgLogprob =
              logprobs.length > 0
                ? logprobs.reduce((sum, val) => sum + val, 0) / logprobs.length
                : undefined;
            return {
              transcript,
              detectedLanguage:
                typeof json?.language === 'string' && json.language.trim()
                  ? json.language.trim().toLowerCase()
                  : language,
              ...(avgLogprob !== undefined ? { avgLogprob } : {}),
            };
          }
          providerErrors.push(`groq:${model}:empty`);
          return null;
        }

        const errText = await whisperRes.text();
        const compactErr = errText.slice(0, 120).replace(/\s+/g, ' ').trim();
        providerErrors.push(`groq:${model}:${whisperRes.status}:${compactErr}`);
        logger.warn('Groq Whisper voice note transcription failed', {
          model,
          status: whisperRes.status,
          error: errText.slice(0, 200),
        });
        return null;
      };

      const groqModels: Array<'whisper-large-v3' | 'whisper-large-v3-turbo'> = [
        'whisper-large-v3',
        'whisper-large-v3-turbo',
      ];

      for (const model of groqModels) {
        const primary = await runGroqWhisper(model, forcedLanguage);
        if (!primary) continue;

        // Auto-mode rescue: catch phonetic Telugu in Devanagari/Urdu/Arabic script
        // and unsupported/low-confidence auto-detections using recent Indic context.
        const rescueLanguage = !forcedLanguage
          ? resolveAutoRescueLanguage(primary, options?.fallbackLanguageHint)
          : undefined;
        if (rescueLanguage) {
          logger.info(
            'Rescuing auto-detected Whisper voice transcript with candidate Indic language',
            {
              model,
              detectedLanguage: primary.detectedLanguage,
              avgLogprob: primary.avgLogprob,
              rescueLanguage,
            }
          );
          const rescued = await runGroqWhisper(model, rescueLanguage);
          if (rescued?.transcript) {
            return {
              ok: true,
              transcript: rescued.transcript,
              provider: 'groq_whisper',
              detectedLanguage: rescueLanguage,
            };
          }
        }

        return {
          ok: true,
          transcript: primary.transcript,
          provider: 'groq_whisper',
          ...(primary.detectedLanguage ? { detectedLanguage: primary.detectedLanguage } : {}),
        };
      }
    }

    // 2. Fallback: Cloudflare Workers AI edge GPU Whisper (`@cf/openai/whisper-large-v3-turbo`)
    if (workersAi) {
      try {
        const cfResult = (await workersAi.run('@cf/openai/whisper-large-v3-turbo', {
          audio: arrayBufferToBase64(audioBuffer),
          ...(forcedLanguage ? { language: forcedLanguage } : {}),
        })) as { text?: string } | null;
        const transcript = (cfResult?.text || '').trim();
        if (transcript) {
          return {
            ok: true,
            transcript,
            provider: 'cloudflare_workers_ai',
            ...(forcedLanguage ? { detectedLanguage: forcedLanguage } : {}),
          };
        }
      } catch (cfErr) {
        const msg = cfErr instanceof Error ? cfErr.message : String(cfErr);
        providerErrors.push(`cf_ai:${msg}`);
        logger.warn('Cloudflare Workers AI Whisper fallback failed', {
          error: msg,
        });
      }
    }

    return {
      ok: false,
      transcript: '',
      error:
        providerErrors.length > 0
          ? `Transcription providers failed (${providerErrors.join('; ')})`
          : 'Empty transcript returned from all Whisper providers',
    };
  } catch (err) {
    logger.warn('transcribeInstagramVoiceNote exception', {
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      ok: false,
      transcript: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
