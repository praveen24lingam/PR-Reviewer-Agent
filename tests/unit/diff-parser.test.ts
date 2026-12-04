import { describe, expect, it } from 'vitest';
import { applyDiffBudget } from '../../src/diff/budget.js';
import { parseUnifiedPatch } from '../../src/diff/parse-patch.js';
import type { PullRequestFile } from '../../src/github/pull-requests.js';

describe('parseUnifiedPatch', () => {
  it('extracts exact new-side line numbers for multi-hunk patches with deletions and EOF marker', () => {
    const patch = [
      '@@ -1,4 +1,5 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
      ' const d = 5;',
      '@@ -10,3 +11,3 @@',
      ' function ok() {',
      '-  return false;',
      '+  return true;',
      ' }',
      '\\ No newline at end of file',
    ].join('\n');

    const parsed = parseUnifiedPatch(patch);
    expect(parsed).toEqual({
      changedNewLines: [2, 3, 12],
      hunkCount: 2,
    });
  });

  it('returns null when patch has no valid hunk headers', () => {
    expect(parseUnifiedPatch('Binary files differ')).toBeNull();
  });
});

describe('applyDiffBudget', () => {
  it('marks removed, generated, and missing-patch files as skipped with incomplete coverage', () => {
    const files: PullRequestFile[] = [
      {
        path: 'src/new.ts',
        status: 'added',
        additions: 2,
        deletions: 0,
        changes: 2,
        patch: '@@ -0,0 +1,2 @@\n+export const x = 1;\n+export const y = 2;',
      },
      {
        path: 'src/renamed.ts',
        previousPath: 'src/old-name.ts',
        status: 'renamed',
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -1,2 +1,2 @@\n-export const a = 1;\n+export const a = 2;',
      },
      {
        path: 'src/deleted.ts',
        status: 'removed',
        additions: 0,
        deletions: 5,
        changes: 5,
        patch: '@@ -1,5 +0,0 @@\n-line',
      },
      {
        path: 'package-lock.json',
        status: 'modified',
        additions: 50,
        deletions: 10,
        changes: 60,
        patch: '@@ -1,1 +1,1 @@\n-a\n+b',
      },
      {
        path: 'assets/logo.png',
        status: 'added',
        additions: 0,
        deletions: 0,
        changes: 0,
      },
    ];

    const result = applyDiffBudget(files);
    expect(result.coverageComplete).toBe(false);
    expect(result.includedFiles).toHaveLength(2);
    expect(result.includedFiles[1]?.previousPath).toBe('src/old-name.ts');
    expect(result.skippedFiles).toEqual([
      { path: 'src/deleted.ts', reason: 'removed_file' },
      { path: 'package-lock.json', reason: 'generated_or_minified' },
      { path: 'assets/logo.png', reason: 'missing_patch' },
    ]);
  });

  it('enforces max 25 files and max 750 changed lines deterministically', () => {
    const manyFiles: PullRequestFile[] = Array.from({ length: 27 }, (_, idx) => ({
      path: `src/file-${String(idx + 1)}.ts`,
      status: 'modified',
      additions: 1,
      deletions: 0,
      changes: 1,
      patch: '@@ -1,1 +1,2 @@\n const x = 1;\n+const y = 2;',
    }));

    const fileCapped = applyDiffBudget(manyFiles);
    expect(fileCapped.includedFiles).toHaveLength(25);
    expect(fileCapped.skippedFiles).toEqual([
      { path: 'src/file-26.ts', reason: 'file_limit_exceeded' },
      { path: 'src/file-27.ts', reason: 'file_limit_exceeded' },
    ]);
    expect(fileCapped.coverageComplete).toBe(false);

    const lineHeavyFiles: PullRequestFile[] = [
      {
        path: 'src/a.ts',
        status: 'modified',
        additions: 400,
        deletions: 100,
        changes: 500,
        patch: '@@ -1,1 +1,2 @@\n a\n+b',
      },
      {
        path: 'src/b.ts',
        status: 'modified',
        additions: 200,
        deletions: 100,
        changes: 300,
        patch: '@@ -1,1 +1,2 @@\n a\n+b',
      },
    ];

    const lineCapped = applyDiffBudget(lineHeavyFiles);
    expect(lineCapped.includedFiles).toHaveLength(1);
    expect(lineCapped.totalChangedLinesIncluded).toBe(500);
    expect(lineCapped.skippedFiles).toEqual([{ path: 'src/b.ts', reason: 'line_budget_exceeded' }]);
    expect(lineCapped.coverageComplete).toBe(false);
  });
});
