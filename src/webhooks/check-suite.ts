import { isPilotRepository, type PilotConfig } from '../config/pilot-config.js';
import type { SafeLogger } from '../observability/logger.js';
import type { CiWakeResult, WebhookIntakeStore } from './delivery-store.js';

export interface CheckSuiteWebhookEvent {
  deliveryId: string;
  action: string;
  repositoryId: number;
  repositoryFullName: string;
  headSha: string;
  /** ID of the GitHub App that owns the check suite (null if not reported). */
  checkSuiteAppId: number | null;
}

export interface CheckSuiteHandlerDeps {
  pilotConfig: PilotConfig;
  /** This GitHub App's ID; completion of our own suite is not a CI signal. */
  appId: number;
  intakeStore: WebhookIntakeStore;
  logger: SafeLogger;
  onJobsWoken?: (jobIds: string[]) => void;
}

/**
 * Handles check_suite.completed events to wake review runs waiting for CI on the same SHA.
 */
export async function processCheckSuiteWebhook(
  event: CheckSuiteWebhookEvent,
  deps: CheckSuiteHandlerDeps,
): Promise<CiWakeResult> {
  const shaPrefix = event.headSha.slice(0, 7);

  if (
    !isPilotRepository(deps.pilotConfig, event.repositoryFullName) ||
    event.action !== 'completed' ||
    event.checkSuiteAppId === deps.appId
  ) {
    await deps.intakeStore.recordIgnoredDelivery({
      deliveryId: event.deliveryId,
      eventName: 'check_suite',
      action: event.action,
      repositoryId: BigInt(event.repositoryId),
      pullNumber: null,
      headSha: event.headSha,
      outcome: 'ignored',
    });
    return { status: 'ignored' };
  }

  const result = await deps.intakeStore.wakeWaitingRunsForCi({
    deliveryId: event.deliveryId,
    eventName: 'check_suite',
    action: event.action,
    repositoryId: BigInt(event.repositoryId),
    headSha: event.headSha,
  });

  deps.logger.info('Check suite webhook processed', {
    deliveryId: event.deliveryId,
    action: event.action,
    repositoryId: event.repositoryId,
    shaPrefix,
    wakeStatus: result.status,
    ...(result.status === 'woken' ? { wokenCount: result.jobIds.length } : {}),
  });

  if (result.status === 'woken' && deps.onJobsWoken) {
    deps.onJobsWoken(result.jobIds);
  }

  return result;
}
