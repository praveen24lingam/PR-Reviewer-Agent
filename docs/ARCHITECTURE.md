# Architecture and Technical Design

## 1. Design principles

- One TypeScript codebase and one deployable service for the MVP.
- GitHub is the user interface; no separate frontend.
- Probot owns the GitHub App lifecycle and webhook integration; Octokit performs REST API calls.
- PostgreSQL is the durable source of truth for webhook idempotency, review runs, job scheduling, and saved check-run IDs.
- A small custom jobs table is sufficient for the pilot. Avoid an always-polling external queue.
- The AI integration is behind a stable `Reviewer` interface so a Python service or another provider can be introduced later without changing GitHub orchestration.
- No untrusted pull-request code is executed.

## 2. Logical architecture

```text
GitHub PR / CI / manual re-run events
                 |
                 v
        Probot webhook handler
                 |
       signature + allowlist checks
                 |
                 v
    PostgreSQL: delivery + review + job
                 |
                 v
      In-process job dispatcher
      (one-shot next-run timer)
                 |
       +---------+----------+
       |                    |
       v                    v
Fetch PR/diff/CI       Reviewer interface
through Octokit        FakeReviewer / LlmReviewer
       |                    |
       +---------+----------+
                 |
                 v
       Outcome decision engine
                 |
        re-fetch PR and verify SHA
                 |
                 v
        GitHub Checks API
```

## 3. Runtime modules

Suggested project layout (the agent may adjust details while preserving boundaries):

```text
src/
  index.ts                    # Probot application entry
  app.ts                      # Registers handlers and app lifecycle
  config/
    env.ts                    # Zod-validated environment configuration
    pilot-config.ts           # Repository, branch, selected checks and limits
  github/
    client.ts                 # Installation-scoped Octokit helpers
    pull-requests.ts           # Fetch PR, files, head SHA, open/draft state
    ci-checks.ts              # Read and normalize selected GitHub Check Runs
    check-runs.ts             # Create/update NavGurukul PR Review
    event-filters.ts          # Pilot repository/branch/event filtering
  webhooks/
    pull-request.ts            # PR events
    check-suite.ts             # CI completion events
    check-run.ts              # CI completion and manual rerequest events
    delivery-store.ts          # Delivery-ID idempotency
  jobs/
    job-repository.ts          # Persistent jobs CRUD
    dispatcher.ts              # One-shot timers and due-job drain
    processor.ts               # Job claim/lease/retry orchestration
    recovery.ts                # Startup recovery of expired/due work
  diff/
    parse-patch.ts              # Unified diff changed-line extraction
    budget.ts                   # 25-file/750-line budgeting and skipped files
  reviewer/
    reviewer.interface.ts
    fake-reviewer.ts
    llm-reviewer.ts
    prompt.ts
    schemas.ts                  # Zod schemas
    validate-findings.ts        # Validate paths/lines/dedupe/limit
  services/
    outcome.ts                  # Deterministic outcome precedence
    review-orchestrator.ts      # CI + AI orchestration
    publish-result.ts           # Final pre-publish freshness guard
  database/
    prisma.ts
  observability/
    logger.ts                   # Redacting structured logger
    health.ts
  utils/
    errors.ts
    retry.ts
prisma/
  schema.prisma
  migrations/
tests/
  fixtures/
  unit/
  integration/
```

Do not force every suggested file if it adds no value; do preserve module responsibilities and testability.

## 4. GitHub App permissions and events

### Candidate permissions

- Repository **Pull requests: Read** — PR metadata and changed-file list.
- Repository **Checks: Read and write** — list selected CI check runs and create/update this app's check run.
- Repository **Contents: Read** — only if the chosen review context requires reading file contents beyond PR patches. Start without it if patches are sufficient.
- Metadata read is implicit.

Do not request write permission to source contents, Actions, Issues, or repository administration.

### Webhook subscriptions

- `pull_request`: `opened`, `reopened`, `ready_for_review`, `synchronize`, `closed`.
- `check_suite`: `completed` (wake waiting review jobs for that SHA).
- `check_run`: `completed` (re-evaluate if it matches a configured CI check), `rerequested` (manual rerun only for this app's check run).

The app must ignore its own ordinary `check_run` completion event to avoid self-triggering loops.

## 5. Webhook intake sequence

1. Probot receives the request and verifies the webhook signature using the configured webhook secret.
2. Read `X-GitHub-Delivery`, event name, action, installation ID, repository ID, PR number, base branch, draft flag, and head SHA.
3. Reject/ignore unsupported event actions and repositories outside the configured pilot allowlist.
4. Insert the delivery record with a unique delivery ID. If it already exists, return without enqueuing a second job.
5. For eligible events, upsert the review-run record keyed by repository ID + PR number + head SHA.
6. Coalesce if an identical review is already active or complete. Manual `rerequested` is an explicit new attempt and is not coalesced away.
7. Insert a durable job row, commit the transaction, schedule the dispatcher, and return from the webhook handler quickly.
8. Do not call an LLM or perform full GitHub API work inside the webhook request.

GitHub records a webhook as failed if the endpoint is unavailable or takes more than 10 seconds. GitHub does not automatically redeliver failed deliveries, so operators need the documented manual redelivery procedure; automated recovery may be added after the MVP.

## 6. Job scheduling without an external queue

### Why this design

Neon Free auto-suspends after inactivity and provides a limited compute allowance. A fast `setInterval` database poll can keep the database awake and consume compute. Render Free also sleeps. Therefore the MVP must not run a constant polling loop.

### Required behavior

- `review_jobs` is the durable source of truth.
- After inserting a job, the process asks the dispatcher to schedule the next due job with a one-shot timer.
- On startup, recover expired leases and query the next due job; schedule one timer for it.
- When a relevant CI webhook arrives, wake the affected waiting job immediately.
- When the timer fires, claim due work using a short transaction and `SELECT ... FOR UPDATE SKIP LOCKED`, set a lease/lock, then release the transaction before making network calls.
- On success, mark the job complete and schedule the next due job.
- On transient error, set `run_at` using bounded exponential backoff with jitter, release the lease, and schedule the next due job.
- On permanent error, mark the job dead/failed with a safe reason.
- On restart, any `running` job with an expired lease becomes eligible again.
- The worker must be idempotent. A second process must not claim the same active job.

Do not run a query every few seconds. Do not hold a database connection open solely to defeat Neon scale-to-zero.

### Free-host caveat

In-process timers do not fire while Render Free has spun the service down. A CI completion webhook may wake the app and trigger startup recovery, but a no-traffic timeout cannot be guaranteed on a sleeping instance. Use Render Free for a demo only. A dependable pilot requires an always-on host or approved paid compute.

## 7. Review state machine

Recommended `review_runs.status` values:

- `queued`
- `waiting_for_ci`
- `reviewing`
- `completed`
- `superseded`
- `cancelled`
- `failed`

Recommended job values:

- `pending`
- `running`
- `completed`
- `retry_wait`
- `dead`
- `cancelled`

### High-level flow

```text
eligible PR event
      |
      v
create/update in-progress check
      |
      v
fetch selected CI check runs
      |
      +-- any failed? ----------> Needs fixes (failure)
      |
      +-- all pass? ------------> run AI review
      |
      +-- pending/missing? ------> wait until CI event or 15m deadline
                                      |
                         +------------+-------------+
                         |                          |
                    all complete                 deadline reached
                         |                          |
                         v                          v
                    run AI review             Needs human review
                         |
                  +------+------+
                  |             |
              findings       no findings
                  |             |
                  v             v
          Needs human       Pass (only if
          review            coverage complete)
```

Any AI outage, invalid output, or incomplete diff coverage leads to `Needs human review`, unless a selected CI check has already failed (then `Needs fixes` takes priority).

## 8. CI matching

- The maintainer supplies exact selected check names in `SELECTED_CI_CHECKS_JSON`.
- Read Check Runs for the PR head SHA in the base repository context.
- Compare names using exact match by default; if case normalization is desired, document and test it. Never use fuzzy matching silently.
- A selected check is `failed` if its conclusion indicates failure, timed_out, or action_required according to the maintainer-approved mapping. Start with `failure` and `timed_out` as confirmed failures; treat `action_required` as human review unless the maintainer explicitly classifies it as failure.
- A selected check is `passed` only when status is completed and conclusion is `success`.
- A selected check is a confirmed failure when conclusion is `failure` or `timed_out`.
- A selected check completed with `action_required`, `cancelled`, `neutral`, `skipped`, or another non-success/non-failure conclusion is `unexpected` and must lead to `Needs human review` unless a different selected check has a confirmed failure.
- A selected check not found is `missing`; a status other than completed is `pending`.
- If no selected names are configured, fail safely to `Needs human review` and log a configuration error.
- The Check Runs API covers GitHub check runs. If the repository uses legacy commit statuses, identify them during Day 1 and extend explicitly rather than pretending they were checked.

## 9. PR file and changed-line budget

- Use the Pull Requests “list files” API and paginate safely (the endpoint returns at most 3,000 files overall; use a bounded implementation).
- For MVP, select no more than 25 files and no more than 750 changed lines (additions + deletions).
- Parse each usable unified diff and record the new-side line numbers that are actually added/modified. The model may only cite those changed line numbers.
- If a file's patch is absent, binary, too large, or unsupported, report that file as skipped.
- If the budget is exceeded, review only the deterministic allowed subset and report every skipped file/reason. Never report `Pass` when any file/line was skipped.
- Preserve the PR's file status (`added`, `modified`, `removed`, `renamed`) and handle rename paths deliberately. A finding's path must match the path the model was given.

## 10. Reviewer boundary

The rest of the application knows only this interface:

```ts
export interface Reviewer {
  review(input: ReviewInput): Promise<ReviewResult>;
}
```

Implement:

- `FakeReviewer` — deterministic local fixture response for integration tests and early GitHub integration.
- `LlmReviewer` — one approved provider using its official TypeScript SDK. Do not implement until provider/model and data approval are supplied.

Both implementations return the same schema. `LlmReviewer` must have a hard timeout, bounded retry policy for transient errors, response-size limits, JSON parsing, and Zod validation.

## 11. Check-run publishing

- Exact check name: `NavGurukul PR Review`.
- First create the check run for the exact `head_sha` with `status=in_progress` and a useful waiting/reviewing summary.
- Save the returned `check_run_id` before continuing.
- On progress, update the saved check run rather than creating duplicates.
- On completion:
  - Pass -> `status=completed`, `conclusion=success`.
  - Needs fixes -> `status=completed`, `conclusion=failure`.
  - Needs human review -> `status=completed`, `conclusion=neutral`.
- Findings must show file path, line, what could go wrong, and the next step. Use Markdown links to the file at the reviewed SHA, e.g. `https://github.com/{owner}/{repo}/blob/{headSha}/{path}#L{line}`. Escape Markdown safely.
- Do not add check annotations in the MVP. GitHub appends annotations when a check run is updated; old annotation entries can remain after a rerun. A concise Markdown report avoids stale annotations and still meets the requested file/line feedback.
- Before publishing a final result, re-fetch the PR and verify state/draft/head SHA. If stale, mark the job superseded and do not publish the old result as current.
- For a `check_run.rerequested` event, find the database review run by check-run ID, set the check run back to `in_progress` using the update-check-run API, increment the attempt, and enqueue a new review job. GitHub docs explicitly say apps receiving `rerequested` should decide whether to reset/update the existing check run.

## 12. Fork pull requests

- A `pull_request` event from the base repository is the source of PR identity; do not rely solely on `check_suite.pull_requests` for fork correlation.
- Fetch patches through the base repository's PR files endpoint.
- Never checkout or execute fork code.
- Attempt to create/update the Check Run for the exact PR head SHA in the base repository context.
- Make this an early live integration spike. GitHub documentation warns that check-suite discovery does not automatically detect pushes to fork branches and may return an empty `pull_requests` array. Do not claim fork support until the actual pilot/test repository confirms the check is visible against the exact reviewed SHA.

## 13. Database entities

Suggested minimal schema (Prisma models may use camelCase; database table/column names may use snake_case):

### `webhook_deliveries`
- `id` UUID primary key
- `delivery_id` unique text (`X-GitHub-Delivery`)
- `event_name` text
- `action` text nullable
- `repository_id` bigint nullable
- `pull_number` integer nullable
- `head_sha` text nullable
- `received_at` timestamp
- `outcome` text (`accepted`, `ignored`, `duplicate`, `rejected`)

Do not store raw request body by default.

### `review_runs`
- `id` UUID primary key
- `repository_id` bigint
- `repository_full_name` text
- `pull_number` integer
- `head_sha` text
- `base_ref` text
- `installation_id` bigint nullable (GitHub App installation; the background worker authenticates with it — added by migration `0002`)
- `status` text/enum
- `github_check_run_id` bigint nullable
- `attempt` integer default 1
- `ci_deadline_at` timestamp
- `result_json` JSON nullable (findings and summary only; no full diff/prompt)
- `coverage_complete` boolean nullable
- `started_at`, `completed_at`, `created_at`, `updated_at`
- Unique key on (`repository_id`, `pull_number`, `head_sha`)

### `review_jobs`
- `id` UUID primary key
- `review_run_id` FK
- `delivery_id` nullable unique FK/reference
- `kind` text (`review`, `ci_recheck`, `manual_rerun`, `finalize_stale` — completes the check of a superseded/closed run as `cancelled`)
- `status` text/enum
- `run_at` timestamp
- `attempt` integer default 0
- `locked_by` text nullable
- `lease_until` timestamp nullable
- `last_error_code` text nullable
- `created_at`, `updated_at`

Use indexes for `(status, run_at)`, `review_run_id`, and `lease_until`.

Migration `0002` adds a partial unique index `review_jobs(review_run_id) WHERE status = 'running'`: at most one job per review run executes at a time, enforced by the database. Prisma cannot model partial indexes; it exists only in the migration SQL (`prisma migrate diff` reports no drift for it).

Claiming also takes `running` jobs whose lease has expired, and the dispatcher's next wake-up includes running leases' expiry, so work orphaned by a crash or deploy overlap is recovered without a restart.

Prisma migrations are the source of truth. Use parameterized SQL for row locking/claim operations. Avoid raw interpolation of user input.

## 14. Retry and timeout policy

- Webhook persistence: quick local DB transaction; if DB is unavailable, return a failure so the delivery is visible as failed and can be manually redelivered.
- GitHub API transient errors (429/5xx/network): bounded exponential backoff with jitter; honor rate-limit/reset headers.
- LLM transient errors: one or two bounded retries, then `Needs human review` with safe reason.
- Invalid permissions/404 for required installation resources: do not retry endlessly; surface actionable configuration error.
- Lease timeout: after process restart, stale running jobs are eligible for recovery.
- CI deadline: exactly 15 minutes from initial eligible review start. Pending/missing selected checks at the deadline finish `Needs human review`.

## 15. Observability

Log only safe metadata:

- event name/action, delivery ID, installation/repository IDs, PR number, SHA prefix, job ID, review attempt, duration, result category, safe error code.

Never log:

- raw webhook payloads, patches, file content, prompts, model output containing source code, private keys, API tokens, webhook secrets, `DATABASE_URL`.

Expose `/healthz` with a simple liveness response. Expose `/readyz` with a minimal database/config check and non-sensitive result. Do not leak stack traces or configuration values.
