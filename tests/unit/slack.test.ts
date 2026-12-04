import { describe, expect, it, vi } from 'vitest';
import {
  createSlackNotifier,
  parseSlackUserMap,
  resolveSlackTargets,
} from '../../src/observability/slack.js';
import { AppError } from '../../src/utils/errors.js';

describe('Slack notifier & DM routing', () => {
  it('parses user map case-insensitively and routes by outcome', () => {
    const userMap = parseSlackUserMap('{"Praveen24Lingam":"U_PRAVEEN","Alice":"U_ALICE"}');
    expect(userMap).toEqual({ praveen24lingam: 'U_PRAVEEN', alice: 'U_ALICE' });

    // needs_fixes -> author DM
    expect(
      resolveSlackTargets({
        outcome: 'needs_fixes',
        hasFindings: false,
        prAuthor: 'alice',
        userMap,
        maintainerId: 'U_PRAVEEN',
        defaultChannel: '#pr-reviews',
      }),
    ).toEqual(['U_ALICE']);

    // pass -> maintainer DM
    expect(
      resolveSlackTargets({
        outcome: 'pass',
        hasFindings: false,
        prAuthor: 'alice',
        userMap,
        maintainerId: 'U_PRAVEEN',
        defaultChannel: '#pr-reviews',
      }),
    ).toEqual(['U_PRAVEEN']);

    // needs_human_review with findings -> author + maintainer (deduplicated if same person)
    expect(
      resolveSlackTargets({
        outcome: 'needs_human_review',
        hasFindings: true,
        prAuthor: 'alice',
        userMap,
        maintainerId: 'U_PRAVEEN',
        defaultChannel: '#pr-reviews',
      }),
    ).toEqual(['U_ALICE', 'U_PRAVEEN']);

    expect(
      resolveSlackTargets({
        outcome: 'needs_human_review',
        hasFindings: true,
        prAuthor: 'praveen24lingam',
        userMap,
        maintainerId: 'U_PRAVEEN',
      }),
    ).toEqual(['U_PRAVEEN']);

    // unmapped author falls back to defaultChannel
    expect(
      resolveSlackTargets({
        outcome: 'needs_fixes',
        hasFindings: false,
        prAuthor: 'new-contributor',
        userMap,
        maintainerId: 'U_PRAVEEN',
        defaultChannel: '#pr-reviews',
      }),
    ).toEqual(['#pr-reviews']);
  });

  it('calls Slack chat.postMessage with Bearer token and maps Slack API errors safely', async () => {
    const fetchOk = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    });

    const notifier = createSlackNotifier({
      botToken: 'xoxb-test-token',
      maintainerId: 'U_PRAVEEN',
      userMap: {},
      fetchImpl: fetchOk,
    });

    const res = await notifier.notifyReviewCompleted({
      repositoryFullName: 'praveen24lingam/PR-Reviewer-Agent',
      pullNumber: 4,
      headSha: 'abc1234',
      prAuthor: 'praveen24lingam',
      outcome: 'pass',
      reasons: ['All checks passed'],
      findings: [],
    });

    expect(res.sentChannels).toEqual(['U_PRAVEEN']);
    expect(fetchOk).toHaveBeenCalledWith(
      'https://slack.com/api/chat.postMessage',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer xoxb-test-token',
        }),
      }),
    );

    const fetchErr = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ ok: false, error: 'channel_not_found' }),
    });

    const failingNotifier = createSlackNotifier({
      botToken: 'xoxb-test-token',
      maintainerId: 'U_PRAVEEN',
      userMap: {},
      fetchImpl: fetchErr,
    });

    await expect(
      failingNotifier.notifyReviewCompleted({
        repositoryFullName: 'praveen24lingam/PR-Reviewer-Agent',
        pullNumber: 4,
        headSha: 'abc1234',
        outcome: 'pass',
        reasons: ['All checks passed'],
        findings: [],
      }),
    ).rejects.toThrow(AppError);
  });
});
