import { applyDiffBudget, type DiffBudgetResult } from '../diff/budget.js';
import type { PullRequestFile } from '../github/pull-requests.js';
import type {
  PromptLearning,
  Reviewer,
  ReviewInput,
  ReviewResult,
} from '../reviewer/reviewer.interface.js';

export interface ReviewOrchestrationInput {
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  files: PullRequestFile[];
  truncatedByApiCap?: boolean;
  learnings?: PromptLearning[];
}

export interface ReviewOrchestrationOutput {
  diffBudget: DiffBudgetResult;
  reviewResult: ReviewResult;
  effectiveCoverageComplete: boolean;
}

/**
 * Coordinates diff budgeting and Reviewer invocation via dependency injection.
 * Can run end-to-end with FakeReviewer without any external LLM credentials.
 */
export async function runReviewOrchestration(
  input: ReviewOrchestrationInput,
  reviewer: Reviewer,
): Promise<ReviewOrchestrationOutput> {
  const diffBudget = applyDiffBudget(input.files, {
    ...(input.truncatedByApiCap !== undefined
      ? { truncatedByApiCap: input.truncatedByApiCap }
      : {}),
  });

  if (diffBudget.includedFiles.length === 0) {
    return {
      diffBudget,
      reviewResult: {
        status: 'ok',
        findings: [],
        discardedFindingCount: 0,
      },
      effectiveCoverageComplete: diffBudget.coverageComplete,
    };
  }

  const reviewInput: ReviewInput = {
    repositoryFullName: input.repositoryFullName,
    pullNumber: input.pullNumber,
    headSha: input.headSha,
    files: diffBudget.includedFiles,
    skippedFiles: diffBudget.skippedFiles,
    ...(input.learnings && input.learnings.length > 0 ? { learnings: input.learnings } : {}),
  };

  const reviewResult = await reviewer.review(reviewInput);
  const effectiveCoverageComplete =
    diffBudget.coverageComplete &&
    reviewResult.status === 'ok' &&
    reviewResult.discardedFindingCount === 0;

  return {
    diffBudget,
    reviewResult,
    effectiveCoverageComplete,
  };
}
