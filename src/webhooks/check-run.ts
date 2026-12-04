import { CHECK_RUN_NAME, isPilotRepository, type PilotConfig } from '../config/pilot-config.js';
import type { SafeLogger } from '../observability/logger.js';
import type { CiWakeResult, ManualRerunResult, WebhookIntakeStore } from './delivery-store.js';

export interface CheckRunWebhookEvent {
  deliveryId: string;
  action: string;
  repositoryId: number;
  repositoryFullName: string;
  checkRunId: number;
  checkRunName: string;
  /** ID of the GitHub App that owns the check run (null if GitHub did not report one). */
  checkRunAppId: number | null;
  headSha: string;
}

export interface CheckRunHandlerDeps {
  pilotConfig: PilotConfig;
  /** This GitHub App's ID; our own check runs are identified by app, not only by name. */
  appId: number;
  intakeStore: WebhookIntakeStore;
  logger: SafeLogger;
  onJobsWoken?: (jobIds: string[]) => void;
  onJobEnqueued?: (jobId: string) => void;
}

/**
 * Handles check_run.completed (for selected CI checks, ignoring self) and
 * check_run.rerequested (manual rerun for NavGurukul PR Review).
 * The worker resets the saved check run to in_progress when it starts the rerun job.
 */
export async function processCheckRunWebhook(
  event: CheckRunWebhookEvent,
  deps: CheckRunHandlerDeps,
): Promise<CiWakeResult | ManualRerunResult> {
  const shaPrefix = event.headSha.slice(0, 7);

  const isPilotRepo = isPilotRepository(deps.pilotConfig, event.repositoryFullName);
  const isOwnApp = event.checkRunAppId === deps.appId;
  // Our own check: name AND owning app must match, so another app or workflow that uses the
  // same name cannot trigger reruns. Any check from our app is never treated as CI.
  const isSelfCheckRun = isOwnApp && event.checkRunName === CHECK_RUN_NAME;

  if (isPilotRepo && event.action === 'rerequested' && isSelfCheckRun) {
    const rerunResult = await deps.intakeStore.requestManualRerun({
      deliveryId: event.deliveryId,
      repositoryId: BigInt(event.repositoryId),
      checkRunId: BigInt(event.checkRunId),
      headSha: event.headSha,
    });

    deps.logger.info('Manual check_run.rerequested processed', {
      deliveryId: event.deliveryId,
      repositoryId: event.repositoryId,
      checkRunId: event.checkRunId,
      shaPrefix,
      rerunStatus: rerunResult.status,
    });

    if (rerunResult.status === 'rerun_enqueued') {
      deps.onJobEnqueued?.(rerunResult.jobId);
    }

    return rerunResult;
  }

  const isSelectedCiCheck = deps.pilotConfig.selectedCiChecks.includes(event.checkRunName);

  if (!isPilotRepo || event.action !== 'completed' || isOwnApp || !isSelectedCiCheck) {
    await deps.intakeStore.recordIgnoredDelivery({
      deliveryId: event.deliveryId,
      eventName: 'check_run',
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
    eventName: 'check_run',
    action: event.action,
    repositoryId: BigInt(event.repositoryId),
    headSha: event.headSha,
  });

  deps.logger.info('Selected CI check_run webhook processed', {
    deliveryId: event.deliveryId,
    action: event.action,
    repositoryId: event.repositoryId,
    checkRunName: event.checkRunName,
    shaPrefix,
    wakeStatus: result.status,
    ...(result.status === 'woken' ? { wokenCount: result.jobIds.length } : {}),
  });

  if (result.status === 'woken' && deps.onJobsWoken) {
    deps.onJobsWoken(result.jobIds);
  }

  return result;
}
