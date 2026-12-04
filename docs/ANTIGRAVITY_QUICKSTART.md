# Antigravity Quick Start — What You Need to Do

The coding work is designed to be performed by Antigravity phase by phase. You should not manually write the application code. You will still need to approve agent changes and complete organization/account actions that require your or a maintainer's authorization.

## Your steps

1. Download and extract `navgurukul-pr-reviewer-antigravity-pack.zip`.
2. Open the extracted `navgurukul-pr-reviewer-antigravity-pack` folder as the workspace in Antigravity.
3. Ask Antigravity to read `AGENTS.md`, then paste **Prompt 0** from `docs/ANTIGRAVITY_PROMPTS.md`.
4. Review its plan. Then paste Prompt 1, Prompt 2, and so on, one at a time. Do not skip phases or paste all prompts in one request.
5. After each phase, check Antigravity's report: files changed, commands executed, test results, and blockers. Approve the next phase only after the current phase's checks pass.
6. On Day 1, obtain the pilot repository, base branch, exact CI check names, AI provider/model approval, and hosting decision from the NavGurukul maintainer. Record them in `DAY1_DECISIONS.md`.
7. When the agent asks for secrets, do not paste them into the chat. Enter them directly into local `.env` (never commit it) or the Render/approved host secret settings.
8. Ask the maintainer/authorized GitHub organization owner to create and install the GitHub App with the minimum permissions. You may not have authority to do this yourself.
9. Use Render Free for a best-effort demo only. Before the one-week pilot, obtain an always-on host from NavGurukul or approval for an always-on paid instance.
10. Run Prompt 10 for the final acceptance audit and handoff.

## What Antigravity should do

- Create the TypeScript application and project structure.
- Build database schema/migrations, webhook processing, diff parsing, CI inspection, job scheduling, AI adapter, outcome logic, check publishing, tests, Dockerfile, and deployment configuration.
- Keep documentation and `.env.example` in sync.
- Run format/lint/typecheck/tests/build and fix failures before declaring a phase complete.
- Produce precise setup instructions when a human permission or credential is required.

## What still requires a human/maintainer

Antigravity cannot legitimately invent or approve:

- The NavGurukul pilot repository and target branch.
- Which CI check names are authoritative.
- Permission to send private source code to an AI provider.
- A provider API key, GitHub App private key, webhook secret, or database credentials.
- Installing/uninstalling an app in an organization/repository where the user lacks admin access.
- Hosting/billing approval or organization infrastructure access.

The application can be fully implemented with `FakeReviewer` before an LLM key is supplied. A genuine AI review cannot be demonstrated until the approved provider is configured. Similarly, local tests do not prove a live GitHub App or deployed webhook works; those must be verified against a test repository and public deployment.
