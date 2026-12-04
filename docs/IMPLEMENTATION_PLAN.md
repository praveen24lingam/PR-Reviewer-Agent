# 10-Working-Day Implementation Plan

This is a delivery plan, not a promise that external account approvals or credentials will be available on a particular date. Start account/permission requests on Day 1 so they do not block code work.

## Day 1 — Confirm pilot decisions and prove GitHub feasibility

**Tasks**
- Complete `DAY1_DECISIONS.md` with the maintainer.
- Identify one pilot repository, target branch, selected CI check names, maintainer, approved AI provider/model, data approval, and hosting.
- Create a test GitHub App (or request an authorized maintainer to create it) with least-privilege permissions.
- Confirm Probot + Node.js 26 LTS works in the project's CI environment.
- Run an early spike: receive a PR webhook and confirm a check run can be created for the exact head SHA, including a PR from a fork.

**Deliverables**
- Signed-off pilot configuration values (not secrets in the repo).
- GitHub App permission/event checklist.
- Recorded result of fork/head-SHA feasibility test.
- Architecture plan accepted before major implementation.

## Days 2–3 — Project foundation, database and webhook intake

**Tasks**
- Scaffold TypeScript Probot app.
- Add strict lint/format/typecheck/test/build commands.
- Add Zod-validated configuration and `.env.example`.
- Add Prisma + PostgreSQL schema/migrations.
- Implement webhook signature verification through Probot, delivery-ID deduplication, repository/branch allowlist, and durable job insertion.
- Add fixture-based webhook tests.

**Deliverables**
- App starts locally and exposes health/readiness endpoints.
- Webhook tests verify duplicate deliveries are ignored.
- Job rows persist across process restarts.

## Days 4–5 — PR/CI integration and sample check

**Tasks**
- Fetch current PR state and head SHA.
- Fetch and paginate PR files/patches.
- Parse changed-line numbers and enforce 25-file/750-line budgets.
- Read selected CI Check Runs for the exact SHA.
- Implement initial in-progress check creation and saved check-run ID.
- Implement CI state classification and 15-minute deadline persistence.
- Implement relevant check-suite/check-run completion wake-up.

**Deliverables**
- Test PR creates a `NavGurukul PR Review` in-progress check.
- Selected failed, passed, pending, and missing CI fixtures are handled.
- A fork-originated PR head-SHA check is verified in the test repository.

## Days 6–7 — Reviewer engine and AI integration

**Tasks**
- Define `Reviewer`, `ReviewInput`, and `ReviewResult` contracts.
- Implement `FakeReviewer` with deterministic fixture outputs.
- Implement prompt construction and strict Zod schemas.
- Implement semantic path/changed-line validation and deduplication.
- After maintainer approval and credentials, implement `LlmReviewer` with the approved provider SDK, timeout, bounded retries, and safe errors.
- Add tests for prompt injection handling, invalid JSON, hallucinated paths/lines, duplicates, no findings, and provider outage.

**Deliverables**
- AI reviewer returns a validated response in the agreed contract.
- At most three valid changed-line findings are returned.
- AI outage or invalid output maps to `Needs human review`.

## Day 8 — Outcome processor and reliability

**Tasks**
- Implement the outcome precedence function.
- Implement final freshness guard: re-fetch PR and confirm open, non-draft, same SHA.
- Update the saved check run for the same SHA and manual rerun.
- Implement job claim/lease/recovery/retry and concurrency tests.
- Ensure old SHA work is superseded.
- Ensure closed PR work is cancelled.

**Deliverables**
- Pass / Needs fixes / Needs human review output is deterministic.
- Duplicate webhook, worker restart, retry, manual rerun, and new-commit tests pass.

## Day 9 — Deployment and operational readiness

**Tasks**
- Build a production Docker image.
- Prepare Render Web Service configuration for a demo deployment.
- Add startup migration guidance; do not run destructive migrations automatically.
- Configure health checks and logs.
- Deploy and install only on the authorized pilot/test repository.
- Verify webhook URL, app permissions, secrets, database connectivity, and public HTTPS endpoint.
- Clearly label Render Free as demo-only; request always-on pilot hosting.

**Deliverables**
- Online app responds to GitHub webhooks.
- A real test PR receives the expected check.
- Deployment and rollback steps documented.

## Day 10 — Acceptance demo and handoff

**Tasks**
- Run the complete matrix in `ACCEPTANCE_TESTS.md`.
- Test clean PR, failing CI, known bug, fork, draft-ready, new commit, duplicate delivery, restart, oversized diff, missing CI, AI outage, manual rerun, and disable/uninstall.
- Run approximately 15 sample PRs or saved PR fixtures with the maintainer.
- Record false positives, missed bugs, usefulness, and review time.
- Finalize README, architecture, environment reference, troubleshooting and operator instructions.

**Deliverables**
- Maintainer walkthrough.
- Test evidence and known limitations.
- One-week pilot checklist.

## Critical path / dependencies

- GitHub App installation and `checks:write` permission are required to prove check creation.
- A live test repository is required to verify fork PR check association.
- Selected CI check names must be supplied before CI classification can be accepted.
- An approved AI provider and API key are required for genuine AI review; without them the app is mock-only.
- An always-on host is required for a dependable pilot week. Render Free can prove a demo path but does not guarantee webhook/timer availability.

## Scope control

Do not add a frontend, admin dashboard, multi-repository support, model routing, advanced static analysis, code execution, or a separate Python service to meet the 10-day deadline. Record future ideas in a backlog rather than implementing them.
