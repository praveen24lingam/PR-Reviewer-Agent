# Claude Fix Report — NavGurukul PR Reviewer MVP

**Date:** 2026-12-04  
**Source:** [CLAUDE_AUDIT_REPORT.md](./CLAUDE_AUDIT_REPORT.md) and [ANTIGRAVITY_HANDOFF_FROM_CLAUDE.md](./ANTIGRAVITY_HANDOFF_FROM_CLAUDE.md)

## 1. Summary of Fixes Applied (31 Findings: 3 Critical, 8 High, 12 Medium, 8 Low)

### Critical
- **C-1 (Worker wiring):** Implemented `src/services/review-worker.ts` and wired `createJobDispatcher`, `recoverAndScheduleJobs`, and the worker in `src/app.ts` (`createAppRuntime`).
- **C-2 (Installation ID persistence):** Added `review_runs.installation_id` via `prisma/migrations/0002_worker_reliability` and persisted `payload.installation.id` at webhook intake (with fallback lookup).
- **C-3 (Safe production reviewer default):** Rejected `REVIEWER_MODE=fake` when `NODE_ENV=production`; `llm` mode without a configured `LlmTransport` now uses `UnavailableReviewer` (`Needs human review`) instead of a false `Pass`. Updated `render.yaml` to `REVIEWER_MODE=llm`.

### High
- **H-1 (Inline expired-lease recovery):** Claim SQL and `getNextRunAt` now reclaim/schedule expired `running` leases without requiring a process restart.
- **H-2 (Per-review mutual exclusion):** Added a partial unique index on `review_jobs(review_run_id) WHERE status = 'running'` (migration `0002`) and a `NOT EXISTS` sibling guard in the claim query.
- **H-3 (Dispatcher DB error resilience):** Dispatcher catches DB errors in claim/scheduling and retries on a one-shot backoff timer instead of crashing the process.
- **H-4 (Preserve stale/cancelled state):** Freshness guard and processor no longer overwrite `superseded` or `cancelled` runs with `completed`.
- **H-5 (Lease ownership check):** `completeJob`, `rescheduleJob`, and `markJobDead` verify `status = 'running' AND locked_by = workerId`.
- **H-6 (GitHub 65,535-char output cap):** Check-run Markdown output caps skipped-file lists and truncates summary/text safely below GitHub's limit.
- **H-7 (Pinned Prisma CLI in runtime image):** Moved `prisma` to `dependencies` so Docker and `preDeployCommand` use the lockfile-pinned version.
- **H-8 (Container bind address):** Added `ENV HOST=0.0.0.0` in `Dockerfile` so Probot is reachable inside Docker/Render.

### Medium
- **M-1:** Fixed `parseUnifiedPatch` to classify lines inside a hunk by their first character only (handling `++` and `--` source lines).
- **M-2:** Added graceful `SIGTERM`/`SIGINT` shutdown in `src/index.ts`.
- **M-3:** Dead jobs best-effort publish a `neutral` (`Needs human review`) check instead of leaving `in_progress`.
- **M-4:** Superseded/closed runs enqueue a `finalize_stale` job to mark their check `cancelled`.
- **M-5:** `upsertInProgressCheckRun` falls back to create only on 404/422 and looks up existing checks via `checks.listForRef` before creating.
- **M-6:** Manual `rerequested` reruns reset the saved check run to `in_progress`.
- **M-7:** Increased interactive transaction `maxWait`/`timeout` for Neon scale-to-zero wakeups.
- **M-8:** Deduplicated immediate `ci_recheck` jobs on CI wake-ups.
- **M-9:** Made repository allowlist comparisons case-insensitive.
- **M-10:** Identified self-owned check runs by `app.id` and rejected the app's own check name in `SELECTED_CI_CHECKS_JSON`.
- **M-11:** Passed `AbortSignal` through to `LlmTransport` so timeouts abort underlying requests.
- **M-12:** Added `src/observability/probot-log.ts` (with `pino` as a direct dependency) to redact payloads/secrets on Probot signature failures.

### Low
- **L-1 to L-7:** Safe error classification (`describeError`), crash-loop attempt bound, prompt delimiter escaping (`<`, `>`, `&`), bounded raw findings array, persisting `result_json` / `coverage_complete`, deleted-fork `head.repo` null check, and requiring a real `PILOT_REPOSITORY` in production.
- **L-8:** Installed `openssl` in the `Dockerfile` runtime stage.

## 2. Verification & Remaining External Blockers
- **Tests added:** `tests/unit/review-worker.test.ts`, `tests/unit/audit-regressions.test.ts`, `tests/integration/database.test.ts` (opt-in with `TEST_DATABASE_URL`), `tests/fixtures/in-memory-job-repo.ts`.
- **Docker smoke test (reported in handoff):** Image runs Node 26.14.0 as `node`; `/healthz` 200, `/readyz` 200, bad signature -> 400, valid webhook -> 200 (~90ms), redelivery deduplicated, `SIGTERM` -> exit 0, no secrets/payloads in logs.
- **External blockers still requiring maintainer:** Live GitHub App credentials & fork-PR spike, `DAY1_DECISIONS.md` values (`PILOT_REPOSITORY`, `PILOT_TARGET_BRANCH`, `SELECTED_CI_CHECKS_JSON`), approved LLM provider/model/privacy sign-off + `LlmTransport` implementation, and always-on pilot hosting.
