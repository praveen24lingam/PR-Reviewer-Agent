import type { ReviewInput, Reviewer, ReviewResult } from './reviewer.interface.js';

/**
 * Reviewer used when no approved LLM transport is configured. Every review is reported as
 * unavailable, so the outcome is always Needs human review and never a false Pass.
 */
export class UnavailableReviewer implements Reviewer {
  private readonly errorCode: string;

  constructor(errorCode: string) {
    this.errorCode = errorCode;
  }

  public review(_input: ReviewInput): Promise<ReviewResult> {
    return Promise.resolve({
      status: 'unavailable',
      findings: [],
      discardedFindingCount: 0,
      errorCode: this.errorCode,
    });
  }
}
