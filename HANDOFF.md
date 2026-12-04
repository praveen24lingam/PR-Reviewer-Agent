# NavGurukul PR Reviewer — Maintainer Handoff & Acceptance Report

## 1. Architecture Summary

- **Single service:** Node.js 26 LTS + TypeScript (`src/index.ts`, `src/app.ts`) running Probot + Octokit + same-process PostgreSQL job dispatcher.
- **Database:** PostgreSQL + Prisma (`prisma/schema.prisma`, `prisma/migrations/0001_init/migration.sql`) with `webhook_deliveries`, `review_runs`, and `review_jobs`. Atomic job claiming uses parameterized `SELECT ... FOR UPDATE SKIP LOCKED` in short transactions; scheduling uses one-shot `setTimeout` timers (no polling loop).
- **Advisory check:** Publishes a single GitHub Check named **`NavGurukul PR Review`** using Markdown output (no annotations). Never merges, approves, closes, or requests changes.
- **Reviewer boundary:** `Reviewer` interface (`FakeReviewer` for local/tests only; `LlmReviewer` + `LlmTransport` ready for an approved provider SDK; until then production `llm` mode uses `UnavailableReviewer`, so results are Needs human review, never a false Pass).

## 2. Local Run Commands

```bash
nvm use                  # Node 26 (.nvmrc)
npm ci
npx prisma generate
cp .env.example .env     # Fill in local PostgreSQL & test GitHub App values
npx prisma migrate deploy
npm run lint
npm run typecheck
npm test
npm run build
npm start
```

## 3. GitHub App Permissions & Subscriptions

- **Permissions:** Pull requests (`Read`), Checks (`Read & write`), Metadata (`Read`, implicit). Contents (`Read`) only if later required beyond patches.
- **Webhook subscriptions:** `pull_request`, `check_suite`, `check_run`.
- **Webhook path:** `/api/github/webhooks` (Probot default, HMAC-SHA256 verified via `WEBHOOK_SECRET`).

## 4. Environment Variables (Names Only)

- **Runtime:** `NODE_ENV`, `PORT`, `LOG_LEVEL`
- **Database:** `DATABASE_URL`
- **GitHub App:** `APP_ID`, `WEBHOOK_SECRET`, `PRIVATE_KEY` (or `PRIVATE_KEY_PATH`)
- **Pilot Allowlist & CI:** `PILOT_REPOSITORY` (`OWNER/REPOSITORY`), `PILOT_TARGET_BRANCH`, `SELECTED_CI_CHECKS_JSON`
- **Reviewer:** `REVIEWER_MODE` (`fake` | `llm`; `fake` is rejected in production), `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`
- **Worker:** `JOB_LEASE_SECONDS` (default 300), `MAX_JOB_ATTEMPTS` (default 4)
- **Server:** `HOST` (the Docker image sets `0.0.0.0`; Probot otherwise binds to `localhost`)

## 5. Deployment, Rerun, Disable & Troubleshooting

- **Docker:** `Dockerfile` (multi-stage `node:26-bookworm-slim`, non-root `node` user) + `.dockerignore`.
- **Render Demo:** `render.yaml` defines a single Docker web service with `/healthz` and `preDeployCommand: npx prisma migrate deploy`. **Render Free is demo-only** (spins down after 15m inactivity, breaking in-process timers); use an always-on host for the 1-week pilot.
- **Rerun:** Maintainers click **Re-run** on the `NavGurukul PR Review` check in GitHub (`check_run.rerequested`).
- **Disable / Uninstall:** Uninstall or suspend the GitHub App from the pilot repository's GitHub Settings -> Installations.
- **Health Checks:** `GET /healthz` (`200 ok`) and `GET /readyz` (`200 ready` / `503 not_ready`).
- **Extension Points:** Implement `LlmTransport` (`src/reviewer/llm-reviewer.ts`) with the approved provider's official TypeScript SDK once `docs/DAY1_DECISIONS.md` is signed off.

---

## 6. Acceptance Test Matrix (`docs/ACCEPTANCE_TESTS.md`)

> **Audit note (2026-12-04):** The table below was written before the independent audit. At that time the job worker was not wired into the running app, so no review was ever executed outside unit tests, and production `REVIEWER_MODE=fake` would have published false Pass results. See `docs/CLAUDE_AUDIT_REPORT.md` for the findings and `docs/CLAUDE_FIX_REPORT.md` for the fixes and the **current, re-verified** status of each scenario.

> **Honesty Rule:** Tests verified with deterministic fixtures/mocks are marked **PASS (Unit/Mocked)**. Tests requiring live PostgreSQL, live GitHub App webhooks/checks, live LLM credentials, or live Render hosting are marked **BLOCKED** or **NOT RUN**.

### A. Core Outcome Matrix

| ID  | Scenario                                                  | Status                 | Evidence                                                                     |
| --- | --------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| A1  | Clean PR -> `Pass` (`success`)                            | **PASS (Unit)**        | `tests/unit/outcome-and-checks.test.ts`, `tests/unit/reviewer.test.ts`       |
| A2  | Selected CI failure -> `Needs fixes` (`failure`)          | **PASS (Unit)**        | `tests/unit/outcome-and-checks.test.ts`, `tests/unit/job-dispatcher.test.ts` |
| A3  | CI timeout at 15m -> `Needs human review` (`neutral`)     | **PASS (Unit)**        | `tests/unit/job-dispatcher.test.ts`, `tests/unit/outcome-and-checks.test.ts` |
| A4  | CI completed before deadline -> immediate review          | **PASS (Unit)**        | `tests/unit/ci-checks.test.ts`, `tests/unit/job-dispatcher.test.ts`          |
| A5  | Known bug on changed line -> `Needs human review`         | **PASS (Unit)**        | `tests/unit/reviewer.test.ts`, `tests/unit/outcome-and-checks.test.ts`       |
| A6  | AI unavailable -> `Needs human review`                    | **PASS (Unit/Mocked)** | `tests/unit/llm-reviewer.test.ts`, `tests/unit/outcome-and-checks.test.ts`   |
| A7  | Invalid AI JSON -> `Needs human review`                   | **PASS (Unit/Mocked)** | `tests/unit/llm-reviewer.test.ts`                                            |
| A8  | Hallucinated line -> rejected, never published            | **PASS (Unit/Mocked)** | `tests/unit/reviewer.test.ts`, `tests/unit/llm-reviewer.test.ts`             |
| A9  | Duplicate findings -> deduplicated, <= 3                  | **PASS (Unit)**        | `tests/unit/reviewer.test.ts`                                                |
| A10 | Missing CI config / missing check -> `Needs human review` | **PASS (Unit)**        | `tests/unit/ci-checks.test.ts`, `tests/unit/outcome-and-checks.test.ts`      |

### B. GitHub Lifecycle

| ID    | Scenario                                                                  | Status          | Evidence / Blocker                                                  |
| ----- | ------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------- |
| B1–B5 | Open ready, draft ignored, ready_for_review, reopen, new SHA supersede    | **PASS (Unit)** | `tests/unit/webhook-intake.test.ts`                                 |
| B6–B7 | PR closed / head SHA changes mid-review -> freshness guard blocks publish | **PASS (Unit)** | `tests/unit/outcome-and-checks.test.ts`                             |
| B8    | Live Fork PR Check Run on exact `head_sha`                                | **BLOCKED**     | Requires live GitHub App credentials & test/pilot repo installation |
| B9    | `check_run.rerequested` manual rerun                                      | **PASS (Unit)** | `tests/unit/outcome-and-checks.test.ts`                             |
| B10   | Uninstall/disable instructions                                            | **PASS (Docs)** | `HANDOFF.md`, `docs/DEPLOYMENT_RUNBOOK.md`                          |

### C. Idempotency & Worker Recovery

| ID    | Scenario                                                                | Status          | Evidence / Blocker                                                                 |
| ----- | ----------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------- |
| C1–C2 | Duplicate `X-GitHub-Delivery` & same-SHA coalescing                     | **PASS (Unit)** | `tests/unit/webhook-intake.test.ts`                                                |
| C3–C5 | Restart recovery, expired lease, concurrent `SKIP LOCKED` claim         | **PASS (Unit)** | `tests/unit/job-dispatcher.test.ts` (live Postgres run **BLOCKED**: no DB running) |
| C6–C8 | Transient retry, permanent error `dead`, manual rerun attempt increment | **PASS (Unit)** | `tests/unit/job-dispatcher.test.ts`, `tests/unit/outcome-and-checks.test.ts`       |

### D. Limits & Coverage

| ID    | Scenario                                                                                            | Status          | Evidence                                                        |
| ----- | --------------------------------------------------------------------------------------------------- | --------------- | --------------------------------------------------------------- |
| D1–D7 | 25 files / 750 lines, skipped files, no patch/binary, renamed paths, unchanged/wrong file rejection | **PASS (Unit)** | `tests/unit/diff-parser.test.ts`, `tests/unit/reviewer.test.ts` |

### E. Security

| ID    | Scenario                                         | Status                 | Evidence                                                                           |
| ----- | ------------------------------------------------ | ---------------------- | ---------------------------------------------------------------------------------- |
| E1    | Invalid webhook signature rejected               | **PASS (Integration)** | `tests/integration/probot-signature.test.ts`                                       |
| E2–E3 | Unlisted repo / non-pilot branch ignored         | **PASS (Unit)**        | `tests/unit/webhook-intake.test.ts`                                                |
| E4    | Prompt-injection text treated as untrusted data  | **PASS (Unit/Mocked)** | `tests/unit/llm-reviewer.test.ts`, `tests/unit/hardening-audit.test.ts`            |
| E5    | Secret/code/prompt redaction in logs & `/readyz` | **PASS (Unit)**        | `tests/unit/logger.test.ts`, `tests/unit/health.test.ts`, `tests/unit/env.test.ts` |
| E6    | Fork PR code never checked out or executed       | **PASS (Code)**        | Only `octokit.rest.pulls.listFiles` is used                                        |

### F. Live End-to-End Pilot Checklist

- **BLOCKED / NOT RUN:** Live GitHub App installation, live PostgreSQL migration (`npx prisma migrate deploy`), live Fork PR spike, live approved LLM calls, Docker image build (Docker daemon not running locally), and Render deployment require external human setup and credentials.
