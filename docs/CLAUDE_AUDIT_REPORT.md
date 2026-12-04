# Independent Technical Audit — NavGurukul PR Reviewer MVP

**Auditor:** Claude (independent review of the Google Antigravity implementation)
**Audit date:** 2026-12-04
**Scope:** All source under `src/`, `prisma/`, `tests/`, Docker/Render/CI configuration, and the project documentation (`AGENTS.md`, `README.md`, `HANDOFF.md`, `docs/*`).
**Source of truth:** `docs/PRD.md`, `docs/CONTRACTS.md`, `docs/ARCHITECTURE.md`, `docs/ACCEPTANCE_TESTS.md`.

Line references point at the code **as it was before the audit fixes** (the baseline is archived outside the repository; see the fix report).

---

## 1. Baseline

| Item | Result |
|---|---|
| Version control | **The project directory is not a Git repository.** There is no history to recover from; a tarball snapshot was taken before any change. |
| Runtime used for verification | Local Node.js v24.19.0 (project pins Node 26 via `.nvmrc`/`engines`; Node 26 was not installed locally). |
| `npx prisma generate` | Pass |
| `npm run typecheck` | Pass |
| `npm run lint` | Pass |
| `npm test` | Pass — 13 files, 50 tests |
| `npm run build` | Pass |
| `npm run format:check` | Pass |
| Docker build | **Not run** — Docker daemon not running on the audit machine. |
| Migration against a real Postgres engine | Applied `0001_init` successfully to an in-memory PostgreSQL 17 engine (PGlite over the wire protocol) via `prisma migrate deploy`. |

The green baseline is misleading: the unit tests exercise components in isolation, but the components are never assembled into a working pipeline (see C-1).

---

## 2. Summary

| Severity | Confirmed bugs | Recommendations |
|---|---|---|
| Critical | 3 | — |
| High | 8 | — |
| Medium | 12 | — |
| Low | 8 | 6 |
| **Total** | **31** | **6** |

---

## 3. Confirmed bugs

### Critical

#### C-1 — The job worker is never wired: no review is ever performed and no GitHub Check is ever created
- **Where:** `src/index.ts:16`, `src/app.ts:25-55`. `createJobDispatcher`, `processClaimedJob`, `recoverAndScheduleJobs`, `upsertInProgressCheckRun`, `verifyPrFreshnessAndPublish`, `runReviewOrchestration` and `decideOutcome` are not called from any production code path (only from tests).
- **What is wrong:** Webhooks persist `review_jobs` rows, but nothing claims or processes them. `onJobEnqueued` is optional and is never supplied by `index.ts`. `JobProcessorDeps.inspectCi / executeReview / publishCiFailure / publishCiTimeout` have no production implementation anywhere.
- **Why it matters:** The deployed app accepts webhooks and then does nothing. Every acceptance criterion that involves a visible check (A1–A10, B1, B3–B9, C3–C8, D1–D7) cannot pass. `HANDOFF.md` marks these PASS based on isolated unit tests.
- **Fix:** Implement a review worker that, for a claimed job, obtains an installation-scoped Octokit, creates/updates the in-progress check, inspects CI, runs the diff budget + reviewer, decides the outcome, and publishes through the freshness guard. Start the dispatcher and startup recovery from the app, and trigger it after each enqueue.
- **Affects acceptance criteria:** Yes — essentially all of them.

#### C-2 — The GitHub installation ID is never persisted, so a background worker cannot authenticate
- **Where:** `prisma/schema.prisma:24-45`, `src/webhooks/delivery-store.ts:17-27`, `src/webhooks/index.ts:29-50`.
- **What is wrong:** `payload.installation.id` is discarded at intake. A job processed outside the webhook context has no installation to call `app.auth(installationId)` with.
- **Why it matters:** Even after C-1 is wired, the worker cannot call GitHub.
- **Fix:** Add a nullable `installation_id` column (new migration), store/refresh it on every eligible PR event, and fall back to `apps.getRepoInstallation` when absent.
- **Affects acceptance criteria:** Yes (all live-check scenarios).

#### C-3 — Production configuration produces false `Pass` results without any AI review
- **Where:** `src/reviewer/index.ts:29-36`, `src/config/env.ts:27`, `render.yaml:18-19`.
- **What is wrong:** `REVIEWER_MODE` defaults to `fake`, and `render.yaml` sets `REVIEWER_MODE=fake` for the deployed service. `FakeReviewer('clean')` always returns zero findings, so (once C-1 is fixed) every PR with passing CI on a real repository is published as **"Pass — AI review found no issues"** although no review happened.
- **Why it matters:** This is exactly the "never silently mark incomplete reviews as Pass" failure the PRD forbids, on the contributor-facing check.
- **Fix:** Reject `REVIEWER_MODE=fake` when `NODE_ENV=production`. In `llm` mode, until an approved provider transport is implemented, use an explicit "unavailable" reviewer so every result is honestly `Needs human review` (AI unavailable). Set `render.yaml` to `llm`.
- **Affects acceptance criteria:** Yes — A1, A6, PRD §17 ("or the build is explicitly labelled as mock-only").

### High

#### H-1 — Jobs orphaned by a crash or deploy overlap stay `running` forever
- **Where:** `src/jobs/job-repository.ts:51-62` (claim only selects `pending`/`retry_wait`), `:140-155` (lease recovery only at startup), `:157-166` (`getNextRunAt` ignores running jobs).
- **What is wrong:** Lease recovery happens only at process start. If the replacement process starts while the dead worker's lease is still valid (normal for Render zero-downtime deploys), it recovers nothing, never claims the job, and never schedules a timer for the lease expiry. **Reproduced** against a real Postgres engine: after the lease expired, `claimNextJob` returned `null` and `getNextRunAt` returned `null`.
- **Why it matters:** The PR's check stays "in progress" indefinitely; worker restarts lose jobs (C3/C4).
- **Fix:** Let the claim query also take `running` rows whose lease has expired, and include running leases' `lease_until` in the next-wake computation.
- **Affects acceptance criteria:** Yes — C3, C4.

#### H-2 — No per-review mutual exclusion: two jobs for the same review run can execute concurrently
- **Where:** `src/jobs/job-repository.ts:51-62`; jobs are created per review run by intake (`review`), CI wake-ups (`ci_recheck`, one per CI event, `delivery-store.ts:276-288`), deadline rechecks and manual reruns.
- **What is wrong:** `SKIP LOCKED` prevents the same *job* being claimed twice, but nothing prevents two different jobs of the same *review run* running at the same time (two instances, or a manual rerun while a review is running). Both would create in-progress checks and publish results.
- **Why it matters:** Duplicate GitHub checks and racing final results (C5, C8).
- **Fix:** A partial unique index `review_jobs(review_run_id) WHERE status = 'running'` (database-enforced) plus a `NOT EXISTS` sibling filter in the claim query.
- **Affects acceptance criteria:** Yes — C2, C5, C8.

#### H-3 — A database error in the dispatcher crashes the whole process
- **Where:** `src/jobs/dispatcher.ts:60-63` (`void triggerNow()` in the timer), `:87-91` (`claimNextJob` not inside try/catch), `:53` (`getNextRunAt` unguarded).
- **What is wrong:** Any rejected promise from the claim or next-run query (e.g. Neon waking from scale-to-zero, a dropped connection) becomes an unhandled rejection, which terminates Node.js by default.
- **Why it matters:** A transient DB blip restarts the service and drops in-flight work; on Render Free a crash loop is likely with a sleeping database.
- **Fix:** Catch and log claim/scheduling errors with safe metadata, and retry with a bounded one-shot backoff timer.
- **Affects acceptance criteria:** Yes — C3/C6 reliability.

#### H-4 — Stale/cancelled review state is overwritten with `completed`
- **Where:** `src/jobs/processor.ts:72-75`, `src/services/publish-result.ts:36-49`.
- **What is wrong:** When the freshness guard detects a closed PR or a new head SHA, it marks the run `cancelled`/`superseded`; the processor then unconditionally sets the run back to `completed`. Likewise, a run cancelled by a `closed` webhook while its job is executing is overwritten.
- **Why it matters:** Database state lies about what happened; a `completed` run for a stale SHA also blocks a legitimate re-review via coalescing (`delivery-store.ts:192-197`).
- **Fix:** The publish steps return whether the result was published or the run became stale, and run-status transitions only apply to runs that are still active.
- **Affects acceptance criteria:** Yes — B6, B7.

#### H-5 — Job completion/retry writes do not verify lease ownership
- **Where:** `src/jobs/job-repository.ts:104-138`.
- **What is wrong:** `completeJob`, `rescheduleJob` and `markJobDead` update by job ID only. A worker whose lease expired (and whose job was re-claimed elsewhere) can still overwrite the new owner's state.
- **Why it matters:** Lost or duplicated work once H-1 recovery is active.
- **Fix:** Condition these updates on `status = 'running' AND locked_by = workerId` and report a lost lease.
- **Affects acceptance criteria:** Yes — C4, C5.

#### H-6 — Oversized PRs make the check publish fail (GitHub 65,535-character output limit)
- **Where:** `src/github/check-runs.ts:98-110`.
- **What is wrong:** Every skipped file is listed with no bound. A PR touching several hundred files (GitHub allows up to 3,000) produces `output.text` above GitHub's 65,535-character limit; `checks.update` returns 422 and the job dies.
- **Why it matters:** The oversized-PR acceptance scenario (D2/D3) would end with a check stuck in progress.
- **Fix:** Cap the skipped-file listing (with an "…and N more" line) and hard-truncate summary/text below the limit.
- **Affects acceptance criteria:** Yes — D2, D3.

#### H-7 — Runtime Docker image cannot run Prisma (CLI is a devDependency)
- **Where:** `Dockerfile:24`, `render.yaml:12`, `package.json:35`.
- **What is wrong:** The runner stage installs `--omit=dev` and then runs `npx prisma generate`; the Render `preDeployCommand` runs `npx prisma migrate deploy` in the same image. `prisma` is a devDependency, so `npx` either fails or downloads an **unpinned** Prisma version from the registry at build/deploy time.
- **Why it matters:** Non-reproducible builds and migrations run by an unknown Prisma version against the production database.
- **Fix:** Move `prisma` (the CLI) to `dependencies` so the lockfile pins it and it exists in the runtime image.
- **Affects acceptance criteria:** Deployment readiness.

#### H-8 — Container binds to `localhost`, making the Docker image unreachable
- **Where:** `Dockerfile` (missing `ENV HOST=0.0.0.0`).
- **What is wrong:** Probot's HTTP server binds to `localhost` by default, so requests routed into the container from Render or Docker port mapping cannot reach `/healthz`, `/readyz`, or `/api/github/webhooks`.
- **Why it matters:** Health checks and webhook deliveries fail in containerized deployments.
- **Fix:** Set `ENV HOST=0.0.0.0` in the `Dockerfile` runner stage (found and verified during Docker smoke test).
- **Affects acceptance criteria:** Deployment readiness.

### Medium

#### M-1 — Diff parser mis-numbers lines whose content starts with `++` or `--`
- **Where:** `src/diff/parse-patch.ts:36-41`.
- **What is wrong:** Inside a hunk, an added line `+++x` (source `++x`, e.g. `++i`) is treated as a file header and does not advance the new-side counter; a removed `---` line (source `--`, e.g. an SQL comment) is skipped similarly. GitHub's `patch` field never contains file headers.
- **Why it matters:** All following `changedNewLines` are shifted: valid findings are rejected and some unchanged lines become citable.
- **Fix:** Inside a hunk, classify lines only by their first character. **Affects:** A8, D6.

#### M-2 — No graceful shutdown
- **Where:** `src/index.ts`.
- **What is wrong:** No SIGTERM/SIGINT handling: the dispatcher is not stopped, in-flight work is not awaited, and the HTTP server and DB pool are not closed.
- **Why it matters:** Every Render deploy/restart abandons the running job (then relies on lease expiry).
- **Fix:** Stop claiming, wait (bounded) for the current job, stop the server and disconnect Prisma. **Affects:** C3.

#### M-3 — Failed (dead) jobs leave the GitHub check `in_progress` forever
- **Where:** `src/jobs/processor.ts:95-104`.
- **What is wrong:** A permanent error marks the job `dead` and the run `failed`, but nothing updates the check.
- **Fix:** Best-effort publish of `Needs human review` (neutral) with a safe error code. **Affects:** C7.

#### M-4 — Superseded or closed runs leave their check `in_progress` forever
- **Where:** `src/webhooks/delivery-store.ts:127-179` cancels jobs of superseded/closed runs; nothing completes their checks.
- **Fix:** Enqueue a small finalize job that marks the old check `cancelled` with a "superseded/closed — not current" explanation. **Affects:** B5, B6.

#### M-5 — In-progress update failure silently creates a duplicate check
- **Where:** `src/github/check-runs.ts:133-147`.
- **What is wrong:** Any error while updating the saved check (including 5xx/rate-limit) falls through to `checks.create`.
- **Fix:** Fall back to create only on 404/422; rethrow other errors so the job retries. Also look up an existing check for this app and SHA before creating one when no ID is saved (covers a crash between create and save). **Affects:** C6, C8.

#### M-6 — Manual rerun never resets the check to in-progress
- **Where:** `src/webhooks/check-run.ts:55-58`; `resetCheckRunToInProgress` is never provided by `src/webhooks/index.ts`.
- **Fix:** The worker updates the saved check run to `in_progress` at the start of every job (including `manual_rerun`). **Affects:** B9, C8.

#### M-7 — Interactive transactions use Prisma's 2 s default `maxWait`
- **Where:** `src/webhooks/delivery-store.ts:114,250,304`, `src/jobs/job-repository.ts:51`.
- **What is wrong:** A Neon database waking from scale-to-zero can exceed 2 s, failing webhook intake.
- **Fix:** Explicit `maxWait`/`timeout` that still fits inside GitHub's 10 s webhook window.

#### M-8 — Each CI completion event creates another recheck job
- **Where:** `src/webhooks/delivery-store.ts:276-288`.
- **What is wrong:** N selected checks completing produce N immediate `ci_recheck` jobs for the same run, each one making several GitHub API calls.
- **Fix:** Skip creating an immediate recheck when one is already due for that run.

#### M-9 — Repository allowlist comparison is case-sensitive
- **Where:** `src/github/event-filters.ts:48`, `src/webhooks/check-run.ts:34-36`, `src/webhooks/check-suite.ts:31`.
- **What is wrong:** GitHub owner/repository names are case-insensitive; `PILOT_REPOSITORY=NavGurukul/Repo` silently ignores every event for `navgurukul/repo`.
- **Fix:** Compare case-insensitively. **Affects:** E2 (configuration robustness).

#### M-10 — Self-check detection relies on the check name only
- **Where:** `src/webhooks/check-run.ts:37`.
- **What is wrong:** Any GitHub Action or app that names a check run `NavGurukul PR Review` can trigger manual reruns; conversely, a selected CI check can be configured with the app's own name, creating a wake-up loop.
- **Fix:** Identify the app's own check runs by `check_run.app.id === APP_ID`; reject the app's own check name in `SELECTED_CI_CHECKS_JSON`.

#### M-11 — LLM timeout does not cancel the underlying request
- **Where:** `src/reviewer/llm-reviewer.ts:117-139`.
- **What is wrong:** `Promise.race` rejects but the provider request continues in the background (sockets and token spend).
- **Fix:** Pass an `AbortSignal` to the transport and abort on timeout.

#### M-12 — Probot logs the full webhook payload on signature verification failure
- **Where:** Probot's default `pino` logger configuration.
- **What is wrong:** When signature verification fails, Probot logs the full incoming webhook payload, violating the metadata-only logging requirement.
- **Fix:** Configure redacted `pino` logging via `src/observability/probot-log.ts` (`pino` added as a direct dependency) so sensitive fields and raw payloads are stripped (found and verified during Docker smoke test).
- **Affects acceptance criteria:** Security (E5).

### Low

#### L-1 — Raw error messages are logged
- **Where:** `src/jobs/dispatcher.ts:99-104` logs `error.message` as `errorCode`.
- **Why it matters:** Driver/HTTP error messages can contain hostnames, SQL fragments or request URLs; the architecture requires safe error codes only. Conversely, the processor logs nothing about the real cause (`unexpected_error`), making incidents undiagnosable.
- **Fix:** A `describeError` helper that logs error class, HTTP status and driver code only.

#### L-2 — Crash-looping jobs are never bounded
- **Where:** `src/jobs/processor.ts:81`. The attempt limit is only checked in the `catch` branch; a job that kills the process every time is reclaimed forever.
- **Fix:** Mark the job dead when a claim exceeds `maxAttempts`.

#### L-3 — Prompt delimiter can be spoofed by PR content
- **Where:** `src/reviewer/prompt.ts:36-38`. A patch containing `</UNTRUSTED_PR_DATA>` appears verbatim inside the JSON string.
- **Fix:** Escape `<`, `>` and `&` as JSON unicode escapes inside the untrusted block (valid JSON, cannot close the delimiter).

#### L-4 — Raw model output is not bounded before validation
- **Where:** `src/reviewer/schemas.ts:54-58` — `findings` array has no upper bound.
- **Fix:** Bound the raw array (e.g. 20) before semantic validation; the 3-finding cap remains.

#### L-5 — `result_json` / `coverage_complete` are never written
- **Where:** `prisma/schema.prisma:35-36` — the columns exist but no code writes them, so the run's final outcome is not auditable from the database.
- **Fix:** Persist the outcome, reasons, findings and skipped-file metadata (no diffs/prompts).

#### L-6 — Deleted fork repository crashes PR metadata fetch
- **Where:** `src/github/pull-requests.ts:59` — `data.head.repo` is `null` when the fork was deleted.
- **Fix:** Optional chaining.

#### L-7 — Production starts with an unconfigured pilot repository
- **Where:** `src/config/env.ts:20-23` defaults `PILOT_REPOSITORY` to the placeholder; the service then ignores every event without a startup error.
- **Fix:** Require a real value in production.

#### L-8 — OpenSSL missing from the runtime Docker image
- **Where:** `Dockerfile` (`node:26-bookworm-slim` runner stage).
- **What is wrong:** `node:26-bookworm-slim` does not include OpenSSL by default, which Prisma's runtime/TLS stack expects.
- **Fix:** Install `openssl` in the `Dockerfile` runner stage (found and verified during Docker smoke test).

---

## 4. Documentation contradictions

| Document | Contradiction |
|---|---|
| `HANDOFF.md` §6 | Marks A1–A10, B1–B9, C1–C8 as PASS although the pipeline was not wired (C-1). |
| `docs/DEPLOYMENT_RUNBOOK.md` §2 | Lists `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `PILOT_OWNER`, `PILOT_REPO`, `TARGET_BRANCH`, `CI_WAIT_MINUTES`, `MAX_FILES`, `MAX_CHANGED_LINES`, `LLM_TIMEOUT_MS`, `APP_BASE_URL`, `JOB_LEASE_SECONDS`, `MAX_JOB_ATTEMPTS`; the code uses `APP_ID`, `PRIVATE_KEY`, `PILOT_REPOSITORY`, `PILOT_TARGET_BRANCH` and hardcodes the limits. |
| `README.md` / `AGENTS.md` | Pin Node.js 26; local verification ran on 24 (works, but Node 26 compatibility is only verified by CI/Docker). |
| `docs/ARCHITECTURE.md` §13 | Lists `review_runs.installation_id`-free schema; installation scoping is required for a background worker (C-2). |
| `docs/CONTRACTS.md` §3 | Uses statuses `completed | unavailable`; code uses `ok | unavailable | invalid`. The code is stricter (keeps invalid separate) — acceptable, but documented here. |
| `IMPLEMENTATION_REVIEW.md` §2A | Says seven docs are missing; they are present now. Stale. |

---

## 5. Areas reviewed and found correct

- Webhook signature verification is delegated to Probot (`tests/integration/probot-signature.test.ts` proves an invalid signature is rejected with no job).
- `X-GitHub-Delivery` is stored with a unique constraint; delivery, review-run upsert and job insert happen in one transaction before the handler returns (persist-before-ack).
- Draft PRs are ignored until `ready_for_review`; non-pilot repositories and branches are ignored.
- The outcome precedence function (`src/services/outcome.ts`) matches CONTRACTS §6, including "CI failure beats everything" and "no selected checks ⇒ human review".
- CI normalization: `success` ⇒ passed; `failure`/`timed_out` ⇒ failed; other conclusions ⇒ unexpected (human review); not found ⇒ missing.
- Zod validation of reviewer output with `.strict()`, path traversal rejection, exact path + changed-line grounding, dedupe by normalized `(path, line, title)` and a 3-finding cap.
- Check output is Markdown only (no annotations), links are pinned to the reviewed head SHA, and untrusted text is Markdown-escaped.
- No contributor code is checked out or executed; only `pulls.listFiles` patches are read.
- `/healthz` and `/readyz` leak no configuration.
- No secrets in the repository: `.env.example` is placeholder-only; `.gitignore`/`.dockerignore` exclude `.env*` and key files.
- No polling loop: one-shot timers only.

---

## 6. Recommendations (not bugs)

1. **R-1 — Approved LLM transport.** Implement `LlmTransport` with the approved provider's official TypeScript SDK once `docs/DAY1_DECISIONS.md` names the provider/model and approves sending diffs. Until then the honest production result is `Needs human review` (AI unavailable). *Requires NavGurukul approval.*
2. **R-2 — Numeric repository ID allowlist** (`PILOT_REPOSITORY_ID`) in addition to the name, so a repository rename/transfer cannot redirect the allowlist.
3. **R-3 — Removed files always make coverage incomplete.** This is conservative and matches the PRD, but it means any PR that deletes a file can never be `Pass`. Confirm with the maintainer.
4. **R-4 — Lease heartbeat.** The lease (default now 5 minutes) is not extended during a long job; with ownership checks a slow job loses its lease safely rather than corrupting state, but a heartbeat would avoid the wasted rerun.
5. **R-5 — Postgres-backed tests in CI.** Run the database integration tests against a real `postgres` service in GitHub Actions.
6. **R-6 — Render Free.** In-process timers cannot fire while the service sleeps; the 15-minute deadline is only honoured when traffic (any webhook) wakes the service. Use always-on hosting for the pilot, as the docs already state.
