"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";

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

interface LearningItem {
  id: string;
  repositoryFullName: string;
  pullNumber: number;
  filePath: string;
  kind: string;
  title: string;
  lesson: string;
  author: string | null;
  score: number;
  createdAt: string;
}

interface DashboardPayload {
  generatedAt: string;
  summary: {
    total: number;
    pass: number;
    humanReview: number;
    fixes: number;
    active: number;
    avgReviewSeconds?: number | null;
    totalFindings?: number;
  };
  dailyActivity: Array<{ date: string; count: number; level: number }>;
  contributors: Contributor[];
  learnings?: LearningItem[];
  runs: RunItem[];
}

type OutcomeFilter =
  | "all"
  | "pass"
  | "needs_fixes"
  | "needs_human_review"
  | "active";

type ActiveTab = "reviews" | "rag";

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ??
  "https://pr-reviewer-agent-i3su.onrender.com"
).replace(/\/$/, "");

function formatDuration(startedAt: string, completedAt: string | null): string {
  if (!completedAt) return "In progress";
  const sec = Math.max(
    0,
    Math.round(
      (new Date(completedAt).getTime() - new Date(startedAt).getTime()) / 1000,
    ),
  );
  if (sec < 60) return `${String(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins)}m ${String(rem)}s`;
}

function formatSeconds(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "—";
  if (sec < 60) return `${String(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins)}m ${String(rem)}s`;
}

function getRunFilterKey(run: RunItem): OutcomeFilter {
  if (["queued", "waiting_for_ci", "reviewing"].includes(run.status)) {
    return "active";
  }
  const outcome = run.status === "completed" ? run.result?.outcome : undefined;
  if (outcome === "pass") return "pass";
  if (outcome === "needs_fixes") return "needs_fixes";
  if (outcome === "needs_human_review") return "needs_human_review";
  return "all";
}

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

function escapeCsvCell(value: string): string {
  const safe = value.replaceAll('"', '""');
  return `"${safe}"`;
}

export function DashboardClient() {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>("reviews");
  const [filter, setFilter] = useState<OutcomeFilter>("all");
  const [search, setSearch] = useState("");
  const [selectedRun, setSelectedRun] = useState<RunItem | null>(null);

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

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      void handleRefresh();
    }, 30_000);
    return () => clearInterval(timer);
  }, [autoRefresh, handleRefresh]);

  useEffect(() => {
    if (!selectedRun) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedRun(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedRun]);

  const filteredRuns = useMemo(() => {
    const runs = data?.runs ?? [];
    const q = search.trim().toLowerCase();
    return runs.filter((run) => {
      if (filter !== "all" && getRunFilterKey(run) !== filter) {
        return false;
      }
      if (!q) return true;
      return (
        run.repositoryFullName.toLowerCase().includes(q) ||
        String(run.pullNumber).includes(q) ||
        (run.prAuthor ?? "").toLowerCase().includes(q) ||
        run.headSha.toLowerCase().includes(q)
      );
    });
  }, [data, filter, search]);

  const handleExportCsv = () => {
    const headers = [
      "Repository",
      "PR",
      "Author",
      "BaseRef",
      "HeadSHA",
      "Status",
      "Outcome",
      "Findings",
      "Duration",
      "StartedAt",
    ];
    const rows = filteredRuns.map((r) => [
      r.repositoryFullName,
      String(r.pullNumber),
      r.prAuthor ?? "unknown",
      r.baseRef,
      r.headSha.slice(0, 7),
      r.status,
      r.result?.outcome ?? "",
      String(r.result?.findings?.length ?? 0),
      formatDuration(r.startedAt, r.completedAt),
      r.startedAt,
    ]);
    const csv = [headers, ...rows]
      .map((line) => line.map(escapeCsvCell).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "reviewpilot-runs.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const totalCompleted =
    (data?.summary.pass ?? 0) +
    (data?.summary.humanReview ?? 0) +
    (data?.summary.fixes ?? 0);
  const passPct =
    totalCompleted > 0
      ? Math.round(((data?.summary.pass ?? 0) / totalCompleted) * 100)
      : 0;
  const humanPct =
    totalCompleted > 0
      ? Math.round(((data?.summary.humanReview ?? 0) / totalCompleted) * 100)
      : 0;
  const fixesPct =
    totalCompleted > 0 ? Math.max(0, 100 - passPct - humanPct) : 0;

  const learnings = data?.learnings ?? [];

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
              Advisory PR Check Runs, AI Findings &amp; Self-Learning Telemetry
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            className={`btn-secondary ${autoRefresh ? "border-emerald-500/50 text-emerald-300" : ""}`}
            title="Auto-refresh every 30s"
          >
            <span
              className={`size-2 rounded-full ${autoRefresh ? "animate-pulse bg-emerald-400" : "bg-slate-500"}`}
            />
            {autoRefresh ? "Live (30s)" : "Auto-refresh"}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredRuns.length === 0}
            className="btn-secondary disabled:opacity-50"
          >
            <svg
              className="size-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            Export CSV
          </button>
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
          Could not reach{" "}
          <code className="font-mono">{API_BASE}/api/dashboard</code> ({error}).
          If Render Free was sleeping, wait ~30s and click Refresh.
        </div>
      )}

      {/* Summary KPI Grid */}
      <section className="mb-6 grid grid-cols-2 gap-3.5 sm:grid-cols-4 lg:grid-cols-7">
        <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-600/20 to-surface-2 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
            Total Runs
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-ink">
            {data?.summary.total ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Pass
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-emerald-400">
            {data?.summary.pass ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Human Review
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-amber-400">
            {data?.summary.humanReview ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Needs Fixes
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-rose-400">
            {data?.summary.fixes ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            In Progress
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-sky-400">
            {data?.summary.active ?? "—"}
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-surface-2 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Avg Speed
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-ink">
            {formatSeconds(data?.summary.avgReviewSeconds)}
          </div>
        </div>
        <div className="col-span-2 rounded-2xl border border-border bg-surface-2 p-4 sm:col-span-2 lg:col-span-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            AI Findings
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-purple-300">
            {data?.summary.totalFindings ?? "—"}
          </div>
        </div>
      </section>

      {/* Outcome Distribution + 30-Day Activity */}
      {data && (
        <section className="mb-6 grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-border bg-surface-2 px-5 py-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">
                Outcome Distribution
              </h2>
              <span className="font-mono text-xs text-muted">
                {passPct}% clean pass
              </span>
            </div>
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-3">
              {passPct > 0 && (
                <div
                  style={{ width: `${String(passPct)}%` }}
                  className="bg-emerald-400"
                  title={`Pass: ${String(passPct)}%`}
                />
              )}
              {humanPct > 0 && (
                <div
                  style={{ width: `${String(humanPct)}%` }}
                  className="bg-amber-400"
                  title={`Human Review: ${String(humanPct)}%`}
                />
              )}
              {fixesPct > 0 && (
                <div
                  style={{ width: `${String(fixesPct)}%` }}
                  className="bg-rose-400"
                  title={`Needs Fixes: ${String(fixesPct)}%`}
                />
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-emerald-400" />
                Pass ({passPct}%)
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-amber-400" />
                Human Review ({humanPct}%)
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-rose-400" />
                Needs Fixes ({fixesPct}%)
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-surface-2 px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold text-ink">
                30-Day Review Activity
              </h2>
              <p className="text-xs text-muted">
                Synced{" "}
                <span className="font-mono">
                  {new Date(data.generatedAt).toLocaleTimeString()}
                </span>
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
          </div>
        </section>
      )}

      {/* Main View Tabs */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-full border border-border bg-surface-2 p-1">
          <button
            type="button"
            onClick={() => setActiveTab("reviews")}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
              activeTab === "reviews"
                ? "bg-sky-500 text-slate-950"
                : "text-muted hover:text-ink"
            }`}
          >
            Reviews &amp; Leaderboard
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("rag")}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium transition ${
              activeTab === "rag"
                ? "bg-sky-500 text-slate-950"
                : "text-muted hover:text-ink"
            }`}
          >
            RAG Memory
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-xs ${
                activeTab === "rag"
                  ? "bg-slate-950/20 text-slate-950"
                  : "bg-surface-3 text-muted"
              }`}
            >
              {learnings.length}
            </span>
          </button>
        </div>
      </div>

      {activeTab === "reviews" ? (
        <>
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
                      <td
                        colSpan={6}
                        className="px-5 py-8 text-center text-muted"
                      >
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
                        <td className="px-4 py-3 font-mono">
                          {c.totalFindings}
                        </td>
                        <td className="px-4 py-3 font-mono text-rose-400">
                          {c.ciFailures}
                        </td>
                        <td className="px-5 py-3">
                          <span className="mr-2 font-mono">
                            {c.cleanRatePct}%
                          </span>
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

          {/* Search + Filter Controls + Recent Runs */}
          <section className="overflow-hidden rounded-2xl border border-border bg-surface-2">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ["all", "All"],
                    ["pass", "Pass"],
                    ["needs_human_review", "Human Review"],
                    ["needs_fixes", "Needs Fixes"],
                    ["active", "Active"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      filter === key
                        ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                        : "bg-surface-3 text-muted hover:text-ink"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64">
                <svg
                  className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search PR #, author, SHA..."
                  className="w-full rounded-full border border-border bg-surface py-1.5 pr-3 pl-9 text-sm text-ink placeholder:text-muted focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-surface/40 text-xs uppercase tracking-wider text-muted">
                  <tr>
                    <th className="px-5 py-3">Pull Request</th>
                    <th className="px-4 py-3">Author</th>
                    <th className="px-4 py-3">SHA</th>
                    <th className="px-4 py-3">Outcome</th>
                    <th className="px-4 py-3">Duration</th>
                    <th className="px-5 py-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredRuns.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-5 py-8 text-center text-muted"
                      >
                        {loading
                          ? "Loading review runs..."
                          : "No matching pull request reviews."}
                      </td>
                    </tr>
                  ) : (
                    filteredRuns.map((run) => {
                      const findingsCount = run.result?.findings?.length ?? 0;
                      return (
                        <tr
                          key={run.id}
                          onClick={() => setSelectedRun(run)}
                          className="cursor-pointer transition hover:bg-surface-3/50"
                        >
                          <td className="px-5 py-3">
                            <span className="font-medium text-sky-400">
                              {run.repositoryFullName}#{run.pullNumber}
                            </span>
                            <div className="mt-0.5 font-mono text-xs text-muted">
                              → {run.baseRef}
                            </div>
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
                            <code className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-muted">
                              {run.headSha.slice(0, 7)}
                            </code>
                          </td>
                          <td className="px-4 py-3">
                            <OutcomeBadge run={run} />
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-muted">
                            {formatDuration(run.startedAt, run.completedAt)}
                          </td>
                          <td className="px-5 py-3 text-xs text-muted">
                            <span className="font-medium text-ink">
                              {findingsCount} finding(s)
                            </span>{" "}
                            · Inspect →
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        /* RAG Memory Tab */
        <section className="overflow-hidden rounded-2xl border border-border bg-surface-2">
          <div className="border-b border-border px-5 py-3.5">
            <h2 className="text-sm font-semibold text-ink">
              Self-Learning RAG Memory (<code>review_learnings</code>)
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              Lessons captured from human inline PR comments and injected into
              future Gemini reviews.
            </p>
          </div>
          {learnings.length === 0 ? (
            <div className="px-5 py-12 text-center text-sm text-muted">
              No RAG learnings captured yet. Add an inline review comment on any
              PR to train ReviewPilot!
            </div>
          ) : (
            <div className="divide-y divide-border">
              {learnings.map((item) => (
                <div key={item.id} className="p-5 hover:bg-surface-3/30">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          item.kind === "rejected_pattern"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-emerald-500/15 text-emerald-300"
                        }`}
                      >
                        {item.kind} ({item.score > 0 ? `+${item.score}` : item.score})
                      </span>
                      <code className="rounded bg-surface-3 px-2 py-0.5 font-mono text-xs text-sky-300">
                        {item.filePath}
                      </code>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <Avatar username={item.author} />
                      <span>{item.author ?? "reviewer"}</span>
                      <span>·</span>
                      <a
                        href={`https://github.com/${item.repositoryFullName}/pull/${String(item.pullNumber)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-sky-400 hover:underline"
                      >
                        PR #{item.pullNumber}
                      </a>
                    </div>
                  </div>
                  <div className="font-medium text-ink">{item.title}</div>
                  <p className="mt-1 text-sm text-muted">{item.lesson}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Slide-Over PR Detail Drawer */}
      {selectedRun && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          onClick={() => setSelectedRun(null)}
        >
          <aside
            className="h-full w-full max-w-lg overflow-y-auto border-l border-border bg-surface-2 p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-5 flex items-start justify-between gap-4 border-b border-border pb-4">
              <div>
                <a
                  href={`https://github.com/${selectedRun.repositoryFullName}/pull/${String(selectedRun.pullNumber)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-lg font-bold text-sky-400 hover:underline"
                >
                  {selectedRun.repositoryFullName}#{selectedRun.pullNumber} ↗
                </a>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <OutcomeBadge run={selectedRun} />
                  <code className="rounded bg-surface-3 px-2 py-0.5 font-mono text-xs text-muted">
                    {selectedRun.headSha.slice(0, 7)}
                  </code>
                  <span className="font-mono text-xs text-muted">
                    {formatDuration(
                      selectedRun.startedAt,
                      selectedRun.completedAt,
                    )}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRun(null)}
                className="btn-secondary px-2.5 py-1.5 text-xs"
              >
                Close (Esc)
              </button>
            </div>

            <div className="mb-5 grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-border bg-surface p-3">
                <div className="text-muted">Author</div>
                <div className="mt-1.5 flex items-center gap-2 font-medium text-ink">
                  <Avatar username={selectedRun.prAuthor} />
                  {selectedRun.prAuthor ?? "unknown"}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-surface p-3">
                <div className="text-muted">Diff Coverage</div>
                <div className="mt-1.5 font-mono font-medium text-ink">
                  {selectedRun.coverageComplete === true
                    ? "Complete"
                    : selectedRun.coverageComplete === false
                      ? "Partial / Skipped"
                      : "Pending"}
                </div>
              </div>
            </div>

            {selectedRun.result?.reasons &&
              selectedRun.result.reasons.length > 0 && (
                <div className="mb-5">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                    Summary Notes
                  </h3>
                  <ul className="space-y-1.5 rounded-xl border border-border bg-surface p-3 text-sm text-muted">
                    {selectedRun.result.reasons.map((r, idx) => (
                      <li key={idx}>• {r}</li>
                    ))}
                  </ul>
                </div>
              )}

            <div className="mb-5">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                AI Findings ({selectedRun.result?.findings?.length ?? 0})
              </h3>
              {!selectedRun.result?.findings ||
              selectedRun.result.findings.length === 0 ? (
                <div className="rounded-xl border border-border bg-surface p-4 text-sm text-muted">
                  No AI findings reported for this commit.
                </div>
              ) : (
                <div className="space-y-3">
                  {selectedRun.result.findings.map((f, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-border bg-surface p-4"
                    >
                      <div className="font-mono text-xs text-sky-300">
                        {f.path}:{f.line}
                      </div>
                      <div className="mt-1 font-semibold text-ink">
                        {f.title}
                      </div>
                      <p className="mt-1.5 text-sm text-muted">
                        {f.explanation}
                      </p>
                      <div className="mt-2 rounded-lg bg-surface-3 px-3 py-2 text-xs text-emerald-300">
                        <strong>Suggestion:</strong> {f.suggestion}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {selectedRun.result?.skippedFiles &&
              selectedRun.result.skippedFiles.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                    Skipped Files ({selectedRun.result.skippedFiles.length})
                  </h3>
                  <div className="space-y-1.5 rounded-xl border border-border bg-surface p-3 font-mono text-xs text-muted">
                    {selectedRun.result.skippedFiles.map((s, idx) => (
                      <div key={idx} className="flex justify-between gap-2">
                        <span className="truncate text-ink">{s.path}</span>
                        <span>{s.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
          </aside>
        </div>
      )}
    </div>
  );
}
