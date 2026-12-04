import { Prisma, type PrismaClient } from '@prisma/client';
import { REVIEW_LIMITS } from '../config/pilot-config.js';
import type { SupportedPrAction } from '../github/event-filters.js';

export type DeliveryOutcome = 'accepted' | 'ignored' | 'duplicate' | 'rejected';

export interface RecordIgnoredDeliveryInput {
  deliveryId: string;
  eventName: string;
  action: string | null;
  repositoryId: bigint | null;
  pullNumber: number | null;
  headSha: string | null;
  outcome: Exclude<DeliveryOutcome, 'accepted'>;
}

export interface EnqueuePullRequestInput {
  deliveryId: string;
  eventName: string;
  action: SupportedPrAction;
  repositoryId: bigint;
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  baseRef: string;
  prAuthor?: string | null;
  /** GitHub App installation that delivered the event; the background worker uses it. */
  installationId: bigint | null;
  now?: Date;
}

export type IntakeResult =
  | { status: 'duplicate' }
  | { status: 'ignored' }
  | { status: 'cancelled'; cancelledRunCount: number }
  | { status: 'coalesced'; reviewRunId: string }
  | { status: 'enqueued'; reviewRunId: string; jobId: string };

export interface WakeWaitingRunsInput {
  deliveryId: string;
  eventName: 'check_suite' | 'check_run';
  action: string;
  repositoryId: bigint;
  headSha: string;
  now?: Date;
}

export type CiWakeResult =
  | { status: 'duplicate' }
  | { status: 'ignored' }
  | { status: 'no_waiting_runs' }
  | { status: 'woken'; jobIds: string[] };

export interface ManualRerunInput {
  deliveryId: string;
  repositoryId: bigint;
  checkRunId: bigint;
  headSha: string;
  now?: Date;
}

export type ManualRerunResult =
  | { status: 'duplicate' }
  | { status: 'ignored' }
  | { status: 'not_found' }
  | { status: 'rerun_enqueued'; reviewRunId: string; jobId: string; checkRunId: bigint | null };

export interface WebhookIntakeStore {
  recordIgnoredDelivery(input: RecordIgnoredDeliveryInput): Promise<'recorded' | 'duplicate'>;
  handlePullRequestEvent(input: EnqueuePullRequestInput): Promise<IntakeResult>;
  wakeWaitingRunsForCi(input: WakeWaitingRunsInput): Promise<CiWakeResult>;
  requestManualRerun(input: ManualRerunInput): Promise<ManualRerunResult>;
}

const ACTIVE_OR_DONE_RUN_STATUSES = ['queued', 'waiting_for_ci', 'reviewing', 'completed'] as const;
const CANCELLABLE_RUN_STATUSES = ['queued', 'waiting_for_ci', 'reviewing'] as const;
const CANCELLABLE_JOB_STATUSES = ['pending', 'retry_wait'] as const;

// Webhook intake must finish well inside GitHub's 10 s delivery timeout, while still
// tolerating a Neon compute that is waking from scale-to-zero.
const INTAKE_TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 8_000 } as const;

type TransactionClient = Prisma.TransactionClient;

/**
 * Marks active runs as superseded/cancelled, cancels their queued jobs, and enqueues a
 * finalize job for each run that already has a GitHub check, so the old check does not
 * stay "in progress" forever.
 */
async function retireRuns(
  tx: TransactionClient,
  runs: Array<{ id: string; githubCheckRunId: bigint | null }>,
  status: 'superseded' | 'cancelled',
  now: Date,
): Promise<void> {
  if (runs.length === 0) {
    return;
  }
  const runIds = runs.map((r) => r.id);
  await tx.reviewRun.updateMany({
    where: { id: { in: runIds } },
    data: { status, completedAt: now },
  });
  await tx.reviewJob.updateMany({
    where: {
      reviewRunId: { in: runIds },
      status: { in: [...CANCELLABLE_JOB_STATUSES] },
    },
    data: { status: 'cancelled' },
  });
  const runsWithChecks = runs.filter((r) => r.githubCheckRunId !== null);
  if (runsWithChecks.length > 0) {
    await tx.reviewJob.createMany({
      data: runsWithChecks.map((r) => ({
        reviewRunId: r.id,
        kind: 'finalize_stale',
        status: 'pending',
        runAt: now,
      })),
    });
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Prisma-backed webhook delivery & durable job intake store.
 * Stores minimal metadata only; never stores raw webhook payloads or diffs.
 */
export function createPrismaWebhookIntakeStore(prisma: PrismaClient): WebhookIntakeStore {
  return {
    async recordIgnoredDelivery(
      input: RecordIgnoredDeliveryInput,
    ): Promise<'recorded' | 'duplicate'> {
      try {
        await prisma.webhookDelivery.create({
          data: {
            deliveryId: input.deliveryId,
            eventName: input.eventName,
            action: input.action,
            repositoryId: input.repositoryId,
            pullNumber: input.pullNumber,
            headSha: input.headSha,
            outcome: input.outcome,
          },
        });
        return 'recorded';
      } catch (error) {
        if (isUniqueViolation(error)) {
          return 'duplicate';
        }
        throw error;
      }
    },

    async handlePullRequestEvent(input: EnqueuePullRequestInput): Promise<IntakeResult> {
      const now = input.now ?? new Date();

      try {
        return await prisma.$transaction(async (tx) => {
          await tx.webhookDelivery.create({
            data: {
              deliveryId: input.deliveryId,
              eventName: input.eventName,
              action: input.action,
              repositoryId: input.repositoryId,
              pullNumber: input.pullNumber,
              headSha: input.headSha,
              outcome: 'accepted',
            },
          });

          if (input.action === 'closed') {
            const runsToCancel = await tx.reviewRun.findMany({
              where: {
                repositoryId: input.repositoryId,
                pullNumber: input.pullNumber,
                status: { in: [...CANCELLABLE_RUN_STATUSES] },
              },
              select: { id: true, githubCheckRunId: true },
            });

            await retireRuns(tx, runsToCancel, 'cancelled', now);

            return { status: 'cancelled', cancelledRunCount: runsToCancel.length };
          }

          // Supersede older active runs for the same PR with a different head SHA
          const supersededRuns = await tx.reviewRun.findMany({
            where: {
              repositoryId: input.repositoryId,
              pullNumber: input.pullNumber,
              headSha: { not: input.headSha },
              status: { in: [...CANCELLABLE_RUN_STATUSES] },
            },
            select: { id: true, githubCheckRunId: true },
          });

          await retireRuns(tx, supersededRuns, 'superseded', now);

          const existingRun = await tx.reviewRun.findUnique({
            where: {
              repositoryId_pullNumber_headSha: {
                repositoryId: input.repositoryId,
                pullNumber: input.pullNumber,
                headSha: input.headSha,
              },
            },
            select: { id: true, status: true },
          });

          if (
            existingRun &&
            (ACTIVE_OR_DONE_RUN_STATUSES as readonly string[]).includes(existingRun.status)
          ) {
            return { status: 'coalesced', reviewRunId: existingRun.id };
          }

          const ciDeadlineAt = new Date(now.getTime() + REVIEW_LIMITS.ciWaitDeadlineMs);
          const reviewRun = existingRun
            ? await tx.reviewRun.update({
                where: { id: existingRun.id },
                data: {
                  status: 'queued',
                  ciDeadlineAt,
                  startedAt: now,
                  completedAt: null,
                  ...(input.prAuthor !== undefined ? { prAuthor: input.prAuthor } : {}),
                  ...(input.installationId !== null
                    ? { installationId: input.installationId }
                    : {}),
                },
                select: { id: true },
              })
            : await tx.reviewRun.create({
                data: {
                  repositoryId: input.repositoryId,
                  repositoryFullName: input.repositoryFullName,
                  pullNumber: input.pullNumber,
                  headSha: input.headSha,
                  baseRef: input.baseRef,
                  prAuthor: input.prAuthor ?? null,
                  installationId: input.installationId,
                  status: 'queued',
                  ciDeadlineAt,
                  startedAt: now,
                },
                select: { id: true },
              });

          const job = await tx.reviewJob.create({
            data: {
              reviewRunId: reviewRun.id,
              deliveryId: input.deliveryId,
              kind: 'review',
              status: 'pending',
              runAt: now,
            },
            select: { id: true },
          });

          return { status: 'enqueued', reviewRunId: reviewRun.id, jobId: job.id };
        }, INTAKE_TRANSACTION_OPTIONS);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return { status: 'duplicate' };
        }
        throw error;
      }
    },

    async wakeWaitingRunsForCi(input: WakeWaitingRunsInput): Promise<CiWakeResult> {
      const now = input.now ?? new Date();

      try {
        return await prisma.$transaction(async (tx) => {
          await tx.webhookDelivery.create({
            data: {
              deliveryId: input.deliveryId,
              eventName: input.eventName,
              action: input.action,
              repositoryId: input.repositoryId,
              pullNumber: null,
              headSha: input.headSha,
              outcome: 'accepted',
            },
          });

          const waitingRuns = await tx.reviewRun.findMany({
            where: {
              repositoryId: input.repositoryId,
              headSha: input.headSha,
              status: 'waiting_for_ci',
            },
            select: { id: true },
          });

          if (waitingRuns.length === 0) {
            return { status: 'no_waiting_runs' };
          }

          const jobIds: string[] = [];
          for (const run of waitingRuns) {
            // Several selected checks often complete together; one immediate recheck per
            // run is enough, as each recheck re-reads every selected check.
            const alreadyDue = await tx.reviewJob.findFirst({
              where: {
                reviewRunId: run.id,
                kind: 'ci_recheck',
                status: { in: [...CANCELLABLE_JOB_STATUSES] },
                runAt: { lte: now },
              },
              select: { id: true },
            });
            if (alreadyDue) {
              continue;
            }
            const job = await tx.reviewJob.create({
              data: {
                reviewRunId: run.id,
                kind: 'ci_recheck',
                status: 'pending',
                runAt: now,
              },
              select: { id: true },
            });
            jobIds.push(job.id);
          }

          return jobIds.length > 0 ? { status: 'woken', jobIds } : { status: 'no_waiting_runs' };
        }, INTAKE_TRANSACTION_OPTIONS);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return { status: 'duplicate' };
        }
        throw error;
      }
    },

    async requestManualRerun(input: ManualRerunInput): Promise<ManualRerunResult> {
      const now = input.now ?? new Date();

      try {
        return await prisma.$transaction(async (tx) => {
          await tx.webhookDelivery.create({
            data: {
              deliveryId: input.deliveryId,
              eventName: 'check_run',
              action: 'rerequested',
              repositoryId: input.repositoryId,
              pullNumber: null,
              headSha: input.headSha,
              outcome: 'accepted',
            },
          });

          const targetRun =
            (await tx.reviewRun.findFirst({
              where: {
                repositoryId: input.repositoryId,
                githubCheckRunId: input.checkRunId,
              },
              select: { id: true, githubCheckRunId: true },
            })) ??
            (await tx.reviewRun.findFirst({
              where: {
                repositoryId: input.repositoryId,
                headSha: input.headSha,
              },
              orderBy: { createdAt: 'desc' },
              select: { id: true, githubCheckRunId: true },
            }));

          if (!targetRun) {
            return { status: 'not_found' };
          }

          await tx.reviewRun.update({
            where: { id: targetRun.id },
            data: {
              status: 'queued',
              attempt: { increment: 1 },
              ciDeadlineAt: new Date(now.getTime() + REVIEW_LIMITS.ciWaitDeadlineMs),
              completedAt: null,
            },
          });

          const job = await tx.reviewJob.create({
            data: {
              reviewRunId: targetRun.id,
              deliveryId: input.deliveryId,
              kind: 'manual_rerun',
              status: 'pending',
              runAt: now,
            },
            select: { id: true },
          });

          return {
            status: 'rerun_enqueued',
            reviewRunId: targetRun.id,
            jobId: job.id,
            checkRunId: targetRun.githubCheckRunId,
          };
        }, INTAKE_TRANSACTION_OPTIONS);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return { status: 'duplicate' };
        }
        throw error;
      }
    },
  };
}
