import { describe, expect, it, vi } from 'vitest';
import { CHECK_RUN_NAME, type PilotConfig } from '../../src/config/pilot-config.js';
import type { OctokitClient } from '../../src/github/client.js';
import { processClaimedJob } from '../../src/jobs/processor.js';
import { createLogger } from '../../src/observability/logger.js';
import { FakeReviewer } from '../../src/reviewer/fake-reviewer.js';
import { createDefaultReviewer } from '../../src/reviewer/index.js';
import type { Reviewer } from '../../src/reviewer/reviewer.interface.js';
import { createReviewWorker } from '../../src/services/review-worker.js';
import { createInMemoryJobRepo, makeJob, makeRun } from '../fixtures/in-memory-job-repo.js';

const APP_ID = 12345;
const OTHER_APP_ID = 15368; // e.g. GitHub Actions
const HEAD_SHA = 'a'.repeat(40);
const START = new Date('2026-12-03T12:00:00Z');
const DEADLINE = new Date(START.getTime() + 15 * 60 * 1000);
const logger = createLogger('test');

interface FakeFile {
  filename: string;
  status?: string;
  additions: number;
  deletions?: number;
  patch?: string;
  previous_filename?: string;
}

interface FakeCiRun {
  name: string;
  status: string;
  conclusion: string | null;
}

interface StoredCheck {
  id: number;
  head_sha: string;
  name: string;
  status: string;
  conclusion: string | null;
  output: { title: string; summary: string; text?: string };
  app: { id: number };
}

function addedFilePatch(lineCount: number, content = 'const value = 1;'): string {
  return [
    `@@ -0,0 +1,${String(lineCount)} @@`,
    ...Array.from({ length: lineCount }, () => `+${content}`),
  ].join('\n');
}

function file(path: string, lines = 3): FakeFile {
  return {
    filename: path,
    status: 'added',
    additions: lines,
    deletions: 0,
    patch: addedFilePatch(lines),
  };
}

function createGitHubFake(options: {
  files?: FakeFile[];
  ci?: FakeCiRun[];
  isFork?: boolean;
  existingChecks?: StoredCheck[];
}) {
  const pr = { state: 'open', draft: false, headSha: HEAD_SHA };
  const checks = new Map<number, StoredCheck>(
    (options.existingChecks ?? []).map((c) => [c.id, { ...c }]),
  );
  let nextCheckId = 9000;
  let ci = options.ci ?? [{ name: 'ci/test', status: 'completed', conclusion: 'success' }];
  const files = options.files ?? [file('src/enrollment.ts')];
  let failNextUpdateWith: number | null = null;

  const create = vi.fn(
    (params: Omit<StoredCheck, 'id' | 'app' | 'conclusion'> & { conclusion?: string }) => {
      nextCheckId += 1;
      const created: StoredCheck = {
        id: nextCheckId,
        head_sha: params.head_sha,
        name: params.name,
        status: params.status,
        conclusion: params.conclusion ?? null,
        output: params.output,
        app: { id: APP_ID },
      };
      checks.set(created.id, created);
      return Promise.resolve({ data: { id: created.id } });
    },
  );

  const update = vi.fn(
    (params: {
      check_run_id: number;
      status: string;
      conclusion?: string;
      output: StoredCheck['output'];
    }) => {
      if (failNextUpdateWith !== null) {
        const status = failNextUpdateWith;
        failNextUpdateWith = null;
        return Promise.reject(Object.assign(new Error('GitHub error'), { status }));
      }
      const existing = checks.get(params.check_run_id);
      if (!existing) {
        return Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
      }
      existing.status = params.status;
      existing.conclusion = params.conclusion ?? null;
      existing.output = params.output;
      return Promise.resolve({ data: { id: existing.id } });
    },
  );

  const listFiles = vi.fn(({ page }: { page: number }) =>
    Promise.resolve({
      data: files.slice((page - 1) * 100, page * 100).map((f) => ({
        status: 'added',
        deletions: 0,
        changes: f.additions + (f.deletions ?? 0),
        ...f,
      })),
    }),
  );

  const octokit = {
    rest: {
      pulls: {
        get: vi.fn(() =>
          Promise.resolve({
            data: {
              number: 42,
              state: pr.state,
              draft: pr.draft,
              base: { ref: 'main', repo: { id: 1001, full_name: 'org/repo' } },
              head: { sha: pr.headSha, repo: { id: options.isFork ? 2002 : 1001 } },
            },
          }),
        ),
        listFiles,
      },
      checks: {
        listForRef: vi.fn((params: { ref: string; check_name?: string; app_id?: number }) => {
          if (params.check_name !== undefined) {
            const ours = Array.from(checks.values()).filter(
              (c) =>
                c.head_sha === params.ref &&
                c.name === params.check_name &&
                c.app.id === params.app_id,
            );
            return Promise.resolve({ data: { total_count: ours.length, check_runs: ours } });
          }
          const ciRuns = ci.map((run, idx) => ({
            id: idx + 1,
            name: run.name,
            status: run.status,
            conclusion: run.conclusion,
            html_url: `https://github.com/org/repo/actions/runs/${String(idx + 1)}`,
            started_at: START.toISOString(),
            head_sha: params.ref,
            app: { id: OTHER_APP_ID },
          }));
          return Promise.resolve({ data: { total_count: ciRuns.length, check_runs: ciRuns } });
        }),
        create,
        update,
      },
    },
  };

  return {
    octokit: octokit as unknown as OctokitClient,
    pr,
    checks,
    create,
    update,
    listFiles,
    setCi: (next: FakeCiRun[]) => {
      ci = next;
    },
    failNextUpdate: (status: number) => {
      failNextUpdateWith = status;
    },
  };
}

const pilotConfig: PilotConfig = {
  repositoryFullName: 'org/repo',
  targetBranch: 'main',
  selectedCiChecks: ['ci/test'],
  isRepositoryConfigured: true,
};

function setup(options: {
  github?: Parameters<typeof createGitHubFake>[0];
  reviewer?: Reviewer;
  pilot?: PilotConfig;
  run?: Parameters<typeof makeRun>[0];
}) {
  const github = createGitHubFake(options.github ?? {});
  const { repo, runs, jobs } = createInMemoryJobRepo(
    [makeRun({ headSha: HEAD_SHA, ciDeadlineAt: DEADLINE, ...options.run })],
    [makeJob({ runAt: START })],
  );
  let now = START;
  const reviewer = options.reviewer ?? new FakeReviewer('clean');
  const reviewSpy = vi.spyOn(reviewer, 'review');
  const worker = createReviewWorker({
    getOctokit: () => Promise.resolve(github.octokit),
    reviewer,
    pilotConfig: options.pilot ?? pilotConfig,
    jobRepository: repo,
    appId: APP_ID,
    logger,
    now: () => now,
  });

  const runNextJob = async () => {
    const claimed = await repo.claimNextJob('w1', now, 60_000);
    if (!claimed) {
      throw new Error('no job to claim');
    }
    return processClaimedJob(claimed, {
      workerId: 'w1',
      jobRepository: repo,
      logger,
      now: () => now,
      ...worker,
    });
  };

  return {
    github,
    repo,
    runs,
    jobs,
    reviewSpy,
    runNextJob,
    setNow: (next: Date) => {
      now = next;
    },
    onlyCheck: () => {
      const all = Array.from(github.checks.values());
      expect(all).toHaveLength(1);
      const [check] = all;
      if (!check) {
        throw new Error('no check');
      }
      return check;
    },
  };
}

describe('Review worker end-to-end (processor + GitHub/AI steps, mocked APIs)', () => {
  it('1/4. clean PR with passing CI and no findings concludes Pass (success)', async () => {
    const t = setup({});
    const result = await t.runNextJob();

    expect(result).toEqual({ kind: 'reviewed', publish: 'published' });
    const check = t.onlyCheck();
    expect(check.name).toBe(CHECK_RUN_NAME);
    expect(check.head_sha).toBe(HEAD_SHA);
    expect(check.status).toBe('completed');
    expect(check.conclusion).toBe('success');
    expect(t.runs.get('run-1')?.status).toBe('completed');
    expect(t.runs.get('run-1')?.githubCheckRunId).toBe(BigInt(check.id));
    expect(t.runs.get('run-1')?.result?.coverageComplete).toBe(true);
  });

  it('shows in-progress before the final result', async () => {
    const t = setup({});
    await t.runNextJob();
    expect(t.github.create.mock.calls[0]?.[0]).toMatchObject({
      status: 'in_progress',
      head_sha: HEAD_SHA,
      name: CHECK_RUN_NAME,
    });
    expect(t.github.update.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'completed' });
  });

  it('2. selected CI failure concludes Needs fixes with the check name and link; AI is not called', async () => {
    const t = setup({
      github: { ci: [{ name: 'ci/test', status: 'completed', conclusion: 'failure' }] },
      reviewer: new FakeReviewer('three_findings'),
    });
    const result = await t.runNextJob();

    expect(result).toMatchObject({ kind: 'needs_fixes', failedChecks: ['ci/test'] });
    const check = t.onlyCheck();
    expect(check.conclusion).toBe('failure');
    expect(check.output.text).toContain('ci/test');
    expect(check.output.text).toContain('https://github.com/org/repo/actions/runs/1');
    expect(t.reviewSpy).not.toHaveBeenCalled();
  });

  it('3. AI finding concludes Needs human review with a link pinned to the reviewed SHA', async () => {
    const t = setup({ reviewer: new FakeReviewer('one_finding') });
    await t.runNextJob();

    const check = t.onlyCheck();
    expect(check.conclusion).toBe('neutral');
    expect(check.output.text).toContain(
      `https://github.com/org/repo/blob/${HEAD_SHA}/src/enrollment.ts#L1`,
    );
    expect(check.output.text).toContain('Suggested next step');
  });

  it('5. AI outage concludes Needs human review, never Pass', async () => {
    const t = setup({ reviewer: new FakeReviewer('unavailable') });
    await t.runNextJob();
    const check = t.onlyCheck();
    expect(check.conclusion).toBe('neutral');
    expect(check.output.summary).toContain('AI review could not complete reliably');
  });

  it('production llm mode without an approved transport never publishes Pass (C-3)', async () => {
    const t = setup({ reviewer: createDefaultReviewer({ REVIEWER_MODE: 'llm' }) });
    await t.runNextJob();
    const check = t.onlyCheck();
    expect(check.conclusion).toBe('neutral');
    expect(check.output.summary).toContain('llm\\_transport\\_not\\_configured');
  });

  it('6. missing CI configuration concludes Needs human review', async () => {
    const t = setup({ pilot: { ...pilotConfig, selectedCiChecks: [] } });
    await t.runNextJob();
    const check = t.onlyCheck();
    expect(check.conclusion).toBe('neutral');
    expect(check.output.summary).toContain('No selected CI check names are configured');
  });

  it('6/7. missing CI waits (in progress, naming the check), then times out at 15 minutes as Needs human review', async () => {
    const t = setup({ github: { ci: [] } });

    const first = await t.runNextJob();
    expect(first).toEqual({ kind: 'waiting_for_ci', scheduledAt: DEADLINE });
    let check = t.onlyCheck();
    expect(check.status).toBe('in_progress');
    expect(check.output.title).toBe('In progress — Waiting for CI');
    expect(check.output.summary).toContain('ci/test (not started yet)');
    expect(t.runs.get('run-1')?.status).toBe('waiting_for_ci');

    // Not yet due: no blocking sleep, a durable job scheduled at the deadline.
    expect(await t.repo.claimNextJob('w1', START, 60_000)).toBeNull();
    expect(await t.repo.getNextRunAt()).toEqual(DEADLINE);

    t.setNow(DEADLINE);
    const second = await t.runNextJob();
    expect(second).toMatchObject({
      kind: 'ci_deadline_human_review',
      missingOrPendingChecks: ['ci/test'],
    });
    check = t.onlyCheck();
    expect(check.status).toBe('completed');
    expect(check.conclusion).toBe('neutral');
    expect(check.output.summary).toContain('still missing or pending after 15\\-minute deadline');
    expect(t.reviewSpy).not.toHaveBeenCalled();
  });

  it('CI completing before the deadline triggers the review without waiting the full 15 minutes', async () => {
    const t = setup({
      github: { ci: [{ name: 'ci/test', status: 'in_progress', conclusion: null }] },
    });
    await t.runNextJob();
    expect(t.runs.get('run-1')?.status).toBe('waiting_for_ci');

    // check_run.completed webhook -> immediate ci_recheck job
    t.github.setCi([{ name: 'ci/test', status: 'completed', conclusion: 'success' }]);
    t.jobs.set('job-wake', makeJob({ id: 'job-wake', kind: 'ci_recheck', runAt: START }));
    const woken = await t.runNextJob();
    expect(woken).toEqual({ kind: 'reviewed', publish: 'published' });
    expect(t.onlyCheck().conclusion).toBe('success');
  });

  it('8. a PR converted to draft before processing is not reviewed', async () => {
    const t = setup({});
    t.github.pr.draft = true;
    const result = await t.runNextJob();
    expect(result).toEqual({ kind: 'stale', status: 'superseded' });
    expect(t.github.checks.size).toBe(0);
    expect(t.reviewSpy).not.toHaveBeenCalled();
  });

  it('9/15. new commit pushed during the AI call: old result is not published as current', async () => {
    const reviewer: Reviewer = {
      review: (input) => {
        t.github.pr.headSha = 'b'.repeat(40); // synchronize arrives mid-review
        return new FakeReviewer('one_finding').review(input);
      },
    };
    const t = setup({ reviewer });
    const result = await t.runNextJob();

    expect(result).toEqual({ kind: 'reviewed', publish: 'superseded' });
    const check = t.onlyCheck();
    expect(check.head_sha).toBe(HEAD_SHA);
    expect(check.conclusion).toBe('cancelled');
    expect(check.output.title).toContain('Superseded');
    expect(check.output.text).not.toContain('Potential null dereference');
    expect(t.runs.get('run-1')?.status).toBe('superseded');
  });

  it('PR closed before processing: no check is created and the run is cancelled', async () => {
    const t = setup({});
    t.github.pr.state = 'closed';
    const result = await t.runNextJob();
    expect(result).toEqual({ kind: 'stale', status: 'cancelled' });
    expect(t.github.checks.size).toBe(0);
  });

  it('finalizes the in-progress check of a run superseded while waiting for CI', async () => {
    const t = setup({ github: { ci: [] } });
    await t.runNextJob();
    const checkId = t.onlyCheck().id;

    // synchronize webhook: intake marks the run superseded and enqueues finalize_stale
    const run = t.runs.get('run-1');
    if (run) {
      run.status = 'superseded';
    }
    for (const job of t.jobs.values()) {
      if (job.status === 'pending') {
        job.status = 'cancelled';
      }
    }
    t.jobs.set('job-final', makeJob({ id: 'job-final', kind: 'finalize_stale', runAt: START }));
    expect(await t.runNextJob()).toEqual({ kind: 'finalized_stale_check' });
    expect(t.github.checks.get(checkId)?.conclusion).toBe('cancelled');
  });

  it('12. fork PR: reads patches from the base PR and publishes on the exact fork head SHA', async () => {
    const t = setup({ github: { isFork: true } });
    await t.runNextJob();
    expect(t.github.listFiles).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 'org', repo: 'repo', pull_number: 42 }),
    );
    const check = t.onlyCheck();
    expect(check.head_sha).toBe(HEAD_SHA);
    expect(check.conclusion).toBe('success');
  });

  it('13. oversized PR reviews at most 25 files, names skipped files and never passes', async () => {
    const files = Array.from({ length: 30 }, (_, i) =>
      file(`src/file-${String(i).padStart(2, '0')}.ts`, 2),
    );
    const t = setup({ github: { files } });
    const reviewSpyInput = vi.fn();
    t.reviewSpy.mockImplementation((input) => {
      reviewSpyInput(input.files.length);
      return Promise.resolve({ status: 'ok', findings: [], discardedFindingCount: 0 });
    });
    await t.runNextJob();

    expect(reviewSpyInput).toHaveBeenCalledWith(25);
    const check = t.onlyCheck();
    expect(check.conclusion).toBe('neutral');
    expect(check.output.text).toContain('src/file\\-29.ts');
    expect(check.output.text).toContain('file\\_limit\\_exceeded');
    expect(t.runs.get('run-1')?.result?.coverageComplete).toBe(false);
  });

  it('13. very large PR output stays within GitHub check-run limits (H-6)', async () => {
    const files = Array.from({ length: 900 }, (_, i) =>
      file(`packages/some-long-package-name/src/components/deeply/nested/file-${String(i)}.tsx`, 1),
    );
    const t = setup({ github: { files } });
    await t.runNextJob();
    const check = t.onlyCheck();
    expect(check.conclusion).toBe('neutral');
    expect(check.output.text?.length ?? 0).toBeLessThan(65_535);
    expect(check.output.text).toContain('more file(s) not reviewed');
  });

  it('14. invalid AI response concludes Needs human review', async () => {
    const t = setup({ reviewer: new FakeReviewer('invalid') });
    await t.runNextJob();
    expect(t.onlyCheck().conclusion).toBe('neutral');
  });

  it('A8. a hallucinated line is discarded and the result is Needs human review', async () => {
    const t = setup({ reviewer: new FakeReviewer('unchanged_line') });
    await t.runNextJob();
    const check = t.onlyCheck();
    expect(check.conclusion).toBe('neutral');
    expect(check.output.text).not.toContain('Unchanged line finding');
  });

  it('16. retry/rerun updates the saved check instead of creating a new one', async () => {
    const t = setup({});
    await t.runNextJob();
    const firstId = t.onlyCheck().id;

    // Maintainer clicks Re-run: intake re-queues the run and adds a manual_rerun job.
    const run = t.runs.get('run-1');
    if (run) {
      run.status = 'queued';
      run.attempt += 1;
    }
    t.jobs.set('job-rerun', makeJob({ id: 'job-rerun', kind: 'manual_rerun', runAt: START }));
    await t.runNextJob();

    expect(t.github.create).toHaveBeenCalledTimes(1);
    const check = t.onlyCheck();
    expect(check.id).toBe(firstId);
    expect(check.conclusion).toBe('success');
    expect(
      t.github.update.mock.calls.some(
        ([p]) => p.status === 'in_progress' && p.check_run_id === firstId,
      ),
    ).toBe(true);
  });

  it('16. a retry after a crash before the check ID was saved reuses the existing check (C6)', async () => {
    const t = setup({
      github: {
        existingChecks: [
          {
            id: 7777,
            head_sha: HEAD_SHA,
            name: CHECK_RUN_NAME,
            status: 'in_progress',
            conclusion: null,
            output: { title: 'In progress', summary: '' },
            app: { id: APP_ID },
          },
        ],
      },
    });
    await t.runNextJob();
    expect(t.github.create).not.toHaveBeenCalled();
    expect(t.onlyCheck().id).toBe(7777);
    expect(t.runs.get('run-1')?.githubCheckRunId).toBe(BigInt(7777));
  });

  it('a GitHub 5xx while updating the check is retried, never turned into a duplicate check (M-5)', async () => {
    const t = setup({
      run: { githubCheckRunId: BigInt(7777) },
      github: {
        existingChecks: [
          {
            id: 7777,
            head_sha: HEAD_SHA,
            name: CHECK_RUN_NAME,
            status: 'completed',
            conclusion: 'success',
            output: { title: 'Pass', summary: '' },
            app: { id: APP_ID },
          },
        ],
      },
    });
    t.github.failNextUpdate(502);
    const result = await t.runNextJob();
    expect(result).toBe('retried');
    expect(t.github.create).not.toHaveBeenCalled();
    expect(t.jobs.get('job-1')?.status).toBe('retry_wait');
  });

  it('a permanent failure completes the check as Needs human review instead of leaving it in progress (M-3)', async () => {
    const t = setup({});
    t.github.listFiles.mockRejectedValueOnce(
      Object.assign(new Error('Forbidden'), { status: 403 }),
    );
    const result = await t.runNextJob();
    expect(result).toBe('dead');
    const check = t.onlyCheck();
    expect(check.status).toBe('completed');
    expect(check.conclusion).toBe('neutral');
    expect(check.output.summary).toContain('internal error');
    expect(t.runs.get('run-1')?.status).toBe('failed');
  });
});
