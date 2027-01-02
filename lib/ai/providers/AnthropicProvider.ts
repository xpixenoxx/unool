import { AIProvider, AIResponse, AIError, GenerationOptions } from '../types';
import { Result, ok, err } from '@/lib/shared/Result';
import { logger } from '@/lib/logger';
import { reportOperationalErrorToAdminAudit } from '@/lib/admin/systemAuditLogger';
import { z } from 'zod';
import { config } from '@/lib/config/schema';

export class AnthropicProvider implements AIProvider {
  name = 'anthropic';

  private apiKey: string;
  private baseUrl = 'https://api.anthropic.com/v1';

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async generateText(prompt: string, options?: GenerationOptions): Promise<Result<AIResponse, AIError>> {
    const requestedModel = options?.model || config.ANTHROPIC_MODEL || config.AI_DEFAULT_MODEL || 'claude-haiku-4-5';
    const systemPrompt = options?.systemPrompt || '';
    const maxTokens = options?.maxTokens || 4000;
    const temperature = options?.temperature ?? 0.7;

    const fallbackModels = Array.from(
      new Set([
        requestedModel,
        'claude-sonnet-4-5',
        'claude-haiku-4-5',
        'claude-3-5-sonnet-20241022',
        'claude-3-5-haiku-20241022',
      ])
    );

    for (const currentModel of fallbackModels) {
      try {
        const response = await fetch(`${this.baseUrl}/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: currentModel,
            max_tokens: maxTokens,
            temperature,
            ...(systemPrompt ? { system: systemPrompt } : {}),
            messages: [{ role: 'user', content: prompt }],
          }),
        });

        const data = (await response.json()) as {
          error?: { type?: string; message?: string };
          content?: Array<{ text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
          stop_reason?: string;
        };

        if (!response.ok) {
          if (data.error?.type === 'not_found_error') {
            logger.warn(`Anthropic model ${currentModel} not found/accessible, trying next fallback`);
            continue;
          }

          const anthropicMsg = data.error ? JSON.stringify(data.error) : 'Anthropic API error';
          void reportOperationalErrorToAdminAudit({
            provider: 'anthropic',
            model: currentModel,
            statusCode: response.status,
            service: 'anthropic_provider_generate_text',
            rawError: anthropicMsg,
          });
          return err({
            code: 'API_ERROR',
            message: anthropicMsg,
            provider: this.name,
            retryable: response.status >= 500 || response.status === 429,
            name: 'AnthropicError',
          });
        }

        const inputTokens = data.usage?.input_tokens || 0;
        const outputTokens = data.usage?.output_tokens || 0;

        return ok({
          text: data.content?.[0]?.text || '',
          usage: {
            promptTokens: inputTokens,
            completionTokens: outputTokens,
            totalTokens: inputTokens + outputTokens,
          },
          model: currentModel,
          finishReason: data.stop_reason || 'stop',
        });
      } catch (error: unknown) {
        const errorObj = error instanceof Error ? error : new Error(String(error));
        logger.error('Anthropic provider error', { error: errorObj, model: currentModel });
      }
    }

    const exhaustedMsg = 'Anthropic API error: No accessible Claude models succeeded for the configured API key.';
    void reportOperationalErrorToAdminAudit({
      action: 'system_ai_model_unavailable',
      provider: 'anthropic',
      model: requestedModel,
      service: 'anthropic_provider_fallback_cascade',
      rawError: exhaustedMsg,
    });
    return err({
      code: 'API_ERROR',
      message: exhaustedMsg,
      provider: this.name,
      retryable: false,
      name: 'AnthropicError',
    });
  }

  async generateObject<T extends z.ZodTypeAny>(
    prompt: string,
    schema: T,
    options?: GenerationOptions
  ): Promise<Result<z.infer<T>, AIError>> {
    const jsonPrompt = `${prompt}\n\nReturn ONLY valid JSON matching this schema:\n${JSON.stringify((schema as unknown as z.ZodObject<Record<string, z.ZodTypeAny>>).shape, null, 2)}`;

    const result = await this.generateText(jsonPrompt, {
      ...options,
      temperature: 0.1,
      maxTokens: options?.maxTokens || 2000,
    });

    if (!result.ok) return err(result.error);

    try {
      let text = result.value.text.trim();
      text = text.replace(/^```[a-zA-Z]*\n?/, '');
      text = text.replace(/\n?```$/, '');
      text = text.trim();

      const parsed = JSON.parse(text);
      const validated = schema.parse(parsed);
      return ok(validated);
    } catch (parseError: unknown) {
      logger.error('Anthropic JSON parse/validation error', {
        error: parseError instanceof Error ? parseError : new Error(String(parseError)),
        text: result.value.text,
      });
      return err({
        code: 'PARSE_ERROR',
        message: parseError instanceof Error ? parseError.message : 'Failed to parse JSON response',
        provider: this.name,
        retryable: false,
        name: 'AnthropicError',
      });
    }
  }
}
