import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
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
  prAuthor?: string | null;
  status: string;
  attempt: number;
  coverageComplete: boolean | null;
  result: DashboardRunResult | null;
  startedAt: Date;
  completedAt: Date | null;
}

export interface DashboardLearning {
  id: string;
  repositoryFullName: string;
  pullNumber: number;
  filePath: string;
  kind: string;
  title: string;
  lesson: string;
  author: string | null;
  score: number;
  createdAt: Date;
}

export interface DashboardDataSource {
  listRecentRuns(limit: number): Promise<DashboardRunSummary[]>;
  listRecentLearnings?(limit: number): Promise<DashboardLearning[]>;
}

export interface DashboardOptions {
  token?: string;
  now?: () => Date;
}

export type DashboardRequest = HealthRequest & Pick<IncomingMessage, 'headers'>;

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
          prAuthor: true,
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
        prAuthor: row.prAuthor,
        status: row.status,
        attempt: row.attempt,
        coverageComplete: row.coverageComplete,
        result: parseResultJson(row.resultJson),
        startedAt: row.startedAt,
        completedAt: row.completedAt,
      }));
    },
    async listRecentLearnings(limit: number): Promise<DashboardLearning[]> {
      const rows = await prisma.reviewLearning.findMany({
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          repositoryFullName: true,
          pullNumber: true,
          filePath: true,
          kind: true,
          title: true,
          lesson: true,
          author: true,
          score: true,
          createdAt: true,
        },
      });
      return rows;
    },
  };
}

function getBadgeInfo(run: DashboardRunSummary): { label: string; cls: string } {
  // Show final outcome only when the run is completed (avoids stale Pass on reruns).
  const outcome = run.status === 'completed' ? run.result?.outcome : undefined;
  if (outcome === 'pass') return { label: 'Pass', cls: 'badge-pass' };
  if (outcome === 'needs_fixes') return { label: 'Needs fixes', cls: 'badge-fail' };
  if (outcome === 'needs_human_review') return { label: 'Needs human review', cls: 'badge-warn' };
  if (run.status === 'cancelled' || run.status === 'superseded') {
    return { label: run.status, cls: 'badge-muted' };
  }
  if (run.status === 'failed') return { label: 'Failed', cls: 'badge-fail' };
  return { label: run.status.replaceAll('_', ' '), cls: 'badge-info' };
}

function buildDailyActivity(
  runs: DashboardRunSummary[],
  now: Date,
): Array<{ date: string; count: number; level: number }> {
  const countsByDay = new Map<string, number>();
  for (const run of runs) {
    const key = run.startedAt.toISOString().slice(0, 10);
    countsByDay.set(key, (countsByDay.get(key) ?? 0) + 1);
  }

  const days: Array<{ date: string; count: number; level: number }> = [];
  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = new Date(now.getTime() - offset * 86_400_000);
    const key = day.toISOString().slice(0, 10);
    const count = countsByDay.get(key) ?? 0;
    const level = count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : 3;
    days.push({ date: key, count, level });
  }
  return days;
}

function buildHeatmapCells(runs: DashboardRunSummary[], now: Date): string {
  return buildDailyActivity(runs, now)
    .map(
      ({ date, count, level }) =>
        `<div class="hm-cell hm-${String(level)}" title="${escapeHtml(date)}: ${String(count)} review(s)"></div>`,
    )
    .join('');
}

export function buildDashboardPayload(
  runs: DashboardRunSummary[],
  now: Date = new Date(),
  learnings: DashboardLearning[] = [],
) {
  const durationsSec = runs
    .filter((r) => r.completedAt !== null)
    .map((r) =>
      Math.max(0, Math.round(((r.completedAt?.getTime() ?? 0) - r.startedAt.getTime()) / 1000)),
    );
  const avgReviewSeconds =
    durationsSec.length > 0
      ? Math.round(durationsSec.reduce((sum, s) => sum + s, 0) / durationsSec.length)
      : null;
  const totalFindings = runs.reduce((sum, r) => sum + (r.result?.findings?.length ?? 0), 0);

  return {
    generatedAt: now.toISOString(),
    summary: {
      total: runs.length,
      pass: runs.filter((r) => r.status === 'completed' && r.result?.outcome === 'pass').length,
      humanReview: runs.filter(
        (r) => r.status === 'completed' && r.result?.outcome === 'needs_human_review',
      ).length,
      fixes: runs.filter((r) => r.status === 'completed' && r.result?.outcome === 'needs_fixes')
        .length,
      active: runs.filter((r) => ['queued', 'waiting_for_ci', 'reviewing'].includes(r.status))
        .length,
      avgReviewSeconds,
      totalFindings,
    },
    dailyActivity: buildDailyActivity(runs, now),
    contributors: computeContributorStats(runs),
    learnings: learnings.map((l) => ({
      ...l,
      createdAt: l.createdAt.toISOString(),
    })),
    runs: runs.map((run) => ({
      ...run,
      startedAt: run.startedAt.toISOString(),
      completedAt: run.completedAt ? run.completedAt.toISOString() : null,
    })),
  };
}

export interface ContributorStats {
  author: string;
  reviewed: number;
  passes: number;
  humanReviews: number;
  ciFailures: number;
  totalFindings: number;
  cleanRatePct: number;
}

export function computeContributorStats(runs: DashboardRunSummary[]): ContributorStats[] {
  const byAuthor = new Map<
    string,
    {
      reviewed: number;
      passes: number;
      humanReviews: number;
      ciFailures: number;
      totalFindings: number;
    }
  >();

  for (const run of runs) {
    if (run.status !== 'completed') continue;
    const author = run.prAuthor?.trim() || 'unknown';
    const entry = byAuthor.get(author) ?? {
      reviewed: 0,
      passes: 0,
      humanReviews: 0,
      ciFailures: 0,
      totalFindings: 0,
    };

    entry.reviewed += 1;
    const outcome = run.result?.outcome;
    if (outcome === 'pass') entry.passes += 1;
    else if (outcome === 'needs_human_review') entry.humanReviews += 1;
    else if (outcome === 'needs_fixes') entry.ciFailures += 1;
    entry.totalFindings += run.result?.findings?.length ?? 0;

    byAuthor.set(author, entry);
  }

  return Array.from(byAuthor.entries())
    .map(([author, stats]) => ({
      author,
      ...stats,
      cleanRatePct: stats.reviewed > 0 ? Math.round((stats.passes / stats.reviewed) * 100) : 0,
    }))
    .sort(
      (a, b) =>
        b.totalFindings - a.totalFindings ||
        b.ciFailures - a.ciFailures ||
        a.cleanRatePct - b.cleanRatePct ||
        b.reviewed - a.reviewed,
    );
}

function renderAuthorCell(author?: string | null): string {
  const clean = author?.trim();
  if (!clean || clean === 'unknown') {
    return '<span class="author-cell"><span class="avatar-fallback">?</span><span>unknown</span></span>';
  }
  const encoded = encodeURIComponent(clean);
  const profileUrl = `https://github.com/${encoded}`;
  const avatarUrl = `https://avatars.githubusercontent.com/${encoded}?s=64`;
  return `<a class="author-link" href="${escapeHtml(profileUrl)}" target="_blank" rel="noopener noreferrer"><img class="avatar" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(clean)}" loading="lazy" /><span>${escapeHtml(clean)}</span></a>`;
}

export function renderDashboardHtml(runs: DashboardRunSummary[], now: Date = new Date()): string {
  const counts = {
    total: runs.length,
    pass: runs.filter((r) => r.status === 'completed' && r.result?.outcome === 'pass').length,
    humanReview: runs.filter(
      (r) => r.status === 'completed' && r.result?.outcome === 'needs_human_review',
    ).length,
    fixes: runs.filter((r) => r.status === 'completed' && r.result?.outcome === 'needs_fixes')
      .length,
    active: runs.filter((r) => ['queued', 'waiting_for_ci', 'reviewing'].includes(r.status)).length,
  };

  const heatmapHtml = buildHeatmapCells(runs, now);
  const contributors = computeContributorStats(runs);

  const contributorRowsHtml =
    contributors.length === 0
      ? '<tr><td colspan="6" class="empty">No completed contributor reviews yet.</td></tr>'
      : contributors
          .map((c) => {
            const healthBadge =
              c.totalFindings === 0 && c.ciFailures === 0
                ? '<span class="badge badge-pass">Clean</span>'
                : '<span class="badge badge-warn">Needs attention</span>';
            return `<tr>
              <td>${renderAuthorCell(c.author)}</td>
              <td class="num">${String(c.reviewed)}</td>
              <td class="num">${String(c.passes)}</td>
              <td class="num">${String(c.totalFindings)}</td>
              <td class="num">${String(c.ciFailures)}</td>
              <td><span class="num">${String(c.cleanRatePct)}%</span> ${healthBadge}</td>
            </tr>`;
          })
          .join('\n');

  const rowsHtml =
    runs.length === 0
      ? '<tr><td colspan="7" class="empty">No pull request reviews recorded yet.</td></tr>'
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
                `<ul class="reasons">${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`,
              );
            }
            if (findings.length > 0) {
              detailsParts.push(
                findings
                  .map(
                    (f) =>
                      `<div class="finding"><div class="finding-head"><strong>${escapeHtml(f.title)}</strong> <code>${escapeHtml(f.path)}:${String(f.line)}</code></div><p>${escapeHtml(f.explanation)}</p><p class="suggestion"><em>Next step:</em> ${escapeHtml(f.suggestion)}</p></div>`,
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
                ? `<details><summary>${String(findings.length)} finding(s) &bull; ${String(reasons.length)} note(s)</summary>${detailsParts.join('')}</details>`
                : '<span class="muted">No details</span>';

            return `<tr>
              <td><a class="pr-link" href="${escapeHtml(prUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(run.repositoryFullName)}#${String(run.pullNumber)}</a></td>
              <td>${renderAuthorCell(run.prAuthor)}</td>
              <td><code>${escapeHtml(run.baseRef)}</code></td>
              <td><code class="sha">${escapeHtml(run.headSha.slice(0, 7))}</code></td>
              <td><span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span></td>
              <td class="num">#${String(run.attempt)}</td>
              <td>${detailsHtml}</td>
            </tr>`;
          })
          .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ReviewPilot — Dashboard</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root { color-scheme: dark; font-family: 'Inter', system-ui, -apple-system, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 28px 20px; background: #09090b; color: #f4f4f5; }
    .wrap { max-width: 1140px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo { width: 38px; height: 38px; border-radius: 10px; background: linear-gradient(135deg, #6366f1, #9333ea); display: grid; place-items: center; }
    h1 { margin: 0; font-size: 1.35rem; font-weight: 700; letter-spacing: -0.02em; }
    .sub { color: #a1a1aa; font-size: 0.85rem; margin-top: 2px; }
    .btn { display: inline-flex; align-items: center; gap: 6px; background: #18181b; color: #f4f4f5; border: 1px solid #27272a; padding: 8px 14px; border-radius: 8px; cursor: pointer; text-decoration: none; font-size: 0.85rem; font-weight: 500; }
    .btn:hover { background: #27272a; }
    .author-link, .author-cell { display: inline-flex; align-items: center; gap: 8px; color: #f4f4f5; text-decoration: none; font-weight: 500; }
    .author-link:hover { color: #818cf8; text-decoration: underline; }
    .avatar { width: 24px; height: 24px; border-radius: 9999px; border: 1px solid #27272a; object-fit: cover; flex-shrink: 0; }
    .avatar-fallback { width: 24px; height: 24px; border-radius: 9999px; border: 1px solid #27272a; background: #18181b; color: #a1a1aa; display: inline-grid; place-items: center; font-size: 0.72rem; font-weight: 600; flex-shrink: 0; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; margin-bottom: 18px; }
    .card { background: rgba(24, 24, 27, 0.55); border: 1px solid #27272a; border-radius: 12px; padding: 16px 18px; }
    .card-featured { background: linear-gradient(135deg, #6366f1 0%, #9333ea 55%, #312e81 100%); border-color: rgba(165, 180, 252, 0.35); }
    .card-featured .label { color: #e0e7ff; }
    .card .label { color: #a1a1aa; font-size: 0.78rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.04em; }
    .card .val { font-size: 1.85rem; font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; margin-top: 6px; }
    .heatmap-card { background: rgba(24, 24, 27, 0.55); border: 1px solid #27272a; border-radius: 12px; padding: 14px 18px; margin-bottom: 20px; display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
    .hm-grid { display: grid; grid-template-columns: repeat(30, 12px); gap: 4px; }
    .hm-cell { width: 12px; height: 12px; border-radius: 3px; }
    .hm-0 { background: #18181b; border: 1px solid #27272a; }
    .hm-1 { background: #4338ca; }
    .hm-2 { background: #7c3aed; }
    .hm-3 { background: #a855f7; }
    .table-wrap { background: rgba(24, 24, 27, 0.55); border: 1px solid #27272a; border-radius: 12px; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 12px 16px; border-bottom: 1px solid #27272a; vertical-align: top; font-size: 0.875rem; }
    th { background: #121215; color: #a1a1aa; font-weight: 600; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; }
    tr:last-child td { border-bottom: 0; }
    .pr-link { color: #a5b4fc; text-decoration: none; font-weight: 500; }
    .pr-link:hover { text-decoration: underline; }
    code { background: #18181b; border: 1px solid #27272a; padding: 2px 6px; border-radius: 5px; font-size: 0.8rem; color: #e4e4e7; }
    .num { font-variant-numeric: tabular-nums; color: #a1a1aa; }
    .badge { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px; font-size: 0.76rem; font-weight: 600; }
    .badge-pass { background: rgba(22, 101, 52, 0.35); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.3); }
    .badge-fail { background: rgba(127, 29, 29, 0.35); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.3); }
    .badge-warn { background: rgba(120, 53, 15, 0.35); color: #fde68a; border: 1px solid rgba(245, 158, 11, 0.3); }
    .badge-info { background: rgba(30, 58, 138, 0.35); color: #93c5fd; border: 1px solid rgba(59, 130, 246, 0.3); }
    .badge-muted { background: #27272a; color: #a1a1aa; }
    details summary { cursor: pointer; color: #d4d4d8; font-size: 0.83rem; }
    .reasons { margin: 8px 0; padding-left: 18px; color: #d4d4d8; font-size: 0.82rem; }
    .finding { margin-top: 8px; padding: 10px 12px; background: #09090b; border: 1px solid #27272a; border-left: 3px solid #8b5cf6; border-radius: 6px; }
    .finding-head { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; align-items: center; }
    .finding p { margin: 5px 0 0; font-size: 0.82rem; color: #d4d4d8; }
    .suggestion { color: #a5b4fc !important; }
    .skipped, .muted, .empty { color: #a1a1aa; font-size: 0.83rem; }
    .empty { text-align: center; padding: 32px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <div class="logo" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>
        </div>
        <div>
          <h1>ReviewPilot</h1>
          <div class="sub">Advisory PR Check &amp; AI Findings Dashboard (latest 50 runs)</div>
        </div>
      </div>
      <a class="btn" href="/dashboard">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
        Refresh
      </a>
    </header>
    <section class="grid">
      <div class="card card-featured"><div class="label">Total Reviews</div><div class="val">${String(counts.total)}</div></div>
      <div class="card"><div class="label">Pass</div><div class="val">${String(counts.pass)}</div></div>
      <div class="card"><div class="label">Needs Human Review</div><div class="val">${String(counts.humanReview)}</div></div>
      <div class="card"><div class="label">Needs Fixes (CI)</div><div class="val">${String(counts.fixes)}</div></div>
      <div class="card"><div class="label">In Progress</div><div class="val">${String(counts.active)}</div></div>
    </section>
    <section class="heatmap-card">
      <div>
        <div style="font-weight:600;font-size:0.88rem;">30-Day Review Activity</div>
        <div class="sub">Daily pull request review volume</div>
      </div>
      <div class="hm-grid">${heatmapHtml}</div>
    </section>
    <div class="table-wrap" style="margin-bottom:20px;">
      <table>
        <thead>
          <tr>
            <th>Contributor</th>
            <th>Completed PRs</th>
            <th>Clean Passes</th>
            <th>AI Findings</th>
            <th>CI Failures</th>
            <th>Clean Rate</th>
          </tr>
        </thead>
        <tbody>
          ${contributorRowsHtml}
        </tbody>
      </table>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Pull Request</th>
            <th>Author</th>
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
  </div>
</body>
</html>`;
}

function isTokenAuthorized(req: DashboardRequest, expectedToken: string): boolean {
  const authHeader = req.headers['authorization'];
  let supplied: string | undefined;

  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    supplied = authHeader.slice('Bearer '.length).trim();
  } else if (req.url && req.url.includes('?')) {
    const query = req.url.slice(req.url.indexOf('?') + 1);
    const params = new URLSearchParams(query);
    supplied = params.get('token') ?? undefined;
  }

  if (!supplied) {
    return false;
  }

  const expectedDigest = createHash('sha256').update(expectedToken).digest();
  const suppliedDigest = createHash('sha256').update(supplied).digest();
  return timingSafeEqual(expectedDigest, suppliedDigest);
}

/**
 * Serves a read-only HTML dashboard at GET /dashboard and JSON telemetry at GET /api/dashboard.
 * When DASHBOARD_TOKEN is set, requires Bearer or ?token= authentication before querying the DB.
 */
export function createDashboardHandler(
  dataSource: DashboardDataSource,
  options: DashboardOptions = {},
) {
  const expectedToken = options.token?.trim();

  return async (req: DashboardRequest, res: HealthResponse): Promise<boolean> => {
    const pathname = (req.url ?? '/').split('?')[0];
    const isHtmlRoute = pathname === '/dashboard';
    const isApiRoute = pathname === '/api/dashboard';

    if (!isHtmlRoute && !isApiRoute) {
      return false;
    }

    if (isApiRoute && req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.end('');
      return true;
    }

    if (req.method !== 'GET') {
      return false;
    }

    if (isApiRoute) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-store');
    }

    if (expectedToken && !isTokenAuthorized(req, expectedToken)) {
      res.statusCode = 401;
      if (isApiRoute) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Valid DASHBOARD_TOKEN required' }));
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<h1>401 Unauthorized</h1><p>Valid DASHBOARD_TOKEN required.</p>');
      }
      return true;
    }

    try {
      const [runs, learnings] = await Promise.all([
        dataSource.listRecentRuns(50),
        isApiRoute && dataSource.listRecentLearnings
          ? dataSource.listRecentLearnings(50)
          : Promise.resolve([]),
      ]);
      res.statusCode = 200;
      if (isApiRoute) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(buildDashboardPayload(runs, options.now?.(), learnings)));
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderDashboardHtml(runs, options.now?.()));
      }
    } catch {
      res.statusCode = 503;
      if (isApiRoute) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Dashboard temporarily unavailable' }));
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<h1>Dashboard temporarily unavailable</h1>');
      }
    }
    return true;
  };
}
