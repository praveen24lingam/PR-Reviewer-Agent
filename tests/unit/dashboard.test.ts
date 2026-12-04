import { describe, expect, it, vi } from 'vitest';
import {
  computeContributorStats,
  createDashboardHandler,
  renderDashboardHtml,
  type DashboardRunSummary,
} from '../../src/observability/dashboard.js';
import type { HealthResponse } from '../../src/observability/health.js';

function createMockHtmlResponse() {
  let body = '';
  let statusCode = 200;
  const headers: Record<string, string> = {};

  const res: HealthResponse = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      headers[name.toLowerCase()] = String(value);
      return res as unknown as ReturnType<HealthResponse['setHeader']>;
    },
    end(chunk?: unknown) {
      if (typeof chunk === 'string') {
        body += chunk;
      }
      return res as unknown as ReturnType<HealthResponse['end']>;
    },
  };

  return { res, getBody: () => body, getStatus: () => statusCode, getHeaders: () => headers };
}

describe('createDashboardHandler & renderDashboardHtml', () => {
  it('renders counts, heatmap, findings, escapes XSS, and ignores stale outcomes on non-completed runs', () => {
    const runs: DashboardRunSummary[] = [
      {
        id: 'run-1',
        repositoryFullName: 'praveen24lingam/PR-Reviewer-Agent',
        pullNumber: 2,
        headSha: 'bcc7faa62886',
        baseRef: 'main',
        prAuthor: 'alice',
        status: 'completed',
        attempt: 1,
        coverageComplete: true,
        result: {
          outcome: 'needs_human_review',
          reasons: ['1 AI review finding(s) require human review.'],
          findings: [
            {
              path: 'src/utils/demo.ts',
              line: 7,
              title: '<script>alert(1)</script> Off-by-one',
              explanation: 'Loop condition uses <= instead of <',
              suggestion: 'Use i < scores.length',
            },
          ],
        },
        startedAt: new Date('2026-12-04T14:00:00Z'),
        completedAt: new Date('2026-12-04T14:01:00Z'),
      },
      {
        id: 'run-2',
        repositoryFullName: 'praveen24lingam/PR-Reviewer-Agent',
        pullNumber: 3,
        headSha: 'aa38b9f12345',
        baseRef: 'main',
        status: 'queued',
        attempt: 2,
        coverageComplete: true,
        // Stale outcome from previous attempt before manual rerun
        result: {
          outcome: 'pass',
          reasons: ['Old pass'],
        },
        startedAt: new Date('2026-12-04T14:05:00Z'),
        completedAt: null,
      },
    ];

    const html = renderDashboardHtml(runs, new Date('2026-12-04T15:00:00Z'));
    expect(html).toContain('NavGurukul PR Reviewer');
    expect(html).toContain('Needs human review');
    expect(html).toContain('30-Day Review Activity');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    // Stale Pass on queued rerun must not appear as Pass badge
    expect(html).toContain('>queued<');
    expect(html).not.toContain('badge-pass">Pass<');
    // Contributor leaderboard rendered
    expect(html).toContain('alice');
    expect(html).toContain('Needs attention');

    const stats = computeContributorStats(runs);
    expect(stats).toEqual([
      {
        author: 'alice',
        reviewed: 1,
        passes: 0,
        humanReviews: 1,
        ciFailures: 0,
        totalFindings: 1,
        cleanRatePct: 0,
      },
    ]);
  });

  it('enforces DASHBOARD_TOKEN auth before querying DB when configured', async () => {
    const listRecentRuns = vi.fn().mockResolvedValue([]);
    const handler = createDashboardHandler({ listRecentRuns }, { token: 'secret-dash-token' });

    const unauth = createMockHtmlResponse();
    expect(await handler({ method: 'GET', url: '/dashboard', headers: {} }, unauth.res)).toBe(true);
    expect(unauth.getStatus()).toBe(401);
    expect(listRecentRuns).not.toHaveBeenCalled();

    const bearer = createMockHtmlResponse();
    expect(
      await handler(
        {
          method: 'GET',
          url: '/dashboard',
          headers: { authorization: 'Bearer secret-dash-token' },
        },
        bearer.res,
      ),
    ).toBe(true);
    expect(bearer.getStatus()).toBe(200);
    expect(listRecentRuns).toHaveBeenCalledTimes(1);

    const queryToken = createMockHtmlResponse();
    expect(
      await handler(
        { method: 'GET', url: '/dashboard?token=secret-dash-token', headers: {} },
        queryToken.res,
      ),
    ).toBe(true);
    expect(queryToken.getStatus()).toBe(200);
  });

  it('serves 200 HTML without token when DASHBOARD_TOKEN is unset and 503 safely on DB error', async () => {
    const okHandler = createDashboardHandler({
      listRecentRuns: () => Promise.resolve([]),
    });
    const okRes = createMockHtmlResponse();
    expect(await okHandler({ method: 'GET', url: '/dashboard', headers: {} }, okRes.res)).toBe(
      true,
    );
    expect(okRes.getStatus()).toBe(200);
    expect(okRes.getHeaders()['content-type']).toContain('text/html');

    const failHandler = createDashboardHandler({
      listRecentRuns: () => Promise.reject(new Error('postgresql://secret@host/db')),
    });
    const failRes = createMockHtmlResponse();
    expect(await failHandler({ method: 'GET', url: '/dashboard', headers: {} }, failRes.res)).toBe(
      true,
    );
    expect(failRes.getStatus()).toBe(503);
    expect(failRes.getBody()).not.toContain('secret');

    expect(await okHandler({ method: 'GET', url: '/healthz', headers: {} }, okRes.res)).toBe(false);
  });
});
