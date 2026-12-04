import { CHECK_RUN_NAME } from '../config/pilot-config.js';
import type { SkippedFile } from '../diff/budget.js';
import type { CiInspectionResult } from '../github/ci-checks.js';
import type { Finding } from '../reviewer/reviewer.interface.js';
import type { OutcomeDecision } from '../services/outcome.js';
import type { OctokitClient } from './client.js';

export interface CheckRunMarkdownInput {
  owner: string;
  repo: string;
  headSha: string;
  decision: OutcomeDecision;
  ci: CiInspectionResult;
  findings: Finding[];
  skippedFiles: SkippedFile[];
}

export interface FormattedCheckRunOutput {
  title: string;
  summary: string;
  text: string;
}

// GitHub rejects check-run output.summary/output.text longer than 65,535 characters.
const GITHUB_OUTPUT_MAX_CHARS = 65_535;
const OUTPUT_SAFE_CHARS = 60_000;
const MAX_LISTED_SKIPPED_FILES = 50;
const TRUNCATION_NOTICE = '\n\n_…output truncated to fit GitHub limits._';

/**
 * Keeps check-run Markdown below GitHub's output size limit.
 */
export function truncateForGitHub(markdown: string): string {
  if (markdown.length <= OUTPUT_SAFE_CHARS) {
    return markdown;
  }
  const truncated = markdown.slice(0, OUTPUT_SAFE_CHARS) + TRUNCATION_NOTICE;
  return truncated.length < GITHUB_OUTPUT_MAX_CHARS ? truncated : truncated.slice(0, 65_000);
}

const ADVISORY_FOOTER =
  '_Advisory only: NavGurukul PR Reviewer does not merge, approve, or request changes. Maintainers make all merge decisions._';

/**
 * Escapes Markdown special characters in untrusted PR text/paths.
 */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-!|>]/g, '\\$&');
}

/**
 * Builds a clickable GitHub blob URL pinned to the exact reviewed head SHA.
 */
export function buildFileLineUrl(
  owner: string,
  repo: string,
  headSha: string,
  filePath: string,
  line: number,
): string {
  const encodedPath = filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/blob/${encodeURIComponent(headSha)}/${encodedPath}#L${String(line)}`;
}

/**
 * Formats Check Run output as Markdown (no annotations in MVP to avoid stale appended entries on reruns).
 */
export function formatCheckRunOutput(input: CheckRunMarkdownInput): FormattedCheckRunOutput {
  const titleMap = {
    in_progress: 'In progress — Waiting for CI / Review',
    pass: 'Pass — No issues found',
    needs_fixes: 'Needs fixes — Selected CI check failed',
    needs_human_review: 'Needs human review',
  } as const;

  const title = titleMap[input.decision.outcome];
  const summary = input.decision.reasons.map((r) => `- ${escapeMarkdown(r)}`).join('\n');

  const sections: string[] = [];

  if (input.ci.checks.length > 0) {
    const ciLines = input.ci.checks.map((check) => {
      const label = escapeMarkdown(check.name);
      const link = check.htmlUrl ? ` ([view run](${check.htmlUrl}))` : '';
      return `- **${label}**: \`${check.state}\`${check.conclusion ? ` (${escapeMarkdown(check.conclusion)})` : ''}${link}`;
    });
    sections.push(`### Selected CI Checks\n${ciLines.join('\n')}`);
  }

  if (input.findings.length > 0) {
    const findingBlocks = input.findings.slice(0, 3).map((finding, idx) => {
      const url = buildFileLineUrl(
        input.owner,
        input.repo,
        input.headSha,
        finding.path,
        finding.line,
      );
      const safePath = escapeMarkdown(finding.path);
      return [
        `#### ${String(idx + 1)}. ${escapeMarkdown(finding.title)}`,
        `- **Location:** [${safePath}#L${String(finding.line)}](${url})`,
        `- **What could go wrong:** ${escapeMarkdown(finding.explanation)}`,
        `- **Suggested next step:** ${escapeMarkdown(finding.suggestion)}`,
      ].join('\n');
    });
    sections.push(
      `### AI Findings (${String(Math.min(input.findings.length, 3))})\n${findingBlocks.join('\n\n')}`,
    );
  }

  if (input.skippedFiles.length > 0) {
    const listed = input.skippedFiles.slice(0, MAX_LISTED_SKIPPED_FILES);
    const skippedLines = listed.map(
      (s) => `- \`${escapeMarkdown(s.path)}\` (${escapeMarkdown(s.reason)})`,
    );
    const remaining = input.skippedFiles.length - listed.length;
    if (remaining > 0) {
      skippedLines.push(`- …and ${String(remaining)} more file(s) not reviewed`);
    }
    sections.push(
      `### Coverage Note (${String(input.skippedFiles.length)} Skipped File(s))\n${skippedLines.join('\n')}`,
    );
  }

  sections.push(ADVISORY_FOOTER);

  return {
    title,
    summary: truncateForGitHub(summary),
    text: truncateForGitHub(sections.join('\n\n')),
  };
}

export type CheckRunConclusion = 'success' | 'failure' | 'neutral' | 'cancelled';

interface CheckRunTarget {
  owner: string;
  repo: string;
  headSha: string;
  /** Saved check-run ID for this review run, if any. */
  checkRunId?: bigint | null;
  /** This GitHub App's ID; used to find our own check for the SHA when no ID is saved. */
  appId?: number;
}

function isNotFoundOrUnprocessable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error.status === 404 || error.status === 422)
  );
}

/**
 * Finds this app's most recent "NavGurukul PR Review" check run for the exact head SHA.
 * Covers a crash between creating a check and saving its ID, so a retry reuses it.
 */
export async function findExistingCheckRunId(
  octokit: OctokitClient,
  params: { owner: string; repo: string; headSha: string; appId: number },
): Promise<bigint | null> {
  const { data } = await octokit.rest.checks.listForRef({
    owner: params.owner,
    repo: params.repo,
    ref: params.headSha,
    check_name: CHECK_RUN_NAME,
    app_id: params.appId,
    filter: 'latest',
    per_page: 10,
  });
  const ours = data.check_runs
    .filter((run) => run.head_sha === params.headSha && run.app?.id === params.appId)
    .sort((a, b) => Number(b.id) - Number(a.id))[0];
  return ours ? BigInt(ours.id) : null;
}

/**
 * Updates the saved (or discovered) check run, or creates one for the exact head SHA.
 * Only a 404/422 on update falls back to creating a new run; other errors (5xx, rate
 * limits, network) are rethrown so the job retries instead of creating a duplicate check.
 */
async function writeCheckRun(
  octokit: OctokitClient,
  target: CheckRunTarget,
  body:
    | { status: 'in_progress'; output: { title: string; summary: string; text?: string } }
    | {
        status: 'completed';
        conclusion: CheckRunConclusion;
        completed_at: string;
        output: FormattedCheckRunOutput;
      },
): Promise<bigint> {
  let checkRunId = target.checkRunId ?? null;
  if (checkRunId === null && target.appId !== undefined) {
    checkRunId = await findExistingCheckRunId(octokit, {
      owner: target.owner,
      repo: target.repo,
      headSha: target.headSha,
      appId: target.appId,
    });
  }

  if (checkRunId !== null) {
    try {
      const { data } = await octokit.rest.checks.update({
        owner: target.owner,
        repo: target.repo,
        check_run_id: Number(checkRunId),
        name: CHECK_RUN_NAME,
        ...body,
      });
      return BigInt(data.id);
    } catch (error) {
      if (!isNotFoundOrUnprocessable(error)) {
        throw error;
      }
      // The saved run no longer exists or cannot be updated; create a fresh one below.
    }
  }

  const { data } = await octokit.rest.checks.create({
    owner: target.owner,
    repo: target.repo,
    name: CHECK_RUN_NAME,
    head_sha: target.headSha,
    ...body,
  });
  return BigInt(data.id);
}

/**
 * Creates or updates the in_progress "NavGurukul PR Review" Check Run for the exact head SHA.
 * Returns the GitHub Check Run ID to persist.
 */
export async function upsertInProgressCheckRun(
  octokit: OctokitClient,
  params: {
    owner: string;
    repo: string;
    headSha: string;
    existingCheckRunId?: bigint | null;
    appId?: number;
    title?: string;
    summary?: string;
  },
): Promise<bigint> {
  return writeCheckRun(
    octokit,
    {
      owner: params.owner,
      repo: params.repo,
      headSha: params.headSha,
      checkRunId: params.existingCheckRunId ?? null,
      ...(params.appId !== undefined ? { appId: params.appId } : {}),
    },
    {
      status: 'in_progress',
      output: {
        title: params.title ?? 'In progress — Reviewing PR',
        summary: truncateForGitHub(
          params.summary ?? 'Inspecting selected CI checks and changed lines.',
        ),
      },
    },
  );
}

/**
 * Publishes the final completed Check Run (success, failure, neutral or cancelled)
 * without annotations.
 */
export async function publishCompletedCheckRun(
  octokit: OctokitClient,
  params: {
    owner: string;
    repo: string;
    headSha: string;
    checkRunId?: bigint | null;
    appId?: number;
    conclusion: CheckRunConclusion;
    output: FormattedCheckRunOutput;
  },
): Promise<bigint> {
  return writeCheckRun(
    octokit,
    {
      owner: params.owner,
      repo: params.repo,
      headSha: params.headSha,
      checkRunId: params.checkRunId ?? null,
      ...(params.appId !== undefined ? { appId: params.appId } : {}),
    },
    {
      status: 'completed',
      conclusion: params.conclusion,
      completed_at: new Date().toISOString(),
      output: params.output,
    },
  );
}

/**
 * Output for a check whose run became stale (newer commit, PR closed or converted to draft).
 * It states plainly that no current result is shown on this commit.
 */
export function formatStaleCheckOutput(
  reason: 'superseded' | 'cancelled',
): FormattedCheckRunOutput {
  const summary =
    reason === 'superseded'
      ? 'This commit is no longer the head of the pull request (or the PR was converted to draft). The review for this commit was stopped; see the check on the latest commit.'
      : 'The pull request was closed before the review finished. No result is reported for this commit.';
  return {
    title:
      reason === 'superseded' ? 'Superseded — not the current PR head' : 'Cancelled — PR closed',
    summary,
    text: ADVISORY_FOOTER,
  };
}
