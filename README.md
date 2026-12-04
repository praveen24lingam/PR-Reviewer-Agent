# NavGurukul PR Reviewer — Antigravity Build Pack

This repository pack is the implementation handoff for the 10-working-day MVP described in the NavGurukul PR Reviewer problem statement.

## Start here

1. Open this folder as the project workspace in Google Antigravity.
2. Read `AGENTS.md` and `docs/PRD.md` before asking the agent to create code.
3. Use the prompts in `docs/ANTIGRAVITY_PROMPTS.md` in order. Do not ask Antigravity to build the whole application in one giant prompt.
4. Complete `docs/DAY1_DECISIONS.md` with the NavGurukul maintainer. Do not invent repository names, branches, CI check names, model providers, or credentials.
5. Keep secrets out of Git. Copy `.env.example` to `.env` for local development and configure deployment secrets in Render's environment settings.

`.nvmrc` pins the Node.js major line to 26.

## Final MVP stack

- Node.js 26 LTS + TypeScript
- Probot for the GitHub App runtime and webhook integration
- Octokit for GitHub REST API access
- PostgreSQL (Neon is an optional free-tier development/demo database)
- Prisma for schema and migrations; use parameterized raw SQL for atomic job claiming with `FOR UPDATE SKIP LOCKED`
- A small PostgreSQL-backed jobs table and event-driven in-process dispatcher (no pg-boss, Redis, or Kafka)
- An LLM provider's official TypeScript SDK behind a `Reviewer` interface
- Zod for validating model output
- Vitest for tests
- Docker for deployment
- Render Web Service for the initial online demo; an always-on host is required for a dependable one-week pilot

## Important boundary: free demo vs reliable pilot

A Render Free web service sleeps after 15 minutes without inbound traffic and can take about a minute to wake. Render explicitly says Free instances are not for production. A sleeping service cannot guarantee that a 15-minute CI deadline or background timer will fire on time. Use Render Free for development/demo only. Before the one-week pilot, ask NavGurukul for an always-on service or obtain approval for a paid instance. Do not use keep-alive pings to work around free-tier sleep.

Neon Free has 100 compute-hours per project per month and scales to zero after inactivity. Do not add a fast polling loop. The job dispatcher must schedule one-shot timers for the next due job, recover due/expired jobs on process startup, and react to GitHub webhook events. Monitor Neon usage. For the pilot, use the database hosting arrangement approved by NavGurukul.

## What this pack does not do

It does not create GitHub, Render, Neon, or AI-provider accounts; accept organization terms; grant app permissions; or supply credentials. Those require an authorized human. Antigravity can create code, tests, Docker assets, configuration templates, and deployment instructions, but a maintainer must create/install the GitHub App and provide approved secrets and infrastructure.

## Documents

- `docs/ANTIGRAVITY_QUICKSTART.md` — exactly what you need to do to drive the Antigravity workflow

- `AGENTS.md` — permanent coding and agent instructions
- `docs/PRD.md` — product requirements and MVP scope
- `docs/ARCHITECTURE.md` — components, event flow, states, database, reliability and security
- `docs/CONTRACTS.md` — reviewer interface and JSON contracts
- `docs/IMPLEMENTATION_PLAN.md` — 10-working-day phased plan
- `docs/ACCEPTANCE_TESTS.md` — test matrix and acceptance criteria
- `docs/DEPLOYMENT_RUNBOOK.md` — setup, Render, secrets, operations, rerun and disable instructions
- `docs/DAY1_DECISIONS.md` — values to obtain from NavGurukul
- `docs/ANTIGRAVITY_PROMPTS.md` — copy/paste prompts for every build phase
- `docs/SOURCES.md` — official references checked while preparing this pack

## Suggested first Antigravity prompt

Copy Prompt 0 from `docs/ANTIGRAVITY_PROMPTS.md`. It asks the agent to read the specification, inspect the workspace, surface risks, and produce a plan before changing code.

## Local & Docker Commands

```bash
nvm use                  # Node 26 LTS (.nvmrc)
npm ci
npx prisma generate
cp .env.example .env     # Configure local PostgreSQL & test GitHub App placeholders
npx prisma migrate deploy
npm run lint
npm run typecheck
npm test                 # unit tests; PostgreSQL tests are skipped unless TEST_DATABASE_URL is set
npm run build
```

PostgreSQL integration tests (`tests/integration/database.test.ts`) need a disposable **local** database with migrations applied. They truncate the review tables and refuse non-localhost URLs:

```bash
docker run -d --rm --name ngpr-test-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ngpr_test -p 127.0.0.1:55432:5432 postgres:17-alpine
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/ngpr_test npx prisma migrate deploy
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/ngpr_test npm test
```

Health endpoints: `GET /healthz` and `GET /readyz`.
See `HANDOFF.md` for the complete maintainer handoff and acceptance status.
