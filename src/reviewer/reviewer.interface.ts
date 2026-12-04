import type { BudgetedFile, SkippedFile } from '../diff/budget.js';

export interface ReviewInput {
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  files: BudgetedFile[];
  skippedFiles: SkippedFile[];
}

export interface Finding {
  path: string;
  line: number;
  title: string;
  explanation: string;
  suggestion: string;
}

export interface ReviewResult {
  status: 'ok' | 'unavailable' | 'invalid';
  findings: Finding[];
  discardedFindingCount: number;
  errorCode?: string;
}

export interface Reviewer {
  review(input: ReviewInput): Promise<ReviewResult>;
}
