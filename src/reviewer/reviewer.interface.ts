import type { BudgetedFile, SkippedFile } from '../diff/budget.js';

export interface PromptLearning {
  kind: 'human_feedback' | 'accepted_pattern' | 'rejected_pattern';
  filePath: string;
  title: string;
  lesson: string;
}

export interface ReviewInput {
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  files: BudgetedFile[];
  skippedFiles: SkippedFile[];
  learnings?: PromptLearning[];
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
