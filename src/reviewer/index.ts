import type { AppEnv } from '../config/env.js';
import type { SafeLogger } from '../observability/logger.js';
import { FakeReviewer } from './fake-reviewer.js';
import { LlmReviewer, type LlmTransport } from './llm-reviewer.js';
import type { Reviewer } from './reviewer.interface.js';
import { UnavailableReviewer } from './unavailable-reviewer.js';

export { FakeReviewer, type FakeReviewerScenario } from './fake-reviewer.js';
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

/**
 * Selects the active Reviewer implementation.
 *
 * - `fake`: deterministic FakeReviewer for tests/local development (rejected in production
 *   by env validation, because it would publish Pass without any AI review).
 * - `llm`: LlmReviewer over the approved provider's transport. No provider is approved yet
 *   (docs/DAY1_DECISIONS.md), so without a transport every review is reported unavailable
 *   and the check honestly concludes Needs human review.
 */
export function createDefaultReviewer(
  env: Pick<AppEnv, 'REVIEWER_MODE'>,
  options: { transport?: LlmTransport; logger?: SafeLogger } = {},
): Reviewer {
  if (env.REVIEWER_MODE === 'fake') {
    return new FakeReviewer('clean');
  }

  if (options.transport && options.logger) {
    return new LlmReviewer({ transport: options.transport, logger: options.logger });
  }

  return new UnavailableReviewer('llm_transport_not_configured');
}
