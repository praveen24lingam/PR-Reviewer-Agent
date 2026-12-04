import type { OctokitClient } from './client.js';

export interface PullRequestMetadata {
  repositoryId: number;
  repositoryFullName: string;
  pullNumber: number;
  state: 'open' | 'closed';
  isDraft: boolean;
  baseRef: string;
  headSha: string;
  isFork: boolean;
}

export type PullRequestFileStatus = 'added' | 'modified' | 'removed' | 'renamed';

export interface PullRequestFile {
  path: string;
  previousPath?: string;
  status: PullRequestFileStatus;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

const MAX_GITHUB_PR_FILES = 3000;
const FILES_PER_PAGE = 100;

function normalizeFileStatus(status: string): PullRequestFileStatus {
  if (status === 'added' || status === 'modified' || status === 'removed' || status === 'renamed') {
    return status;
  }
  return 'modified';
}

/**
 * Fetches current pull request metadata and exact head SHA from the base repository.
 */
export async function fetchPullRequestMetadata(
  octokit: OctokitClient,
  owner: string,
  repo: string,
  pullNumber: number,
): Promise<PullRequestMetadata> {
  const { data } = await octokit.rest.pulls.get({
    owner,
    repo,
    pull_number: pullNumber,
  });

  return {
    repositoryId: Number(data.base.repo.id),
    repositoryFullName: data.base.repo.full_name,
    pullNumber: data.number,
    state: data.state === 'open' ? 'open' : 'closed',
    isDraft: data.draft ?? false,
    baseRef: data.base.ref,
    headSha: data.head.sha,
    // GitHub returns head.repo = null when the fork repository has been deleted, although
    // the generated Octokit type declares it non-null.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    isFork: data.head.repo?.id !== data.base.repo.id,
  };
}

/**
 * Lists changed files for a pull request with bounded pagination (up to GitHub's 3,000-file cap).
 * Never checks out or executes contributor code.
 */
export async function listPullRequestFiles(
  octokit: OctokitClient,
  owner: string,
  repo: string,
  pullNumber: number,
): Promise<{ files: PullRequestFile[]; truncatedByApiCap: boolean }> {
  const files: PullRequestFile[] = [];
  const maxPages = Math.ceil(MAX_GITHUB_PR_FILES / FILES_PER_PAGE);

  for (let page = 1; page <= maxPages; page += 1) {
    const { data } = await octokit.rest.pulls.listFiles({
      owner,
      repo,
      pull_number: pullNumber,
      per_page: FILES_PER_PAGE,
      page,
    });

    for (const item of data) {
      files.push({
        path: item.filename,
        ...(item.previous_filename ? { previousPath: item.previous_filename } : {}),
        status: normalizeFileStatus(item.status),
        additions: item.additions,
        deletions: item.deletions,
        changes: item.changes,
        ...(item.patch !== undefined ? { patch: item.patch } : {}),
      });
    }

    if (data.length < FILES_PER_PAGE) {
      return { files, truncatedByApiCap: false };
    }
  }

  return { files, truncatedByApiCap: true };
}
