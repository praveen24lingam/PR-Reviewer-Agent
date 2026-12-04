import { describe, expect, it } from 'vitest';
import {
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
  it('renders counts, findings, and escapes untrusted HTML/XSS strings', () => {
    const runs: DashboardRunSummary[] = [
      {
        id: 'run-1',
        repositoryFullName: 'praveen24lingam/PR-Reviewer-Agent',
        pullNumber: 2,
        headSha: 'bcc7faa62886',
        baseRef: 'main',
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
    ];

    const html = renderDashboardHtml(runs);
    expect(html).toContain('NavGurukul PR Reviewer');
    expect(html).toContain('Needs human review');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('serves 200 HTML for GET /dashboard and 503 safely on DB error', async () => {
    const okHandler = createDashboardHandler({
      listRecentRuns: () => Promise.resolve([]),
    });
    const okRes = createMockHtmlResponse();
    expect(await okHandler({ method: 'GET', url: '/dashboard' }, okRes.res)).toBe(true);
    expect(okRes.getStatus()).toBe(200);
    expect(okRes.getHeaders()['content-type']).toContain('text/html');

    const failHandler = createDashboardHandler({
      listRecentRuns: () => Promise.reject(new Error('postgresql://secret@host/db')),
    });
    const failRes = createMockHtmlResponse();
    expect(await failHandler({ method: 'GET', url: '/dashboard' }, failRes.res)).toBe(true);
    expect(failRes.getStatus()).toBe(503);
    expect(failRes.getBody()).not.toContain('secret');

    expect(await okHandler({ method: 'GET', url: '/healthz' }, okRes.res)).toBe(false);
  });
});
