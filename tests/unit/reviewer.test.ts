import { describe, expect, it } from 'vitest';
import type { PullRequestFile } from '../../src/github/pull-requests.js';
import {
  FakeReviewer,
  reviewInputSchema,
  reviewResultSchema,
  validateReviewerPayload,
  type ReviewInput,
} from '../../src/reviewer/index.js';
import { runReviewOrchestration } from '../../src/services/index.js';

const sampleFiles: PullRequestFile[] = [
  {
    path: 'src/auth.ts',
    status: 'modified',
    additions: 3,
    deletions: 1,
    changes: 4,
    patch: '@@ -10,2 +10,4 @@\n-const ok = false;\n+const ok = true;\n+const x = 1;\n+const y = 2;',
  },
];

const sampleReviewInput: ReviewInput = {
  repositoryFullName: 'org/repo',
  pullNumber: 42,
  headSha: 'abc1234',
  files: [
    {
      path: 'src/auth.ts',
      status: 'modified',
      patch: sampleFiles[0]?.patch ?? '',
      changedNewLines: [10, 11, 12],
      changedLineCount: 4,
    },
  ],
  skippedFiles: [],
};

describe('Reviewer schemas, semantic validator, and FakeReviewer', () => {
  it('validates clean, one_finding, and three_findings fixtures', async () => {
    expect(reviewInputSchema.safeParse(sampleReviewInput).success).toBe(true);

    const clean = await new FakeReviewer('clean').review(sampleReviewInput);
    expect(clean.status).toBe('ok');
    expect(clean.findings).toHaveLength(0);
    expect(reviewResultSchema.safeParse(clean).success).toBe(true);

    const one = await new FakeReviewer('one_finding').review(sampleReviewInput);
    expect(one.status).toBe('ok');
    expect(one.findings).toHaveLength(1);
    expect(one.findings[0]?.path).toBe('src/auth.ts');
    expect(one.findings[0]?.line).toBe(10);

    const three = await new FakeReviewer('three_findings').review(sampleReviewInput);
    expect(three.status).toBe('ok');
    expect(three.findings).toHaveLength(3);
  });

  it('discards hallucinated file paths and unchanged lines so they cannot reach output', async () => {
    const wrongFile = await new FakeReviewer('wrong_file').review(sampleReviewInput);
    expect(wrongFile.findings).toEqual([]);
    expect(wrongFile.discardedFindingCount).toBe(1);
    expect(wrongFile.status).toBe('invalid');

    const unchangedLine = await new FakeReviewer('unchanged_line').review(sampleReviewInput);
    expect(unchangedLine.findings).toEqual([]);
    expect(unchangedLine.discardedFindingCount).toBe(1);
    expect(unchangedLine.status).toBe('invalid');
  });

  it('deduplicates findings and caps accepted findings at 3', async () => {
    const dup = await new FakeReviewer('duplicate_findings').review(sampleReviewInput);
    expect(dup.findings).toHaveLength(1);

    const capped = validateReviewerPayload(
      {
        findings: [
          { path: 'src/auth.ts', line: 10, title: 'Bug 1', explanation: 'e1', suggestion: 's1' },
          { path: 'src/auth.ts', line: 11, title: 'Bug 2', explanation: 'e2', suggestion: 's2' },
          { path: 'src/auth.ts', line: 12, title: 'Bug 3', explanation: 'e3', suggestion: 's3' },
          { path: 'src/auth.ts', line: 12, title: 'Bug 4', explanation: 'e4', suggestion: 's4' },
        ],
      },
      sampleReviewInput,
    );
    expect(capped.findings).toHaveLength(3);
    expect(capped.findings.map((f) => f.title)).toEqual(['Bug 1', 'Bug 2', 'Bug 3']);
  });

  it('handles unavailable and invalid fixtures safely', async () => {
    const unavail = await new FakeReviewer('unavailable').review(sampleReviewInput);
    expect(unavail.status).toBe('unavailable');
    expect(unavail.findings).toEqual([]);

    const invalid = await new FakeReviewer('invalid').review(sampleReviewInput);
    expect(invalid.status).toBe('invalid');
    expect(invalid.findings).toEqual([]);
  });

  it('runs full local review orchestration with FakeReviewer and no AI key', async () => {
    const out = await runReviewOrchestration(
      {
        repositoryFullName: 'org/repo',
        pullNumber: 42,
        headSha: 'abc1234',
        files: sampleFiles,
      },
      new FakeReviewer('one_finding'),
    );

    expect(out.effectiveCoverageComplete).toBe(true);
    expect(out.reviewResult.status).toBe('ok');
    expect(out.reviewResult.findings).toHaveLength(1);
    expect(out.reviewResult.findings[0]?.line).toBe(10);
  });
});
