import type { SafeLogger } from '../observability/logger.js';
import { AppError } from '../utils/errors.js';
import { isTransientError } from '../utils/retry.js';
import { buildReviewPrompt } from './prompt.js';
import type { Reviewer, ReviewInput, ReviewResult } from './reviewer.interface.js';
import { validateReviewerPayload } from './validate-findings.js';

export interface LlmCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  timeoutMs: number;
  maxResponseBytes: number;
  /** Aborted when the reviewer's hard timeout elapses; pass it to the provider SDK call. */
  signal: AbortSignal;
}

export interface LlmTransport {
  completeJson(request: LlmCompletionRequest): Promise<string>;
}

export interface LlmReviewerOptions {
  transport: LlmTransport;
  logger: SafeLogger;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxAttempts?: number;
}

/**
 * Provider-independent LLM Reviewer adapter.
 * Enforces timeouts, response-size limits, bounded transient retries, JSON parsing,
 * Zod + semantic diff-line validation, and zero prompt/code logging.
 */
export class LlmReviewer implements Reviewer {
  private readonly transport: LlmTransport;
  private readonly logger: SafeLogger;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxAttempts: number;

  constructor(options: LlmReviewerOptions) {
    this.transport = options.transport;
    this.logger = options.logger;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxResponseBytes = options.maxResponseBytes ?? 65_536;
    this.maxAttempts = options.maxAttempts ?? 2;
  }

  public async review(input: ReviewInput): Promise<ReviewResult> {
    const prompt = buildReviewPrompt(input);
    const shaPrefix = input.headSha.slice(0, 7);

    let lastErrorCode = 'llm_unavailable';

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        const rawText = await this.callWithTimeout(prompt.systemPrompt, prompt.userPrompt);

        if (Buffer.byteLength(rawText, 'utf8') > this.maxResponseBytes) {
          this.logger.warn('LLM response exceeded size bound', {
            pullNumber: input.pullNumber,
            shaPrefix,
            attempt,
            errorCode: 'llm_response_too_large',
          });
          return {
            status: 'invalid',
            findings: [],
            discardedFindingCount: 0,
            errorCode: 'llm_response_too_large',
          };
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawText);
        } catch {
          this.logger.warn('LLM returned malformed JSON', {
            pullNumber: input.pullNumber,
            shaPrefix,
            attempt,
            errorCode: 'llm_malformed_json',
          });
          return {
            status: 'invalid',
            findings: [],
            discardedFindingCount: 0,
            errorCode: 'llm_malformed_json',
          };
        }

        return validateReviewerPayload(parsedJson, input);
      } catch (error) {
        lastErrorCode = error instanceof AppError ? error.code : 'llm_provider_error';
        const transient = isTransientError(error);

        this.logger.warn('LLM reviewer call failed', {
          pullNumber: input.pullNumber,
          shaPrefix,
          attempt,
          transient,
          errorCode: lastErrorCode,
        });

        if (!transient || attempt >= this.maxAttempts) {
          break;
        }
      }
    }

    return {
      status: 'unavailable',
      findings: [],
      discardedFindingCount: 0,
      errorCode: lastErrorCode,
    };
  }

  private async callWithTimeout(systemPrompt: string, userPrompt: string): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abortController = new AbortController();

    try {
      return await Promise.race([
        this.transport.completeJson({
          systemPrompt,
          userPrompt,
          timeoutMs: this.timeoutMs,
          maxResponseBytes: this.maxResponseBytes,
          signal: abortController.signal,
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            abortController.abort();
            reject(new AppError('llm_timeout', 'LLM request timed out', true));
          }, this.timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
