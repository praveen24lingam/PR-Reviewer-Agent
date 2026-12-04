import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabaseClient, type DatabaseClient } from '../../src/database/prisma.js';
import { createPrismaJobRepository, type JobRepository } from '../../src/jobs/job-repository.js';
import {
  createPrismaWebhookIntakeStore,
  type EnqueuePullRequestInput,
  type WebhookIntakeStore,
} from '../../src/webhooks/delivery-store.js';

/**
 * Runs against a real PostgreSQL database with all Prisma migrations applied.
 * Opt-in: set TEST_DATABASE_URL (CI provides a postgres service). These tests TRUNCATE the
 * review tables, so they refuse to run against anything except a local database.
 */
const TEST_DATABASE_URL = process.env['TEST_DATABASE_URL'];
const isLocal = (url: string): boolean => {
  const host = new URL(url).hostname;
  return host === 'localhost' || host === '127.0.0.1';
};
const enabled = TEST_DATABASE_URL !== undefined && isLocal(TEST_DATABASE_URL);

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const T0 = new Date('2026-12-03T12:00:00Z');

function prEvent(overrides: Partial<EnqueuePullRequestInput> = {}): EnqueuePullRequestInput {
  return {
    deliveryId: 'delivery-1',
    eventName: 'pull_request',
    action: 'opened',
    repositoryId: BigInt(1001),
    repositoryFullName: 'org/repo',
    pullNumber: 42,
    headSha: SHA_A,
    baseRef: 'main',
    installationId: BigInt(55),
    now: T0,
    ...overrides,
  };
}

describe.skipIf(!enabled)('PostgreSQL integration (migrations + job queue + intake)', () => {
  let db: DatabaseClient;
  let secondDb: DatabaseClient;
  let jobs: JobRepository;
  let intake: WebhookIntakeStore;

  beforeAll(() => {
    const url = TEST_DATABASE_URL ?? '';
    db = createDatabaseClient(url);
    secondDb = createDatabaseClient(url);
    jobs = createPrismaJobRepository(db.prisma);
    intake = createPrismaWebhookIntakeStore(db.prisma);
  });

  afterAll(async () => {
    await db.disconnect();
    await secondDb.disconnect();
  });

  beforeEach(async () => {
    await db.prisma.$executeRawUnsafe(
      'TRUNCATE review_jobs, review_runs, webhook_deliveries RESTART IDENTITY CASCADE',
    );
  });

  it('C1: a repeated X-GitHub-Delivery creates no second job', async () => {
    const first = await intake.handlePullRequestEvent(prEvent());
    const again = await intake.handlePullRequestEvent(prEvent());

    expect(first.status).toBe('enqueued');
    expect(again).toEqual({ status: 'duplicate' });
    expect(await db.prisma.reviewJob.count()).toBe(1);
    expect(await db.prisma.webhookDelivery.count()).toBe(1);
    const run = await db.prisma.reviewRun.findFirstOrThrow();
    expect(run.installationId).toBe(BigInt(55));
  });

  it('C2: a different delivery for the same PR and SHA coalesces', async () => {
    await intake.handlePullRequestEvent(prEvent());
    const second = await intake.handlePullRequestEvent(
      prEvent({ deliveryId: 'delivery-2', action: 'reopened' }),
    );
    expect(second.status).toBe('coalesced');
    expect(await db.prisma.reviewJob.count()).toBe(1);
  });

  it('B5: a new head SHA supersedes the old run and finalizes its existing check', async () => {
    const first = await intake.handlePullRequestEvent(prEvent());
    if (first.status !== 'enqueued') {
      throw new Error('expected enqueue');
    }
    await jobs.saveCheckRunId(first.reviewRunId, BigInt(9001));

    const second = await intake.handlePullRequestEvent(
      prEvent({ deliveryId: 'delivery-2', action: 'synchronize', headSha: SHA_B }),
    );
    expect(second.status).toBe('enqueued');

    const oldRun = await db.prisma.reviewRun.findUniqueOrThrow({
      where: { id: first.reviewRunId },
    });
    expect(oldRun.status).toBe('superseded');
    const oldJobs = await db.prisma.reviewJob.findMany({ where: { reviewRunId: oldRun.id } });
    expect(oldJobs.map((j) => `${j.kind}:${j.status}`).sort()).toEqual([
      'finalize_stale:pending',
      'review:cancelled',
    ]);
  });

  it('B6: closing the PR cancels active work', async () => {
    await intake.handlePullRequestEvent(prEvent());
    const closed = await intake.handlePullRequestEvent(
      prEvent({ deliveryId: 'delivery-close', action: 'closed' }),
    );
    expect(closed).toEqual({ status: 'cancelled', cancelledRunCount: 1 });
    expect((await db.prisma.reviewRun.findFirstOrThrow()).status).toBe('cancelled');
    expect((await db.prisma.reviewJob.findFirstOrThrow()).status).toBe('cancelled');
  });

  it('M-8: several CI completions create only one immediate recheck', async () => {
    const first = await intake.handlePullRequestEvent(prEvent());
    if (first.status !== 'enqueued') {
      throw new Error('expected enqueue');
    }
    await db.prisma.reviewRun.update({
      where: { id: first.reviewRunId },
      data: { status: 'waiting_for_ci' },
    });
    await db.prisma.reviewJob.updateMany({ data: { status: 'completed' } });

    const wake = {
      eventName: 'check_run' as const,
      action: 'completed',
      repositoryId: BigInt(1001),
      headSha: SHA_A,
      now: T0,
    };
    const a = await intake.wakeWaitingRunsForCi({ ...wake, deliveryId: 'ci-1' });
    const b = await intake.wakeWaitingRunsForCi({ ...wake, deliveryId: 'ci-2' });
    expect(a.status).toBe('woken');
    expect(b).toEqual({ status: 'no_waiting_runs' });
    expect(await db.prisma.reviewJob.count({ where: { kind: 'ci_recheck' } })).toBe(1);
  });

  it('C5: concurrent claims from two clients never return the same job', async () => {
    await intake.handlePullRequestEvent(prEvent());
    const otherJobs = createPrismaJobRepository(secondDb.prisma);

    const [a, b] = await Promise.all([
      jobs.claimNextJob('worker-a', T0, 60_000),
      otherJobs.claimNextJob('worker-b', T0, 60_000),
    ]);
    expect([a, b].filter((c) => c !== null)).toHaveLength(1);
  });

  it('H-2: the database allows at most one running job per review run', async () => {
    const first = await intake.handlePullRequestEvent(prEvent());
    if (first.status !== 'enqueued') {
      throw new Error('expected enqueue');
    }
    await db.prisma.reviewJob.create({
      data: { reviewRunId: first.reviewRunId, kind: 'ci_recheck', status: 'pending', runAt: T0 },
    });

    const claimed = await jobs.claimNextJob('worker-a', T0, 60_000);
    expect(claimed?.kind).toBe('review');
    expect(await jobs.claimNextJob('worker-b', T0, 60_000)).toBeNull();

    // Even a direct write cannot create a second running job for the run.
    await expect(
      db.prisma.reviewJob.updateMany({
        where: { kind: 'ci_recheck' },
        data: { status: 'running' },
      }),
    ).rejects.toThrow();

    await jobs.completeJob(claimed?.id ?? '', 'worker-a');
    expect((await jobs.claimNextJob('worker-b', T0, 60_000))?.kind).toBe('ci_recheck');
  });

  it('H-1/C4: a job orphaned by a dead worker is reclaimed after its lease, without a restart', async () => {
    await intake.handlePullRequestEvent(prEvent());
    const claimed = await jobs.claimNextJob('dead-worker', T0, 60_000);
    expect(claimed).not.toBeNull();

    // New process starts while the lease is still valid: nothing to recover yet.
    expect(await jobs.recoverExpiredLeases(new Date(T0.getTime() + 30_000))).toBe(0);
    expect(
      await jobs.claimNextJob('new-worker', new Date(T0.getTime() + 30_000), 60_000),
    ).toBeNull();

    // The dispatcher is told to wake at the lease expiry...
    expect(await jobs.getNextRunAt()).toEqual(new Date(T0.getTime() + 60_000));

    // ...and then reclaims the job.
    const reclaimed = await jobs.claimNextJob(
      'new-worker',
      new Date(T0.getTime() + 61_000),
      60_000,
    );
    expect(reclaimed?.id).toBe(claimed?.id);
    expect(reclaimed?.attempt).toBe(2);

    // H-5: the dead worker can no longer change the job.
    expect(await jobs.completeJob(claimed?.id ?? '', 'dead-worker')).toBe(false);
    expect(await jobs.completeJob(claimed?.id ?? '', 'new-worker')).toBe(true);
  });

  it('C3: a pending job survives a process restart and is processed once', async () => {
    await intake.handlePullRequestEvent(prEvent());
    // "Restart": a brand-new client and repository.
    const restarted = createPrismaJobRepository(secondDb.prisma);
    const claimed = await restarted.claimNextJob('after-restart', T0, 60_000);
    expect(claimed?.reviewRun.installationId).toBe(BigInt(55));
    expect(await restarted.completeJob(claimed?.id ?? '', 'after-restart')).toBe(true);
    expect(await restarted.claimNextJob('after-restart', T0, 60_000)).toBeNull();
  });

  it('H-4: terminal run statuses are never overwritten', async () => {
    const first = await intake.handlePullRequestEvent(prEvent());
    if (first.status !== 'enqueued') {
      throw new Error('expected enqueue');
    }
    expect(await jobs.updateReviewRunStatus(first.reviewRunId, 'superseded', T0)).toBe(true);
    expect(await jobs.updateReviewRunStatus(first.reviewRunId, 'completed', T0)).toBe(false);
    expect((await db.prisma.reviewRun.findFirstOrThrow()).status).toBe('superseded');
  });

  it('C8: a manual rerun increments the attempt and keeps the saved check run', async () => {
    const first = await intake.handlePullRequestEvent(prEvent());
    if (first.status !== 'enqueued') {
      throw new Error('expected enqueue');
    }
    await jobs.saveCheckRunId(first.reviewRunId, BigInt(9001));
    await db.prisma.reviewRun.update({
      where: { id: first.reviewRunId },
      data: { status: 'completed' },
    });

    const rerun = await intake.requestManualRerun({
      deliveryId: 'rerun-1',
      repositoryId: BigInt(1001),
      checkRunId: BigInt(9001),
      headSha: SHA_A,
      now: T0,
    });
    expect(rerun).toMatchObject({ status: 'rerun_enqueued', checkRunId: BigInt(9001) });
    const run = await db.prisma.reviewRun.findFirstOrThrow();
    expect(run.attempt).toBe(2);
    expect(run.status).toBe('queued');
  });
});
