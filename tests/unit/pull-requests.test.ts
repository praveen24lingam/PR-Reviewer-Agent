import { describe, expect, it, vi } from 'vitest';
import type { OctokitClient } from '../../src/github/client.js';
import { fetchPullRequestMetadata, listPullRequestFiles } from '../../src/github/pull-requests.js';

describe('GitHub PR metadata & paginated files', () => {
  it('fetches PR metadata and detects fork PRs', async () => {
    const get = vi.fn().mockResolvedValue({
      data: {
        number: 42,
        state: 'open',
        draft: false,
        base: { ref: 'main', repo: { id: 100, full_name: 'org/repo' } },
        head: { sha: 'deadbeef', repo: { id: 200, full_name: 'fork-user/repo' } },
      },
    });

    const octokit = { rest: { pulls: { get } } } as unknown as OctokitClient;
    const meta = await fetchPullRequestMetadata(octokit, 'org', 'repo', 42);

    expect(meta).toEqual({
      repositoryId: 100,
      repositoryFullName: 'org/repo',
      pullNumber: 42,
      state: 'open',
      isDraft: false,
      baseRef: 'main',
      headSha: 'deadbeef',
      isFork: true,
    });
  });

  it('paginates PR files across multiple pages', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      filename: `src/f-${String(i + 1)}.ts`,
      status: 'modified',
      additions: 1,
      deletions: 0,
      changes: 1,
      patch: '@@ -1,1 +1,2 @@\n a\n+b',
    }));
    const page2 = [
      {
        filename: 'src/f-101.ts',
        status: 'added',
        additions: 2,
        deletions: 0,
        changes: 2,
        patch: '@@ -0,0 +1,2 @@\n+a\n+b',
      },
    ];

    const listFiles = vi
      .fn()
      .mockResolvedValueOnce({ data: page1 })
      .mockResolvedValueOnce({ data: page2 });

    const octokit = { rest: { pulls: { listFiles } } } as unknown as OctokitClient;
    const res = await listPullRequestFiles(octokit, 'org', 'repo', 42);

    expect(listFiles).toHaveBeenCalledTimes(2);
    expect(res.files).toHaveLength(101);
    expect(res.truncatedByApiCap).toBe(false);
  });
});
