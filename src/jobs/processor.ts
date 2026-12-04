import type { CiInspectionResult } from '../github/ci-checks.js';
import type { SafeLogger } from '../observability/logger.js';
import { AppError, describeError } from '../utils/errors.js';
import { computeBackoffMs, isTransientError } from '../utils/retry.js';
import type { ClaimedJob, JobRepository } from './job-repository.js';

/**
 * Result of an attempt to publish a final check result. A result is only published when
 * the PR is still open, ready and on the reviewed head SHA; otherwise the run is stale.
 */
export type PublishResult = 'published' | 'superseded' | 'cancelled';
export type FreshnessResult = 'fresh' | 'superseded' | 'cancelled';

export type JobExecutionOutcome =
  | { kind: 'noop_terminal_run' }
  | { kind: 'finalized_stale_check' }
  | { kind: 'stale'; status: 'superseded' | 'cancelled' }
  | { kind: 'needs_fixes'; failedChecks: string[]; publish: PublishResult }
  | { kind: 'waiting_for_ci'; scheduledAt: Date }
  | { kind: 'ci_deadline_human_review'; missingOrPendingChecks: string[]; publish: PublishResult }
  | { kind: 'reviewed'; publish: PublishResult };

export interface JobProcessorDeps {
  workerId: string;
  jobRepository: JobRepository;
  /**
   * Verifies the PR is still open, ready and on the run's head SHA, then creates or updates
   * the in-progress check. Omitted in unit tests that exercise only the CI/review branches.
   */
  beginJob?: (job: ClaimedJob) => Promise<FreshnessResult>;
  inspectCi: (job: ClaimedJob) => Promise<CiInspectionResult>;
  /** Updates the in-progress check to name the CI checks still being waited for. */
  publishWaitingForCi?: (job: ClaimedJob, ci: CiInspectionResult) => Promise<void>;
  executeReview: (job: ClaimedJob, ci: CiInspectionResult) => Promise<PublishResult>;
  publishCiFailure: (job: ClaimedJob, ci: CiInspectionResult) => Promise<PublishResult>;
  publishCiTimeout: (job: ClaimedJob, ci: CiInspectionResult) => Promise<PublishResult>;
  /** Best effort: completes the check as Needs human review after a permanent failure. */
  publishJobFailure?: (job: ClaimedJob, errorCode: string) => Promise<void>;
  /** Completes the check of a superseded/closed run so it does not stay in progress. */
  finalizeStaleCheck?: (job: ClaimedJob) => Promise<void>;
  logger: SafeLogger;
  maxAttempts?: number;
  now?: () => Date;
}

const TERMINAL_RUN_STATUSES = ['completed', 'cancelled', 'superseded', 'failed'] as const;

const RUN_STATUS_FOR_PUBLISH: Record<PublishResult, 'completed' | 'superseded' | 'cancelled'> = {
  published: 'completed',
  superseded: 'superseded',
  cancelled: 'cancelled',
};

/**
 * Processes a claimed job outside of any database transaction.
 * Enforces CI failure priority, 15-minute CI wait deadline, and bounded retries.
 */
export async function processClaimedJob(
  job: ClaimedJob,
  deps: JobProcessorDeps,
): Promise<JobExecutionOutcome | 'retried' | 'dead'> {
  const maxAttempts = deps.maxAttempts ?? 4;
  const nowFn = deps.now ?? (() => new Date());
  const now = nowFn();
  const logContext = {
    jobId: job.id,
    jobKind: job.kind,
    reviewRunId: job.reviewRunId,
    pullNumber: job.reviewRun.pullNumber,
    shaPrefix: job.reviewRun.headSha.slice(0, 7),
    attempt: job.attempt,
  };

  const complete = async (): Promise<void> => {
    const owned = await deps.jobRepository.completeJob(job.id, deps.workerId);
    if (!owned) {
      deps.logger.warn('Job lease was lost before completion', logContext);
    }
  };

  const finishRun = async (publish: PublishResult): Promise<void> => {
    await deps.jobRepository.updateReviewRunStatus(
      job.reviewRunId,
      RUN_STATUS_FOR_PUBLISH[publish],
      nowFn(),
    );
    await complete();
  };

  const failPermanently = async (errorCode: string, transient: boolean): Promise<'dead'> => {
    await deps.jobRepository.markJobDead(job.id, deps.workerId, errorCode);
    await deps.jobRepository.updateReviewRunStatus(job.reviewRunId, 'failed', nowFn());
    deps.logger.error('Job marked dead', { ...logContext, transient, errorCode });

    if (deps.publishJobFailure && job.kind !== 'finalize_stale') {
      try {
        await deps.publishJobFailure(job, errorCode);
      } catch (publishError) {
        deps.logger.error('Could not publish failure result to the check run', {
          ...logContext,
          ...describeError(publishError),
        });
      }
    }
    return 'dead';
  };

  // A job that keeps crashing the process is reclaimed after each lease expiry; bound it.
  if (job.attempt > maxAttempts) {
    return failPermanently('max_attempts_exceeded', false);
  }

  try {
    if (job.kind === 'finalize_stale') {
      await deps.finalizeStaleCheck?.(job);
      await complete();
      return { kind: 'finalized_stale_check' };
    }

    if ((TERMINAL_RUN_STATUSES as readonly string[]).includes(job.reviewRun.status)) {
      await complete();
      return { kind: 'noop_terminal_run' };
    }

    const freshness = deps.beginJob ? await deps.beginJob(job) : 'fresh';
    if (freshness !== 'fresh') {
      await finishRun(freshness);
      return { kind: 'stale', status: freshness };
    }

    const ci = await deps.inspectCi(job);

    if (ci.hasConfirmedFailure) {
      const publish = await deps.publishCiFailure(job, ci);
      await finishRun(publish);
      const failedChecks = ci.checks.filter((c) => c.state === 'failed').map((c) => c.name);
      return { kind: 'needs_fixes', failedChecks, publish };
    }

    if (ci.hasPendingOrMissing && !ci.configMissing) {
      if (now.getTime() < job.reviewRun.ciDeadlineAt.getTime()) {
        await deps.jobRepository.updateReviewRunStatus(job.reviewRunId, 'waiting_for_ci');
        await deps.publishWaitingForCi?.(job, ci);
        await deps.jobRepository.scheduleCiRecheck(job.reviewRunId, job.reviewRun.ciDeadlineAt);
        await complete();
        return { kind: 'waiting_for_ci', scheduledAt: job.reviewRun.ciDeadlineAt };
      }

      const publish = await deps.publishCiTimeout(job, ci);
      await finishRun(publish);
      const missingOrPendingChecks = ci.checks
        .filter((c) => c.state === 'pending' || c.state === 'missing')
        .map((c) => c.name);
      return { kind: 'ci_deadline_human_review', missingOrPendingChecks, publish };
    }

    await deps.jobRepository.updateReviewRunStatus(job.reviewRunId, 'reviewing');
    const publish = await deps.executeReview(job, ci);
    await finishRun(publish);
    return { kind: 'reviewed', publish };
  } catch (error) {
    const errorCode = error instanceof AppError ? error.code : 'unexpected_error';
    const transient = isTransientError(error);

    if (transient && job.attempt < maxAttempts) {
      const delayMs = computeBackoffMs(job.attempt);
      const retryAt = new Date(nowFn().getTime() + delayMs);
      const owned = await deps.jobRepository.rescheduleJob(
        job.id,
        deps.workerId,
        retryAt,
        errorCode,
      );
      deps.logger.warn('Transient job error; scheduled retry', {
        ...logContext,
        ...describeError(error),
        errorCode,
        delayMs,
        leaseOwned: owned,
      });
      return 'retried';
    }

    deps.logger.warn('Permanent job error', { ...logContext, ...describeError(error) });
    return failPermanently(errorCode, transient);
  }
}
