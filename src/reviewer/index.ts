import type { AppEnv } from '../config/env.js';
import { createLogger, type SafeLogger } from '../observability/logger.js';
import { FakeReviewer } from './fake-reviewer.js';
import { createGeminiTransport } from './gemini-transport.js';
import { LlmReviewer, type LlmTransport } from './llm-reviewer.js';
import type { Reviewer } from './reviewer.interface.js';
import { UnavailableReviewer } from './unavailable-reviewer.js';

export { FakeReviewer, type FakeReviewerScenario } from './fake-reviewer.js';
export {
  createGeminiTransport,
  type GeminiClientLike,
  type GeminiTransportOptions,
} from './gemini-transport.js';
export {
  LlmReviewer,
  type LlmCompletionRequest,
  type LlmReviewerOptions,
  type LlmTransport,
} from './llm-reviewer.js';
export { buildReviewPrompt, type BuiltReviewPrompt } from './prompt.js';
export type { Finding, Reviewer, ReviewInput, ReviewResult } from './reviewer.interface.js';
export {
  changedFileInputSchema,
  findingSchema,
  rawReviewerPayloadSchema,
  relativeSafePathSchema,
  reviewInputSchema,
  reviewResultSchema,
  skippedFileSchema,
} from './schemas.js';
export { UnavailableReviewer } from './unavailable-reviewer.js';
export { validateReviewerPayload } from './validate-findings.js';

function isConfiguredValue(value: string | undefined): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().toUpperCase() !== 'PENDING_APPROVAL'
  );
}

/**
 * Selects the active Reviewer implementation.
 *
 * - `fake`: deterministic FakeReviewer for tests/local development (rejected in production).
 * - `llm`: uses an injected transport, or Gemini (@google/genai) when LLM_PROVIDER=gemini,
 *   LLM_MODEL, and LLM_API_KEY are configured; otherwise falls back to UnavailableReviewer
 *   so results honestly conclude Needs human review rather than a false Pass.
 */
export function createDefaultReviewer(
  env: Pick<AppEnv, 'REVIEWER_MODE'> &
    Partial<Pick<AppEnv, 'LLM_PROVIDER' | 'LLM_MODEL' | 'LLM_API_KEY'>>,
  options: { transport?: LlmTransport; logger?: SafeLogger } = {},
): Reviewer {
  if (env.REVIEWER_MODE === 'fake') {
    return new FakeReviewer('clean');
  }

  const logger = options.logger ?? createLogger('reviewer');

  if (options.transport) {
    return new LlmReviewer({ transport: options.transport, logger });
  }

  if (
    env.LLM_PROVIDER?.trim().toLowerCase() === 'gemini' &&
    isConfiguredValue(env.LLM_MODEL) &&
    isConfiguredValue(env.LLM_API_KEY)
  ) {
    const transport = createGeminiTransport({
      apiKey: env.LLM_API_KEY.trim(),
      model: env.LLM_MODEL.trim(),
    });
    return new LlmReviewer({ transport, logger });
  }

  return new UnavailableReviewer('llm_transport_not_configured');
}
