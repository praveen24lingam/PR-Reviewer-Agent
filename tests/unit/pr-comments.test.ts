import { describe, expect, it, vi } from 'vitest';
import type { CiInspectionResult } from '../../src/github/ci-checks.js';
import type { OctokitClient } from '../../src/github/client.js';
import {
  formatPrSummaryComment,
  PR_COMMENT_MARKER,
  upsertPrSummaryComment,
} from '../../src/github/pr-comments.js';
import { decideOutcome } from '../../src/services/outcome.js';

const passedCi: CiInspectionResult = {
  configMissing: false,
  checks: [
    {
      name: 'verify',
      state: 'passed',
      conclusion: 'success',
      htmlUrl: 'https://github.com/org/repo/runs/1',
      checkRunId: 1,
    },
  ],
  hasConfirmedFailure: false,
  hasPendingOrMissing: false,
  hasUnexpectedConclusion: false,
  allPassed: true,
};

describe('PR Conversation summary comment', () => {
  const decision = decideOutcome({
    ci: passedCi,
    ciDeadlineReached: false,
    review: {
      status: 'ok',
      findings: [
        {
          path: 'src/calc.ts',
          line: 10,
          title: 'Division by zero',
          explanation: 'Divisor may be zero',
          suggestion: 'Guard divisor === 0',
        },
      ],
      discardedFindingCount: 0,
    },
    coverageComplete: true,
    invalidFindingCount: 0,
  });

  const baseParams = {
    owner: 'org',
    repo: 'repo',
    pullNumber: 7,
    headSha: 'abc1234def5678',
    decision,
    ci: passedCi,
    findings: [
      {
        path: 'src/calc.ts',
        line: 10,
        title: 'Division by zero',
        explanation: 'Divisor may be zero',
        suggestion: 'Guard divisor === 0',
      },
    ],
    skippedFiles: [],
  };

  it('creates a marked comment when none exists and updates it on subsequent runs', async () => {
    const listComments = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ id: 1, body: 'Human comment' }] })
      .mockResolvedValueOnce({
        data: [{ id: 99, body: `${PR_COMMENT_MARKER}\nOld review` }],
      });
    const createComment = vi.fn().mockResolvedValue({ data: { id: 99 } });
    const updateComment = vi.fn().mockResolvedValue({ data: { id: 99 } });

    const octokit = {
      rest: { issues: { listComments, createComment, updateComment } },
    } as unknown as OctokitClient;

    const first = await upsertPrSummaryComment(octokit, baseParams);
    expect(first).toEqual({ action: 'created', commentId: 99 });
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(updateComment).not.toHaveBeenCalled();

    const second = await upsertPrSummaryComment(octokit, baseParams);
    expect(second).toEqual({ action: 'updated', commentId: 99 });
    expect(updateComment).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'org',
        repo: 'repo',
        comment_id: 99,
      }),
    );

    const body = formatPrSummaryComment(baseParams);
    expect(body).toContain(PR_COMMENT_MARKER);
    expect(body).toContain('Division by zero');
    expect(body).toContain('abc1234');
  });
});
