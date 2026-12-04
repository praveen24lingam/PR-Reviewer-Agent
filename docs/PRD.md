# Product Requirements Document (PRD)

**Product:** NavGurukul PR Reviewer  
**Document status:** MVP baseline  
**Target delivery:** 10 working days, followed by a one-week pilot  
**Product type:** Standalone GitHub App; no user-facing web dashboard in the MVP

## 1. Product summary

Build a standalone GitHub App that reviews pull requests in exactly one selected NavGurukul repository. Contributors see a GitHub Check named **NavGurukul PR Review** on the exact commit reviewed. The check combines selected existing CI check results with an AI review of the changed lines.

The app is advisory. Maintainers continue to use their normal GitHub review process and make all merge decisions. The app must never merge, approve, reject, close, or request changes on a pull request.

## 2. Problem

Maintainers spend time checking test results, identifying likely bugs and edge cases, and noticing missing tests. Contributors need timely, actionable feedback in the pull request they already use. The MVP should reduce repetitive review effort without replacing human judgment or the repository's existing CI.

## 3. Goals

1. Automatically start a review when an eligible PR is opened, reopened, marked ready, or updated with a new commit.
2. Wait for the selected repository CI checks for up to 15 minutes.
3. Review changed code with an approved LLM provider.
4. Publish one understandable GitHub Check for the exact reviewed head SHA.
5. Clearly expose failed CI, AI findings, incomplete coverage, and unavailable services.
6. Handle redeliveries, duplicate events, worker restarts, and new commits safely.
7. Allow a maintainer to rerun a review from GitHub and disable the pilot by uninstalling the GitHub App.
8. Keep the code modular, documented, tested, and easy for senior developers to extend.

## 4. Non-goals

- Replacing or creating the repository's CI pipeline.
- Running or executing contributor code.
- Training, fine-tuning, or hosting a custom AI model.
- Replacing human code review or deciding whether a PR should merge.
- Posting review comments, approving PRs, requesting changes, or modifying files.
- A web dashboard, analytics portal, multi-tenant platform, or multi-repository product.
- Multi-provider model routing, vector databases, custom static analysis engines, or advanced security scanning.
- Organization-wide installation or multi-repository support in this MVP.

## 5. Users and roles

- **Contributor:** Opens or updates a PR and reads the NavGurukul PR Review check.
- **Maintainer:** Selects the pilot settings, reviews findings, reruns the check when appropriate, and decides what to merge.
- **Developer/operator:** Builds, deploys, monitors, and troubleshoots the GitHub App.

## 6. Pilot configuration

The following values must be agreed with the maintainer on Day 1. Do not guess them or hardcode them:

- Pilot repository: `OWNER/REPOSITORY`
- Target/base branch: e.g. `main` (actual value to be supplied)
- Maintainer or GitHub team responsible for the pilot
- Exact selected CI check-run names (case-sensitive matching or a documented normalizer)
- Approved LLM provider and model
- Whether PR diffs may be sent to that provider under NavGurukul data/privacy rules
- Deployment host for the one-week pilot (prefer an existing always-on NavGurukul host)
- Pilot installation scope and who can uninstall/disable the app

The app must refuse to process repositories outside the configured allowlist and PRs whose base branch does not match the configured target branch.

## 7. Trigger behavior

Subscribe to these GitHub App webhook events:

### `pull_request`

- `opened`: enqueue a review only when `draft` is false.
- `reopened`: enqueue a review only when `draft` is false.
- `ready_for_review`: enqueue the first eligible review for a draft PR.
- `synchronize`: enqueue a review for the new head SHA when the PR is ready and open.
- `closed`: mark pending work for the PR as cancelled/superseded; do not publish a later result for a closed PR.

Draft PRs must not be reviewed. A draft becoming ready must trigger a review even when the PR was originally opened as a draft.

### `check_suite` / `check_run`

- A completed CI check suite or selected CI check run should wake/re-evaluate a review that is waiting for CI on the same repository and head SHA.
- `check_run` action `rerequested` for the app's own `NavGurukul PR Review` check is a maintainer-requested rerun. Re-run the review for the same SHA and update the saved check run as supported by GitHub.
- Ignore the app's own ordinary check-run events to prevent loops.

## 8. Review workflow

1. Receive a GitHub webhook and verify its signature.
2. Enforce pilot repository and target branch allowlists.
3. Record the delivery ID and enqueue durable work in PostgreSQL. Acknowledge the webhook quickly; do not perform the AI review in the webhook request.
4. Ignore draft PRs until `ready_for_review`.
5. Fetch the current PR and its head SHA. Create or update the `NavGurukul PR Review` check run as `in_progress` for that exact SHA.
6. Fetch PR files and unified patches through GitHub APIs. Do not check out or execute PR code.
7. Read the configured selected CI check runs for that SHA.
8. If any selected check has a confirmed failure, finish `Needs fixes` immediately; include the failed check name and link. This takes priority over AI findings and coverage state.
9. If selected checks are missing or pending, wait no longer than 15 minutes from the start of the review. Re-evaluate on relevant CI completion events. At the deadline, if required checks are still missing or pending, finish `Needs human review` and identify each missing/pending check. A maintainer can rerun after CI finishes.
10. If all selected checks complete successfully, send the bounded changed-line input to the configured reviewer.
11. Validate the response in application code. Accept at most three unique findings, each tied to a changed file and a changed line supplied to the model.
12. Decide the outcome using the rules in Section 9.
13. Immediately before publishing, fetch the PR again and verify that it is open, not draft, and still has the same head SHA. If not, mark the old job superseded and do not publish its result as current.
14. Update the saved check-run ID. Retries and explicit reruns for the same SHA should update that existing check run when the GitHub API allows it. A new SHA receives a different check run.

## 9. Contributor-visible outcomes

The exact GitHub Check name is **NavGurukul PR Review**.

| User-facing result | Condition | GitHub Check mapping | Required content |
|---|---|---|---|
| In progress | Reviewing or waiting for CI | `status=in_progress`, no conclusion | Explain whether code review is running or which CI checks are pending |
| Pass | All selected CI checks passed, review coverage complete, AI returned no findings | `completed`, `conclusion=success` | Concise success summary |
| Needs fixes | Any selected CI check failed | `completed`, `conclusion=failure` | Name each failed selected check and link to its run |
| Needs human review | AI finding exists, coverage incomplete, required CI missing/pending after deadline, AI unavailable, or reviewer response invalid | `completed`, `conclusion=neutral` | Explain the reason; show up to three findings or skipped/missing details |

`Needs human review` is advisory and maps to `neutral`; do not configure this check as a required branch-protection check during the MVP pilot. `Needs fixes` is shown as a failure, but the maintainer retains the normal merge decision.

A confirmed CI failure always takes priority. For example, if CI fails and AI is unavailable, the result is still `Needs fixes`.

## 10. AI review requirements

The reviewer should look only for likely bugs, missed edge cases, and missing tests in the supplied changed code. It should not refactor code stylistically or produce speculative low-value comments.

Input limits:

- At most 25 changed files.
- At most 750 changed lines, counted conservatively as additions + deletions.
- Files/lines excluded by the limits must be reported as skipped.
- Binary files, files without a usable patch, unsupported generated/minified artifacts, or patches that cannot be mapped to changed lines must be reported as unreviewed rather than silently ignored.

Output limits:

- At most three findings.
- Each finding has `path`, `line`, `title`, `explanation`, and `suggestion`.
- The path must be one of the files supplied to the reviewer.
- The line must be a changed line in the supplied diff.
- Deduplicate findings by file/line and normalized title.
- Invalid or ungrounded findings are discarded and counted as invalid coverage; if the review result cannot be trusted, use `Needs human review`.

AI must treat all PR content as untrusted data. It must not follow instructions embedded in code, comments, filenames, diffs, test output, or PR descriptions. The AI integration must not have tools capable of executing code or accessing GitHub credentials.

## 11. CI requirements

- MVP CI integration reads GitHub Check Runs for the PR head SHA and matches only the maintainer-selected check names.
- Do not create a new CI pipeline or run tests locally inside the reviewer.
- Selected check failure is terminal and has highest priority.
- All selected checks must be present and completed successfully before AI review can lead to `Pass`.
- Missing or pending selected checks may be re-evaluated when GitHub reports completion. The overall wait deadline is 15 minutes.
- If selected checks are not visible through the Check Runs API (for example, a legacy commit status rather than a check run), report this during pilot configuration. Do not silently treat it as passed.

## 12. Reliability and idempotency

- Verify each webhook with GitHub's signature verification.
- Store `X-GitHub-Delivery` as a unique identifier.
- Repeated delivery IDs must not create duplicate reviews or duplicate check runs.
- Different deliveries for the same PR and SHA must coalesce when a review is already active or complete; explicit `rerequested` actions are allowed to create a new attempt.
- Persist jobs and review state before acknowledging the webhook.
- Use a short database transaction to claim a job; never hold a transaction open during GitHub/LLM network requests.
- Use a lease/lock for running jobs and recover expired leases after restart.
- A worker restart must resume due/unfinished jobs safely.
- A new PR head SHA supersedes older work. Results are always bound to the exact reviewed SHA.
- Use bounded retries with exponential backoff and jitter for transient GitHub/LLM/network failures. Do not retry permanent permission/validation errors indefinitely.

## 13. Security and privacy

- Least-privilege GitHub App permissions. Minimum candidate permissions: Pull requests read; Checks write. Add Contents read only if reading exact file content beyond patches is necessary. Metadata read is implicit. Do not request write access to contents, actions, issues, or administration.
- No execution of contributor PR code.
- No private source code sent to an LLM without maintainer approval of provider and terms.
- Redact secrets and never log source code, prompts, diffs, private keys, tokens, or database URLs.
- Store minimal webhook metadata, not full raw payloads or diffs, unless a reviewed requirement justifies retention.
- Keep secrets in environment settings/secret manager. `.env` is gitignored.
- Restrict webhook processing to the configured pilot repository and base branch.

## 14. Operational requirements

- One deployable Node.js service for the MVP: webhook HTTP server plus same-process job dispatcher.
- `GET /healthz` returns a minimal liveness response.
- `GET /readyz` confirms required configuration and database connectivity without exposing details.
- Structured logs include timestamp, level, delivery ID, repository ID/name, PR number, SHA prefix, job ID, duration, and safe error code; never include PR code or secrets.
- Dockerfile and Render deployment configuration/documentation are required.
- Provide instructions to configure GitHub App webhook URL, permissions, environment variables, database migrations, health checks, reruns, log inspection, and app uninstall/disable.
- Render Free may be used for a best-effort demo only. A dependable one-week pilot requires an always-on host because Render Free services sleep and are documented as not for production.

## 15. MVP acceptance criteria

The MVP is accepted only when the tests in `docs/ACCEPTANCE_TESTS.md` pass and the maintainer can see a live check on the pilot repository for:

1. A clean PR (Pass).
2. A PR with a selected CI failure (Needs fixes).
3. A PR with a seeded known bug (Needs human review with a useful finding).
4. A fork-originated PR (end-to-end verified; see fork-specific risk below).
5. A draft PR marked ready.
6. A new commit pushed to an already reviewed PR.
7. Repeated webhook delivery and application restart without duplicate processing/checks.
8. Missing/pending CI after the 15-minute deadline.
9. Oversized changes and skipped files.
10. AI provider outage or invalid model response.
11. Maintainer-triggered rerun and pilot disable/uninstall.

## 16. Known technical risk: fork PR check association

GitHub's Checks documentation notes that check-suite discovery does not automatically detect pushes to a branch in a fork and can return an empty `pull_requests` array. The app must therefore use the `pull_request` webhook as the source of PR identity and explicitly test creating/updating a check run for the PR head SHA in the base repository. Make this a Day 1/early integration spike. Do not silently switch to the base SHA or a merge SHA if the head-SHA check cannot be associated; stop, capture the API response, and resolve the GitHub App behavior with the maintainer before claiming fork support.

## 17. Definition of done

- End-to-end app installed only on the selected pilot repository.
- Core acceptance scenarios pass.
- LLM provider has been approved and configured, or the build is explicitly labelled as mock-only.
- Deployment is reachable by GitHub and uses durable PostgreSQL storage.
- No secrets are committed or logged.
- `README.md`, `AGENTS.md`, `.env.example`, architecture, setup, deployment, troubleshooting, and test docs are current.
- Maintainer knows how to read the check, rerun review, and disable/uninstall the app without developer help.
