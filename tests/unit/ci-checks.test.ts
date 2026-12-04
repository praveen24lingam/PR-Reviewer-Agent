import { describe, expect, it, vi } from 'vitest';
import { CHECK_RUN_NAME, type PilotConfig } from '../../src/config/pilot-config.js';
import { evaluateSelectedCiChecks, type GitHubCheckRunRecord } from '../../src/github/ci-checks.js';
import { createLogger } from '../../src/observability/logger.js';
import { processCheckRunWebhook } from '../../src/webhooks/check-run.js';
import { processCheckSuiteWebhook } from '../../src/webhooks/check-suite.js';
import type { WebhookIntakeStore } from '../../src/webhooks/delivery-store.js';

const APP_ID = 12345;

function makeRun(overrides: Partial<GitHubCheckRunRecord> = {}): GitHubCheckRunRecord {
  return {
    id: 1,
    name: 'ci/test',
    status: 'completed',
    conclusion: 'success',
    htmlUrl: 'https://github.com/org/repo/runs/1',
    startedAt: '2026-12-03T10:00:00Z',
    ...overrides,
  };
}

describe('evaluateSelectedCiChecks', () => {
  it('flags configMissing when no selected checks are configured', () => {
    const res = evaluateSelectedCiChecks([], [makeRun()]);
    expect(res.configMissing).toBe(true);
    expect(res.allPassed).toBe(false);
  });

  it('normalizes passed, failed, timed_out, pending, missing, and unexpected conclusions', () => {
    const runs: GitHubCheckRunRecord[] = [
      makeRun({ id: 10, name: 'ci/lint', status: 'completed', conclusion: 'success' }),
      makeRun({ id: 11, name: 'ci/unit', status: 'completed', conclusion: 'failure' }),
      makeRun({ id: 12, name: 'ci/e2e', status: 'completed', conclusion: 'timed_out' }),
      makeRun({ id: 13, name: 'ci/build', status: 'in_progress', conclusion: null }),
      makeRun({ id: 14, name: 'ci/sec', status: 'completed', conclusion: 'action_required' }),
      makeRun({ id: 15, name: 'ci/skip', status: 'completed', conclusion: 'skipped' }),
    ];

    const res = evaluateSelectedCiChecks(
      ['ci/lint', 'ci/unit', 'ci/e2e', 'ci/build', 'ci/missing', 'ci/sec', 'ci/skip'],
      runs,
    );

    expect(res.configMissing).toBe(false);
    expect(res.hasConfirmedFailure).toBe(true);
    expect(res.hasPendingOrMissing).toBe(true);
    expect(res.hasUnexpectedConclusion).toBe(true);
    expect(res.allPassed).toBe(false);
    expect(res.checks.map((c) => [c.name, c.state])).toEqual([
      ['ci/lint', 'passed'],
      ['ci/unit', 'failed'],
      ['ci/e2e', 'failed'],
      ['ci/build', 'pending'],
      ['ci/missing', 'missing'],
      ['ci/sec', 'unexpected'],
      ['ci/skip', 'unexpected'],
    ]);
  });

  it('picks the latest check run by id when multiple exist for the same name', () => {
    const res = evaluateSelectedCiChecks(
      ['ci/test'],
      [
        makeRun({ id: 1, name: 'ci/test', conclusion: 'failure' }),
        makeRun({ id: 2, name: 'ci/test', conclusion: 'success' }),
      ],
    );

    expect(res.allPassed).toBe(true);
    expect(res.checks[0]?.checkRunId).toBe(2);
  });
});

describe('CI webhook wake-up handlers', () => {
  const pilotConfig: PilotConfig = {
    repositoryFullName: 'navgurukul-test/pilot-repo',
    targetBranch: 'main',
    selectedCiChecks: ['ci/test'],
    isRepositoryConfigured: true,
  };

  it('ignores NavGurukul PR Review own check_run events to prevent loops', async () => {
    const recordIgnoredDelivery = vi.fn().mockResolvedValue('recorded');
    const wakeWaitingRunsForCi = vi.fn();
    const intakeStore: WebhookIntakeStore = {
      recordIgnoredDelivery,
      handlePullRequestEvent: vi.fn(),
      wakeWaitingRunsForCi,
      requestManualRerun: vi.fn(),
    };

    const res = await processCheckRunWebhook(
      {
        deliveryId: 'd-self',
        action: 'completed',
        repositoryId: 1001,
        repositoryFullName: 'navgurukul-test/pilot-repo',
        checkRunId: 99,
        checkRunName: CHECK_RUN_NAME,
        checkRunAppId: APP_ID,
        headSha: 'abc1234',
      },
      { pilotConfig, appId: APP_ID, intakeStore, logger: createLogger('test') },
    );

    expect(res).toEqual({ status: 'ignored' });
    expect(wakeWaitingRunsForCi).not.toHaveBeenCalled();
  });

  it('wakes waiting runs on selected check_run.completed and check_suite.completed', async () => {
    const wakeWaitingRunsForCi = vi.fn().mockResolvedValue({ status: 'woken', jobIds: ['j-1'] });
    const intakeStore: WebhookIntakeStore = {
      recordIgnoredDelivery: vi.fn(),
      handlePullRequestEvent: vi.fn(),
      wakeWaitingRunsForCi,
      requestManualRerun: vi.fn(),
    };
    const wokenIds: string[] = [];

    const checkRunRes = await processCheckRunWebhook(
      {
        deliveryId: 'd-ci-1',
        action: 'completed',
        repositoryId: 1001,
        repositoryFullName: 'navgurukul-test/pilot-repo',
        checkRunId: 50,
        checkRunName: 'ci/test',
        checkRunAppId: 15368, // GitHub Actions
        headSha: 'abc1234',
      },
      {
        pilotConfig,
        appId: APP_ID,
        intakeStore,
        logger: createLogger('test'),
        onJobsWoken: (ids) => wokenIds.push(...ids),
      },
    );

    const checkSuiteRes = await processCheckSuiteWebhook(
      {
        deliveryId: 'd-suite-1',
        action: 'completed',
        repositoryId: 1001,
        repositoryFullName: 'navgurukul-test/pilot-repo',
        headSha: 'abc1234',
        checkSuiteAppId: 15368,
      },
      {
        pilotConfig,
        appId: APP_ID,
        intakeStore,
        logger: createLogger('test'),
        onJobsWoken: (ids) => wokenIds.push(...ids),
      },
    );

    expect(checkRunRes).toEqual({ status: 'woken', jobIds: ['j-1'] });
    expect(checkSuiteRes).toEqual({ status: 'woken', jobIds: ['j-1'] });
    expect(wokenIds).toEqual(['j-1', 'j-1']);
  });
});
