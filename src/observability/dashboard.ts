import type { PrismaClient } from '@prisma/client';
import type { HealthRequest, HealthResponse } from './health.js';

export interface DashboardFinding {
  path: string;
  line: number;
  title: string;
  explanation: string;
  suggestion: string;
}

export interface DashboardRunResult {
  outcome?: string;
  reasons?: string[];
  findings?: DashboardFinding[];
  skippedFiles?: Array<{ path: string; reason: string }>;
}

export interface DashboardRunSummary {
  id: string;
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  baseRef: string;
  status: string;
  attempt: number;
  coverageComplete: boolean | null;
  result: DashboardRunResult | null;
  startedAt: Date;
  completedAt: Date | null;
}

export interface DashboardDataSource {
  listRecentRuns(limit: number): Promise<DashboardRunSummary[]>;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function parseResultJson(raw: unknown): DashboardRunResult | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const outcome = typeof obj['outcome'] === 'string' ? obj['outcome'] : undefined;
  const reasons = Array.isArray(obj['reasons'])
    ? obj['reasons'].filter((r): r is string => typeof r === 'string')
    : undefined;
  const findings = Array.isArray(obj['findings'])
    ? obj['findings'].filter((f): f is DashboardFinding => {
        if (!f || typeof f !== 'object') return false;
        const rec = f as Record<string, unknown>;
        return (
          typeof rec['path'] === 'string' &&
          typeof rec['line'] === 'number' &&
          typeof rec['title'] === 'string' &&
          typeof rec['explanation'] === 'string' &&
          typeof rec['suggestion'] === 'string'
        );
      })
    : undefined;
  const skippedFiles = Array.isArray(obj['skippedFiles'])
    ? obj['skippedFiles'].filter((s): s is { path: string; reason: string } => {
        if (!s || typeof s !== 'object') return false;
        const rec = s as Record<string, unknown>;
        return typeof rec['path'] === 'string' && typeof rec['reason'] === 'string';
      })
    : undefined;

  return {
    ...(outcome !== undefined ? { outcome } : {}),
    ...(reasons !== undefined ? { reasons } : {}),
    ...(findings !== undefined ? { findings } : {}),
    ...(skippedFiles !== undefined ? { skippedFiles } : {}),
  };
}

export function createPrismaDashboardDataSource(prisma: PrismaClient): DashboardDataSource {
  return {
    async listRecentRuns(limit: number): Promise<DashboardRunSummary[]> {
      const rows = await prisma.reviewRun.findMany({
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          repositoryFullName: true,
          pullNumber: true,
          headSha: true,
          baseRef: true,
          status: true,
          attempt: true,
          coverageComplete: true,
          resultJson: true,
          startedAt: true,
          completedAt: true,
        },
      });

      return rows.map((row) => ({
        id: row.id,
        repositoryFullName: row.repositoryFullName,
        pullNumber: row.pullNumber,
        headSha: row.headSha,
        baseRef: row.baseRef,
        status: row.status,
        attempt: row.attempt,
        coverageComplete: row.coverageComplete,
        result: parseResultJson(row.resultJson),
        startedAt: row.startedAt,
        completedAt: row.completedAt,
      }));
    },
  };
}

function getBadgeInfo(run: DashboardRunSummary): { label: string; cls: string } {
  const outcome = run.result?.outcome;
  if (outcome === 'pass') return { label: 'Pass', cls: 'badge-pass' };
  if (outcome === 'needs_fixes') return { label: 'Needs fixes', cls: 'badge-fail' };
  if (outcome === 'needs_human_review') return { label: 'Needs human review', cls: 'badge-warn' };
  if (run.status === 'cancelled' || run.status === 'superseded') {
    return { label: run.status, cls: 'badge-muted' };
  }
  if (run.status === 'failed') return { label: 'Failed', cls: 'badge-fail' };
  return { label: run.status, cls: 'badge-info' };
}

export function renderDashboardHtml(runs: DashboardRunSummary[]): string {
  const counts = {
    total: runs.length,
    pass: runs.filter((r) => r.result?.outcome === 'pass').length,
    humanReview: runs.filter((r) => r.result?.outcome === 'needs_human_review').length,
    fixes: runs.filter((r) => r.result?.outcome === 'needs_fixes').length,
    active: runs.filter((r) => ['queued', 'waiting_for_ci', 'reviewing'].includes(r.status)).length,
  };

  const rowsHtml =
    runs.length === 0
      ? '<tr><td colspan="6" class="empty">No pull request reviews recorded yet.</td></tr>'
      : runs
          .map((run) => {
            const badge = getBadgeInfo(run);
            const prUrl = `https://github.com/${encodeURI(run.repositoryFullName)}/pull/${String(run.pullNumber)}`;
            const findings = run.result?.findings ?? [];
            const reasons = run.result?.reasons ?? [];
            const skipped = run.result?.skippedFiles ?? [];

            const detailsParts: string[] = [];
            if (reasons.length > 0) {
              detailsParts.push(
                `<ul>${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`,
              );
            }
            if (findings.length > 0) {
              detailsParts.push(
                findings
                  .map(
                    (f) =>
                      `<div class="finding"><strong>${escapeHtml(f.title)}</strong> <code>${escapeHtml(f.path)}:${String(f.line)}</code><p>${escapeHtml(f.explanation)}</p><p class="suggestion"><em>Suggestion:</em> ${escapeHtml(f.suggestion)}</p></div>`,
                  )
                  .join(''),
              );
            }
            if (skipped.length > 0) {
              detailsParts.push(
                `<p class="skipped">Skipped: ${skipped.map((s) => `${escapeHtml(s.path)} (${escapeHtml(s.reason)})`).join(', ')}</p>`,
              );
            }

            const detailsHtml =
              detailsParts.length > 0
                ? `<details><summary>${String(findings.length)} finding(s)</summary>${detailsParts.join('')}</details>`
                : '<span class="muted">No details</span>';

            return `<tr>
              <td><a href="${escapeHtml(prUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(run.repositoryFullName)}#${String(run.pullNumber)}</a></td>
              <td><code>${escapeHtml(run.baseRef)}</code></td>
              <td><code>${escapeHtml(run.headSha.slice(0, 7))}</code></td>
              <td><span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span></td>
              <td>#${String(run.attempt)}</td>
              <td>${detailsHtml}</td>
            </tr>`;
          })
          .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>NavGurukul PR Reviewer — Dashboard</title>
  <style>
    :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 24px; background: #0f172a; color: #e2e8f0; }
    .wrap { max-width: 1120px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 1.5rem; }
    .sub { color: #94a3b8; font-size: 0.9rem; margin-top: 4px; }
    .btn { background: #2563eb; color: #fff; border: 0; padding: 8px 14px; border-radius: 8px; cursor: pointer; text-decoration: none; font-size: 0.875rem; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 24px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 14px 16px; }
    .card .label { color: #94a3b8; font-size: 0.8rem; }
    .card .val { font-size: 1.6rem; font-weight: 700; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; background: #1e293b; border: 1px solid #334155; border-radius: 10px; overflow: hidden; }
    th, td { text-align: left; padding: 12px 14px; border-bottom: 1px solid #334155; vertical-align: top; font-size: 0.9rem; }
    th { background: #0b1220; color: #94a3b8; font-weight: 600; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; }
    a { color: #60a5fa; text-decoration: none; }
    a:hover { text-decoration: underline; }
    code { background: #0f172a; padding: 2px 6px; border-radius: 4px; font-size: 0.82rem; }
    .badge { display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; }
    .badge-pass { background: #14532d; color: #86efac; }
    .badge-fail { background: #7f1d1d; color: #fca5a5; }
    .badge-warn { background: #78350f; color: #fde68a; }
    .badge-info { background: #1e3a8a; color: #93c5fd; }
    .badge-muted { background: #334155; color: #cbd5e1; }
    .finding { margin-top: 8px; padding: 8px 10px; background: #0f172a; border-left: 3px solid #f59e0b; border-radius: 4px; }
    .finding p { margin: 4px 0; font-size: 0.84rem; }
    .suggestion { color: #93c5fd; }
    .skipped, .muted, .empty { color: #94a3b8; font-size: 0.84rem; }
    .empty { text-align: center; padding: 28px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>NavGurukul PR Reviewer — MVP Dashboard</h1>
        <div class="sub">Read-only advisory review history (latest 50 runs)</div>
      </div>
      <a class="btn" href="/dashboard">Refresh</a>
    </header>
    <section class="grid">
      <div class="card"><div class="label">Total Reviews</div><div class="val">${String(counts.total)}</div></div>
      <div class="card"><div class="label">Pass</div><div class="val">${String(counts.pass)}</div></div>
      <div class="card"><div class="label">Needs Human Review</div><div class="val">${String(counts.humanReview)}</div></div>
      <div class="card"><div class="label">Needs Fixes (CI)</div><div class="val">${String(counts.fixes)}</div></div>
      <div class="card"><div class="label">In Progress</div><div class="val">${String(counts.active)}</div></div>
    </section>
    <table>
      <thead>
        <tr>
          <th>Pull Request</th>
          <th>Target</th>
          <th>SHA</th>
          <th>Outcome</th>
          <th>Attempt</th>
          <th>Findings &amp; Reasons</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>
  </div>
</body>
</html>`;
}

/**
 * Serves a read-only HTML dashboard at GET /dashboard.
 */
export function createDashboardHandler(dataSource: DashboardDataSource) {
  return async (req: HealthRequest, res: HealthResponse): Promise<boolean> => {
    if (req.method !== 'GET') {
      return false;
    }

    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname !== '/dashboard') {
      return false;
    }

    try {
      const runs = await dataSource.listRecentRuns(50);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(renderDashboardHtml(runs));
    } catch {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<h1>Dashboard temporarily unavailable</h1>');
    }
    return true;
  };
}
