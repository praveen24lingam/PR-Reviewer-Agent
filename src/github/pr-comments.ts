import { CHECK_RUN_NAME } from '../config/pilot-config.js';
import { formatCheckRunOutput, type CheckRunMarkdownInput } from './check-runs.js';
import type { OctokitClient } from './client.js';

export const PR_COMMENT_MARKER = '<!-- navgurukul-pr-review-comment -->';

export interface PrSummaryCommentParams extends CheckRunMarkdownInput {
  pullNumber: number;
}

/**
 * Formats a single advisory PR summary comment containing the outcome,
 * findings, and reviewed head SHA, tagged with a hidden marker for in-place updates.
 */
export function formatPrSummaryComment(params: PrSummaryCommentParams): string {
  const formatted = formatCheckRunOutput(params);
  const shaPrefix = params.headSha.slice(0, 7);

  return [
    PR_COMMENT_MARKER,
    `## ${CHECK_RUN_NAME}: ${formatted.title}`,
    `Reviewed commit: \`${shaPrefix}\``,
    '',
    formatted.summary,
    '',
    formatted.text,
  ].join('\n');
}

/**
 * Creates or updates a single pinned advisory comment on the PR Conversation tab.
 * Never creates duplicate comments across commits or reruns.
 */
export async function upsertPrSummaryComment(
  octokit: OctokitClient,
  params: PrSummaryCommentParams,
): Promise<{ action: 'created' | 'updated'; commentId: number }> {
  const body = formatPrSummaryComment(params);

  const { data: comments } = await octokit.rest.issues.listComments({
    owner: params.owner,
    repo: params.repo,
    issue_number: params.pullNumber,
    per_page: 100,
  });

  const existing = comments.find(
    (c) => typeof c.body === 'string' && c.body.includes(PR_COMMENT_MARKER),
  );

  if (existing) {
    const { data } = await octokit.rest.issues.updateComment({
      owner: params.owner,
      repo: params.repo,
      comment_id: Number(existing.id),
      body,
    });
    return { action: 'updated', commentId: Number(data.id) };
  }

  const { data } = await octokit.rest.issues.createComment({
    owner: params.owner,
    repo: params.repo,
    issue_number: params.pullNumber,
    body,
  });
  return { action: 'created', commentId: Number(data.id) };
}
