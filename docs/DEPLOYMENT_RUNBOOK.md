# Deployment and Operations Runbook

This runbook is designed for the first demo and one-week pilot. External account setup and secret entry require an authorized human.

## 1. Environments

### Local development

- Node.js 26 LTS.
- Local PostgreSQL (Docker is acceptable) or an approved development Neon database.
- GitHub App test configuration and a public HTTPS tunnel for webhook testing, or GitHub's supported Probot local-development workflow.
- `FakeReviewer` by default.
- Use an approved LLM provider only after data approval.

### Public demo

- One Dockerized Render Web Service.
- Neon PostgreSQL may be used for a small development/demo database.
- Render Free can be used for a best-effort demo only; expect cold starts and timers not to run while the service sleeps.

### One-week pilot

- Prefer NavGurukul-provided always-on hosting.
- If no organization host is available, get approval and use an always-on paid Render instance.
- Use the organization's approved database and AI provider/credentials.
- Do not treat a Render Free instance as production/pilot-grade hosting.

## 2. Required environment variables

The implementation must validate these at startup and document which are mandatory in each mode.

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | Yes | `development`, `test`, or `production` |
| `PORT` | Render provides / local default `3000` | HTTP port |
| `HOST` | Set to `0.0.0.0` in the Docker image | Bind address. Probot defaults to `localhost`, which a container platform cannot reach |
| `APP_ID` | Yes | Numeric GitHub App ID (not Client ID); validated as digits |
| `PRIVATE_KEY` (or `PRIVATE_KEY_PATH`) | Yes | App private key in PEM form; configure as a secret |
| `WEBHOOK_SECRET` | Yes | Secret configured on GitHub App webhook settings |
| `DATABASE_URL` | Yes | PostgreSQL connection string; use SSL as required by provider |
| `PILOT_REPOSITORY` | Yes (required in production) | `OWNER/REPOSITORY`; compared case-insensitively |
| `PILOT_TARGET_BRANCH` | Default `main` | Approved base branch |
| `SELECTED_CI_CHECKS_JSON` | Yes for live processing | JSON array of exact selected check names, e.g. `["Unit Tests","ESLint"]`. Must not contain `NavGurukul PR Review`. Empty array ⇒ every result is Needs human review |
| `REVIEWER_MODE` | Default `fake` | `fake` (local/tests only — **rejected when `NODE_ENV=production`**) or `llm` |
| `LLM_PROVIDER` | Only in `llm` mode | Approved provider identifier (no transport implemented until approved) |
| `LLM_MODEL` | Only in `llm` mode | Exact approved model name/version |
| `LLM_API_KEY` | Only in `llm` mode | Provider API key; secret only |
| `LOG_LEVEL` | Default `info` | Logging verbosity; never enable source-code logging |
| `JOB_LEASE_SECONDS` | Default `300` (30–3600) | Job lease; a job running longer is reclaimable by another worker |
| `MAX_JOB_ATTEMPTS` | Default `4` (1–10) | Bounded attempts per job, including crash/lease-expiry reclaims |

Fixed MVP limits (constants in `src/config/pilot-config.ts`, not environment variables): 15-minute CI wait, 25 files, 750 changed lines, 3 findings. `PILOT_REPOSITORY_ID`, `LLM_TIMEOUT_MS` and `APP_BASE_URL` are not implemented (see `docs/CLAUDE_AUDIT_REPORT.md` recommendations).

The actual implementation may name variables slightly differently, but it must keep `.env.example`, this table, and config validation synchronized.

## 3. GitHub App creation/install

An authorized maintainer must:

1. Create a GitHub App under the appropriate NavGurukul owner/organization.
2. Set the webhook URL to the deployed HTTPS URL plus the Probot webhook path used by the app (verify the actual path in the generated app; do not guess).
3. Set a strong webhook secret.
4. Grant the minimum permissions in `DAY1_DECISIONS.md`.
5. Subscribe to `pull_request`, `check_suite`, and `check_run` events.
6. Generate the app private key and store it directly in the hosting provider's secret settings.
7. Install the app only on the pilot repository.
8. Verify the installation token can read PR files and list check runs, and write/update a check run.
9. Perform the fork PR check association spike before declaring fork support.

Do not put private keys or tokens into source files, Markdown docs, screenshots, or chat messages.

## 4. Database setup and migrations

1. Create a PostgreSQL database in an organization-approved account (Neon is an option for development/demo).
2. Add its connection string as `DATABASE_URL` in local `.env` and Render secrets.
3. Run Prisma migrations using the documented migration command (for example, `npx prisma migrate deploy` in production).
4. Do not use `prisma db push` as the production migration strategy.
5. Ensure the app uses SSL and connection pooling/settings appropriate for the provider.
6. Verify `webhook_deliveries`, `review_runs`, and `review_jobs` exist.
7. Test database restart/reconnect and due-job recovery.

Avoid continuous polling. The job dispatcher must use one-shot scheduling and recovery, not a short-interval database poll.

## 5. Render deployment

1. Push the application to its own GitHub repository.
2. In Render, create one Web Service from the app repository.
3. Select Docker deployment using the repository `Dockerfile`.
4. Configure the service's environment variables in the Render dashboard. Mark secrets as secret values.
5. Configure the health-check path to `/healthz` (or the actual path implemented and documented).
6. Ensure the start command runs the Probot app and same-process job dispatcher.
7. Ensure database migrations are run safely before traffic is accepted; do not run destructive migrations automatically.
8. Wait for deploy and verify `/healthz` and `/readyz`.
9. Set the GitHub App webhook URL to the deployed public HTTPS URL.
10. Trigger a test PR and verify delivery, job persistence, GitHub Check creation, and log redaction.

### Free-tier warning

Render says Free web services spin down after 15 minutes without inbound traffic, need about a minute to wake, and Free instances should not be used for production. Free background workers are not available. Therefore:

- Free Render: demo/best-effort only.
- One-week pilot: use always-on NavGurukul hosting or approved paid compute.
- Do not use keep-alive pinging to evade the platform's idle-sleep behavior.

## 6. AI provider setup

1. Ask NavGurukul which provider and model are approved.
2. Confirm whether private PR diffs may be sent to that provider and under what terms.
3. Obtain the key through an approved secure channel.
4. Configure `REVIEWER_MODE=llm`, provider, model and key as deployment secrets.
5. Use small saved PR fixtures to test the prompt/response schema before enabling on the pilot.
6. Verify a provider outage produces `Needs human review`, never `Pass`.

Do not use a free external model tier with private source code unless NavGurukul has explicitly approved its data-use terms. Ollama is optional for local experimentation only; it is not the deployed AI backend on a 512 MB free web instance.

## 7. Rerun a review

The maintainer can use GitHub's rerun option on the `NavGurukul PR Review` check. GitHub sends a `check_run` webhook with action `rerequested`. The app should:

1. Find the saved review run by the check-run ID.
2. Confirm it belongs to the configured pilot repository and app.
3. Confirm the PR remains open, ready, and on the same head SHA.
4. Update the existing check run to `in_progress`.
5. Enqueue a new attempt against the same head SHA.
6. Save the new attempt/result and update the same check run.

If GitHub rejects an update for a particular state, record the API error and follow the documented API behavior; do not create silent duplicate checks.

## 8. Disable the pilot

The maintainer does not need a developer to disable the pilot:

1. Open the pilot repository's Settings.
2. Open Applications / GitHub Apps (the exact menu label may vary).
3. Find the installed NavGurukul PR Reviewer app.
4. Uninstall it from the pilot repository.
5. Confirm new PR events no longer trigger the app.

The app must not alter source code or merge permissions, so uninstalling removes the pilot integration. Keep database records according to NavGurukul's retention decision.

## 9. Troubleshooting

| Symptom | Check | Action |
|---|---|---|
| No webhook arrives | GitHub App delivery page, webhook URL, secret, event subscriptions | Correct URL/settings; redeliver failed test delivery |
| Webhook signature rejected | Secret mismatch, raw-body handling, proxy configuration | Fix secret/config; never disable verification |
| Webhook fails after 10 seconds | Handler doing slow work or DB slow/unavailable | Keep handler to verification + durable insert + quick ACK |
| Check not visible | Checks write permission, installation scope, head SHA, fork status | Verify permissions and exact SHA; use fork spike evidence |
| CI shown missing | Wrong selected check names, statuses are legacy commit statuses, wrong SHA | Confirm exact check-run names/API results with maintainer |
| AI says no finding when it failed | Provider/schema/parsing issue | Add fixtures; invalid/unavailable response must not become empty success |
| Old SHA result displayed | Final PR freshness check missing | Re-fetch PR immediately before publish; mark old job superseded |
| Duplicate checks | Delivery dedupe or review-run upsert broken | Inspect unique constraints and saved check-run IDs |
| Jobs stuck after restart | Expired lease recovery or startup scheduler broken | Inspect job state/lease; run safe recovery procedure |
| DB compute usage high | Polling loop, too-frequent sweeps, long-lived idle connections | Remove frequent polling; schedule one-shot jobs and inspect connection settings |
| Free Render service appears offline | Idle sleep/cold start | Expected on Free; use always-on host for pilot |

## 10. Rollback and shutdown

- Revert to the last known-good deployment from the hosting provider.
- If the app is misbehaving, maintainer can uninstall the GitHub App to stop new events immediately.
- Do not drop database tables or delete review records during rollback.
- Preserve safe logs and job metadata for troubleshooting; never export secrets or PR code into logs.
