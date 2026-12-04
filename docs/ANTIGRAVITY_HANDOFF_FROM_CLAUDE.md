# Handoff to Antigravity — after Claude audit (2026-12-04)

Read first: `docs/CLAUDE_AUDIT_REPORT.md` (all findings with file/line, severity, fix).
The project is **not a Git repo**. Run `git init` and commit the current state before changing anything.

## Current state (verified by running the commands)

| Check | Result |
|---|---|
| `npx prisma generate` / `format:check` / `lint` / `typecheck` / `build` | all exit 0 |
| `npm test` with `TEST_DATABASE_URL` (local Postgres 17 in Docker) | 16 files, **110/110 pass** |
| `npm test` without a DB | 99 pass, 11 DB tests skipped |
| `docker build` | succeeds; image runs Node 26.14.0 as user `node` |
| Image smoke test | `/healthz` 200, `/readyz` 200, bad signature → 400 with nothing stored, valid webhook → 200 in ~90 ms and job persisted, redelivery → no duplicate, SIGTERM → clean shutdown (exit 0), no PR body/secret/DB URL in logs |

Not verified (needs real credentials): a live GitHub App, a fork PR, a real LLM, Render.

## What Claude fixed

- **C-1** The job worker was never wired. Added `src/services/review-worker.ts` and wired the dispatcher, recovery and worker in `src/app.ts` (`createAppRuntime`).
- **C-2** The installation ID is now stored. Migration `prisma/migrations/0002_worker_reliability` adds `review_runs.installation_id`.
- **C-3** `REVIEWER_MODE=fake` is rejected in production. `llm` mode without a transport uses `UnavailableReviewer`, so results are Needs human review and never a false Pass. `render.yaml` now uses `llm`.
- **H-1** Expired leases are reclaimed without a restart (claim SQL plus `getNextRunAt`).
- **H-2** At most one running job per review run: a partial unique index (migration 0002) plus a `NOT EXISTS` check in the claim query.
- **H-3** The dispatcher no longer crashes on database errors; it retries on a timer.
- **H-4** Run statuses that are already superseded or cancelled are no longer overwritten.
- **H-5** Job writes check that the worker still owns the lease (`lockedBy`).
- **H-6** Check output is truncated below GitHub's 65,535-character limit.
- **H-7** The `prisma` CLI is now a production dependency, pinned for Docker and migrations.
- **M-1** The diff parser handles added lines starting `+++` and removed lines starting `---`.
- **M-2** Graceful shutdown in `src/index.ts`.
- **M-3** A dead job now publishes a neutral check.
- **M-4** Superseded or closed runs get a `finalize_stale` job that marks their check `cancelled`.
- **M-5** A 5xx no longer creates a duplicate check; an existing check is found via `listForRef`.
- **M-6** A rerun resets the check to in_progress.
- **M-7** Transactions have longer `maxWait`/`timeout`.
- **M-8** CI wake-ups are deduplicated.
- **M-9** The repo name comparison is case-insensitive.
- **M-10** The app's own check is identified by app ID.
- **M-11** The LLM `AbortSignal` is now passed through.
- **L-1** to **L-7**: safe error logging, a bound on crash loops, prompt delimiter escaping, bounded raw findings, saving `result_json`, the deleted-fork null check, and requiring a real pilot repo in production.
- **Found during the Docker smoke test (not yet in the audit report, please add):**
  - **H-8:** Probot binds to `localhost`, so the container was unreachable. Fixed with `ENV HOST=0.0.0.0` in the `Dockerfile`.
  - **M-12:** Probot logged the full webhook payload when a signature check failed. Fixed in `src/observability/probot-log.ts`, which uses pino redaction; `pino` is now a direct dependency (same 10.4.0 version, already in the tree).
  - **L-8:** OpenSSL was missing from the runtime image. Installed it in the `Dockerfile`.

New tests:
- `tests/unit/review-worker.test.ts` covers the 16 scenarios with a mocked GitHub API.
- `tests/unit/audit-regressions.test.ts`
- `tests/integration/database.test.ts` is opt-in. It needs `TEST_DATABASE_URL`, refuses non-local URLs, and truncates the tables.
- `tests/fixtures/in-memory-job-repo.ts`
- `tests/unit/job-dispatcher.test.ts` was rewritten.

The CI workflow now runs a Postgres service, migrations, a format check and a Docker build.

## Remaining tasks for Antigravity (small)

1. Add H-8, M-12 and L-8 to `docs/CLAUDE_AUDIT_REPORT.md`. The totals become 31: Critical 3, High 8, Medium 12, Low 8.
2. Write `docs/CLAUDE_FIX_REPORT.md` from this file.
3. `npm run format:check` passes, but Prettier cannot parse `.env.example` (expected; ignore it).
4. Re-run everything: `npx prisma generate && npm run format:check && npm run lint && npm run typecheck && npm test && npm run build && docker build .`

## Blockers that need the maintainer (do not guess)

- **LLM provider, model and data approval.** Then implement `LlmTransport` and pass it to `createDefaultReviewer(env, { transport, logger })`. Until then every result is Needs human review.
- **Pilot repo, branch and exact CI check names** (see `docs/DAY1_DECISIONS.md`).
- **Live GitHub App test**, including the fork-PR spike (PRD §16) and a rerun from the GitHub UI.
- **Render:** check whether `preDeployCommand` (migrations) runs on the Free plan. If not, run `npx prisma migrate deploy` manually. Free plan = demo only.
- **`npm audit`:** 3 high findings, all one advisory: an `effect` ReDoS reached through `@prisma/config`. It is only reached when the CLI reads its config, never from webhook input. The only automated fix is a downgrade to Prisma 6, so do **not** run `npm audit fix --force`.
- The image is large (~965 MB) because it includes the Prisma CLI. Optional to optimise later.

## Recommendations (not bugs)

- Add a `PILOT_REPOSITORY_ID` allowlist.
- Add a lease heartbeat for long jobs.
- Confirm that a PR which deletes a file should never be able to Pass.
