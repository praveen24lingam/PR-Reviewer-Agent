import { GoogleGenAI } from '@google/genai';
import { AppError } from '../utils/errors.js';
import type { LlmCompletionRequest, LlmTransport } from './llm-reviewer.js';

export interface GeminiClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config: {
        systemInstruction: string;
        responseMimeType: string;
        abortSignal: AbortSignal;
      };
    }): Promise<{ text?: string | undefined }>;
  };
}

export interface GeminiTransportOptions {
  apiKey: string;
  model: string;
  client?: GeminiClientLike;
}

/**
 * Official Google GenAI (@google/genai) LlmTransport implementation.
 * Uses structured JSON output and passes AbortSignal for hard timeout cancellation.
 */
export function createGeminiTransport(options: GeminiTransportOptions): LlmTransport {
  const client: GeminiClientLike = options.client ?? new GoogleGenAI({ apiKey: options.apiKey });

  return {
    async completeJson(request: LlmCompletionRequest): Promise<string> {
      try {
        const response = await client.models.generateContent({
          model: options.model,
          contents: request.userPrompt,
          config: {
            systemInstruction: request.systemPrompt,
            responseMimeType: 'application/json',
            abortSignal: request.signal,
          },
        });

        if (typeof response.text !== 'string' || response.text.trim().length === 0) {
          throw new AppError('llm_empty_response', 'Gemini returned empty text', false);
        }

        return response.text;
      } catch (error) {
        if (request.signal.aborted) {
          throw new AppError('llm_timeout', 'Gemini request aborted on timeout', true);
        }
        if (error instanceof AppError) {
          throw error;
        }
        const status =
          typeof error === 'object' &&
          error !== null &&
          'status' in error &&
          typeof error.status === 'number'
            ? error.status
            : undefined;
        const transient = status === 429 || (status !== undefined && status >= 500);
        const code = status !== undefined ? `gemini_http_${String(status)}` : 'gemini_sdk_error';
        throw new AppError(code, 'Gemini API request failed', transient);
      }
    },
  };
}
