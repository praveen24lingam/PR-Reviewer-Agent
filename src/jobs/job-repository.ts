import { Prisma, type PrismaClient } from '@prisma/client';

export type JobKind = 'review' | 'ci_recheck' | 'manual_rerun' | 'finalize_stale';
export type JobStatus = 'pending' | 'running' | 'completed' | 'retry_wait' | 'dead' | 'cancelled';
export type ReviewRunStatus =
  'queued' | 'waiting_for_ci' | 'reviewing' | 'completed' | 'superseded' | 'cancelled' | 'failed';

/** Run statuses that a worker may still move forward. Terminal statuses are never overwritten. */
export const ACTIVE_RUN_STATUSES = ['queued', 'waiting_for_ci', 'reviewing'] as const;

export interface ClaimedJob {
  id: string;
  reviewRunId: string;
  kind: JobKind;
  attempt: number;
  runAt: Date;
  reviewRun: {
    id: string;
    repositoryId: bigint;
    repositoryFullName: string;
    pullNumber: number;
    headSha: string;
    baseRef: string;
    prAuthor?: string | null;
    installationId: bigint | null;
    status: string;
    githubCheckRunId: bigint | null;
    attempt: number;
    ciDeadlineAt: Date;
  };
}

export interface RunResultRecord {
  coverageComplete: boolean | null;
  /** Outcome, reasons, findings and skipped-file metadata only. Never diffs or prompts. */
  result: Prisma.InputJsonValue;
}

export interface JobRepository {
  claimNextJob(workerId: string, now: Date, leaseDurationMs: number): Promise<ClaimedJob | null>;
  /** The lease-owning write methods return false when this worker no longer owns the job. */
  completeJob(jobId: string, workerId: string): Promise<boolean>;
  rescheduleJob(jobId: string, workerId: string, runAt: Date, errorCode: string): Promise<boolean>;
  markJobDead(jobId: string, workerId: string, errorCode: string): Promise<boolean>;
  recoverExpiredLeases(now: Date): Promise<number>;
  getNextRunAt(): Promise<Date | null>;
  scheduleCiRecheck(reviewRunId: string, runAt: Date): Promise<string | null>;
  /** Moves an active run to a new status. Returns false if the run was already terminal. */
  updateReviewRunStatus(
    reviewRunId: string,
    status: ReviewRunStatus,
    completedAt?: Date,
  ): Promise<boolean>;
  saveCheckRunId(reviewRunId: string, checkRunId: bigint): Promise<void>;
  saveRunResult(reviewRunId: string, record: RunResultRecord): Promise<void>;
}

// Short claim transactions; maxWait tolerates a Neon compute waking from scale-to-zero.
const CLAIM_TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Prisma-backed job repository using short transactions and parameterized
 * SELECT ... FOR UPDATE SKIP LOCKED for atomic job claiming.
 * Never holds a DB transaction open during GitHub or LLM network calls.
 *
 * Claiming guarantees:
 * - a job is claimed by one worker at a time (row lock + SKIP LOCKED);
 * - a running job whose lease expired is reclaimable without a process restart;
 * - at most one job per review run is running (partial unique index from migration 0002,
 *   plus the NOT EXISTS filter so blocked jobs are skipped instead of erroring).
 */
export function createPrismaJobRepository(prisma: PrismaClient): JobRepository {
  const ownedRunningJob = (jobId: string, workerId: string) => ({
    id: jobId,
    status: 'running',
    lockedBy: workerId,
  });

  return {
    async claimNextJob(
      workerId: string,
      now: Date,
      leaseDurationMs: number,
    ): Promise<ClaimedJob | null> {
      const leaseUntil = new Date(now.getTime() + leaseDurationMs);

      try {
        return await prisma.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>(
            Prisma.sql`
              SELECT j.id, j.status
              FROM review_jobs j
              WHERE (
                  (j.status IN ('pending', 'retry_wait') AND j.run_at <= ${now})
                  OR (j.status = 'running' AND j.lease_until < ${now})
                )
                AND NOT EXISTS (
                  SELECT 1
                  FROM review_jobs other
                  WHERE other.review_run_id = j.review_run_id
                    AND other.id <> j.id
                    AND other.status = 'running'
                )
              ORDER BY j.run_at ASC
              LIMIT 1
              FOR UPDATE OF j SKIP LOCKED
            `,
          );

          const target = rows[0];
          if (!target) {
            return null;
          }

          const updated = await tx.reviewJob.update({
            where: { id: target.id },
            data: {
              status: 'running',
              lockedBy: workerId,
              leaseUntil,
              attempt: { increment: 1 },
              ...(target.status === 'running' ? { lastErrorCode: 'lease_expired' } : {}),
            },
            include: {
              reviewRun: true,
            },
          });

          return {
            id: updated.id,
            reviewRunId: updated.reviewRunId,
            kind: updated.kind as JobKind,
            attempt: updated.attempt,
            runAt: updated.runAt,
            reviewRun: {
              id: updated.reviewRun.id,
              repositoryId: updated.reviewRun.repositoryId,
              repositoryFullName: updated.reviewRun.repositoryFullName,
              pullNumber: updated.reviewRun.pullNumber,
              headSha: updated.reviewRun.headSha,
              baseRef: updated.reviewRun.baseRef,
              prAuthor: updated.reviewRun.prAuthor,
              installationId: updated.reviewRun.installationId,
              status: updated.reviewRun.status,
              githubCheckRunId: updated.reviewRun.githubCheckRunId,
              attempt: updated.reviewRun.attempt,
              ciDeadlineAt: updated.reviewRun.ciDeadlineAt,
            },
          };
        }, CLAIM_TRANSACTION_OPTIONS);
      } catch (error) {
        // Another worker started a job for the same review run concurrently; the partial
        // unique index rejected this claim. Nothing to do now; it becomes claimable later.
        if (isUniqueViolation(error)) {
          return null;
        }
        throw error;
      }
    },

    async completeJob(jobId: string, workerId: string): Promise<boolean> {
      const result = await prisma.reviewJob.updateMany({
        where: ownedRunningJob(jobId, workerId),
        data: {
          status: 'completed',
          lockedBy: null,
          leaseUntil: null,
        },
      });
      return result.count === 1;
    },

    async rescheduleJob(
      jobId: string,
      workerId: string,
      runAt: Date,
      errorCode: string,
    ): Promise<boolean> {
      const result = await prisma.reviewJob.updateMany({
        where: ownedRunningJob(jobId, workerId),
        data: {
          status: 'retry_wait',
          runAt,
          lockedBy: null,
          leaseUntil: null,
          lastErrorCode: errorCode,
        },
      });
      return result.count === 1;
    },

    async markJobDead(jobId: string, workerId: string, errorCode: string): Promise<boolean> {
      const result = await prisma.reviewJob.updateMany({
        where: ownedRunningJob(jobId, workerId),
        data: {
          status: 'dead',
          lockedBy: null,
          leaseUntil: null,
          lastErrorCode: errorCode,
        },
      });
      return result.count === 1;
    },

    async recoverExpiredLeases(now: Date): Promise<number> {
      const result = await prisma.reviewJob.updateMany({
        where: {
          status: 'running',
          leaseUntil: { lt: now },
        },
        data: {
          status: 'retry_wait',
          runAt: now,
          lockedBy: null,
          leaseUntil: null,
          lastErrorCode: 'lease_expired',
        },
      });
      return result.count;
    },

    async getNextRunAt(): Promise<Date | null> {
      // Mirrors the claim predicate: jobs blocked by a running sibling are excluded, and a
      // running job's lease expiry is a wake-up time so orphaned work is always recovered.
      const rows = await prisma.$queryRaw<Array<{ next_at: Date | null }>>(
        Prisma.sql`
          SELECT MIN(candidate.at) AS next_at
          FROM (
            SELECT j.run_at AS at
            FROM review_jobs j
            WHERE j.status IN ('pending', 'retry_wait')
              AND NOT EXISTS (
                SELECT 1
                FROM review_jobs other
                WHERE other.review_run_id = j.review_run_id
                  AND other.id <> j.id
                  AND other.status = 'running'
              )
            UNION ALL
            SELECT j.lease_until AS at
            FROM review_jobs j
            WHERE j.status = 'running' AND j.lease_until IS NOT NULL
          ) AS candidate
        `,
      );
      return rows[0]?.next_at ?? null;
    },

    async scheduleCiRecheck(reviewRunId: string, runAt: Date): Promise<string | null> {
      const existing = await prisma.reviewJob.findFirst({
        where: {
          reviewRunId,
          kind: 'ci_recheck',
          status: { in: ['pending', 'retry_wait'] },
        },
        select: { id: true },
      });

      if (existing) {
        return null;
      }

      const created = await prisma.reviewJob.create({
        data: {
          reviewRunId,
          kind: 'ci_recheck',
          status: 'pending',
          runAt,
        },
        select: { id: true },
      });
      return created.id;
    },

    async updateReviewRunStatus(
      reviewRunId: string,
      status: ReviewRunStatus,
      completedAt?: Date,
    ): Promise<boolean> {
      const result = await prisma.reviewRun.updateMany({
        where: { id: reviewRunId, status: { in: [...ACTIVE_RUN_STATUSES] } },
        data: {
          status,
          ...(completedAt !== undefined ? { completedAt } : {}),
        },
      });
      return result.count === 1;
    },

    async saveCheckRunId(reviewRunId: string, checkRunId: bigint): Promise<void> {
      await prisma.reviewRun.update({
        where: { id: reviewRunId },
        data: { githubCheckRunId: checkRunId },
      });
    },

    async saveRunResult(reviewRunId: string, record: RunResultRecord): Promise<void> {
      await prisma.reviewRun.update({
        where: { id: reviewRunId },
        data: {
          resultJson: record.result,
          coverageComplete: record.coverageComplete,
        },
      });
    },
  };
}
