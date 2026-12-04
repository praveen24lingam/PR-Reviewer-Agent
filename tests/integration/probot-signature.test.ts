import { createHmac } from 'node:crypto';
import { createProbot } from 'probot';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type { AppEnv } from '../../src/config/env.js';
import { createProbotLogger } from '../../src/observability/probot-log.js';
import type { WebhookIntakeStore } from '../../src/webhooks/delivery-store.js';

function signPayload(secret: string, body: string): string {
  const digest = createHmac('sha256', secret).update(body).digest('hex');
  return `sha256=${digest}`;
}

const testEnv: AppEnv = {
  NODE_ENV: 'test',
  PORT: 3000,
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/testdb',
  APP_ID: '12345',
  WEBHOOK_SECRET: 'test-webhook-secret',
  PRIVATE_KEY: 'test-private-key',
  PILOT_REPOSITORY: 'navgurukul-test/pilot-repo',
  PILOT_TARGET_BRANCH: 'main',
  SELECTED_CI_CHECKS_JSON: '["ci/test"]',
  REVIEWER_MODE: 'fake',
  JOB_LEASE_SECONDS: 300,
  MAX_JOB_ATTEMPTS: 4,
  POST_PR_COMMENT: false,
  SLACK_USER_MAP_JSON: '{}',
  RAG_ENABLED: true,
  EMBEDDING_MODEL: 'text-embedding-004',
};

const rawPayload = JSON.stringify({
  action: 'opened',
  repository: {
    id: 1001,
    full_name: 'navgurukul-test/pilot-repo',
  },
  pull_request: {
    number: 42,
    draft: false,
    base: { ref: 'main' },
    head: { sha: 'abc1234567890def' },
  },
});

describe('Probot webhook signature verification', () => {
  it('accepts valid HMAC-SHA256 signed webhook and invokes intakeStore', async () => {
    const handlePullRequestEvent = vi.fn().mockResolvedValue({
      status: 'enqueued',
      reviewRunId: 'run-1',
      jobId: 'job-1',
    });
    const intakeStore: WebhookIntakeStore = {
      recordIgnoredDelivery: vi.fn().mockResolvedValue('recorded'),
      handlePullRequestEvent,
      wakeWaitingRunsForCi: vi.fn().mockResolvedValue({ status: 'no_waiting_runs' }),
      requestManualRerun: vi.fn().mockResolvedValue({ status: 'not_found' }),
    };

    const probot = createProbot({
      env: {},
      overrides: {
        appId: testEnv.APP_ID,
        privateKey: testEnv.PRIVATE_KEY ?? '',
        secret: testEnv.WEBHOOK_SECRET,
      },
    });
    await probot.load(
      createApp({
        env: testEnv,
        readinessProbe: { checkReady: () => Promise.resolve(true) },
        intakeStore,
        startWorker: false,
      }),
    );

    const signature = signPayload(testEnv.WEBHOOK_SECRET, rawPayload);
    await probot.webhooks.verifyAndReceive({
      id: 'deliv-valid-1',
      name: 'pull_request',
      payload: rawPayload,
      signature,
    });

    expect(handlePullRequestEvent).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid webhook signature without invoking intakeStore', async () => {
    const handlePullRequestEvent = vi.fn();
    const intakeStore: WebhookIntakeStore = {
      recordIgnoredDelivery: vi.fn(),
      handlePullRequestEvent,
      wakeWaitingRunsForCi: vi.fn(),
      requestManualRerun: vi.fn(),
    };

    const probot = createProbot({
      env: {},
      overrides: {
        appId: testEnv.APP_ID,
        privateKey: testEnv.PRIVATE_KEY ?? '',
        secret: testEnv.WEBHOOK_SECRET,
      },
    });
    await probot.load(
      createApp({
        env: testEnv,
        readinessProbe: { checkReady: () => Promise.resolve(true) },
        intakeStore,
        startWorker: false,
      }),
    );

    await expect(
      probot.webhooks.verifyAndReceive({
        id: 'deliv-invalid-1',
        name: 'pull_request',
        payload: rawPayload,
        signature: 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      }),
    ).rejects.toThrow();

    expect(handlePullRequestEvent).not.toHaveBeenCalled();
  });

  it('does not log the raw webhook payload when the signature is invalid', async () => {
    const lines: string[] = [];
    const log = createProbotLogger('info', {
      write: (line: string) => {
        lines.push(line);
      },
    });
    const probot = createProbot({
      env: {},
      overrides: {
        appId: testEnv.APP_ID,
        privateKey: testEnv.PRIVATE_KEY ?? '',
        secret: testEnv.WEBHOOK_SECRET,
        log,
      },
    });
    await probot.load(
      createApp({
        env: testEnv,
        readinessProbe: { checkReady: () => Promise.resolve(true) },
        intakeStore: {
          recordIgnoredDelivery: vi.fn(),
          handlePullRequestEvent: vi.fn(),
          wakeWaitingRunsForCi: vi.fn(),
          requestManualRerun: vi.fn(),
        },
        startWorker: false,
      }),
    );

    const canaryPayload = JSON.stringify({
      ...(JSON.parse(rawPayload) as Record<string, unknown>),
      pull_request: { number: 42, body: 'CANARY_PRIVATE_PR_BODY' },
    });
    await expect(
      probot.webhooks.verifyAndReceive({
        id: 'deliv-invalid-2',
        name: 'pull_request',
        payload: canaryPayload,
        signature: 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      }),
    ).rejects.toThrow();

    const output = lines.join('');
    expect(output).toContain('signature does not match');
    expect(output).toContain('[REDACTED]');
    expect(output).not.toContain('CANARY_PRIVATE_PR_BODY');
  });
});
