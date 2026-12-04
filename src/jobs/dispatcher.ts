import type { SafeLogger } from '../observability/logger.js';
import { describeError } from '../utils/errors.js';
import type { ClaimedJob, JobRepository } from './job-repository.js';

export type JobHandler = (job: ClaimedJob) => Promise<void>;

export interface DispatcherOptions {
  workerId: string;
  jobRepository: JobRepository;
  handleJob: JobHandler;
  logger: SafeLogger;
  leaseDurationMs?: number;
  /** One-shot retry delay after the database could not be reached. */
  errorRetryDelayMs?: number;
  now?: () => Date;
}

const MAX_TIMEOUT_MS = 2_147_483_647;
// When a drain claimed nothing but the next run_at is already due (e.g. a claim lost a
// race to another instance), wait at least this long instead of spinning on the database.
const MIN_IDLE_DELAY_MS = 1_000;

export interface JobDispatcher {
  /** Drains due jobs. Never rejects: database errors are logged and retried later. */
  triggerNow(): Promise<void>;
  /** Arms one timer for the next due job. Never rejects. */
  scheduleNext(): Promise<void>;
  /** Stops claiming new jobs. A job already executing is allowed to finish. */
  stop(): void;
  /** Resolves once no job is executing (use after stop() for graceful shutdown). */
  waitForIdle(): Promise<void>;
}

/**
 * One-shot timer job dispatcher backed by PostgreSQL.
 * Never polls the database on an interval; schedules a single timer for the next run_at.
 */
export function createJobDispatcher(options: DispatcherOptions): JobDispatcher {
  const leaseDurationMs = options.leaseDurationMs ?? 300_000;
  const errorRetryDelayMs = options.errorRetryDelayMs ?? 15_000;
  const nowFn = options.now ?? (() => new Date());

  let timer: ReturnType<typeof setTimeout> | null = null;
  let currentDrain: Promise<void> | null = null;
  const state = {
    stopped: false,
    drainRequested: false,
  };
  const isStopped = (): boolean => state.stopped;
  const hasDrainRequest = (): boolean => state.drainRequested;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const armTimer = (delayMs: number): void => {
    clearTimer();
    timer = setTimeout(
      () => {
        timer = null;
        void triggerNow();
      },
      Math.min(MAX_TIMEOUT_MS, Math.max(0, delayMs)),
    );
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  };

  const scheduleAfterDrain = async (claimedAny: boolean): Promise<void> => {
    if (isStopped()) {
      return;
    }
    clearTimer();

    let nextRunAt: Date | null;
    try {
      nextRunAt = await options.jobRepository.getNextRunAt();
    } catch (error) {
      options.logger.error('Could not read next job run time; retrying later', {
        ...describeError(error),
        retryInMs: errorRetryDelayMs,
      });
      if (!isStopped()) {
        armTimer(errorRetryDelayMs);
      }
      return;
    }

    if (!nextRunAt || isStopped()) {
      return;
    }

    const delayMs = nextRunAt.getTime() - nowFn().getTime();
    armTimer(!claimedAny && delayMs <= 0 ? MIN_IDLE_DELAY_MS : delayMs);
  };

  const drain = async (): Promise<void> => {
    let claimedAny = false;
    try {
      do {
        state.drainRequested = false;
        while (!isStopped()) {
          const job = await options.jobRepository.claimNextJob(
            options.workerId,
            nowFn(),
            leaseDurationMs,
          );
          if (!job) {
            break;
          }
          claimedAny = true;

          try {
            await options.handleJob(job);
          } catch (error) {
            options.logger.error('Unhandled error in job handler', {
              jobId: job.id,
              reviewRunId: job.reviewRunId,
              ...describeError(error),
            });
          }
        }
      } while (hasDrainRequest() && !isStopped());
    } catch (error) {
      options.logger.error('Job claim failed; retrying later', {
        ...describeError(error),
        retryInMs: errorRetryDelayMs,
      });
      if (!isStopped()) {
        armTimer(errorRetryDelayMs);
      }
      return;
    }

    await scheduleAfterDrain(claimedAny);
  };

  const triggerNow = async (): Promise<void> => {
    if (state.stopped) {
      return;
    }

    if (currentDrain) {
      state.drainRequested = true;
      return;
    }

    clearTimer();
    currentDrain = drain().finally(() => {
      currentDrain = null;
    });
    await currentDrain;
  };

  const scheduleNext = (): Promise<void> => scheduleAfterDrain(true);

  const stop = (): void => {
    state.stopped = true;
    state.drainRequested = false;
    clearTimer();
  };

  const waitForIdle = async (): Promise<void> => {
    if (currentDrain) {
      await currentDrain;
    }
  };

  return {
    triggerNow,
    scheduleNext,
    stop,
    waitForIdle,
  };
}
