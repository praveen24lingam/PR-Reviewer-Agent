import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../src/observability/logger.js';
import {
  createDefaultReviewer,
  createGeminiTransport,
  LlmReviewer,
  UnavailableReviewer,
  type GeminiClientLike,
} from '../../src/reviewer/index.js';
import { AppError } from '../../src/utils/errors.js';

describe('createGeminiTransport & createDefaultReviewer', () => {
  it('calls @google/genai generateContent with JSON mime type and abortSignal', async () => {
    const generateContent = vi.fn().mockResolvedValue({
      text: JSON.stringify({ findings: [] }),
    });
    const client: GeminiClientLike = { models: { generateContent } };

    const transport = createGeminiTransport({
      apiKey: 'dummy-key',
      model: 'gemini-2.5-flash',
      client,
    });

    const controller = new AbortController();
    const out = await transport.completeJson({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      timeoutMs: 5000,
      maxResponseBytes: 65536,
      signal: controller.signal,
    });

    expect(out).toBe('{"findings":[]}');
    expect(generateContent).toHaveBeenCalledWith({
      model: 'gemini-2.5-flash',
      contents: 'usr',
      config: {
        systemInstruction: 'sys',
        responseMimeType: 'application/json',
        abortSignal: controller.signal,
      },
    });
  });

  it('maps 429 rate-limit as transient AppError and 400 as permanent AppError', async () => {
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('rate limited'), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error('bad request'), { status: 400 }));
    const client: GeminiClientLike = { models: { generateContent } };
    const transport = createGeminiTransport({ apiKey: 'k', model: 'gemini-2.5-flash', client });
    const req = {
      systemPrompt: 's',
      userPrompt: 'u',
      timeoutMs: 5000,
      maxResponseBytes: 65536,
      signal: new AbortController().signal,
    };

    await expect(transport.completeJson(req)).rejects.toMatchObject({
      code: 'gemini_http_429',
      isTransient: true,
    });
    const secondErr = await transport.completeJson(req).catch((e: unknown) => e);
    expect(secondErr).toBeInstanceOf(AppError);
    expect(secondErr).toMatchObject({
      code: 'gemini_http_400',
      isTransient: false,
    });
  });

  it('selects LlmReviewer when Gemini env vars are configured and UnavailableReviewer otherwise', () => {
    const logger = createLogger('test');

    const configured = createDefaultReviewer(
      {
        REVIEWER_MODE: 'llm',
        LLM_PROVIDER: 'gemini',
        LLM_MODEL: 'gemini-2.5-flash',
        LLM_API_KEY: 'dummy-test-key',
      },
      { logger },
    );
    expect(configured).toBeInstanceOf(LlmReviewer);

    const unconfigured = createDefaultReviewer(
      {
        REVIEWER_MODE: 'llm',
        LLM_PROVIDER: 'PENDING_APPROVAL',
        LLM_MODEL: 'PENDING_APPROVAL',
        LLM_API_KEY: '',
      },
      { logger },
    );
    expect(unconfigured).toBeInstanceOf(UnavailableReviewer);
  });
});
