# Implementation Review & Architecture Plan — NavGurukul PR Reviewer

**Status:** Pre-implementation architectural review (no application code generated yet)  
**Target Delivery:** 10 working days + 1-week pilot  
**Reviewed Documents:** `AGENTS.md`, `README.md`, `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/ANTIGRAVITY_PROMPTS.md`

---

## 1. Architecture Assessment

The proposed architecture is well-scoped for a 10-day MVP and a single-repository pilot:

- **Runtime & Stack:** A single **Node.js 26 LTS + TypeScript (strict mode)** deployable service using **Probot** (GitHub App lifecycle and webhook signature verification) and **Octokit** (GitHub REST APIs), backed by **PostgreSQL + Prisma**. Avoiding Redis, pg-boss, Kafka, Python/FastAPI, and a separate frontend eliminates operational overhead and keeps the system maintainable by a small team.
- **Webhook Intake & Signature Verification:** Probot handles HMAC webhook signature verification natively. Webhook handlers remain fast (< 10s GitHub limit) by validating the pilot allowlist, persisting `webhook_deliveries`, upserting `review_runs`, inserting `review_jobs`, and scheduling the in-process dispatcher before returning HTTP 200.
- **PostgreSQL Job Queue & CI Waiting:** Using a `review_jobs` table with parameterized `SELECT ... FOR UPDATE SKIP LOCKED` in short transactions, combined with a **one-shot in-process `setTimeout`** for the next `run_at`, avoids continuous polling (respecting Neon Free auto-suspend) while providing lease-based concurrency safety and startup recovery.
- **15-Minute CI Wait Mechanism:** Persisting `ci_deadline_at` (15 minutes from initial eligible review start) and waking waiting jobs on `check_suite.completed` / `check_run.completed` events cleanly handles both fast CI and timeout fallback (`Needs human review`).
- **AI Reviewer Boundary & Validation:** Isolating AI behind `Reviewer` (`FakeReviewer` first, `LlmReviewer` only after provider/model/data approval) decouples GitHub orchestration from model vendors. Enforcing **Zod schema validation + semantic path/changed-line verification + deduplication + max 3 findings** in application code prevents hallucinated file/line references from reaching GitHub.
- **GitHub Checks API & Stale Commit Protection:** Publishing a single check named **`NavGurukul PR Review`** with Markdown output (no annotations, avoiding stale appended entries on reruns), persisting `github_check_run_id` for same-SHA updates/reruns, and re-fetching the PR immediately before publishing (`open && !draft && head_sha === reviewed_sha`) prevents race conditions and stale results.
- **Security Posture:** Contributor PR code is never checked out, installed, or executed; only bounded unified patches from GitHub APIs are inspected. Secrets and source code/diffs/prompts are redacted from logs and health endpoints.

---

## 2. Identified Risks and Missing Requirements

### A. Missing Specification Documents
Seven documents referenced in the project layout and prompts are **not present** in `docs/`:
1. `docs/CONTRACTS.md` — Exact `ReviewInput`, `ReviewResult`, `Finding` schemas and outcome-precedence edge cases. *(Baseline contracts are defined in Section 5 below from `PRD.md` and `ARCHITECTURE.md` until supplied.)*
2. `docs/ACCEPTANCE_TESTS.md` — Formal acceptance test IDs and pass/fail criteria. *(Mapped from `PRD.md` Section 15 until supplied.)*
3. `docs/DAY1_DECISIONS.md` — Maintainer-approved pilot configuration values. *(Tracked as `PENDING` placeholders in Section 8.)*
4. `docs/IMPLEMENTATION_PLAN.md` — Superseded/covered by this `IMPLEMENTATION_REVIEW.md` until the original file is added.
5. `docs/DEPLOYMENT_RUNBOOK.md` — Operational runbook for Render/host setup, migrations, manual webhook redelivery, reruns, and uninstall.
6. `docs/ANTIGRAVITY_QUICKSTART.md` — Quickstart guide.
7. `docs/SOURCES.md` — Reference links.

### B. Technical & Operational Risks

| Risk | Severity | Impact & Mitigation |
|---|---|---|
| **Fork PR Check Run association** | **High** | GitHub warns that fork branch pushes are not auto-discovered by `check_suite` and `pull_requests` may be empty. **Mitigation:** Use `pull_request` events as PR identity; run an early live spike in Phase 3 to verify Check Run creation on the exact fork head SHA in the base repo. Never silently fall back to base/merge SHA. |
| **Render Free instance sleeping** | **High (Pilot)** | Render Free spins down on inactivity, so in-process `setTimeout` timers will not fire for the 15-minute CI timeout. **Mitigation:** Treat Render Free as **demo-only**; require an always-on NavGurukul host (or paid instance) for the 1-week pilot. Do not add keep-alive pings. |
| **Node.js 26 LTS ecosystem compatibility** | **Medium** | Probot, Prisma, or Octokit transitive dependencies may have Node 26 issues. **Mitigation:** Verify install, lockfile, lint, test, and build on Node 26 in Phase 1 CI. Report blockers with evidence rather than silently downgrading. |
| **Legacy Commit Statuses vs. Check Runs** | **Medium** | `ci-checks.ts` reads the GitHub Check Runs API. If the pilot repo uses legacy Commit Statuses, selected checks will appear `missing`. **Mitigation:** Verify CI check types on Day 1; do not silently treat missing checks as passed. |
| **GitHub 10s webhook timeout & no auto-retry** | **Medium** | Slow DB or network work in webhook handlers causes failed deliveries that GitHub does not auto-redeliver. **Mitigation:** Keep webhook handlers strictly DB-only and document manual redelivery in the runbook. |
| **LLM approval & data privacy** | **Medium** | Sending private repo diffs to an unapproved LLM violates security rules. **Mitigation:** Default to `FakeReviewer` until provider, model, data-handling terms, and key are approved. |

---

## 3. Final Module Breakdown

Aligned with `docs/ARCHITECTURE.md` and `AGENTS.md`:

```text
src/
├── index.ts                      # Entrypoint: load/validate env, init DB, start Probot + recovery
├── app.ts                        # Probot app registration, webhook routing, /healthz & /readyz
├── config/
│   ├── env.ts                    # Zod-validated environment config (fail-fast, safe error messages)
│   └── pilot-config.ts           # Pilot repo, target branch, selected CI checks, 25/750/3/15m limits
├── database/
│   └── prisma.ts                 # Prisma client lifecycle & connectivity check for /readyz
├── observability/
│   ├── logger.ts                 # Structured JSON logger with secret/code/diff/URL redaction
│   └── health.ts                 # /healthz (liveness) and /readyz (DB + config readiness, no leaks)
├── github/
│   ├── client.ts                 # Installation-scoped Octokit wrapper with timeouts & rate-limit handling
│   ├── event-filters.ts          # Pilot repo, target branch, draft, and self-event loop guards
│   ├── pull-requests.ts          # Fetch PR state/draft/head_sha and paginated PR files
│   ├── ci-checks.ts              # Fetch Check Runs for head_sha & normalize selected checks
│   └── check-runs.ts             # Create/update "NavGurukul PR Review" Check Run (Markdown only)
├── webhooks/
│   ├── delivery-store.ts         # X-GitHub-Delivery idempotency persistence
│   ├── pull-request.ts           # opened, reopened, ready_for_review, synchronize, closed
│   ├── check-suite.ts            # completed -> wake waiting review jobs
│   └── check-run.ts              # completed (CI wake-up) & rerequested (manual rerun)
├── jobs/
│   ├── job-repository.ts         # Atomic claim via parameterized SELECT ... FOR UPDATE SKIP LOCKED
│   ├── dispatcher.ts             # One-shot setTimeout scheduler for next run_at (no polling loop)
│   ├── processor.ts              # Lease acquisition, execution, bounded exponential backoff + jitter
│   └── recovery.ts               # Startup recovery of due jobs and expired running leases
├── diff/
│   ├── parse-patch.ts            # Unified diff parser -> exact new-side changed line numbers
│   └── budget.ts                 # Deterministic 25-file / 750-line budget & skipped-file tracking
├── reviewer/
│   ├── reviewer.interface.ts     # Reviewer interface (review(input): Promise<ReviewResult>)
│   ├── schemas.ts                # Strict Zod schemas for ReviewInput, ReviewResult, Finding
│   ├── validate-findings.ts      # Semantic path + changedNewLines check, dedupe, max-3 cap
│   ├── fake-reviewer.ts          # Deterministic fixtures (clean, findings, invalid, unavailable)
│   ├── prompt.ts                 # Untrusted-data-safe prompt builder (bugs/edge cases/tests only)
│   └── llm-reviewer.ts           # Official SDK adapter (implemented/enabled only after Day 1 approval)
├── services/
│   ├── outcome.ts                # Pure outcome precedence engine (Needs fixes > Needs human review > Pass)
│   ├── review-orchestrator.ts    # Coordinates CI inspection, 15m wait, diff budget, and Reviewer
│   └── publish-result.ts         # Pre-publish PR freshness guard + Check Run update
└── utils/
    ├── errors.ts                 # Typed transient vs. permanent error classification
    └── retry.ts                  # Bounded exponential backoff with jitter
prisma/
├── schema.prisma
└── migrations/
tests/
├── fixtures/                     # Deterministic webhook payloads, diffs, and FakeReviewer fixtures
├── unit/
└── integration/
```

---

## 4. Database Design

PostgreSQL managed by Prisma migrations (`prisma/schema.prisma`), with parameterized raw SQL reserved for atomic job claiming.

### Tables

1. **`webhook_deliveries`**
   - `id` (`UUID`, PK)
   - `delivery_id` (`TEXT`, `UNIQUE` — `X-GitHub-Delivery`)
   - `event_name` (`TEXT`)
   - `action` (`TEXT`, nullable)
   - `repository_id` (`BIGINT`, nullable)
   - `pull_number` (`INTEGER`, nullable)
   - `head_sha` (`TEXT`, nullable)
   - `received_at` (`TIMESTAMPTZ`, default `now()`)
   - `outcome` (`TEXT` — `accepted` | `ignored` | `duplicate` | `rejected`)
   - *Constraint:* Do not store raw webhook payloads or diffs.

2. **`review_runs`**
   - `id` (`UUID`, PK)
   - `repository_id` (`BIGINT`)
   - `repository_full_name` (`TEXT`)
   - `pull_number` (`INTEGER`)
   - `head_sha` (`TEXT`)
   - `base_ref` (`TEXT`)
   - `status` (`TEXT` — `queued` | `waiting_for_ci` | `reviewing` | `completed` | `superseded` | `cancelled` | `failed`)
   - `github_check_run_id` (`BIGINT`, nullable)
   - `attempt` (`INTEGER`, default `1`)
   - `ci_deadline_at` (`TIMESTAMPTZ`) — set to `started_at + 15 minutes`
   - `result_json` (`JSONB`, nullable — findings/summary/outcome metadata only; no diffs/prompts)
   - `coverage_complete` (`BOOLEAN`, nullable)
   - `started_at`, `completed_at`, `created_at`, `updated_at` (`TIMESTAMPTZ`)
   - **Unique Constraint:** `(repository_id, pull_number, head_sha)`

3. **`review_jobs`**
   - `id` (`UUID`, PK)
   - `review_run_id` (`UUID`, FK -> `review_runs.id`)
   - `delivery_id` (`TEXT`, nullable, `UNIQUE`, FK/reference -> `webhook_deliveries.delivery_id`)
   - `kind` (`TEXT` — `review` | `ci_recheck` | `manual_rerun`)
   - `status` (`TEXT` — `pending` | `running` | `completed` | `retry_wait` | `dead` | `cancelled`)
   - `run_at` (`TIMESTAMPTZ`)
   - `attempt` (`INTEGER`, default `0`)
   - `locked_by` (`TEXT`, nullable)
   - `lease_until` (`TIMESTAMPTZ`, nullable)
   - `last_error_code` (`TEXT`, nullable)
   - `created_at`, `updated_at` (`TIMESTAMPTZ`)
   - **Indexes:** `(status, run_at)`, `(review_run_id)`, `(lease_until)`

### Atomic Job Claim Pattern
Executed inside a short Prisma `$transaction` (released **before** any GitHub or LLM network call):
```sql
SELECT id FROM review_jobs
WHERE status IN ('pending', 'retry_wait') AND run_at <= NOW()
ORDER BY run_at ASC
FOR UPDATE SKIP LOCKED
LIMIT 1;
```
Followed by updating `status = 'running'`, `locked_by = $workerId`, `lease_until = NOW() + interval '2 minutes'`, `attempt = attempt + 1`.

---

## 5. API and Module Contracts

### HTTP Endpoints
- `POST /api/github/webhooks` — Handled by Probot with signature verification.
- `GET /healthz` — Returns `200 { "status": "ok" }` (minimal liveness; no env/stack/secret exposure).
- `GET /readyz` — Validates required config and runs `SELECT 1` via Prisma; returns `200 { "status": "ready" }` or `503 { "status": "not_ready" }` without leaking details.

### Core TypeScript & Zod Contracts *(baseline until `docs/CONTRACTS.md` is supplied)*

```ts
export interface ChangedFileInput {
  path: string;
  previousPath?: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  patch: string;
  changedNewLines: number[]; // exact new-side line numbers from unified diff
}

export interface ReviewInput {
  repositoryFullName: string;
  pullNumber: number;
  headSha: string;
  files: ChangedFileInput[];
  skippedFiles: Array<{ path: string; reason: string }>;
}

export interface Finding {
  path: string;
  line: number;
  title: string;
  explanation: string;
  suggestion: string;
}

export interface ReviewResult {
  status: 'ok' | 'unavailable' | 'invalid';
  findings: Finding[]; // validated: <= 3, unique, path in files, line in changedNewLines
  errorCode?: string;
}

export interface Reviewer {
  review(input: ReviewInput): Promise<ReviewResult>;
}
```

### Outcome Precedence & GitHub Check Mapping (`NavGurukul PR Review`)

| Precedence | Condition | User-Facing Result | GitHub `status` | GitHub `conclusion` |
|---|---|---|---|---|
| 1 (Highest) | Any selected CI check is `failed` (`failure` / `timed_out`) | **Needs fixes** | `completed` | `failure` |
| 2 | Selected CI checks `pending` or `missing` **before** 15m deadline | **In progress** | `in_progress` | *(none)* |
| 3 | Selected CI `missing`/`pending` at 15m deadline, or `unexpected` conclusion (`action_required`, `cancelled`, `neutral`, `skipped`), or AI `unavailable`/`invalid`, or `coverage_complete === false`, or `findings.length > 0` | **Needs human review** | `completed` | `neutral` |
| 4 (Lowest) | All selected CI checks `passed` (`success`) AND `coverage_complete === true` AND AI `status === 'ok'` AND `findings.length === 0` | **Pass** | `completed` | `success` |

---

## 6. Implementation Sequence

Follows Phases 1–10 in `docs/ANTIGRAVITY_PROMPTS.md` strictly, one phase at a time:

1. **Phase 1 — Scaffold & Engineering Foundation:** Node 26 LTS, strict TS, Probot + Octokit scaffold, Zod env validation, ESLint/Prettier/Vitest, `/healthz` & `/readyz`, GitHub Actions CI.
2. **Phase 2 — Database & Webhook Intake:** Prisma schema + initial migration, `X-GitHub-Delivery` deduplication, pilot repo/branch allowlist, `pull_request` intake (`opened`, `reopened`, `ready_for_review`, `synchronize`, `closed`), draft filtering.
3. **Phase 3 — GitHub PR Files, Diff Parser & CI Checks:** Paginated PR files, unified diff `changedNewLines` parser, 25-file/750-line budget, `SELECTED_CI_CHECKS_JSON` matching, `check_suite`/`check_run` wake-up hooks, **early live Fork PR Check Run spike**.
4. **Phase 4 — Durable Job Dispatcher & 15-Min CI Deadline:** `FOR UPDATE SKIP LOCKED` claim, lease/lock, one-shot `setTimeout` dispatcher, startup recovery, 15-minute `ci_deadline_at`, bounded exponential backoff with jitter, PR close/new-SHA cancellation.
5. **Phase 5 — Reviewer Interface & `FakeReviewer`:** `Reviewer` contract, Zod schemas, semantic path/line validator, deduplication, max-3 cap, deterministic `FakeReviewer` fixtures, orchestrator DI.
6. **Phase 6 — Approved LLM Integration:** Inspect `DAY1_DECISIONS.md`; if still `PENDING`, implement provider-neutral prompt builder + mocked adapter tests only. Once approved, implement `LlmReviewer` with official SDK, timeout, size bounds, and no tools.
7. **Phase 7 — Outcome Engine & GitHub Checks API:** Pure outcome precedence engine, `NavGurukul PR Review` create/update, Markdown links (no annotations), pre-publish PR freshness guard, `check_run.rerequested` manual rerun.
8. **Phase 8 — Security, Fork & Reliability Audit:** End-to-end audit of signatures, allowlists, fork safety, stale-SHA races, leases, rate limits, secret redaction, and `npm audit`.
9. **Phase 9 — Docker & Render Packaging:** Multi-stage Node 26 Dockerfile (non-root), `.dockerignore`, Prisma deploy migration step, Render demo template (explicitly marked demo-only; always-on host recommended for pilot).
10. **Phase 10 — Final Acceptance & Maintainer Handoff:** Full test/lint/build/Docker run, acceptance matrix (`PASS`/`FAIL`/`BLOCKED`/`NOT RUN`), secret scan, and maintainer handoff docs.

---

## 7. Testing Strategy

- **Unit Tests (Vitest, deterministic fixtures, no network/secrets):**
  - Config validation (missing/invalid env vars fail safely).
  - Event filters (wrong repo, wrong base branch, draft PR, self check-run loop prevention).
  - Unified diff parser (added, modified, deleted, renamed files, missing patch, binary files).
  - Budget enforcement (> 25 files, > 750 lines, exact skipped-file reporting).
  - CI check normalization (`success`, `failure`, `timed_out`, `action_required`, `cancelled`, `neutral`, `skipped`, `pending`, `missing`).
  - Outcome precedence matrix (especially CI failure overriding AI unavailability).
  - Zod + semantic finding validation (hallucinated path, unchanged line, > 3 findings, duplicate findings).
  - Logger redaction (tokens, keys, `DATABASE_URL`, patches/prompts stripped).
- **Integration Tests (Local test PostgreSQL + `FakeReviewer` + Probot webhook fixtures):**
  - Webhook signature verification (valid vs. invalid signature).
  - `X-GitHub-Delivery` duplicate rejection and same-SHA coalescing.
  - Concurrent `SKIP LOCKED` job claiming (two claimers, one winner), expired lease recovery, restart recovery.
  - 15-minute CI deadline expiration vs. early CI completion wake-up.
  - Stale SHA pre-publish guard (PR closed or new commit pushed mid-review).
  - `check_run.rerequested` updating saved `github_check_run_id`.
- **Live Integration Spikes (when test GitHub App & DB are available):**
  - Fork PR Check Run attachment on exact `head_sha` in base repository.
  - Real `LlmReviewer` call (only after Day 1 provider/data approval).

---

## 8. External Dependencies and Credentials Required

All external values must be provided by the NavGurukul maintainer (never hardcoded or pasted into chat; configured directly in environment/dashboard):

| Dependency / Decision | Placeholder / Env Var | Status |
|---|---|---|
| Pilot repository | `PILOT_REPOSITORY=OWNER/REPOSITORY` | **PENDING (Day 1)** |
| Target base branch | `PILOT_TARGET_BRANCH=main` | **PENDING (Day 1)** |
| Selected CI check-run names | `SELECTED_CI_CHECKS_JSON=["..."]` | **PENDING (Day 1)** |
| Approved LLM provider & model | `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY` | **PENDING (Day 1)** |
| Source-code-to-LLM privacy sign-off | Maintainer approval in `DAY1_DECISIONS.md` | **PENDING (Day 1)** |
| GitHub App credentials | `APP_ID`, `WEBHOOK_SECRET`, `PRIVATE_KEY` | **PENDING (Test/Pilot App)** |
| PostgreSQL database | `DATABASE_URL` | **PENDING (Local Docker / Neon / Host)** |
| Always-on pilot hosting | Render (demo) / NavGurukul host (pilot) | **PENDING (Day 1)** |

---

## 9. Day-Wise Implementation Schedule (10 Working Days)

| Day | Focus | Phases |
|---|---|---|
| **Day 1** | Confirm Day 1 decisions (or lock placeholders); scaffold Node 26 + TypeScript + Probot + Zod env + CI + health endpoints | Phase 1 |
| **Day 2** | Prisma schema + initial migration, webhook signature verification, delivery deduplication, `pull_request` intake | Phase 2 |
| **Day 3** | Octokit PR metadata/files pagination, unified diff parser, 25/750 budget, CI check-run inspection | Phase 3 |
| **Day 4** | Live Fork PR Check Run spike; `review_jobs` `SKIP LOCKED` repository & lease logic | Phase 3 spike + Phase 4 |
| **Day 5** | One-shot timer dispatcher, startup recovery, CI completion wake-up, 15-min deadline, retry/backoff | Phase 4 |
| **Day 6** | `Reviewer` interface, Zod schemas, `FakeReviewer` fixtures, semantic path/line validator, orchestrator DI | Phase 5 |
| **Day 7** | Prompt builder + `LlmReviewer` adapter (live if approved, mocked adapter if Day 1 approval still pending) | Phase 6 |
| **Day 8** | Outcome decision engine, GitHub Checks API create/update, pre-publish freshness guard, `rerequested` rerun | Phase 7 |
| **Day 9** | Security, fork, idempotency, redaction, and reliability hardening audit + gap tests | Phase 8 |
| **Day 10** | Dockerfile, Render demo config, runbook sync, full acceptance matrix & maintainer handoff | Phase 9 & 10 |

---

## 10. Definition of Done for Every Phase

**Universal Gate (required at the end of every phase):**
- `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` all executed and passing.
- No secrets, real repo names, or unapproved services/dependencies added.
- Changed files, exact commands run, results, and blockers reported.

**Phase-Specific Gates:**
- **Phase 1:** `.nvmrc` (`26`), CI workflow, `/healthz`, `/readyz`, Zod env validation, and `.env.example` verified.
- **Phase 2:** Prisma migration applied to local test DB; tests pass for signature verification, allowlists, drafts, duplicate `delivery_id`, same-SHA coalescing, and new-SHA superseding.
- **Phase 3:** Diff/budget/CI unit tests pass; live fork PR Check Run spike result captured and reported.
- **Phase 4:** Concurrency/lease/recovery/15m-deadline/retry tests pass; no polling loop; transactions never held open across network calls.
- **Phase 5:** Full end-to-end local flow passes with `FakeReviewer`; tests prove hallucinated paths/lines cannot reach output.
- **Phase 6:** Mocked SDK tests pass (success, finding, malformed JSON, timeout, rate limit, prompt injection, hallucinated line); clearly labelled mock-only if Day 1 LLM approval is pending.
- **Phase 7:** All 3 final outcomes (`success`, `failure`, `neutral`), pre-publish stale-SHA guard, and `rerequested` same-check-run update verified by tests.
- **Phase 8:** Security/reliability audit report produced; `npm audit` reviewed; all identified gaps tested.
- **Phase 9:** Multi-stage Node 26 Docker image builds cleanly; Render Free marked demo-only; human deployment checklist complete.
- **Phase 10:** All acceptance items marked `PASS`/`FAIL`/`BLOCKED`/`NOT RUN` honestly; tree scanned for secrets; maintainer handoff complete.
