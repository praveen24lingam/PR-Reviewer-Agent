import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CiInspectionResult } from '../../src/github/ci-checks.js';
import {
  createJobDispatcher,
  processClaimedJob,
  recoverAndScheduleJobs,
  type ClaimedJob,
  type JobProcessorDeps,
  type JobRepository,
} from '../../src/jobs/index.js';
import { createLogger } from '../../src/observability/logger.js';
import { AppError } from '../../src/utils/errors.js';
import {
  createInMemoryJobRepo,
  makeJob,
  makeRun,
  type StoredRun,
} from '../fixtures/in-memory-job-repo.js';

const logger = createLogger('test');

function claimedFrom(run: StoredRun, overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  const { result: _result, ...reviewRun } = run;
  return {
    id: 'job-1',
    reviewRunId: run.id,
    kind: 'review',
    attempt: 1,
    runAt: new Date('2026-12-03T12:00:00Z'),
    reviewRun: { ...reviewRun },
    ...overrides,
  };
}

const passedCi: CiInspectionResult = {
  configMissing: false,
  checks: [
    { name: 'ci/test', state: 'passed', conclusion: 'success', htmlUrl: null, checkRunId: 1 },
  ],
  hasConfirmedFailure: false,
  hasPendingOrMissing: false,
  hasUnexpectedConclusion: false,
  allPassed: true,
};

function baseDeps(
  repo: JobRepository,
  overrides: Partial<JobProcessorDeps> = {},
): JobProcessorDeps {
  return {
    workerId: 'w1',
    jobRepository: repo,
    inspectCi: () => Promise.resolve(passedCi),
    executeReview: vi.fn().mockResolvedValue('published'),
    publishCiFailure: vi.fn().mockResolvedValue('published'),
    publishCiTimeout: vi.fn().mockResolvedValue('published'),
    logger,
    ...overrides,
  };
}

describe('JobRepository, Dispatcher, Recovery & Processor', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('allows only one worker to claim a single due job concurrently', async () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const { repo } = createInMemoryJobRepo([makeRun()], [makeJob({ runAt: now })]);

    const [claimA, claimB] = await Promise.all([
      repo.claimNextJob('worker-a', now, 60_000),
      repo.claimNextJob('worker-b', now, 60_000),
    ]);

    const winners = [claimA, claimB].filter((c) => c !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.id).toBe('job-1');
  });

  it('never runs two jobs of the same review run at once (C2/C5)', async () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const { repo } = createInMemoryJobRepo(
      [makeRun()],
      [
        makeJob({ id: 'job-review', runAt: now }),
        makeJob({ id: 'job-wake', kind: 'ci_recheck', runAt: now }),
      ],
    );

    const first = await repo.claimNextJob('worker-a', now, 60_000);
    const second = await repo.claimNextJob('worker-b', now, 60_000);
    expect(first?.id).toBe('job-review');
    expect(second).toBeNull();

    await repo.completeJob('job-review', 'worker-a');
    const third = await repo.claimNextJob('worker-b', now, 60_000);
    expect(third?.id).toBe('job-wake');
  });

  it('recovers expired leases on startup and schedules one-shot future timer', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-03T12:00:00Z');
    vi.setSystemTime(baseTime);

    const { repo, jobs } = createInMemoryJobRepo(
      [makeRun(), makeRun({ id: 'run-2', pullNumber: 43 })],
      [
        makeJob({
          id: 'job-expired',
          status: 'running',
          runAt: new Date(baseTime.getTime() - 120_000),
          attempt: 1,
          lockedBy: 'dead-worker',
          leaseUntil: new Date(baseTime.getTime() - 1_000),
        }),
        makeJob({
          id: 'job-future',
          reviewRunId: 'run-2',
          kind: 'ci_recheck',
          runAt: new Date(baseTime.getTime() + 5_000),
        }),
      ],
    );

    const handled: string[] = [];
    const dispatcher = createJobDispatcher({
      workerId: 'worker-1',
      jobRepository: repo,
      logger,
      handleJob: async (job) => {
        handled.push(job.id);
        await repo.completeJob(job.id, 'worker-1');
      },
    });

    const recovered = await recoverAndScheduleJobs(repo, dispatcher, logger, baseTime);
    expect(recovered).toBe(1);
    expect(handled).toEqual(['job-expired']);
    expect(jobs.get('job-future')?.status).toBe('pending');

    await vi.advanceTimersByTimeAsync(5_000);
    expect(handled).toEqual(['job-expired', 'job-future']);
    dispatcher.stop();
  });

  it('reclaims a job orphaned by a dead worker once its lease expires, without a restart (H-1)', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-03T12:00:00Z');
    vi.setSystemTime(baseTime);

    // The previous instance died mid-job; its lease is still valid when this instance starts.
    const { repo, jobs } = createInMemoryJobRepo(
      [makeRun()],
      [
        makeJob({
          status: 'running',
          attempt: 1,
          lockedBy: 'old-instance',
          leaseUntil: new Date(baseTime.getTime() + 60_000),
        }),
      ],
    );

    const handled: string[] = [];
    const dispatcher = createJobDispatcher({
      workerId: 'new-instance',
      jobRepository: repo,
      logger,
      handleJob: async (job) => {
        handled.push(job.id);
        await repo.completeJob(job.id, 'new-instance');
      },
    });

    await recoverAndScheduleJobs(repo, dispatcher, logger, baseTime);
    expect(handled).toEqual([]);

    await vi.advanceTimersByTimeAsync(61_000);
    expect(handled).toEqual(['job-1']);
    expect(jobs.get('job-1')?.status).toBe('completed');
    expect(jobs.get('job-1')?.attempt).toBe(2);
    dispatcher.stop();
  });

  it('rejects completion by a worker that lost its lease (H-5)', async () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const { repo, jobs } = createInMemoryJobRepo([makeRun()], [makeJob({ runAt: now })]);

    await repo.claimNextJob('slow-worker', now, 1_000);
    const later = new Date(now.getTime() + 5_000);
    const reclaimed = await repo.claimNextJob('fresh-worker', later, 60_000);
    expect(reclaimed?.id).toBe('job-1');

    expect(await repo.completeJob('job-1', 'slow-worker')).toBe(false);
    expect(jobs.get('job-1')?.status).toBe('running');
    expect(jobs.get('job-1')?.lockedBy).toBe('fresh-worker');
  });

  it('survives database errors in the dispatcher and retries later instead of crashing (H-3)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
    const { repo } = createInMemoryJobRepo([makeRun()], [makeJob()]);

    let failNext = true;
    const flakyRepo: JobRepository = {
      ...repo,
      claimNextJob: (...args) => {
        if (failNext) {
          failNext = false;
          return Promise.reject(
            Object.assign(new Error('connect ECONNREFUSED'), { code: 'P1001' }),
          );
        }
        return repo.claimNextJob(...args);
      },
    };

    const handled: string[] = [];
    const dispatcher = createJobDispatcher({
      workerId: 'w1',
      jobRepository: flakyRepo,
      logger,
      errorRetryDelayMs: 10_000,
      handleJob: async (job) => {
        handled.push(job.id);
        await repo.completeJob(job.id, 'w1');
      },
    });

    await expect(dispatcher.triggerNow()).resolves.toBeUndefined();
    expect(handled).toEqual([]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(handled).toEqual(['job-1']);
    dispatcher.stop();
  });

  it('does not spin on the database when due work is blocked', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-03T12:00:00Z');
    vi.setSystemTime(now);
    const { repo } = createInMemoryJobRepo([makeRun()], [makeJob({ runAt: now })]);

    // Another instance keeps winning the race, so claims return nothing while the next
    // run_at stays in the past.
    const claimNextJob = vi.fn().mockResolvedValue(null);
    const dispatcher = createJobDispatcher({
      workerId: 'w1',
      jobRepository: { ...repo, claimNextJob },
      logger,
      handleJob: () => Promise.resolve(),
    });

    await dispatcher.triggerNow();
    await vi.advanceTimersByTimeAsync(5_000);
    // One claim per idle second at most, never a tight loop.
    expect(claimNextJob.mock.calls.length).toBeLessThanOrEqual(7);
    dispatcher.stop();
  });

  it('waits for the running job on graceful shutdown', async () => {
    const { repo } = createInMemoryJobRepo([makeRun()], [makeJob()]);
    let release: () => void = () => undefined;
    const handleJob = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const dispatcher = createJobDispatcher({
      workerId: 'w1',
      jobRepository: repo,
      logger,
      handleJob,
    });

    void dispatcher.triggerNow();
    await vi.waitFor(() => {
      expect(handleJob).toHaveBeenCalledTimes(1);
    });
    dispatcher.stop();

    let idle = false;
    const idlePromise = dispatcher.waitForIdle().then(() => {
      idle = true;
    });
    await Promise.resolve();
    expect(idle).toBe(false);
    release();
    await idlePromise;
    expect(idle).toBe(true);
  });

  it('enforces CI failure priority, 15-minute wait/timeout, and early CI pass', async () => {
    const start = new Date('2026-12-03T12:00:00Z');
    const deadline = new Date(start.getTime() + 15 * 60 * 1000);
    const { repo, runs, jobs } = createInMemoryJobRepo(
      [makeRun({ ciDeadlineAt: deadline })],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1', leaseUntil: deadline })],
    );

    const pendingCi: CiInspectionResult = {
      configMissing: false,
      checks: [
        { name: 'ci/test', state: 'pending', conclusion: null, htmlUrl: null, checkRunId: 1 },
      ],
      hasConfirmedFailure: false,
      hasPendingOrMissing: true,
      hasUnexpectedConclusion: false,
      allPassed: false,
    };

    const publishWaitingForCi = vi.fn().mockResolvedValue(undefined);
    const publishCiFailure = vi.fn().mockResolvedValue('published');
    const publishCiTimeout = vi.fn().mockResolvedValue('published');
    const executeReview = vi.fn().mockResolvedValue('published');

    // 1. Before deadline with pending CI -> waiting_for_ci + ci_recheck scheduled at deadline
    const initialRun = runs.get('run-1') ?? makeRun({ ciDeadlineAt: deadline });
    const claimed1 = claimedFrom(initialRun);
    const res1 = await processClaimedJob(
      claimed1,
      baseDeps(repo, {
        inspectCi: () => Promise.resolve(pendingCi),
        publishWaitingForCi,
        executeReview,
        publishCiFailure,
        publishCiTimeout,
        now: () => start,
      }),
    );
    expect(res1).toEqual({ kind: 'waiting_for_ci', scheduledAt: deadline });
    expect(runs.get('run-1')?.status).toBe('waiting_for_ci');
    expect(publishWaitingForCi).toHaveBeenCalledWith(claimed1, pendingCi);
    expect(jobs.size).toBe(2);

    // 2. At deadline with still-pending CI -> publishCiTimeout
    const waitingRun = runs.get('run-1') ?? initialRun;
    const res2 = await processClaimedJob(
      claimedFrom(waitingRun, { id: 'job-2' }),
      baseDeps(repo, {
        inspectCi: () => Promise.resolve(pendingCi),
        executeReview,
        publishCiFailure,
        publishCiTimeout,
        now: () => deadline,
      }),
    );
    expect(res2).toEqual({
      kind: 'ci_deadline_human_review',
      missingOrPendingChecks: ['ci/test'],
      publish: 'published',
    });
    expect(publishCiTimeout).toHaveBeenCalledTimes(1);
    expect(executeReview).not.toHaveBeenCalled();

    // 3. Confirmed CI failure -> publishCiFailure immediately, AI never runs
    const failedCi: CiInspectionResult = {
      ...pendingCi,
      checks: [
        { name: 'ci/test', state: 'failed', conclusion: 'failure', htmlUrl: null, checkRunId: 2 },
      ],
      hasConfirmedFailure: true,
      hasPendingOrMissing: false,
    };
    const res3 = await processClaimedJob(
      claimedFrom({ ...waitingRun, status: 'waiting_for_ci' }),
      baseDeps(repo, {
        inspectCi: () => Promise.resolve(failedCi),
        executeReview,
        publishCiFailure,
        publishCiTimeout,
        now: () => start,
      }),
    );
    expect(res3).toEqual({ kind: 'needs_fixes', failedChecks: ['ci/test'], publish: 'published' });
    expect(publishCiFailure).toHaveBeenCalledTimes(1);
    expect(executeReview).not.toHaveBeenCalled();
  });

  it('runs the AI review immediately when CI already passed (A4)', async () => {
    const { repo, runs } = createInMemoryJobRepo(
      [makeRun()],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1' })],
    );
    const executeReview = vi.fn().mockResolvedValue('published');
    const res = await processClaimedJob(claimedFrom(makeRun()), baseDeps(repo, { executeReview }));
    expect(res).toEqual({ kind: 'reviewed', publish: 'published' });
    expect(executeReview).toHaveBeenCalledTimes(1);
    expect(runs.get('run-1')?.status).toBe('completed');
  });

  it('keeps the run superseded when the freshness guard blocks publishing (H-4)', async () => {
    const { repo, runs, jobs } = createInMemoryJobRepo(
      [makeRun()],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1' })],
    );
    const executeReview = vi.fn(async () => {
      // The guard marks the run superseded when it sees a newer head SHA.
      await repo.updateReviewRunStatus('run-1', 'superseded');
      return 'superseded' as const;
    });

    const res = await processClaimedJob(claimedFrom(makeRun()), baseDeps(repo, { executeReview }));
    expect(res).toEqual({ kind: 'reviewed', publish: 'superseded' });
    expect(runs.get('run-1')?.status).toBe('superseded');
    expect(jobs.get('job-1')?.status).toBe('completed');
  });

  it('does not overwrite a run cancelled by a PR close while the job was running (H-4)', async () => {
    const { repo, runs } = createInMemoryJobRepo(
      [makeRun()],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1' })],
    );
    const executeReview = vi.fn(() => {
      const run = runs.get('run-1');
      if (run) {
        run.status = 'cancelled'; // closed webhook arrives mid-review
      }
      return Promise.resolve('published' as const);
    });

    await processClaimedJob(claimedFrom(makeRun()), baseDeps(repo, { executeReview }));
    expect(runs.get('run-1')?.status).toBe('cancelled');
  });

  it('stops before CI inspection when beginJob finds the PR stale', async () => {
    const { repo, runs } = createInMemoryJobRepo(
      [makeRun()],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1' })],
    );
    const inspectCi = vi.fn();
    const res = await processClaimedJob(
      claimedFrom(makeRun()),
      baseDeps(repo, { beginJob: () => Promise.resolve('cancelled'), inspectCi }),
    );
    expect(res).toEqual({ kind: 'stale', status: 'cancelled' });
    expect(inspectCi).not.toHaveBeenCalled();
    expect(runs.get('run-1')?.status).toBe('cancelled');
  });

  it('retries transient errors with backoff and marks permanent or exhausted jobs dead', async () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const { repo, jobs } = createInMemoryJobRepo(
      [makeRun()],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1', leaseUntil: now })],
    );
    const baseJob = claimedFrom(makeRun());

    // Transient error on attempt 1 -> retried
    const transientRes = await processClaimedJob(
      baseJob,
      baseDeps(repo, {
        inspectCi: () => Promise.reject(new AppError('github_rate_limit', '429', true)),
        maxAttempts: 3,
        now: () => now,
      }),
    );
    expect(transientRes).toBe('retried');
    expect(jobs.get('job-1')?.status).toBe('retry_wait');

    // Re-claim, then a permanent error -> dead immediately, with a failure result published
    await repo.claimNextJob('w1', new Date(now.getTime() + 600_000), 60_000);
    const publishJobFailure = vi.fn().mockResolvedValue(undefined);
    const permRes = await processClaimedJob(
      { ...baseJob, attempt: 2 },
      baseDeps(repo, {
        inspectCi: () => Promise.reject(new AppError('invalid_installation', '404', false)),
        publishJobFailure,
        maxAttempts: 3,
        now: () => now,
      }),
    );
    expect(permRes).toBe('dead');
    expect(jobs.get('job-1')?.status).toBe('dead');
    expect(publishJobFailure).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'job-1' }),
      'invalid_installation',
    );
  });

  it('treats Prisma connectivity errors as transient', async () => {
    const { repo, jobs } = createInMemoryJobRepo(
      [makeRun()],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1' })],
    );
    const res = await processClaimedJob(
      claimedFrom(makeRun()),
      baseDeps(repo, {
        inspectCi: () => Promise.reject(Object.assign(new Error('db down'), { code: 'P1001' })),
      }),
    );
    expect(res).toBe('retried');
    expect(jobs.get('job-1')?.status).toBe('retry_wait');
  });

  it('marks a job dead after too many claims so a crash loop is bounded (L-2)', async () => {
    const { repo, jobs, runs } = createInMemoryJobRepo(
      [makeRun()],
      [makeJob({ status: 'running', attempt: 5, lockedBy: 'w1' })],
    );
    const inspectCi = vi.fn();
    const res = await processClaimedJob(
      claimedFrom(makeRun(), { attempt: 5 }),
      baseDeps(repo, { inspectCi, maxAttempts: 4 }),
    );
    expect(res).toBe('dead');
    expect(inspectCi).not.toHaveBeenCalled();
    expect(jobs.get('job-1')?.lastErrorCode).toBe('max_attempts_exceeded');
    expect(runs.get('run-1')?.status).toBe('failed');
  });

  it('completes as noop when review_run is already cancelled or superseded', async () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const { repo, jobs } = createInMemoryJobRepo(
      [makeRun({ status: 'superseded' })],
      [makeJob({ status: 'running', attempt: 1, lockedBy: 'w1', leaseUntil: now })],
    );

    const inspectCi = vi.fn();
    const res = await processClaimedJob(
      claimedFrom(makeRun({ status: 'superseded' })),
      baseDeps(repo, { inspectCi }),
    );

    expect(res).toEqual({ kind: 'noop_terminal_run' });
    expect(inspectCi).not.toHaveBeenCalled();
    expect(jobs.get('job-1')?.status).toBe('completed');
  });

  it('runs finalize_stale jobs for terminal runs so old checks do not stay in progress (M-4)', async () => {
    const { repo, jobs } = createInMemoryJobRepo(
      [makeRun({ status: 'superseded', githubCheckRunId: BigInt(9) })],
      [makeJob({ kind: 'finalize_stale', status: 'running', attempt: 1, lockedBy: 'w1' })],
    );
    const finalizeStaleCheck = vi.fn().mockResolvedValue(undefined);
    const res = await processClaimedJob(
      claimedFrom(makeRun({ status: 'superseded', githubCheckRunId: BigInt(9) }), {
        kind: 'finalize_stale',
      }),
      baseDeps(repo, { finalizeStaleCheck }),
    );
    expect(res).toEqual({ kind: 'finalized_stale_check' });
    expect(finalizeStaleCheck).toHaveBeenCalledTimes(1);
    expect(jobs.get('job-1')?.status).toBe('completed');
  });
});
