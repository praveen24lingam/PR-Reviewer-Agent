import type { OctokitClient } from './client.js';

export interface GitHubCheckRunRecord {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string | null;
  startedAt: string | null;
}

export type NormalizedCheckState = 'passed' | 'failed' | 'pending' | 'missing' | 'unexpected';

export interface SelectedCheckEvaluation {
  name: string;
  state: NormalizedCheckState;
  conclusion: string | null;
  htmlUrl: string | null;
  checkRunId: number | null;
}

export interface CiInspectionResult {
  configMissing: boolean;
  checks: SelectedCheckEvaluation[];
  hasConfirmedFailure: boolean;
  hasPendingOrMissing: boolean;
  hasUnexpectedConclusion: boolean;
  allPassed: boolean;
}

const CHECK_RUNS_PER_PAGE = 100;
const MAX_CHECK_RUN_PAGES = 10;

/**
 * Fetches all GitHub Check Runs for a given commit SHA in the base repository.
 */
export async function fetchCheckRunsForRef(
  octokit: OctokitClient,
  owner: string,
  repo: string,
  ref: string,
): Promise<GitHubCheckRunRecord[]> {
  const results: GitHubCheckRunRecord[] = [];

  for (let page = 1; page <= MAX_CHECK_RUN_PAGES; page += 1) {
    const { data } = await octokit.rest.checks.listForRef({
      owner,
      repo,
      ref,
      per_page: CHECK_RUNS_PER_PAGE,
      page,
    });

    for (const run of data.check_runs) {
      results.push({
        id: Number(run.id),
        name: run.name,
        status: run.status,
        conclusion: run.conclusion,
        htmlUrl: run.html_url,
        startedAt: run.started_at,
      });
    }

    if (data.check_runs.length < CHECK_RUNS_PER_PAGE) {
      break;
    }
  }

  return results;
}

function selectLatestByName(checkRuns: GitHubCheckRunRecord[]): Map<string, GitHubCheckRunRecord> {
  const byName = new Map<string, GitHubCheckRunRecord>();

  for (const run of checkRuns) {
    const existing = byName.get(run.name);
    if (!existing || run.id > existing.id) {
      byName.set(run.name, run);
    }
  }

  return byName;
}

/**
 * Normalizes a single GitHub Check Run into the MVP's deterministic CI states.
 */
export function normalizeCheckRun(
  name: string,
  run: GitHubCheckRunRecord | undefined,
): SelectedCheckEvaluation {
  if (!run) {
    return {
      name,
      state: 'missing',
      conclusion: null,
      htmlUrl: null,
      checkRunId: null,
    };
  }

  if (run.status !== 'completed') {
    return {
      name,
      state: 'pending',
      conclusion: run.conclusion,
      htmlUrl: run.htmlUrl,
      checkRunId: run.id,
    };
  }

  if (run.conclusion === 'success') {
    return {
      name,
      state: 'passed',
      conclusion: run.conclusion,
      htmlUrl: run.htmlUrl,
      checkRunId: run.id,
    };
  }

  if (run.conclusion === 'failure' || run.conclusion === 'timed_out') {
    return {
      name,
      state: 'failed',
      conclusion: run.conclusion,
      htmlUrl: run.htmlUrl,
      checkRunId: run.id,
    };
  }

  // action_required, cancelled, neutral, skipped, or any other non-success/non-failure conclusion
  return {
    name,
    state: 'unexpected',
    conclusion: run.conclusion,
    htmlUrl: run.htmlUrl,
    checkRunId: run.id,
  };
}

/**
 * Evaluates all maintainer-selected CI check names against Check Runs for the exact PR head SHA.
 * Never treats missing or unconfigured checks as passed.
 */
export function evaluateSelectedCiChecks(
  selectedCheckNames: string[],
  checkRuns: GitHubCheckRunRecord[],
): CiInspectionResult {
  if (selectedCheckNames.length === 0) {
    return {
      configMissing: true,
      checks: [],
      hasConfirmedFailure: false,
      hasPendingOrMissing: false,
      hasUnexpectedConclusion: false,
      allPassed: false,
    };
  }

  const latestByName = selectLatestByName(checkRuns);
  const checks = selectedCheckNames.map((name) => normalizeCheckRun(name, latestByName.get(name)));

  const hasConfirmedFailure = checks.some((c) => c.state === 'failed');
  const hasPendingOrMissing = checks.some((c) => c.state === 'pending' || c.state === 'missing');
  const hasUnexpectedConclusion = checks.some((c) => c.state === 'unexpected');
  const allPassed = checks.every((c) => c.state === 'passed');

  return {
    configMissing: false,
    checks,
    hasConfirmedFailure,
    hasPendingOrMissing,
    hasUnexpectedConclusion,
    allPassed,
  };
}
