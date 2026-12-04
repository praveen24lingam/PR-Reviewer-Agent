import { describe, expect, it } from 'vitest';
import type { PilotConfig } from '../../src/config/pilot-config.js';
import { createLogger } from '../../src/observability/logger.js';
import type {
  EnqueuePullRequestInput,
  IntakeResult,
  RecordIgnoredDeliveryInput,
  WebhookIntakeStore,
} from '../../src/webhooks/delivery-store.js';
import { processPullRequestWebhook } from '../../src/webhooks/pull-request.js';
import { makePrEvent } from '../fixtures/pull-request-payloads.js';

interface InMemoryRun {
  id: string;
  repositoryId: bigint;
  pullNumber: number;
  headSha: string;
  status: string;
}

interface InMemoryJob {
  id: string;
  reviewRunId: string;
  deliveryId: string;
  status: string;
}

function createInMemoryIntakeStore() {
  const deliveries = new Map<string, { outcome: string }>();
  const runs: InMemoryRun[] = [];
  const jobs: InMemoryJob[] = [];
  let seq = 0;

  const store: WebhookIntakeStore = {
    recordIgnoredDelivery(input: RecordIgnoredDeliveryInput) {
      if (deliveries.has(input.deliveryId)) {
        return Promise.resolve('duplicate');
      }
      deliveries.set(input.deliveryId, { outcome: input.outcome });
      return Promise.resolve('recorded');
    },

    handlePullRequestEvent(input: EnqueuePullRequestInput): Promise<IntakeResult> {
      if (deliveries.has(input.deliveryId)) {
        return Promise.resolve({ status: 'duplicate' });
      }
      deliveries.set(input.deliveryId, { outcome: 'accepted' });

      if (input.action === 'closed') {
        let cancelledRunCount = 0;
        for (const run of runs) {
          if (
            run.repositoryId === input.repositoryId &&
            run.pullNumber === input.pullNumber &&
            ['queued', 'waiting_for_ci', 'reviewing'].includes(run.status)
          ) {
            run.status = 'cancelled';
            cancelledRunCount += 1;
            for (const job of jobs) {
              if (job.reviewRunId === run.id && ['pending', 'retry_wait'].includes(job.status)) {
                job.status = 'cancelled';
              }
            }
          }
        }
        return Promise.resolve({ status: 'cancelled', cancelledRunCount });
      }

      for (const run of runs) {
        if (
          run.repositoryId === input.repositoryId &&
          run.pullNumber === input.pullNumber &&
          run.headSha !== input.headSha &&
          ['queued', 'waiting_for_ci', 'reviewing'].includes(run.status)
        ) {
          run.status = 'superseded';
          for (const job of jobs) {
            if (job.reviewRunId === run.id && ['pending', 'retry_wait'].includes(job.status)) {
              job.status = 'cancelled';
            }
          }
        }
      }

      const existing = runs.find(
        (r) =>
          r.repositoryId === input.repositoryId &&
          r.pullNumber === input.pullNumber &&
          r.headSha === input.headSha,
      );

      if (
        existing &&
        ['queued', 'waiting_for_ci', 'reviewing', 'completed'].includes(existing.status)
      ) {
        return Promise.resolve({ status: 'coalesced', reviewRunId: existing.id });
      }

      seq += 1;
      const runId = `run-${String(seq)}`;
      const jobId = `job-${String(seq)}`;
      runs.push({
        id: runId,
        repositoryId: input.repositoryId,
        pullNumber: input.pullNumber,
        headSha: input.headSha,
        status: 'queued',
      });
      jobs.push({
        id: jobId,
        reviewRunId: runId,
        deliveryId: input.deliveryId,
        status: 'pending',
      });

      return Promise.resolve({ status: 'enqueued', reviewRunId: runId, jobId });
    },

    wakeWaitingRunsForCi() {
      return Promise.resolve({ status: 'no_waiting_runs' });
    },

    requestManualRerun() {
      return Promise.resolve({ status: 'not_found' });
    },
  };

  return { store, deliveries, runs, jobs };
}

const pilotConfig: PilotConfig = {
  repositoryFullName: 'navgurukul-test/pilot-repo',
  targetBranch: 'main',
  selectedCiChecks: ['ci/test'],
  isRepositoryConfigured: true,
};

describe('processPullRequestWebhook', () => {
  it('ignores events when pilot repository is unconfigured placeholder', async () => {
    const { store, jobs } = createInMemoryIntakeStore();
    const result = await processPullRequestWebhook(makePrEvent(), {
      pilotConfig: { ...pilotConfig, isRepositoryConfigured: false },
      intakeStore: store,
      logger: createLogger('test'),
    });

    expect(result).toEqual({ status: 'ignored' });
    expect(jobs).toHaveLength(0);
  });

  it('ignores wrong repository, wrong base branch, unsupported action, and draft PRs', async () => {
    const { store, jobs } = createInMemoryIntakeStore();
    const logger = createLogger('test');

    expect(
      await processPullRequestWebhook(
        makePrEvent({ deliveryId: 'd-repo', repositoryFullName: 'other/repo' }),
        { pilotConfig, intakeStore: store, logger },
      ),
    ).toEqual({ status: 'ignored' });

    expect(
      await processPullRequestWebhook(makePrEvent({ deliveryId: 'd-branch', baseRef: 'develop' }), {
        pilotConfig,
        intakeStore: store,
        logger,
      }),
    ).toEqual({ status: 'ignored' });

    expect(
      await processPullRequestWebhook(makePrEvent({ deliveryId: 'd-action', action: 'labeled' }), {
        pilotConfig,
        intakeStore: store,
        logger,
      }),
    ).toEqual({ status: 'ignored' });

    expect(
      await processPullRequestWebhook(makePrEvent({ deliveryId: 'd-draft', isDraft: true }), {
        pilotConfig,
        intakeStore: store,
        logger,
      }),
    ).toEqual({ status: 'ignored' });

    expect(jobs).toHaveLength(0);
  });

  it('enqueues ready_for_review, deduplicates deliveryId, and coalesces same SHA', async () => {
    const { store, runs, jobs } = createInMemoryIntakeStore();
    const logger = createLogger('test');
    const enqueuedJobs: string[] = [];

    const first = await processPullRequestWebhook(
      makePrEvent({ deliveryId: 'd-ready', action: 'ready_for_review', isDraft: false }),
      {
        pilotConfig,
        intakeStore: store,
        logger,
        onJobEnqueued: (id) => enqueuedJobs.push(id),
      },
    );
    expect(first.status).toBe('enqueued');
    expect(runs).toHaveLength(1);
    expect(jobs).toHaveLength(1);
    expect(enqueuedJobs).toEqual(['job-1']);

    // Duplicate delivery ID
    const dup = await processPullRequestWebhook(
      makePrEvent({ deliveryId: 'd-ready', action: 'ready_for_review' }),
      { pilotConfig, intakeStore: store, logger },
    );
    expect(dup).toEqual({ status: 'duplicate' });
    expect(jobs).toHaveLength(1);

    // Different delivery ID, same PR + head SHA -> coalesced
    const coalesced = await processPullRequestWebhook(
      makePrEvent({ deliveryId: 'd-reopened', action: 'reopened' }),
      { pilotConfig, intakeStore: store, logger },
    );
    expect(coalesced).toEqual({ status: 'coalesced', reviewRunId: 'run-1' });
    expect(jobs).toHaveLength(1);
  });

  it('supersedes older run on new SHA and cancels active run on closed', async () => {
    const { store, runs, jobs } = createInMemoryIntakeStore();
    const logger = createLogger('test');

    await processPullRequestWebhook(makePrEvent({ deliveryId: 'd-1', headSha: 'sha-1' }), {
      pilotConfig,
      intakeStore: store,
      logger,
    });

    const sync = await processPullRequestWebhook(
      makePrEvent({ deliveryId: 'd-2', action: 'synchronize', headSha: 'sha-2' }),
      { pilotConfig, intakeStore: store, logger },
    );
    expect(sync.status).toBe('enqueued');
    expect(runs[0]?.status).toBe('superseded');
    expect(jobs[0]?.status).toBe('cancelled');
    expect(runs[1]?.status).toBe('queued');
    expect(jobs[1]?.status).toBe('pending');

    const closed = await processPullRequestWebhook(
      makePrEvent({ deliveryId: 'd-3', action: 'closed', headSha: 'sha-2' }),
      { pilotConfig, intakeStore: store, logger },
    );
    expect(closed).toEqual({ status: 'cancelled', cancelledRunCount: 1 });
    expect(runs[1]?.status).toBe('cancelled');
    expect(jobs[1]?.status).toBe('cancelled');
  });
});
