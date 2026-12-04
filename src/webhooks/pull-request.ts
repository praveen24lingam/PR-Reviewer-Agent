import type { PilotConfig } from '../config/pilot-config.js';
import { evaluatePullRequestFilter } from '../github/event-filters.js';
import type { SafeLogger } from '../observability/logger.js';
import type { IntakeResult, WebhookIntakeStore } from './delivery-store.js';

export interface PullRequestWebhookEvent {
  deliveryId: string;
  action: string;
  repositoryId: number;
  repositoryFullName: string;
  pullNumber: number;
  baseRef: string;
  headSha: string;
  isDraft: boolean;
  prAuthor?: string | null;
  installationId: number | null;
}

export interface PullRequestHandlerDeps {
  pilotConfig: PilotConfig;
  intakeStore: WebhookIntakeStore;
  logger: SafeLogger;
  onJobEnqueued?: (jobId: string) => void;
}

/**
 * Pure, framework-agnostic handler for GitHub pull_request webhook events.
 * Persists minimal metadata and durable jobs before returning; never calls an LLM.
 */
export async function processPullRequestWebhook(
  event: PullRequestWebhookEvent,
  deps: PullRequestHandlerDeps,
): Promise<IntakeResult> {
  const filter = evaluatePullRequestFilter(
    {
      action: event.action,
      repositoryFullName: event.repositoryFullName,
      baseRef: event.baseRef,
      isDraft: event.isDraft,
    },
    deps.pilotConfig,
  );

  const shaPrefix = event.headSha.slice(0, 7);

  if (!filter.eligible) {
    const recorded = await deps.intakeStore.recordIgnoredDelivery({
      deliveryId: event.deliveryId,
      eventName: 'pull_request',
      action: event.action,
      repositoryId: BigInt(event.repositoryId),
      pullNumber: event.pullNumber,
      headSha: event.headSha,
      outcome: 'ignored',
    });

    deps.logger.info('Pull request webhook ignored', {
      deliveryId: event.deliveryId,
      action: event.action,
      repositoryId: event.repositoryId,
      pullNumber: event.pullNumber,
      shaPrefix,
      reason: filter.reason,
      deliveryStatus: recorded,
    });

    return recorded === 'duplicate' ? { status: 'duplicate' } : { status: 'ignored' };
  }

  const result = await deps.intakeStore.handlePullRequestEvent({
    deliveryId: event.deliveryId,
    eventName: 'pull_request',
    action: filter.action,
    repositoryId: BigInt(event.repositoryId),
    repositoryFullName: event.repositoryFullName,
    pullNumber: event.pullNumber,
    headSha: event.headSha,
    baseRef: event.baseRef,
    ...(event.prAuthor !== undefined ? { prAuthor: event.prAuthor } : {}),
    installationId: event.installationId !== null ? BigInt(event.installationId) : null,
  });

  deps.logger.info('Pull request webhook processed', {
    deliveryId: event.deliveryId,
    action: filter.action,
    repositoryId: event.repositoryId,
    pullNumber: event.pullNumber,
    shaPrefix,
    intakeStatus: result.status,
    ...(result.status === 'enqueued'
      ? { reviewRunId: result.reviewRunId, jobId: result.jobId }
      : {}),
    ...(result.status === 'coalesced' ? { reviewRunId: result.reviewRunId } : {}),
  });

  if (result.status === 'enqueued' && deps.onJobEnqueued) {
    deps.onJobEnqueued(result.jobId);
  }

  return result;
}
