import { AIProvider, AIResponse, AIError, GenerationOptions } from '../types';
import { Result, ok, err } from '@/lib/shared/Result';
import { logger } from '@/lib/logger';
import { resolveAiGatewayEndpoint, getWorkersAi } from '@/lib/cloudflare/edgeBindings';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';
import { z } from 'zod';

type GroqErrorWithGeneration = AIError & {
  failedGeneration?: string;
  statusCode?: number;
  isDailyQuota?: boolean;
};

const DEFAULT_ATTEMPT_TIMEOUT_MS = 12_000;
const DEFAULT_GENERATE_OBJECT_BUDGET_MS = 20_000;
const MAX_RATE_LIMIT_WAIT_MS = 3_000;
const MIN_ATTEMPT_REMAINING_MS = 1_500;

function stripCodeFences(rawText: string): string {
  let text = rawText.trim();
  if (text.startsWith('```json')) {
    text = text.slice(7);
  } else if (text.startsWith('```')) {
    text = text.slice(3);
  }
  if (text.endsWith('```')) {
    text = text.slice(0, -3);
  }
  return text.trim();
}

function parseAndValidateObject<T extends z.ZodTypeAny>(rawText: string, schema: T): z.infer<T> {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const cleaned = stripCodeFences(withoutThink);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) {
      throw new Error('No valid JSON object found in model output');
    }
    parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
  }

  // Resilient normalization for common LLM field variations (for social post generation)
  if (
    parsed &&
    typeof parsed === 'object' &&
    ('post' in parsed || 'caption' in parsed || 'text' in parsed || 'hashtags' in parsed || 'mediaSuggestions' in parsed)
  ) {
    if (!parsed.content) {
      if (typeof parsed.caption === 'string') parsed.content = parsed.caption;
      else if (typeof parsed.post === 'string') parsed.content = parsed.post;
      else if (typeof parsed.text === 'string') parsed.content = parsed.text;
    }
    if (typeof parsed.characterCount !== 'number' && typeof parsed.content === 'string') {
      parsed.characterCount = parsed.content.length;
    }
    if (!Array.isArray(parsed.hashtags)) {
      parsed.hashtags = [];
    } else {
      parsed.hashtags = parsed.hashtags.map((h) => String(h).trim()).filter(Boolean);
    }
    if (!Array.isArray(parsed.mediaSuggestions)) {
      parsed.mediaSuggestions = [];
    } else {
      parsed.mediaSuggestions = parsed.mediaSuggestions.map((m) => String(m).trim()).filter(Boolean);
    }
  }

  return schema.parse(parsed);
}

/**
 * Resolves the active Groq model from explicit argument, GROQ_MODEL,
 * AI_GROQ_MODEL, or the safe default flagship model.
 */
export function resolveGroqModel(explicitModel?: string): string {
  const fromArg = explicitModel?.trim();
  if (fromArg) return fromArg;
  const fromEnv = process.env.GROQ_MODEL?.trim() || process.env.AI_GROQ_MODEL?.trim();
  if (fromEnv) return fromEnv;
  return 'openai/gpt-oss-120b';
}

/**
 * Groq AI provider — uses the OpenAI-compatible API at api.groq.com.
 * Supports high-throughput generation using models like openai/gpt-oss-120b.
 */
export class GroqProvider implements AIProvider {
  name = 'groq';

  private apiKey: string;
  private defaultModel: string;
  private baseUrl = 'https://api.groq.com/openai/v1';

  constructor(apiKey: string, defaultModel?: string) {
    this.apiKey = apiKey;
    const isOpenAiKey = Boolean(apiKey && apiKey.startsWith('sk-') && !apiKey.startsWith('gsk_'));
    if (isOpenAiKey) {
      this.baseUrl = 'https://api.openai.com/v1';
      this.defaultModel =
        defaultModel && !defaultModel.includes('/') && !defaultModel.startsWith('llama')
          ? defaultModel
          : process.env.AI_OPENAI_MODEL || 'gpt-4o-mini';
    } else {
      this.defaultModel = resolveGroqModel(defaultModel);
    }
  }

  async generateText(
    prompt: string,
    options?: GenerationOptions & {
      responseFormatJson?: boolean;
      maxRetries?: number;
      deadlineMs?: number;
    }
  ): Promise<Result<AIResponse, AIError>> {
    const model = options?.model || this.defaultModel || 'openai/gpt-oss-120b';
    const systemPrompt = options?.systemPrompt || '';
    const requestedMaxTokens = options?.maxTokens || 4000;
    const isGroqEndpoint = !this.baseUrl.includes('api.openai.com');
    const isGptOss = isGroqEndpoint && model.includes('gpt-oss');
    const isReasoningModel =
      isGroqEndpoint &&
      (model.includes('gpt-oss') ||
        model.includes('qwen') ||
        model.includes('deepseek-r1'));
    // Reasoning models consume internal reasoning tokens before generating output JSON/text,
    // and Groq counts prompt_tokens + max_tokens toward each model's on-demand TPM limit
    // (8,000 TPM on gpt-oss/qwen, 6,000 TPM on allam-2-7b).
    // Cap reasoning inflation at 4000 tokens for COGS safety AND clamp to remaining TPM budget.
    const isAllamModel = isGroqEndpoint && model.includes('allam');
    const GROQ_REASONING_TPM_SAFE_BUDGET = 7400;
    const GROQ_ALLAM_TPM_SAFE_BUDGET = 5400;
    const estimatedPromptTokens = Math.ceil((systemPrompt.length + prompt.length) / 3.2) + 120;
    const rawReasoningMax = Math.min(Math.max(requestedMaxTokens, 1024), 4000);
    const remainingBudget = GROQ_REASONING_TPM_SAFE_BUDGET - estimatedPromptTokens;
    const remainingAllamBudget = GROQ_ALLAM_TPM_SAFE_BUDGET - estimatedPromptTokens;
    const maxTokens = isReasoningModel
      ? remainingBudget >= 1200
        ? Math.min(rawReasoningMax, remainingBudget)
        : Math.max(400, remainingBudget)
      : isAllamModel
        ? Math.max(300, Math.min(requestedMaxTokens, remainingAllamBudget))
        : requestedMaxTokens;
    const temperature = options?.temperature ?? 0.7;

    const requestBody: Record<string, unknown> = {
      model,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        { role: 'user', content: prompt },
      ],
      max_tokens: maxTokens,
      temperature,
    };

    if (isGptOss) {
      requestBody.reasoning_effort = 'low';
    }

    if (options?.responseFormatJson) {
      requestBody.response_format = { type: 'json_object' };
    }

    const deadlineMs =
      options?.deadlineMs ?? Date.now() + (options?.timeoutMs ?? DEFAULT_GENERATE_OBJECT_BUDGET_MS);
    const maxRetries = options?.maxRetries ?? 2;
    let lastError: GroqErrorWithGeneration | null = null;

    const gatewayProvider = this.baseUrl.includes('api.openai.com') ? 'openai' : 'groq';
    const gatewayTarget = resolveAiGatewayEndpoint(gatewayProvider, this.baseUrl, {
      cacheTtlSeconds: options?.responseFormatJson ? 180 : 300,
      skipCache: options?.skipCache,
    });

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < MIN_ATTEMPT_REMAINING_MS) {
        return err(
          lastError ?? {
            code: 'TIMEOUT',
            message: 'Groq request time budget exceeded',
            provider: this.name,
            retryable: true,
            name: 'GroqError',
          }
        );
      }

      try {
        const response = await fetch(`${gatewayTarget.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
            ...gatewayTarget.extraHeaders,
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(Math.min(DEFAULT_ATTEMPT_TIMEOUT_MS, remainingMs)),
        });

        const data = (await response.json().catch(() => ({}))) as Record<string, any>;

        if (!response.ok) {
          const errMsg = String(data?.error?.message || `Groq API error (${response.status})`);
          const isRateLimit = response.status === 429;
          const isServerError = response.status >= 500;
          const isDailyQuota = /\b(?:tpd|rpd)\b|tokens per day|requests per day/i.test(errMsg);

          lastError = {
            code: 'API_ERROR',
            message: errMsg,
            provider: this.name,
            retryable: (isRateLimit && !isDailyQuota) || isServerError,
            name: 'GroqError',
            statusCode: response.status,
            isDailyQuota,
            ...(typeof data?.error?.failed_generation === 'string'
              ? { failedGeneration: data.error.failed_generation }
              : {}),
          };

          if (isRateLimit && attempt < maxRetries && !isDailyQuota) {
            const retryAfterHeader = response.headers.get('retry-after');
            const parsedRetryAfterSec =
              retryAfterHeader !== null ? Number(retryAfterHeader.trim()) : NaN;
            const hasNumericRetryAfter =
              Number.isFinite(parsedRetryAfterSec) && parsedRetryAfterSec >= 0;
            const requestedWaitMs = hasNumericRetryAfter
              ? parsedRetryAfterSec * 1000
              : Math.min(1000 * Math.pow(2, attempt), MAX_RATE_LIMIT_WAIT_MS);

            if (
              (hasNumericRetryAfter && requestedWaitMs > MAX_RATE_LIMIT_WAIT_MS) ||
              deadlineMs - Date.now() - requestedWaitMs < MIN_ATTEMPT_REMAINING_MS
            ) {
              logger.warn('Groq rate limit wait exceeds budget — failing fast', {
                attempt: attempt + 1,
                requestedWaitMs,
                remainingMs: deadlineMs - Date.now(),
                model,
              });
              void reportOperationalErrorToAdminAudit({
                action: 'system_ai_rate_limit',
                provider: gatewayProvider,
                model,
                statusCode: response.status,
                service: 'ai_provider_generate_text',
                rawError: errMsg,
              });
              return err(lastError);
            }

            const sleepMs = Math.min(requestedWaitMs, MAX_RATE_LIMIT_WAIT_MS);
            logger.warn('Groq rate limit hit, retrying', {
              attempt: attempt + 1,
              retryAfterMs: sleepMs,
              model,
            });
            await new Promise(resolve => setTimeout(resolve, sleepMs));
            continue;
          }

          void reportOperationalErrorToAdminAudit({
            provider: gatewayProvider,
            model,
            statusCode: response.status,
            service: 'ai_provider_generate_text',
            rawError: errMsg,
          });
          return err(lastError);
        }

        const usage = {
          promptTokens: data.usage?.prompt_tokens || 0,
          completionTokens: data.usage?.completion_tokens || 0,
          totalTokens: data.usage?.total_tokens || 0,
        };

        const contentText = data.choices?.[0]?.message?.content || '';
        const finishReason = data.choices?.[0]?.finish_reason || 'stop';

        if (!contentText.trim()) {
          logger.warn('Groq returned empty visible message content', {
            model,
            finishReason,
            completionTokens: usage.completionTokens,
          });
        }

        return ok({
          text: contentText,
          usage,
          model,
          finishReason,
        });
      } catch (error: unknown) {
        const errorObj = error instanceof Error ? error : new Error(String(error));
        logger.error('Groq provider error', { error: errorObj, attempt, prompt: prompt.slice(0, 100) });
        lastError = {
          code: 'NETWORK_ERROR',
          message: error instanceof Error ? error.message : 'Unknown error',
          provider: this.name,
          retryable: true,
          name: 'GroqError',
        };
        const backoffMs = Math.min(1000 * Math.pow(2, attempt), MAX_RATE_LIMIT_WAIT_MS);
        if (attempt < maxRetries && deadlineMs - Date.now() - backoffMs >= MIN_ATTEMPT_REMAINING_MS) {
          await new Promise(resolve => setTimeout(resolve, backoffMs));
          continue;
        }
        return err(lastError);
      }
    }

    return err(lastError ?? {
      code: 'UNKNOWN_ERROR',
      message: 'Groq provider: all retries exhausted',
      provider: this.name,
      retryable: false,
      name: 'GroqError',
    });
  }

  async generateObject<T extends z.ZodTypeAny>(
    prompt: string,
    schema: T,
    options?: GenerationOptions
  ): Promise<Result<z.infer<T>, AIError>> {
    const systemPrompt = options?.systemPrompt || 'You are an AI that outputs valid JSON only. Follow the required JSON schema keys strictly.';
    const deadlineMs = Date.now() + (options?.timeoutMs ?? DEFAULT_GENERATE_OBJECT_BUDGET_MS);

    // Guide the model on expected schema if not explicitly defined in prompt
    const hasExplicitSchema =
      prompt.includes('"content"') ||
      prompt.includes('"classification"') ||
      prompt.includes('"sentiment"') ||
      prompt.includes('"suggestedReply"') ||
      prompt.includes('"posts"') ||
      prompt.includes('"ideas"') ||
      prompt.includes('OUTPUT FORMAT') ||
      /Return ONLY valid JSON\s*:/i.test(prompt);

    const enhancedPrompt = hasExplicitSchema
      ? prompt
      : `${prompt}\n\nYou MUST respond with valid JSON matching this schema: {"content": string, "characterCount": number, "hashtags": string[], "mediaSuggestions": string[], "firstCommentHint": string | null}`;

    const strictMaxTokens = Math.min(Math.max(options?.maxTokens || 2400, 1024), 4000);
    const strictSystemPrompt = `${systemPrompt} Respond with ONLY a raw JSON object and nothing else.`;
    const activeModel = options?.model || this.defaultModel || 'openai/gpt-oss-120b';
    const isGroqReasoningModel =
      !this.baseUrl.includes('api.openai.com') &&
      (activeModel.includes('gpt-oss') ||
        activeModel.includes('qwen') ||
        activeModel.includes('deepseek-r1'));

    const tryOpenAiFallback = async (
      fallbackPrompt: string
    ): Promise<Result<z.infer<T>, AIError> | null> => {
      if (this.baseUrl.includes('api.openai.com')) return null;
      const openAiKey = process.env.OPENAI_API_KEY?.trim();
      if (!openAiKey || !openAiKey.startsWith('sk-')) return null;

      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < MIN_ATTEMPT_REMAINING_MS) {
        logger.warn('OpenAI failover skipped because request budget is exhausted', {
          remainingMs,
          failedGroqModel: activeModel,
        });
        return null;
      }

      const openAiModel = process.env.AI_OPENAI_MODEL?.trim() || 'gpt-4o-mini';
      const openAiTarget = resolveAiGatewayEndpoint('openai', 'https://api.openai.com/v1', {
        cacheTtlSeconds: 180,
        skipCache: options?.skipCache,
      });

      logger.warn('All Groq attempts failed — failing over to OpenAI', {
        failedGroqModel: activeModel,
        openAiModel,
      });

      try {
        const res = await fetch(`${openAiTarget.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${openAiKey}`,
            ...openAiTarget.extraHeaders,
          },
          body: JSON.stringify({
            model: openAiModel,
            messages: [
              ...(strictSystemPrompt ? [{ role: 'system', content: strictSystemPrompt }] : []),
              { role: 'user', content: fallbackPrompt },
            ],
            max_tokens: Math.min(Math.max(options?.maxTokens || 2000, 1200), 4000),
            temperature: options?.temperature ?? 0.7,
            response_format: { type: 'json_object' },
          }),
          signal: AbortSignal.timeout(Math.min(DEFAULT_ATTEMPT_TIMEOUT_MS, remainingMs)),
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({} as Record<string, any>));
          logger.warn('OpenAI failover request failed', {
            status: res.status,
            openAiModel,
            error: errData?.error?.message || `HTTP ${res.status}`,
          });
          return null;
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const contentText = data?.choices?.[0]?.message?.content || '';
        return ok(parseAndValidateObject(contentText, schema));
      } catch (openAiErr) {
        logger.warn('OpenAI failover exception', {
          openAiModel,
          error: openAiErr instanceof Error ? openAiErr.message : String(openAiErr),
        });
        return null;
      }
    };

    const tryWorkersAiFallback = async (
      fallbackPrompt: string
    ): Promise<Result<z.infer<T>, AIError> | null> => {
      if (typeof getWorkersAi !== 'function') return null;
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < MIN_ATTEMPT_REMAINING_MS) return null;

      try {
        const workersAi = await getWorkersAi();
        if (!workersAi || typeof workersAi.run !== 'function') return null;

        logger.warn('Groq and OpenAI attempts unavailable — failing over to Cloudflare Workers AI', {
          failedGroqModel: activeModel,
        });

        const cfResponse = (await workersAi.run('@cf/meta/llama-3.1-8b-instruct', {
          messages: [
            ...(strictSystemPrompt ? [{ role: 'system', content: strictSystemPrompt }] : []),
            { role: 'user', content: fallbackPrompt },
          ],
          max_tokens: Math.min(Math.max(options?.maxTokens || 1600, 512), 2048),
          temperature: options?.temperature ?? 0.7,
        })) as { response?: string } | string | null;

        const text =
          typeof cfResponse === 'string'
            ? cfResponse
            : typeof cfResponse?.response === 'string'
              ? cfResponse.response
              : '';
        if (!text.trim()) return null;

        return ok(parseAndValidateObject(text, schema));
      } catch (cfErr) {
        logger.warn('Cloudflare Workers AI failover failed', {
          error: cfErr instanceof Error ? cfErr.message : String(cfErr),
        });
        return null;
      }
    };

    const tryNonReasoningFallback = async (
      fallbackPrompt: string,
      allowAnyGroqModel = false,
      primaryError?: AIError
    ): Promise<Result<z.infer<T>, AIError> | null> => {
      if (this.baseUrl.includes('api.openai.com')) return null;
      if (!allowAnyGroqModel && !isGroqReasoningModel) {
        return (await tryOpenAiFallback(fallbackPrompt)) || (await tryWorkersAiFallback(fallbackPrompt));
      }

      const envFallback = process.env.AI_GROQ_FALLBACK_MODEL?.trim();
      const rawCandidates: Array<{ model: string; responseFormatJson: boolean; maxTokens: number }> = [
        ...(envFallback ? [{ model: envFallback, responseFormatJson: false, maxTokens: 2000 }] : []),
        { model: 'qwen/qwen3.8-27b', responseFormatJson: false, maxTokens: 2000 },
        { model: 'openai/gpt-oss-20b', responseFormatJson: false, maxTokens: 4000 },
        { model: 'allam-2-7b', responseFormatJson: false, maxTokens: 1200 },
        { model: 'openai/gpt-oss-120b', responseFormatJson: false, maxTokens: 4000 },
      ];

      const seen = new Set<string>();
      const candidates = rawCandidates.filter((cand) => {
        if (!cand.model || cand.model === activeModel || seen.has(cand.model)) return false;
        seen.add(cand.model);
        return true;
      });

      let lastError: AIError | null = null;
      let lastFailedModel: string | null = null;
      for (const cand of candidates) {
        if (deadlineMs - Date.now() < MIN_ATTEMPT_REMAINING_MS) {
          logger.warn('Groq fallback budget exhausted, stopping model cascade', {
            failedModel: activeModel,
          });
          break;
        }
        logger.warn('Groq primary model failed, falling back to alternate model', {
          failedModel: activeModel,
          fallbackModel: cand.model,
        });
        const fallbackRes = await this.generateText(fallbackPrompt, {
          ...options,
          model: cand.model,
          systemPrompt: strictSystemPrompt,
          temperature: options?.temperature ?? 0.7,
          maxTokens: cand.maxTokens,
          responseFormatJson: cand.responseFormatJson,
          deadlineMs,
          maxRetries: 0,
        });
        if (!fallbackRes.ok) {
          lastError = fallbackRes.error;
          lastFailedModel = cand.model;
          const fbStatus = (fallbackRes.error as GroqErrorWithGeneration).statusCode;
          if (fbStatus === 401 || fbStatus === 403) {
            logger.warn('Groq fallback returned auth error, aborting Groq cascade', {
              fallbackModel: cand.model,
              statusCode: fbStatus,
            });
            break;
          }
          logger.warn('Groq fallback candidate failed, trying next model', {
            fallbackModel: cand.model,
            error: fallbackRes.error.message,
          });
          continue;
        }
        try {
          return ok(parseAndValidateObject(fallbackRes.value.text, schema));
        } catch (fallbackParseErr: unknown) {
          const errorObj = fallbackParseErr instanceof Error ? fallbackParseErr : new Error(String(fallbackParseErr));
          logger.warn('Groq fallback candidate JSON parse/validation error, trying next model', {
            fallbackModel: cand.model,
            error: errorObj.message,
          });
          lastError = {
            code: 'PARSE_ERROR',
            message: errorObj.message,
            provider: this.name,
            retryable: false,
            name: 'GroqError',
          };
          lastFailedModel = cand.model;
        }
      }

      const openAiAttempt = await tryOpenAiFallback(fallbackPrompt);
      if (openAiAttempt) return openAiAttempt;

      const workersAiAttempt = await tryWorkersAiFallback(fallbackPrompt);
      if (workersAiAttempt) return workersAiAttempt;

      void reportOperationalErrorToAdminAudit({
        action: 'system_ai_model_unavailable',
        provider: this.name,
        model: activeModel,
        service: 'ai_provider_fallback_cascade',
        rawError:
          lastError?.message || primaryError?.message || 'All Groq fallback models failed',
      });

      if (primaryError && lastError && primaryError.message !== lastError.message) {
        return err({
          ...primaryError,
          message: `${primaryError.message} (fallback ${lastFailedModel || 'model'} also failed: ${lastError.message})`,
        });
      }

      return err(
        lastError ||
          primaryError || {
            code: 'ALL_FALLBACKS_FAILED',
            message: 'All Groq fallback models failed',
            provider: this.name,
            retryable: false,
            name: 'GroqError',
          }
      );
    };

    const result = await this.generateText(enhancedPrompt, {
      ...options,
      systemPrompt,
      temperature: options?.temperature ?? 0.7,
      maxTokens: options?.maxTokens || 4000,
      responseFormatJson: true,
      deadlineMs,
      maxRetries: 1,
    });

    if (!result.ok) {
      const groqErr = result.error as GroqErrorWithGeneration;
      if (groqErr.statusCode === 401 || groqErr.statusCode === 403) {
        const openAiAttempt = await tryOpenAiFallback(enhancedPrompt);
        if (openAiAttempt) return openAiAttempt;
        const workersAiAttempt = await tryWorkersAiFallback(enhancedPrompt);
        if (workersAiAttempt) return workersAiAttempt;
        return err(result.error);
      }

      const isJsonValidationError =
        /failed to (?:validate|generate) json|json_validate_failed|failed_generation/i.test(
          groqErr.message
        ) || Boolean(groqErr.failedGeneration);

      if (isJsonValidationError && groqErr.failedGeneration) {
        try {
          const recovered = parseAndValidateObject(groqErr.failedGeneration, schema);
          logger.info('Groq recovered valid JSON directly from failed_generation');
          return ok(recovered);
        } catch {
          // Fall through to single retry without response_format
        }
      }

      if (isJsonValidationError) {
        logger.warn('Groq JSON validation failed, retrying once without response_format', {
          error: groqErr.message,
        });
        const retryResult = await this.generateText(enhancedPrompt, {
          ...options,
          systemPrompt: strictSystemPrompt,
          temperature: options?.temperature ?? 0.7,
          maxTokens: strictMaxTokens,
          responseFormatJson: false,
          deadlineMs,
          maxRetries: 0,
        });
        if (retryResult.ok) {
          try {
            const validated = parseAndValidateObject(retryResult.value.text, schema);
            return ok(validated);
          } catch (retryParseErr: unknown) {
            const errorObj = retryParseErr instanceof Error ? retryParseErr : new Error(String(retryParseErr));
            const parseAiErr: AIError = {
              code: 'PARSE_ERROR',
              message: errorObj.message,
              provider: this.name,
              retryable: false,
              name: 'GroqError',
            };
            logger.error('Groq retry JSON parse/validation error', { error: errorObj, text: retryResult.value.text });
            const fallbackAttempt = await tryNonReasoningFallback(enhancedPrompt, false, parseAiErr);
            if (fallbackAttempt) return fallbackAttempt;
            return err(parseAiErr);
          }
        }
        const fallbackAttempt = await tryNonReasoningFallback(enhancedPrompt, false, retryResult.error);
        if (fallbackAttempt) return fallbackAttempt;
        return err(retryResult.error);
      }

      if (
        groqErr.statusCode === 429 ||
        (typeof groqErr.statusCode === 'number' && groqErr.statusCode >= 500) ||
        groqErr.code === 'TIMEOUT' ||
        groqErr.code === 'NETWORK_ERROR' ||
        /does not exist|do not have access|model_not_found|decommissioned|capacity|overloaded|service unavailable|request too large|tokens per minute|\btpm\b|\btpd\b|\brpd\b|rate[_ ]limit/i.test(
          groqErr.message
        )
      ) {
        const fallbackAttempt = await tryNonReasoningFallback(enhancedPrompt, true, result.error);
        if (fallbackAttempt) return fallbackAttempt;
      }

      const openAiAttempt = await tryOpenAiFallback(enhancedPrompt);
      if (openAiAttempt) return openAiAttempt;

      const workersAiAttempt = await tryWorkersAiFallback(enhancedPrompt);
      if (workersAiAttempt) return workersAiAttempt;

      return err(result.error);
    }

    try {
      const validated = parseAndValidateObject(result.value.text, schema);
      return ok(validated);
    } catch (parseError: unknown) {
      const errorObj = parseError instanceof Error ? parseError : new Error(String(parseError));
      logger.warn('Groq JSON parse/validation error, retrying once without response_format', {
        error: errorObj.message,
      });

      const retryPrompt = `${enhancedPrompt}\n\nREMINDER: Output ONLY a raw JSON object matching the exact schema keys with no prose or markdown fences.`;
      const retryResult = await this.generateText(retryPrompt, {
        ...options,
        systemPrompt: strictSystemPrompt,
        temperature: options?.temperature ?? 0.7,
        maxTokens: strictMaxTokens,
        responseFormatJson: false,
        deadlineMs,
        maxRetries: 0,
      });

      if (retryResult.ok) {
        try {
          const validated = parseAndValidateObject(retryResult.value.text, schema);
          return ok(validated);
        } catch (retryParseErr: unknown) {
          const retryErrObj = retryParseErr instanceof Error ? retryParseErr : new Error(String(retryParseErr));
          const parseAiErr: AIError = {
            code: 'PARSE_ERROR',
            message: retryErrObj.message,
            provider: this.name,
            retryable: false,
            name: 'GroqError',
          };
          logger.error('Groq JSON parse/validation error after retry', {
            error: retryErrObj,
            text: retryResult.value.text,
          });
          const fallbackAttempt = await tryNonReasoningFallback(retryPrompt, false, parseAiErr);
          if (fallbackAttempt) return fallbackAttempt;
          return err(parseAiErr);
        }
      }

      const fallbackAttempt = await tryNonReasoningFallback(retryPrompt, false, retryResult.error);
      if (fallbackAttempt) return fallbackAttempt;

      logger.error('Groq JSON parse/validation error', { error: errorObj, text: result.value.text });
      return err({
        code: 'PARSE_ERROR',
        message: parseError instanceof Error ? parseError.message : 'Failed to parse JSON response',
        provider: this.name,
        retryable: false,
        name: 'GroqError',
      });
    }
  }
}
