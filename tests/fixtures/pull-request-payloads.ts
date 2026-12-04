import type { PullRequestWebhookEvent } from '../../src/webhooks/pull-request.js';

export function makePrEvent(
  overrides: Partial<PullRequestWebhookEvent> = {},
): PullRequestWebhookEvent {
  return {
    deliveryId: 'deliv-001',
    action: 'opened',
    repositoryId: 1001,
    repositoryFullName: 'navgurukul-test/pilot-repo',
    pullNumber: 42,
    baseRef: 'main',
    headSha: 'abc1234567890def',
    isDraft: false,
    installationId: 55,
    ...overrides,
  };
}
