import { describe, expect, it, vi } from 'vitest';
import { CHECK_RUN_NAME, type PilotConfig } from '../../src/config/pilot-config.js';
import {
  buildFileLineUrl,
  formatCheckRunOutput,
  publishCompletedCheckRun,
  upsertInProgressCheckRun,
} from '../../src/github/check-runs.js';
import type { CiInspectionResult } from '../../src/github/ci-checks.js';
import type { OctokitClient } from '../../src/github/client.js';
import { createLogger } from '../../src/observability/logger.js';
import { decideOutcome, verifyPrFreshnessAndPublish } from '../../src/services/index.js';
import { processCheckRunWebhook } from '../../src/webhooks/check-run.js';
import type { WebhookIntakeStore } from '../../src/webhooks/delivery-store.js';

const passedCi: CiInspectionResult = {
  configMissing: false,
  checks: [
    {
      name: 'ci/test',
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

describe('decideOutcome precedence', () => {
  it('returns needs_fixes (failure) when CI fails even if AI is unavailable', () => {
    const decision = decideOutcome({
      ci: {
        ...passedCi,
        checks: [
          { name: 'ci/test', state: 'failed', conclusion: 'failure', htmlUrl: null, checkRunId: 2 },
        ],
        hasConfirmedFailure: true,
        allPassed: false,
      },
      ciDeadlineReached: false,
      review: {
        status: 'unavailable',
        findings: [],
        discardedFindingCount: 0,
        errorCode: 'timeout',
      },
      coverageComplete: false,
      invalidFindingCount: 1,
    });

    expect(decision.outcome).toBe('needs_fixes');
    expect(decision.checkStatus).toBe('completed');
    expect(decision.checkConclusion).toBe('failure');
  });

  it('returns in_progress before deadline and needs_human_review at deadline for pending/missing CI', () => {
    const pendingCi: CiInspectionResult = {
      ...passedCi,
      checks: [
        { name: 'ci/test', state: 'pending', conclusion: null, htmlUrl: null, checkRunId: 3 },
      ],
      hasPendingOrMissing: true,
      allPassed: false,
    };

    const waiting = decideOutcome({
      ci: pendingCi,
      ciDeadlineReached: false,
      review: null,
      coverageComplete: true,
      invalidFindingCount: 0,
    });
    expect(waiting.outcome).toBe('in_progress');
    expect(waiting.checkStatus).toBe('in_progress');
    expect(waiting.checkConclusion).toBeUndefined();

    const timedOut = decideOutcome({
      ci: pendingCi,
      ciDeadlineReached: true,
      review: null,
      coverageComplete: true,
      invalidFindingCount: 0,
    });
    expect(timedOut.outcome).toBe('needs_human_review');
    expect(timedOut.checkConclusion).toBe('neutral');
  });

  it('returns needs_human_review for findings, incomplete coverage, or AI unavailability', () => {
    const withFinding = decideOutcome({
      ci: passedCi,
      ciDeadlineReached: false,
      review: {
        status: 'ok',
        findings: [
          {
            path: 'src/a.ts',
            line: 5,
            title: 'Null check',
            explanation: 'May be null',
            suggestion: 'Guard null',
          },
        ],
        discardedFindingCount: 0,
      },
      coverageComplete: true,
      invalidFindingCount: 0,
    });
    expect(withFinding.outcome).toBe('needs_human_review');
    expect(withFinding.checkConclusion).toBe('neutral');

    const incomplete = decideOutcome({
      ci: passedCi,
      ciDeadlineReached: false,
      review: { status: 'ok', findings: [], discardedFindingCount: 0 },
      coverageComplete: false,
      invalidFindingCount: 0,
    });
    expect(incomplete.outcome).toBe('needs_human_review');
  });

  it('returns pass (success) only when all CI passed, coverage complete, and 0 findings', () => {
    const pass = decideOutcome({
      ci: passedCi,
      ciDeadlineReached: false,
      review: { status: 'ok', findings: [], discardedFindingCount: 0 },
      coverageComplete: true,
      invalidFindingCount: 0,
    });

    expect(pass.outcome).toBe('pass');
    expect(pass.checkStatus).toBe('completed');
    expect(pass.checkConclusion).toBe('success');
  });
});

describe('Check Run Markdown formatting, API updates, and freshness guard', () => {
  it('builds exact SHA-pinned links, escapes Markdown, and formats advisory output', () => {
    const url = buildFileLineUrl('org', 'repo', 'deadbeef', 'src/my [file].ts', 42);
    expect(url).toBe('https://github.com/org/repo/blob/deadbeef/src/my%20%5Bfile%5D.ts#L42');

    const decision = decideOutcome({
      ci: passedCi,
      ciDeadlineReached: false,
      review: { status: 'ok', findings: [], discardedFindingCount: 0 },
      coverageComplete: false,
      invalidFindingCount: 0,
    });

    const formatted = formatCheckRunOutput({
      owner: 'org',
      repo: 'repo',
      headSha: 'deadbeef',
      decision,
      ci: passedCi,
      findings: [
        {
          path: 'src/app.ts',
          line: 10,
          title: 'Possible [bug]',
          explanation: 'Check *null*',
          suggestion: 'Add guard',
        },
      ],
      skippedFiles: [{ path: 'package-lock.json', reason: 'generated_or_minified' }],
    });

    expect(formatted.title).toBe('Needs human review');
    expect(formatted.text).toContain('https://github.com/org/repo/blob/deadbeef/src/app.ts#L10');
    expect(formatted.text).toContain('Possible \\[bug\\]');
    expect(formatted.text).toContain('package\\-lock.json');
    expect(formatted.text).toContain('Advisory only');
  });

  it('updates existing checkRunId on retry/rerun and creates when absent', async () => {
    const create = vi.fn().mockResolvedValue({ data: { id: 500 } });
    const update = vi.fn().mockResolvedValue({ data: { id: 500 } });
    const octokit = { rest: { checks: { create, update } } } as unknown as OctokitClient;

    const createdId = await upsertInProgressCheckRun(octokit, {
      owner: 'org',
      repo: 'repo',
      headSha: 'abc',
    });
    expect(createdId).toBe(BigInt(500));
    expect(create).toHaveBeenCalledTimes(1);

    const updatedId = await publishCompletedCheckRun(octokit, {
      owner: 'org',
      repo: 'repo',
      headSha: 'abc',
      checkRunId: createdId,
      conclusion: 'success',
      output: { title: 'Pass', summary: 'Ok', text: 'Ok' },
    });
    expect(updatedId).toBe(BigInt(500));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('blocks publishing if PR closed, became draft, or head SHA changed', async () => {
    const create = vi.fn();
    const update = vi.fn();
    const get = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          number: 42,
          state: 'closed',
          draft: false,
          base: { ref: 'main', repo: { id: 1, full_name: 'org/repo' } },
          head: { sha: 'abc', repo: { id: 1, full_name: 'org/repo' } },
        },
      })
      .mockResolvedValueOnce({
        data: {
          number: 42,
          state: 'open',
          draft: false,
          base: { ref: 'main', repo: { id: 1, full_name: 'org/repo' } },
          head: { sha: 'newer-sha', repo: { id: 1, full_name: 'org/repo' } },
        },
      });

    const octokit = {
      rest: { pulls: { get }, checks: { create, update } },
    } as unknown as OctokitClient;
    const markRunStale = vi.fn().mockResolvedValue(undefined);
    const decision = decideOutcome({
      ci: passedCi,
      ciDeadlineReached: false,
      review: { status: 'ok', findings: [], discardedFindingCount: 0 },
      coverageComplete: true,
      invalidFindingCount: 0,
    });

    const closedRes = await verifyPrFreshnessAndPublish({
      octokit,
      owner: 'org',
      repo: 'repo',
      pullNumber: 42,
      headSha: 'abc',
      reviewRunId: 'run-1',
      decision,
      ci: passedCi,
      findings: [],
      skippedFiles: [],
      markRunStale,
    });
    expect(closedRes).toEqual({ published: false, reason: 'pr_closed' });
    expect(markRunStale).toHaveBeenCalledWith('run-1', 'cancelled');

    const staleShaRes = await verifyPrFreshnessAndPublish({
      octokit,
      owner: 'org',
      repo: 'repo',
      pullNumber: 42,
      headSha: 'abc',
      reviewRunId: 'run-1',
      decision,
      ci: passedCi,
      findings: [],
      skippedFiles: [],
      markRunStale,
    });
    expect(staleShaRes).toEqual({ published: false, reason: 'head_sha_changed' });
    expect(markRunStale).toHaveBeenCalledWith('run-1', 'superseded');
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('handles check_run.rerequested manual rerun for NavGurukul PR Review', async () => {
    const pilotConfig: PilotConfig = {
      repositoryFullName: 'org/repo',
      targetBranch: 'main',
      selectedCiChecks: ['ci/test'],
      isRepositoryConfigured: true,
    };
    const requestManualRerun = vi.fn().mockResolvedValue({
      status: 'rerun_enqueued',
      reviewRunId: 'run-1',
      jobId: 'job-rerun-1',
      checkRunId: BigInt(777),
    });
    const intakeStore: WebhookIntakeStore = {
      recordIgnoredDelivery: vi.fn(),
      handlePullRequestEvent: vi.fn(),
      wakeWaitingRunsForCi: vi.fn(),
      requestManualRerun,
    };
    const enqueued: string[] = [];

    const res = await processCheckRunWebhook(
      {
        deliveryId: 'd-rerun-1',
        action: 'rerequested',
        repositoryId: 1001,
        repositoryFullName: 'org/repo',
        checkRunId: 777,
        checkRunName: CHECK_RUN_NAME,
        checkRunAppId: 12345,
        headSha: 'abc1234',
      },
      {
        pilotConfig,
        appId: 12345,
        intakeStore,
        logger: createLogger('test'),
        onJobEnqueued: (id) => enqueued.push(id),
      },
    );

    expect(res).toEqual({
      status: 'rerun_enqueued',
      reviewRunId: 'run-1',
      jobId: 'job-rerun-1',
      checkRunId: BigInt(777),
    });
    expect(enqueued).toEqual(['job-rerun-1']);
  });
});
