# Day 1 — Decisions and External Inputs

Fill this with the NavGurukul maintainer. Values that are not known should remain `PENDING`; do not let an AI coding agent invent them.

## Pilot configuration

| Decision | Value | Owner | Status |
|---|---|---|---|
| Pilot repository (`OWNER/REPO`) | `praveen24lingam/PR-Reviewer-Agent` | Maintainer | Confirmed |
| Repository numeric ID | `PENDING` | Developer / API lookup | Open |
| Target/base branch | `main` | Maintainer | Confirmed |
| Maintainer responsible for pilot | `praveen24lingam` | NavGurukul | Confirmed |
| Selected CI check-run names (exact) | `["verify"]` | Maintainer | Confirmed |
| Are selected CI results GitHub Check Runs or legacy commit statuses? | GitHub Check Runs | Maintainer | Confirmed |
| Approved AI provider | `gemini` (`@google/genai`) | NavGurukul | Confirmed |
| Approved model name/version | `gemini-2.5-flash` | NavGurukul | Confirmed |
| Is sending private PR code to provider approved? | `YES` (for pilot repo) | NavGurukul | Confirmed |
| AI API key available through a secure secret channel? | `PENDING` | NavGurukul | Open |
| Always-on pilot hosting available? | `PENDING` | NavGurukul | Open |
| Demo host | Render Free (best-effort only) | Developer | Proposed |
| Who can install/uninstall the GitHub App? | `PENDING` | Maintainer | Open |

## GitHub App setup

Minimum candidate permissions:

- Repository permissions: Pull requests — Read-only.
- Repository permissions: Checks — Read and write.
- Contents — Read-only only if needed beyond PR patches.
- Metadata — Read (implicit).

Webhook subscriptions:

- `pull_request`
- `check_suite`
- `check_run`

Events/actions used are listed in `docs/PRD.md` and `docs/ARCHITECTURE.md`.

Do not request broader permissions unless a concrete tested requirement needs them and the maintainer approves.

## Fork feasibility spike

Before committing to the complete Check Run integration:

1. Install the test GitHub App on the base repository.
2. Open a test PR from a fork.
3. Capture the `pull_request` event head SHA and base repository metadata.
4. Use the installed App token to create a check run in the base repository for that exact head SHA.
5. Verify it appears in the PR's Checks UI and is tied to the exact reviewed SHA.
6. Record the result and any API error. Do not silently use base SHA or merge SHA as a workaround.

## Credentials — never put values in this document

Record only whether they exist and where they are configured:

- GitHub App ID: configured in deployment secrets? `YES/NO`
- GitHub App private key: configured in deployment secrets? `YES/NO`
- Webhook secret: configured in deployment secrets? `YES/NO`
- Database URL: configured in deployment secrets? `YES/NO`
- LLM API key: configured in deployment secrets? `YES/NO`

Never paste credentials into a chat or commit them to Git.

## Decision log

| Date | Decision | Reason | Approved by |
|---|---|---|---|
| 2026-12-03 | Use one Node.js + TypeScript app; no separate Python service | AI is an API integration, not model training/hosting; reduce MVP deployment and integration complexity | Project recommendation |
| 2026-12-03 | Use PostgreSQL jobs table instead of pg-boss | Avoid always-on high-frequency queue polling against a scale-to-zero free database | Project recommendation |
| 2026-12-03 | Render Free is demo-only; use always-on host for pilot | Free service sleeps and is documented as unsuitable for production | Project recommendation |
