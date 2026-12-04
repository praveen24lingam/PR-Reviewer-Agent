import { run } from 'probot';
import { createAppRuntime } from './app.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './observability/logger.js';
import { createProbotLogger } from './observability/probot-log.js';
import { describeError } from './utils/errors.js';

async function main(): Promise<void> {
  const logger = createLogger();
  const env = loadEnv();

  logger.info('Starting NavGurukul PR Reviewer', {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    reviewerMode: env.REVIEWER_MODE,
  });
  const hasGemini =
    env.LLM_PROVIDER?.trim().toLowerCase() === 'gemini' &&
    Boolean(env.LLM_MODEL?.trim()) &&
    env.LLM_MODEL?.trim().toUpperCase() !== 'PENDING_APPROVAL' &&
    Boolean(env.LLM_API_KEY?.trim());

  if (env.REVIEWER_MODE === 'llm' && !hasGemini) {
    logger.warn(
      'No approved LLM transport is configured; every review will conclude Needs human review (AI unavailable).',
    );
  }

  const runtime = createAppRuntime({ env, logger });
  const server = await run(runtime.appFn, { log: createProbotLogger(env.LOG_LEVEL) });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info('Shutdown requested; stopping webhook server and job worker', { signal });
    try {
      // Stop accepting webhooks first; GitHub records failed deliveries for manual redelivery.
      await server.stop();
      await runtime.shutdown();
      logger.info('Shutdown complete', { signal });
    } catch (error) {
      logger.error('Error during shutdown', describeError(error));
      process.exitCode = 1;
    }
    process.exit();
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  console.error(JSON.stringify({ level: 'fatal', message }));
  process.exitCode = 1;
});
