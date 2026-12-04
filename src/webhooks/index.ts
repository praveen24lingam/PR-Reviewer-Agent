import type { Probot } from 'probot';
import type { PilotConfig } from '../config/pilot-config.js';
import type { SafeLogger } from '../observability/logger.js';
import type { LearningStore } from '../rag/learning-store.js';
import { processCheckRunWebhook } from './check-run.js';
import { processCheckSuiteWebhook } from './check-suite.js';
import type { WebhookIntakeStore } from './delivery-store.js';
import { processPullRequestWebhook } from './pull-request.js';
import { processReviewCommentWebhook } from './review-comment.js';

export interface WebhookDependencies {
  pilotConfig: PilotConfig;
  appId: number;
  intakeStore: WebhookIntakeStore;
  learningStore?: LearningStore;
  logger: SafeLogger;
  onJobEnqueued?: (jobId: string) => void;
}

/**
 * Registers Probot webhook listeners.
 * Probot verifies webhook signatures using WEBHOOK_SECRET before invoking handlers.
 */
export function registerWebhookHandlers(app: Probot, deps: WebhookDependencies): void {
  const onJobsWoken = deps.onJobEnqueued
    ? (jobIds: string[]) => {
        for (const jobId of jobIds) {
          deps.onJobEnqueued?.(jobId);
        }
      }
    : undefined;

  app.on('pull_request', async (context) => {
    const { payload } = context;

    await processPullRequestWebhook(
      {
        deliveryId: context.id,
        action: payload.action,
        repositoryId: payload.repository.id,
        repositoryFullName: payload.repository.full_name,
        pullNumber: payload.pull_request.number,
        baseRef: payload.pull_request.base.ref,
        headSha: payload.pull_request.head.sha,
        isDraft: payload.pull_request.draft ?? false,
        prAuthor: payload.pull_request.user?.login ?? null,
        installationId: payload.installation?.id ?? null,
      },
      {
        pilotConfig: deps.pilotConfig,
        intakeStore: deps.intakeStore,
        logger: deps.logger,
        ...(deps.onJobEnqueued ? { onJobEnqueued: deps.onJobEnqueued } : {}),
      },
    );
  });

  app.on('check_suite.completed', async (context) => {
    const { payload } = context;

    await processCheckSuiteWebhook(
      {
        deliveryId: context.id,
        action: payload.action,
        repositoryId: payload.repository.id,
        repositoryFullName: payload.repository.full_name,
        headSha: payload.check_suite.head_sha,
        checkSuiteAppId: payload.check_suite.app.id,
      },
      {
        pilotConfig: deps.pilotConfig,
        appId: deps.appId,
        intakeStore: deps.intakeStore,
        logger: deps.logger,
        ...(onJobsWoken ? { onJobsWoken } : {}),
      },
    );
  });

  app.on(['check_run.completed', 'check_run.rerequested'], async (context) => {
    const { payload } = context;

    await processCheckRunWebhook(
      {
        deliveryId: context.id,
        action: payload.action,
        repositoryId: payload.repository.id,
        repositoryFullName: payload.repository.full_name,
        checkRunId: payload.check_run.id,
        checkRunName: payload.check_run.name,
        checkRunAppId: payload.check_run.app?.id ?? null,
        headSha: payload.check_run.head_sha,
      },
      {
        pilotConfig: deps.pilotConfig,
        appId: deps.appId,
        intakeStore: deps.intakeStore,
        logger: deps.logger,
        ...(onJobsWoken ? { onJobsWoken } : {}),
        ...(deps.onJobEnqueued ? { onJobEnqueued: deps.onJobEnqueued } : {}),
      },
    );
  });

  app.on(
    ['pull_request_review_comment.created', 'pull_request_review_comment.edited'],
    async (context) => {
      const { payload } = context;

      await processReviewCommentWebhook(
        {
          deliveryId: context.id,
          action: payload.action,
          repositoryId: payload.repository.id,
          repositoryFullName: payload.repository.full_name,
          pullNumber: payload.pull_request.number,
          commentId: payload.comment.id,
          filePath: payload.comment.path,
          body: payload.comment.body,
          diffHunk: payload.comment.diff_hunk,
          author: payload.comment.user?.login ?? null,
          authorType: payload.comment.user?.type ?? null,
        },
        {
          pilotConfig: deps.pilotConfig,
          ...(deps.learningStore ? { learningStore: deps.learningStore } : {}),
          logger: deps.logger,
        },
      );
    },
  );

  app.on(
    ['pull_request_review_comment.created', 'pull_request_review_comment.edited'],
    async (context) => {
      const { payload } = context;

      await processReviewCommentWebhook(
        {
          deliveryId: context.id,
          action: payload.action,
          repositoryId: payload.repository.id,
          repositoryFullName: payload.repository.full_name,
          pullNumber: payload.pull_request.number,
          commentId: payload.comment.id,
          filePath: payload.comment.path,
          body: payload.comment.body,
          diffHunk: payload.comment.diff_hunk,
          author: payload.comment.user?.login ?? null,
          authorType: payload.comment.user?.type ?? null,
        },
        {
          pilotConfig: deps.pilotConfig,
          ...(deps.learningStore ? { learningStore: deps.learningStore } : {}),
          logger: deps.logger,
        },
      );
    },
  );
}
