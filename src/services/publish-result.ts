import {
  formatCheckRunOutput,
  formatStaleCheckOutput,
  publishCompletedCheckRun,
  type CheckRunMarkdownInput,
} from '../github/check-runs.js';
import type { OctokitClient } from '../github/client.js';
import { fetchPullRequestMetadata } from '../github/pull-requests.js';

export type PrFreshness =
  { fresh: true } | { fresh: false; reason: 'pr_closed' | 'pr_draft' | 'head_sha_changed' };

export type PublishFreshnessResult =
  | { published: true; checkRunId: bigint }
  | { published: false; reason: 'pr_closed' | 'pr_draft' | 'head_sha_changed' };

export interface PublishWithFreshnessParams extends CheckRunMarkdownInput {
  octokit: OctokitClient;
  reviewRunId: string;
  pullNumber: number;
  checkRunId?: bigint | null;
  appId?: number;
  markRunStale: (reviewRunId: string, newStatus: 'cancelled' | 'superseded') => Promise<void>;
}

/**
 * Re-fetches the PR and reports whether it is still open, not draft, and on the exact head SHA.
 */
export async function checkPrFreshness(
  octokit: OctokitClient,
  params: { owner: string; repo: string; pullNumber: number; headSha: string },
): Promise<PrFreshness> {
  const latestPr = await fetchPullRequestMetadata(
    octokit,
    params.owner,
    params.repo,
    params.pullNumber,
  );

  if (latestPr.state !== 'open') {
    return { fresh: false, reason: 'pr_closed' };
  }
  if (latestPr.isDraft) {
    return { fresh: false, reason: 'pr_draft' };
  }
  if (latestPr.headSha !== params.headSha) {
    return { fresh: false, reason: 'head_sha_changed' };
  }
  return { fresh: true };
}

export function staleRunStatus(
  reason: 'pr_closed' | 'pr_draft' | 'head_sha_changed',
): 'cancelled' | 'superseded' {
  return reason === 'pr_closed' ? 'cancelled' : 'superseded';
}

/**
 * Re-fetches the PR immediately before publishing to ensure it is still open,
 * not draft, and still on the exact reviewed head SHA.
 * Never publishes a stale review result as current: a stale run's existing check is
 * closed as `cancelled` with an explanation instead of a review result.
 */
export async function verifyPrFreshnessAndPublish(
  params: PublishWithFreshnessParams,
): Promise<PublishFreshnessResult> {
  if (params.decision.checkStatus !== 'completed' || !params.decision.checkConclusion) {
    throw new Error('Cannot publish non-completed decision via verifyPrFreshnessAndPublish');
  }

  const freshness = await checkPrFreshness(params.octokit, {
    owner: params.owner,
    repo: params.repo,
    pullNumber: params.pullNumber,
    headSha: params.headSha,
  });

  if (!freshness.fresh) {
    const status = staleRunStatus(freshness.reason);
    await params.markRunStale(params.reviewRunId, status);
    if (params.checkRunId != null) {
      await publishCompletedCheckRun(params.octokit, {
        owner: params.owner,
        repo: params.repo,
        headSha: params.headSha,
        checkRunId: params.checkRunId,
        conclusion: 'cancelled',
        output: formatStaleCheckOutput(status),
      });
    }
    return { published: false, reason: freshness.reason };
  }

  const output = formatCheckRunOutput({
    owner: params.owner,
    repo: params.repo,
    headSha: params.headSha,
    decision: params.decision,
    ci: params.ci,
    findings: params.findings,
    skippedFiles: params.skippedFiles,
  });

  const checkRunId = await publishCompletedCheckRun(params.octokit, {
    owner: params.owner,
    repo: params.repo,
    headSha: params.headSha,
    ...(params.checkRunId !== undefined ? { checkRunId: params.checkRunId } : {}),
    ...(params.appId !== undefined ? { appId: params.appId } : {}),
    conclusion: params.decision.checkConclusion,
    output,
  });

  return { published: true, checkRunId };
}
