# Official Technical References

Sources checked on **3 December 2026** while preparing this specification. Prefer these official documents over blogs when implementing provider/API details.

## Google Antigravity

- [Prompting and instructions](https://antigravity.google/docs/learn/prompting) — workspace rules, plan-first approach, explicit scope/negative constraints, runnable verification steps.
- [Rules](https://antigravity.google/docs/rules/) — workspace rules such as `AGENTS.md` / `GEMINI.md` and project-specific instructions.

## Node.js and Probot

- [Node.js Release schedule](https://github.com/nodejs/Release) — Node.js 26 is in Active LTS as of the date this pack was prepared; 24.x is in Maintenance LTS. Use a patched 26.x release and confirm installed dependency compatibility.
- [Probot: Developing an app](https://probot.github.io/docs/development/) — TypeScript scaffold (`basic-ts`), Node runtime requirements, app setup and supported server integration.
- [Probot documentation](https://probot.github.io/docs/) — framework reference.
- [actions/setup-node](https://github.com/actions/setup-node) — current GitHub Actions Node.js setup action; use its current supported major rather than copying an old workflow example.

## GitHub

- [Webhook events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads) — pull_request, check_run and check_suite event details.
- [Handling failed webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries) — GitHub does not automatically redeliver failed deliveries; webhook failures include server unavailable or response over 10 seconds.
- [Automatically redelivering failed deliveries for a GitHub App](https://docs.github.com/en/webhooks/using-webhooks/automatically-redelivering-failed-deliveries-for-a-github-app) — documented recovery script/workflow approach.
- [REST API endpoints for pull requests](https://docs.github.com/en/rest/pulls/pulls) — list changed files; endpoint returns a maximum of 3,000 files and supports pagination.
- [REST API endpoints for check runs](https://docs.github.com/en/rest/checks/runs) — create/update check runs, status/conclusion values, annotations behavior, and `rerequested` event.
- [Using the REST API to interact with checks](https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-checks) — Checks API is for GitHub Apps; check runs and check suites.
- [Building CI checks with a GitHub App](https://docs.github.com/en/apps/creating-github-apps/writing-code-for-a-github-app/building-ci-checks-with-a-github-app) — official sample for creating checks.

## Render and Neon

- [Render: Deploy for Free](https://render.com/docs/free) — Free web services sleep after 15 minutes without inbound traffic, take about one minute to wake, and Render says Free instances should not be used for production.
- [Render: Background Workers](https://render.com/docs/background-workers) — background workers are continuously running services that process queued work; consult current plan availability before adding one.
- [Neon Free plan](https://neon.com/pricing) — current plan quotas. The published free allowance includes 100 compute-hours per project/month and 1 GB storage; check the pricing page at the time of deployment because quotas can change.
- [Neon scale to zero](https://neon.com/docs/introduction/scale-to-zero) — compute auto-suspension behavior and implications for scheduling.

## Implementation caution

GitHub's Check Runs documentation notes that Check Suite discovery does not automatically detect pushes to fork branches and may return an empty `pull_requests` array. The MVP must explicitly test creating the check run for the exact fork PR head SHA in the base repository context before claiming fork support.
