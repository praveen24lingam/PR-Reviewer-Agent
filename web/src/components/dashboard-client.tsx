"use client";

import Image from "next/image";
import { useCallback, useEffect, useState } from "react";

interface Finding {
  path: string;
  line: number;
  title: string;
  explanation: string;
  suggestion: string;
}

interface RunItem {
  id: string;
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  baseRef: string;
  prAuthor?: string | null;
  status: string;
  attempt: number;
  coverageComplete: boolean | null;
  startedAt: string;
  completedAt: string | null;
  result: {
    outcome?: string;
    reasons?: string[];
    findings?: Finding[];
    skippedFiles?: Array<{ path: string; reason: string }>;
  } | null;
}

interface Contributor {
  author: string;
  reviewed: number;
  passes: number;
  humanReviews: number;
  ciFailures: number;
  totalFindings: number;
  cleanRatePct: number;
}

interface DashboardPayload {
  generatedAt: string;
  summary: {
    total: number;
    pass: number;
    humanReview: number;
    fixes: number;
    active: number;
  };
  dailyActivity: Array<{ date: string; count: number; level: number }>;
  contributors: Contributor[];
  runs: RunItem[];
}

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ??
  "https://pr-reviewer-agent-i3su.onrender.com"
).replace(/\/$/, "");

function OutcomeBadge({ run }: { run: RunItem }) {
  const outcome = run.status === "completed" ? run.result?.outcome : undefined;
  if (outcome === "pass") {
    return (
      <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
        Pass
      </span>
    );
  }
  if (outcome === "needs_fixes") {
    return (
      <span className="inline-flex items-center rounded-full border border-rose-500/30 bg-rose-500/15 px-2.5 py-0.5 text-xs font-semibold text-rose-300">
        Needs fixes
      </span>
    );
  }
  if (outcome === "needs_human_review") {
    return (
      <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
        Needs human review
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-slate-600 bg-surface-3 px-2.5 py-0.5 text-xs font-medium text-muted">
      {run.status.replaceAll("_", " ")}
    </span>
  );
}

function Avatar({ username }: { username?: string | null }) {
  const clean = username?.trim();
  if (!clean || clean === "unknown") {
    return (
      <span className="inline-flex size-6 items-center justify-center rounded-full border border-border bg-surface-3 font-mono text-[10px] text-muted">
        ?
      </span>
    );
  }

  return (
    <Image
      src={`https://avatars.githubusercontent.com/${encodeURIComponent(clean)}?s=64`}
      alt={clean}
      width={24}
      height={24}
      className="size-6 rounded-full border border-border object-cover"
    />
  );
}

export function DashboardClient() {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboard = useCallback(async (): Promise<DashboardPayload> => {
    const res = await fetch(`${API_BASE}/api/dashboard`, {
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${String(res.status)}`);
    }
    return (await res.json()) as DashboardPayload;
  }, []);

  const handleRefresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const json = await fetchDashboard();
      setData(json);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load dashboard data",
      );
    } finally {
      setLoading(false);
    }
  }, [fetchDashboard]);

  useEffect(() => {
    let active = true;
    fetchDashboard()
      .then((json) => {
        if (active) {
          setData(json);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load dashboard data",
          );
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [fetchDashboard]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Header */}
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-border pb-6">
        <div className="flex items-center gap-3.5">
          <div className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-sky-400 to-indigo-500 text-slate-950 shadow-lg shadow-sky-500/20">
            <svg
              className="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <path d="m9 12 2 2 4-4" />
            </svg>
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-ink">
              ReviewPilot
            </h1>
            <p className="text-sm text-muted">
              Advisory PR Check Runs, AI Findings &amp; Contributor Telemetry
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <a
            href="https://github.com/praveen24lingam/PR-Reviewer-Agent"
            target="_blank"
            rel="noreferrer"
            className="btn-secondary"
          >
            <svg className="size-4" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
            </svg>
            Repository
          </a>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={loading}
            className="btn-primary"
          >
            <svg
              className={`size-4 ${loading ? "animate-spin" : ""}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </header>

      {error && (
        <div className="mb-6 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          Could not reach <code className="font-mono">{API_BASE}/api/dashboard</code> ({error}). If Render Free was sleeping, wait ~30s and click Refresh.
        </div>
      )}

      {/* Summary KPI Grid */}
      <section className="mb-6 grid grid-cols-2 gap-3.5 sm:grid-cols-5">
        <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-600/20 to-surface-2 p-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
            Total Reviews
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-ink">
            {data?.summary.total ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted">
            Pass
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-emerald-400">
            {data?.summary.pass ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted">
            Human Review
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-amber-400">
            {data?.summary.humanReview ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted">
            Needs Fixes
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-rose-400">
            {data?.summary.fixes ?? "—"}
          </div>
        </div>
        <div className="col-span-2 rounded-2xl border border-border bg-surface-2 p-4 sm:col-span-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted">
            In Progress
          </div>
          <div className="mt-2 font-mono text-3xl font-bold text-sky-400">
            {data?.summary.active ?? "—"}
          </div>
        </div>
      </section>

      {/* 30-Day Activity Heatmap */}
      {data && (
        <section className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-surface-2 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-ink">
              30-Day Review Activity
            </h2>
            <p className="text-xs text-muted">
              Daily pull request review volume
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {data.dailyActivity.map((day) => {
              const color =
                day.level === 0
                  ? "bg-surface-3"
                  : day.level === 1
                    ? "bg-sky-800"
                    : day.level === 2
                      ? "bg-sky-500"
                      : "bg-sky-300";
              return (
                <div
                  key={day.date}
                  title={`${day.date}: ${String(day.count)} review(s)`}
                  className={`size-3 rounded-sm border border-white/5 ${color}`}
                />
              );
            })}
          </div>
        </section>
      )}

      {/* Contributor Leaderboard */}
      <section className="mb-6 overflow-hidden rounded-2xl border border-border bg-surface-2">
        <div className="border-b border-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-ink">
            Contributor Leaderboard
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-surface/40 text-xs uppercase tracking-wider text-muted">
              <tr>
                <th className="px-5 py-3">Contributor</th>
                <th className="px-4 py-3">Completed PRs</th>
                <th className="px-4 py-3">Clean Passes</th>
                <th className="px-4 py-3">AI Findings</th>
                <th className="px-4 py-3">CI Failures</th>
                <th className="px-5 py-3">Clean Rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {!data || data.contributors.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-muted">
                    {loading
                      ? "Loading contributor stats..."
                      : "No completed contributor reviews yet."}
                  </td>
                </tr>
              ) : (
                data.contributors.map((c) => (
                  <tr key={c.author} className="hover:bg-surface-3/40">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar username={c.author} />
                        <span className="font-semibold text-ink">
                          {c.author}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono">{c.reviewed}</td>
                    <td className="px-4 py-3 font-mono text-emerald-400">
                      {c.passes}
                    </td>
                    <td className="px-4 py-3 font-mono">{c.totalFindings}</td>
                    <td className="px-4 py-3 font-mono text-rose-400">
                      {c.ciFailures}
                    </td>
                    <td className="px-5 py-3">
                      <span className="mr-2 font-mono">{c.cleanRatePct}%</span>
                      {c.totalFindings === 0 && c.ciFailures === 0 ? (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-300">
                          Clean
                        </span>
                      ) : (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">
                          Needs attention
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Runs Table */}
      <section className="overflow-hidden rounded-2xl border border-border bg-surface-2">
        <div className="border-b border-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-ink">
            Recent Pull Request Reviews
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-surface/40 text-xs uppercase tracking-wider text-muted">
              <tr>
                <th className="px-5 py-3">Pull Request</th>
                <th className="px-4 py-3">Author</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">SHA</th>
                <th className="px-4 py-3">Outcome</th>
                <th className="px-4 py-3">Attempt</th>
                <th className="px-5 py-3">Findings &amp; Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {!data || data.runs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-muted">
                    {loading
                      ? "Loading review runs..."
                      : "No pull request reviews recorded yet."}
                  </td>
                </tr>
              ) : (
                data.runs.map((run) => {
                  const findings = run.result?.findings ?? [];
                  const reasons = run.result?.reasons ?? [];
                  return (
                    <tr key={run.id} className="align-top hover:bg-surface-3/40">
                      <td className="px-5 py-3">
                        <a
                          href={`https://github.com/${run.repositoryFullName}/pull/${String(run.pullNumber)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-sky-400 hover:underline"
                        >
                          {run.repositoryFullName}#{run.pullNumber}
                        </a>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Avatar username={run.prAuthor} />
                          <span className="text-muted">
                            {run.prAuthor ?? "unknown"}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-ink">
                          {run.baseRef}
                        </code>
                      </td>
                      <td className="px-4 py-3">
                        <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-muted">
                          {run.headSha.slice(0, 7)}
                        </code>
                      </td>
                      <td className="px-4 py-3">
                        <OutcomeBadge run={run} />
                      </td>
                      <td className="px-4 py-3 font-mono text-muted">
                        #{run.attempt}
                      </td>
                      <td className="px-5 py-3 text-xs text-muted">
                        {findings.length === 0 && reasons.length === 0 ? (
                          <span>—</span>
                        ) : (
                          <details>
                            <summary className="cursor-pointer font-medium text-ink">
                              {findings.length} finding(s) · {reasons.length}{" "}
                              note(s)
                            </summary>
                            <div className="mt-2 space-y-2">
                              {reasons.map((r, idx) => (
                                <p key={idx} className="text-muted">
                                  • {r}
                                </p>
                              ))}
                              {findings.map((f, idx) => (
                                <div
                                  key={idx}
                                  className="rounded-lg border border-border bg-surface p-2.5"
                                >
                                  <div className="font-mono text-sky-300">
                                    {f.path}:{f.line} — {f.title}
                                  </div>
                                  <p className="mt-1 text-muted">
                                    {f.explanation}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
