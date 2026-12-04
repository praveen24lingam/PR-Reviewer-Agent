import {
  ACTIVE_RUN_STATUSES,
  type ClaimedJob,
  type JobKind,
  type JobRepository,
  type JobStatus,
  type RunResultRecord,
} from '../../src/jobs/job-repository.js';

export interface StoredRun {
  id: string;
  repositoryId: bigint;
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  baseRef: string;
  installationId: bigint | null;
  status: string;
  githubCheckRunId: bigint | null;
  attempt: number;
  ciDeadlineAt: Date;
  result?: RunResultRecord;
}

export interface StoredJob {
  id: string;
  reviewRunId: string;
  kind: JobKind;
  status: JobStatus;
  runAt: Date;
  attempt: number;
  lockedBy: string | null;
  leaseUntil: Date | null;
  lastErrorCode: string | null;
}

export function makeRun(overrides: Partial<StoredRun> = {}): StoredRun {
  const now = new Date('2026-12-03T12:00:00Z');
  return {
    id: 'run-1',
    repositoryId: BigInt(1001),
    repositoryFullName: 'org/repo',
    pullNumber: 42,
    headSha: 'abc1234',
    baseRef: 'main',
    installationId: BigInt(55),
    status: 'queued',
    githubCheckRunId: null,
    attempt: 1,
    ciDeadlineAt: new Date(now.getTime() + 15 * 60 * 1000),
    ...overrides,
  };
}

export function makeJob(overrides: Partial<StoredJob> = {}): StoredJob {
  return {
    id: 'job-1',
    reviewRunId: 'run-1',
    kind: 'review',
    status: 'pending',
    runAt: new Date('2026-12-03T12:00:00Z'),
    attempt: 0,
    lockedBy: null,
    leaseUntil: null,
    lastErrorCode: null,
    ...overrides,
  };
}

/**
 * In-memory JobRepository mirroring the Prisma implementation's semantics: expired leases are
 * reclaimable, one running job per review run, lease-owner-checked writes, and run status
 * transitions only from active statuses.
 */
export function createInMemoryJobRepo(initialRuns: StoredRun[], initialJobs: StoredJob[]) {
  const runs = new Map(initialRuns.map((r) => [r.id, { ...r }]));
  const jobs = new Map(initialJobs.map((j) => [j.id, { ...j }]));
  let seq = initialJobs.length;

  const hasRunningSibling = (job: StoredJob): boolean =>
    Array.from(jobs.values()).some(
      (other) =>
        other.reviewRunId === job.reviewRunId && other.id !== job.id && other.status === 'running',
    );

  const owned = (jobId: string, workerId: string): StoredJob | undefined => {
    const job = jobs.get(jobId);
    return job && job.status === 'running' && job.lockedBy === workerId ? job : undefined;
  };

  const repo: JobRepository = {
    claimNextJob(workerId, now, leaseDurationMs) {
      const due = Array.from(jobs.values())
        .filter(
          (j) =>
            ((j.status === 'pending' || j.status === 'retry_wait') && j.runAt <= now) ||
            (j.status === 'running' && j.leaseUntil !== null && j.leaseUntil < now),
        )
        .filter((j) => !hasRunningSibling(j))
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime());

      const target = due[0];
      if (!target) {
        return Promise.resolve(null);
      }
      const run = runs.get(target.reviewRunId);
      if (!run) {
        return Promise.resolve(null);
      }

      if (target.status === 'running') {
        target.lastErrorCode = 'lease_expired';
      }
      target.status = 'running';
      target.lockedBy = workerId;
      target.leaseUntil = new Date(now.getTime() + leaseDurationMs);
      target.attempt += 1;

      const claimed: ClaimedJob = {
        id: target.id,
        reviewRunId: target.reviewRunId,
        kind: target.kind,
        attempt: target.attempt,
        runAt: target.runAt,
        reviewRun: {
          id: run.id,
          repositoryId: run.repositoryId,
          repositoryFullName: run.repositoryFullName,
          pullNumber: run.pullNumber,
          headSha: run.headSha,
          baseRef: run.baseRef,
          installationId: run.installationId,
          status: run.status,
          githubCheckRunId: run.githubCheckRunId,
          attempt: run.attempt,
          ciDeadlineAt: run.ciDeadlineAt,
        },
      };
      return Promise.resolve(claimed);
    },

    completeJob(jobId, workerId) {
      const job = owned(jobId, workerId);
      if (!job) {
        return Promise.resolve(false);
      }
      job.status = 'completed';
      job.lockedBy = null;
      job.leaseUntil = null;
      return Promise.resolve(true);
    },

    rescheduleJob(jobId, workerId, runAt, errorCode) {
      const job = owned(jobId, workerId);
      if (!job) {
        return Promise.resolve(false);
      }
      job.status = 'retry_wait';
      job.runAt = runAt;
      job.lockedBy = null;
      job.leaseUntil = null;
      job.lastErrorCode = errorCode;
      return Promise.resolve(true);
    },

    markJobDead(jobId, workerId, errorCode) {
      const job = owned(jobId, workerId);
      if (!job) {
        return Promise.resolve(false);
      }
      job.status = 'dead';
      job.lockedBy = null;
      job.leaseUntil = null;
      job.lastErrorCode = errorCode;
      return Promise.resolve(true);
    },

    recoverExpiredLeases(now) {
      let count = 0;
      for (const job of jobs.values()) {
        if (job.status === 'running' && job.leaseUntil && job.leaseUntil < now) {
          job.status = 'retry_wait';
          job.runAt = now;
          job.lockedBy = null;
          job.leaseUntil = null;
          job.lastErrorCode = 'lease_expired';
          count += 1;
        }
      }
      return Promise.resolve(count);
    },

    getNextRunAt() {
      const candidates = Array.from(jobs.values()).flatMap((j) => {
        if ((j.status === 'pending' || j.status === 'retry_wait') && !hasRunningSibling(j)) {
          return [j.runAt];
        }
        if (j.status === 'running' && j.leaseUntil) {
          return [j.leaseUntil];
        }
        return [];
      });
      candidates.sort((a, b) => a.getTime() - b.getTime());
      return Promise.resolve(candidates[0] ?? null);
    },

    scheduleCiRecheck(reviewRunId, runAt) {
      const existing = Array.from(jobs.values()).find(
        (j) =>
          j.reviewRunId === reviewRunId &&
          j.kind === 'ci_recheck' &&
          (j.status === 'pending' || j.status === 'retry_wait'),
      );
      if (existing) {
        return Promise.resolve(null);
      }
      seq += 1;
      const id = `job-${String(seq)}`;
      jobs.set(id, makeJob({ id, reviewRunId, kind: 'ci_recheck', runAt }));
      return Promise.resolve(id);
    },

    updateReviewRunStatus(reviewRunId, status) {
      const run = runs.get(reviewRunId);
      if (!run || !(ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status)) {
        return Promise.resolve(false);
      }
      run.status = status;
      return Promise.resolve(true);
    },

    saveCheckRunId(reviewRunId, checkRunId) {
      const run = runs.get(reviewRunId);
      if (run) {
        run.githubCheckRunId = checkRunId;
      }
      return Promise.resolve();
    },

    saveRunResult(reviewRunId, record) {
      const run = runs.get(reviewRunId);
      if (run) {
        run.result = record;
      }
      return Promise.resolve();
    },
  };

  return { repo, runs, jobs };
}
