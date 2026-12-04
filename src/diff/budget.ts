import { REVIEW_LIMITS } from '../config/pilot-config.js';
import type { PullRequestFile, PullRequestFileStatus } from '../github/pull-requests.js';
import { parseUnifiedPatch } from './parse-patch.js';

export type SkippedFileReason =
  | 'missing_patch'
  | 'removed_file'
  | 'generated_or_minified'
  | 'unparseable_patch'
  | 'file_limit_exceeded'
  | 'line_budget_exceeded';

export interface SkippedFile {
  path: string;
  reason: SkippedFileReason;
}

export interface BudgetedFile {
  path: string;
  previousPath?: string;
  status: PullRequestFileStatus;
  patch: string;
  changedNewLines: number[];
  changedLineCount: number;
}

export interface DiffBudgetResult {
  includedFiles: BudgetedFile[];
  skippedFiles: SkippedFile[];
  coverageComplete: boolean;
  totalChangedLinesIncluded: number;
}

const GENERATED_OR_MINIFIED_RE =
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$|\.min\.(js|css)$/i;

/**
 * Applies the deterministic MVP budget (max 25 files, max 750 additions+deletions).
 * Any file without a usable patch, removed without new-side lines, generated/minified,
 * or exceeding limits is recorded in skippedFiles and marks coverageComplete = false.
 */
export function applyDiffBudget(
  files: PullRequestFile[],
  options: {
    maxFiles?: number;
    maxChangedLines?: number;
    truncatedByApiCap?: boolean;
  } = {},
): DiffBudgetResult {
  const maxFiles = options.maxFiles ?? REVIEW_LIMITS.maxChangedFiles;
  const maxChangedLines = options.maxChangedLines ?? REVIEW_LIMITS.maxChangedLines;

  const includedFiles: BudgetedFile[] = [];
  const skippedFiles: SkippedFile[] = [];
  let totalChangedLinesIncluded = 0;

  for (const file of files) {
    if (file.status === 'removed') {
      skippedFiles.push({ path: file.path, reason: 'removed_file' });
      continue;
    }

    if (GENERATED_OR_MINIFIED_RE.test(file.path)) {
      skippedFiles.push({ path: file.path, reason: 'generated_or_minified' });
      continue;
    }

    if (!file.patch || file.patch.trim().length === 0) {
      skippedFiles.push({ path: file.path, reason: 'missing_patch' });
      continue;
    }

    const parsed = parseUnifiedPatch(file.patch);
    if (!parsed) {
      skippedFiles.push({ path: file.path, reason: 'unparseable_patch' });
      continue;
    }

    if (includedFiles.length >= maxFiles) {
      skippedFiles.push({ path: file.path, reason: 'file_limit_exceeded' });
      continue;
    }

    const fileChangedLines = file.additions + file.deletions;
    if (totalChangedLinesIncluded + fileChangedLines > maxChangedLines) {
      skippedFiles.push({ path: file.path, reason: 'line_budget_exceeded' });
      continue;
    }

    totalChangedLinesIncluded += fileChangedLines;
    includedFiles.push({
      path: file.path,
      ...(file.previousPath ? { previousPath: file.previousPath } : {}),
      status: file.status,
      patch: file.patch,
      changedNewLines: parsed.changedNewLines,
      changedLineCount: fileChangedLines,
    });
  }

  const coverageComplete = skippedFiles.length === 0 && !(options.truncatedByApiCap ?? false);

  return {
    includedFiles,
    skippedFiles,
    coverageComplete,
    totalChangedLinesIncluded,
  };
}
