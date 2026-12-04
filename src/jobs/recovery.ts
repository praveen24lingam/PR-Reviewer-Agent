import type { SafeLogger } from '../observability/logger.js';
import { describeError } from '../utils/errors.js';
import type { JobDispatcher } from './dispatcher.js';
import type { JobRepository } from './job-repository.js';

/**
 * Recovers expired running job leases on startup and triggers/schedules due work.
 * Never rejects: if the database is unreachable at startup, the dispatcher's own
 * retry timer picks the work up once the database is available.
 */
export async function recoverAndScheduleJobs(
  jobRepository: JobRepository,
  dispatcher: JobDispatcher,
  logger: SafeLogger,
  now: Date = new Date(),
): Promise<number> {
  let recoveredCount = 0;
  try {
    recoveredCount = await jobRepository.recoverExpiredLeases(now);
    logger.info('Startup job lease recovery complete', { recoveredCount });
  } catch (error) {
    logger.error('Startup job lease recovery failed; continuing', describeError(error));
  }
  await dispatcher.triggerNow();
  return recoveredCount;
}
