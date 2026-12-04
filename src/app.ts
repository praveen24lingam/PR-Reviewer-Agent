import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { ApplicationFunction, ApplicationFunctionOptions, Probot } from 'probot';
import type { AppEnv } from './config/env.js';
import { buildPilotConfig } from './config/pilot-config.js';
import { createDatabaseClient } from './database/prisma.js';
import type { OctokitClient } from './github/client.js';
import { createJobDispatcher, type JobDispatcher } from './jobs/dispatcher.js';
import { createPrismaJobRepository, type ClaimedJob } from './jobs/job-repository.js';
import { processClaimedJob } from './jobs/processor.js';
import { recoverAndScheduleJobs } from './jobs/recovery.js';
import {
  createDashboardHandler,
  createPrismaDashboardDataSource,
  type DashboardDataSource,
} from './observability/dashboard.js';
import { createHealthHandler, type ReadinessProbe } from './observability/health.js';
import { createLogger, type SafeLogger } from './observability/logger.js';
import { createSlackNotifier, parseSlackUserMap } from './observability/slack.js';
import { createGeminiEmbedder } from './rag/embeddings.js';
import { createPrismaLearningStore, type LearningStore } from './rag/learning-store.js';
import { createDefaultReviewer } from './reviewer/index.js';
import type { Reviewer } from './reviewer/reviewer.interface.js';
import { createReviewWorker } from './services/review-worker.js';
import { describeError } from './utils/errors.js';
import {
  createPrismaWebhookIntakeStore,
  type WebhookIntakeStore,
} from './webhooks/delivery-store.js';
import { registerWebhookHandlers } from './webhooks/index.js';

export interface AppDependencies {
  env: AppEnv;
  logger?: SafeLogger;
  readinessProbe?: ReadinessProbe;
  dashboardDataSource?: DashboardDataSource;
  intakeStore?: WebhookIntakeStore;
  learningStore?: LearningStore;
  onJobEnqueued?: (jobId: string) => void;
  /** Reviewer override; defaults to the implementation selected by REVIEWER_MODE. */
  reviewer?: Reviewer;
  /**
   * Starts the background job worker (dispatcher + startup recovery). Defaults to true.
   * Tests that only exercise webhook intake disable it.
   */
  startWorker?: boolean;
}

export interface AppRuntime {
  appFn: ApplicationFunction;
  /** Stops claiming jobs, waits (bounded) for the running job, and closes the database pool. */
  shutdown(options?: { drainTimeoutMs?: number }): Promise<void>;
}

/**
 * Builds the Probot application function plus its lifecycle (worker + graceful shutdown).
 */
export function createAppRuntime(deps: AppDependencies): AppRuntime {
  const logger = deps.logger ?? createLogger();
  const pilotConfig = buildPilotConfig(deps.env);
  const appId = Number(deps.env.APP_ID);
  const startWorker = deps.startWorker ?? true;

  let dbClient: ReturnType<typeof createDatabaseClient> | undefined;
  const getDbClient = () => {
    dbClient ??= createDatabaseClient(deps.env.DATABASE_URL);
    return dbClient;
  };

  const readinessProbe = deps.readinessProbe ?? getDbClient();
  const dashboardDataSource =
    deps.dashboardDataSource ?? createPrismaDashboardDataSource(getDbClient().prisma);
  const intakeStore = deps.intakeStore ?? createPrismaWebhookIntakeStore(getDbClient().prisma);
  const embedder =
    deps.env.RAG_ENABLED && deps.env.LLM_API_KEY?.trim()
      ? createGeminiEmbedder({
          apiKey: deps.env.LLM_API_KEY.trim(),
          model: deps.env.EMBEDDING_MODEL,
        })
      : undefined;
  const learningStore =
    deps.learningStore ??
    (deps.env.RAG_ENABLED && !deps.intakeStore
      ? createPrismaLearningStore(getDbClient().prisma, {
          ...(embedder ? { embedder } : {}),
          logger,
        })
      : undefined);
  const healthHandler = createHealthHandler(readinessProbe);
  const dashboardHandler = createDashboardHandler(dashboardDataSource, {
    ...(deps.env.DASHBOARD_TOKEN ? { token: deps.env.DASHBOARD_TOKEN } : {}),
  });

  let dispatcher: JobDispatcher | undefined;

  const startJobWorker = (app: Probot): JobDispatcher => {
    const jobRepository = createPrismaJobRepository(getDbClient().prisma);
    const workerId = `${hostname()}:${String(process.pid)}:${randomUUID().slice(0, 8)}`;
    const reviewer = deps.reviewer ?? createDefaultReviewer(deps.env, { logger });

    const getOctokit = async (run: ClaimedJob['reviewRun']): Promise<OctokitClient> => {
      if (run.installationId !== null) {
        return app.auth(Number(run.installationId));
      }
      // Rows created before installation IDs were stored: look the installation up.
      const [owner = '', repo = ''] = run.repositoryFullName.split('/');
      const appOctokit = await app.auth();
      const { data } = await appOctokit.rest.apps.getRepoInstallation({ owner, repo });
      return app.auth(data.id);
    };

    const slackToken = deps.env.SLACK_BOT_TOKEN?.trim();
    const slackNotifier = slackToken
      ? createSlackNotifier({
          botToken: slackToken,
          userMap: parseSlackUserMap(deps.env.SLACK_USER_MAP_JSON),
          ...(deps.env.SLACK_DEFAULT_CHANNEL
            ? { defaultChannel: deps.env.SLACK_DEFAULT_CHANNEL }
            : {}),
          ...(deps.env.SLACK_MAINTAINER_ID ? { maintainerId: deps.env.SLACK_MAINTAINER_ID } : {}),
        })
      : undefined;

    const worker = createReviewWorker({
      getOctokit,
      reviewer,
      pilotConfig,
      jobRepository,
      appId,
      postPrComment: deps.env.POST_PR_COMMENT,
      ...(slackNotifier ? { slackNotifier } : {}),
      ...(learningStore ? { learningStore } : {}),
      logger,
    });

    const jobDispatcher = createJobDispatcher({
      workerId,
      jobRepository,
      logger,
      leaseDurationMs: deps.env.JOB_LEASE_SECONDS * 1000,
      handleJob: async (job) => {
        await processClaimedJob(job, {
          workerId,
          jobRepository,
          logger,
          maxAttempts: deps.env.MAX_JOB_ATTEMPTS,
          ...worker,
        });
      },
    });

    void recoverAndScheduleJobs(jobRepository, jobDispatcher, logger);
    logger.info('Job worker started', { reviewerMode: deps.env.REVIEWER_MODE });
    return jobDispatcher;
  };

  const appFn: ApplicationFunction = (app: Probot, options: ApplicationFunctionOptions): void => {
    try {
      options.addHandler(healthHandler);
      options.addHandler(dashboardHandler);
    } catch (error) {
      // Probot throws "No server instance" when loaded headlessly (e.g., createProbot in tests).
      if (!(error instanceof Error) || !error.message.includes('No server instance')) {
        throw error;
      }
    }

    if (startWorker) {
      dispatcher = startJobWorker(app);
    }

    const onJobEnqueued = (jobId: string): void => {
      deps.onJobEnqueued?.(jobId);
      // Fire-and-forget: the webhook response must not wait for the review.
      void dispatcher?.triggerNow();
    };

    registerWebhookHandlers(app, {
      pilotConfig,
      appId,
      intakeStore,
      ...(learningStore ? { learningStore } : {}),
      logger,
      onJobEnqueued,
    });
  };

  const shutdown = async (options: { drainTimeoutMs?: number } = {}): Promise<void> => {
    const drainTimeoutMs = options.drainTimeoutMs ?? 20_000;
    if (dispatcher) {
      dispatcher.stop();
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        dispatcher.waitForIdle().then(() => false),
        new Promise<boolean>((resolve) => {
          drainTimer = setTimeout(() => {
            resolve(true);
          }, drainTimeoutMs);
        }),
      ]);
      clearTimeout(drainTimer);
      if (timedOut) {
        logger.warn('Shutdown drain timed out; the running job will be recovered by lease expiry', {
          drainTimeoutMs,
        });
      }
    }
    if (dbClient) {
      try {
        await dbClient.disconnect();
      } catch (error) {
        logger.warn('Database disconnect failed during shutdown', describeError(error));
      }
    }
  };

  return { appFn, shutdown };
}

/**
 * Builds the Probot application function with dependency-injected health probes,
 * logger, durable webhook intake store and background job worker.
 */
export function createApp(deps: AppDependencies): ApplicationFunction {
  return createAppRuntime(deps).appFn;
}
