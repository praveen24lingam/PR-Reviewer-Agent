<div align="center">

<a href="https://pr-reviewer-agent-i3su.onrender.com/dashboard">
  <img src="docs/assets/hero-banner.svg" alt="ReviewPilot Animated Hero Banner" />
</a>

<br />

<a href="https://github.com/praveen24lingam/PR-Reviewer-Agent">
  <img src="https://readme-typing-svg.demolab.com?font=Space+Grotesk&weight=600&size=20&duration=3000&pause=900&color=7DD3FC&center=true&vCenter=true&width=680&height=36&lines=Waits+for+CI+before+spending+LLM+tokens...;Grounds+every+finding+to+real+changed+diff+lines...;Learns+from+human+review+comments+via+RAG...;Alerts+PR+authors+%26+maintainers+on+Slack+automatically!" alt="ReviewPilot Live Capabilities" />
</a>

<br />

[![CI](https://img.shields.io/github/actions/workflow/status/praveen24lingam/PR-Reviewer-Agent/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI%20Build)](https://github.com/praveen24lingam/PR-Reviewer-Agent/actions)
[![Last Commit](https://img.shields.io/github/last-commit/praveen24lingam/PR-Reviewer-Agent?style=flat-square&logo=git&logoColor=white&color=8B5CF6)](https://github.com/praveen24lingam/PR-Reviewer-Agent/commits/main)
[![GitHub Stars](https://img.shields.io/github/stars/praveen24lingam/PR-Reviewer-Agent?style=flat-square&logo=github&color=F59E0B)](https://github.com/praveen24lingam/PR-Reviewer-Agent/stargazers)
[![Node 26](https://img.shields.io/badge/Node.js-26_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white)](.nvmrc)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Prisma](https://img.shields.io/badge/Prisma-PostgreSQL-2D3748?style=flat-square&logo=prisma&logoColor=white)](prisma/schema.prisma)

**[Live Dashboard](https://pr-reviewer-agent-i3su.onrender.com/dashboard)** · **[Health Probe](https://pr-reviewer-agent-i3su.onrender.com/healthz)** · **[Architecture](docs/ARCHITECTURE.md)** · **[Report Bug](https://github.com/praveen24lingam/PR-Reviewer-Agent/issues)**

</div>

---

## Live Operations Dashboard

> Real-time dark UI at `GET /dashboard` — tracks every PR run, CI gate status, AI findings, and contributor clean-pass leaderboard.

<div align="center">
  <a href="https://pr-reviewer-agent-i3su.onrender.com/dashboard">
    <img src="docs/assets/dashboard-preview.png" alt="ReviewPilot Live Operations Dashboard Screenshot" width="100%" />
  </a>
</div>

---

## Animated Review & Self-Learning Pipeline

<div align="center">
  <img src="docs/assets/pipeline-flow.svg" alt="ReviewPilot Animated Pipeline Flow" />
</div>

---

## Smart Slack Alerts & RAG Memory

<div align="center">
  <img src="docs/assets/rag-and-slack.svg" alt="ReviewPilot Slack DMs and Self-Learning RAG" />
</div>

---

## What Makes ReviewPilot Different?

<table>
<tr>
<td width="50%" valign="top">

### CI-Gated, Zero-Waste Reviews
Waits for your configured CI checks before calling Gemini. If CI fails, it short-circuits immediately to `needs_fixes` — never wasting LLM tokens on broken builds.

</td>
<td width="50%" valign="top">

### Self-Learning RAG Memory
Captures human inline PR review comments (`human_feedback` & `rejected_pattern`), embeds them via Gemini `text-embedding-004`, and injects top-4 relevant lessons into future PRs.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Smart Slack DM & Channel Routing
Sends DMs directly to PR authors on `needs_fixes` (via `SLACK_USER_MAP_JSON`) and to maintainers on `pass` / `needs_human_review`, with automatic channel fallback.

</td>
<td width="50%" valign="top">

### Security-First Prompt Defense
HMAC-SHA256 webhook verification, `<UNTRUSTED_PR_DATA>` & `<REPO_LEARNINGS>` delimiter escaping against prompt injection, and zero secret/source-code logging.

</td>
</tr>
</table>

---

## Deterministic Outcomes

| Outcome | GitHub Check | When It Triggers | Slack Notification Target |
| :--- | :--- | :--- | :--- |
| **`pass`** | `success` | CI passed + full diff coverage + 0 findings | `SLACK_MAINTAINER_ID` DM → Fallback Channel |
| **`needs_fixes`** | `failure` | CI failed **or** AI found bugs / edge cases / missing tests | PR Author DM (`SLACK_USER_MAP_JSON`) → Fallback Channel |
| **`needs_human_review`** | `neutral` | CI timed out, diff exceeded budget, or AI unavailable | `SLACK_MAINTAINER_ID` DM → Fallback Channel |

---

## Tech Stack

| Component | Stack |
| :--- | :--- |
| **Runtime** | Node.js 26 LTS · TypeScript 5.9 (Strict ESM) |
| **GitHub App** | Probot `^14.3.7` · Octokit REST · HMAC-SHA256 Webhooks |
| **AI & RAG** | `@google/genai` (`generateContent` + `text-embedding-004`) · Hybrid Cosine + Lexical Search |
| **Database & Queue** | PostgreSQL · Prisma `^7.10.1` · Atomic `FOR UPDATE SKIP LOCKED` |
| **Notifications** | Slack Web API (`chat.postMessage` via native `fetch`) |
| **Observability & QA** | Pino Redacted JSON Logs · Vitest · ESLint 10 · Prettier 3 |
| **Hosting** | Docker · Render Web Service (`render.yaml`) |

---

<details>
<summary><strong>Quick Start & Local Setup</strong></summary>

```bash
nvm use                  # Node 26 LTS (.nvmrc)
npm ci
npx prisma generate
cp .env.example .env     # Add local Postgres, GitHub App & Gemini key
npx prisma migrate deploy
npm run dev
```

</details>

<details>
<summary><strong>Testing & Verification Commands</strong></summary>

```bash
npm run format:check     # Prettier formatting check
npm run lint             # ESLint strict check
npm run typecheck        # TypeScript check
npm test                 # Unit + Probot signature tests
npm run build            # Compile dist/
```

To run PostgreSQL integration tests (`tests/integration/database.test.ts`):

```bash
docker run -d --rm --name ngpr-test-pg \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ngpr_test \
  -p 127.0.0.1:55432:5432 postgres:17-alpine

DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/ngpr_test npx prisma migrate deploy
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/ngpr_test npm test
```

</details>

<details>
<summary><strong>Environment Variables Reference</strong></summary>

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | Yes | `production` on Render (`fake` mode rejected in prod) |
| `DATABASE_URL` | Yes | PostgreSQL connection URL |
| `APP_ID` / `WEBHOOK_SECRET` / `PRIVATE_KEY` | Yes | GitHub App credentials |
| `PILOT_REPOSITORY` / `PILOT_TARGET_BRANCH` | Yes | Target `owner/repo` and base branch (`main`) |
| `SELECTED_CI_CHECKS_JSON` | Yes | JSON array of CI check names to wait for |
| `REVIEWER_MODE` / `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` | Yes | `llm` / `gemini` / model / Gemini API key |
| `RAG_ENABLED` / `EMBEDDING_MODEL` | No | `true` / `text-embedding-004` |
| `SLACK_BOT_TOKEN` / `SLACK_MAINTAINER_ID` / `SLACK_DEFAULT_CHANNEL` | No | Slack Bot (`xoxb-...`) + DM/channel IDs |
| `SLACK_USER_MAP_JSON` | No | `{"github-username":"SLACK_MEMBER_ID"}` |
| `POST_PR_COMMENT` / `DASHBOARD_TOKEN` | No | `true`/`false` PR comment toggle & optional dashboard auth |

</details>

<details>
<summary><strong>Project Structure</strong></summary>

```text
├── prisma/                  # Schema + migrations (0001_init .. 0004_rag_learnings)
├── src/
│   ├── config/              # Zod env validation & pilot repository config
│   ├── database/            # Prisma client + health probe
│   ├── diff/                # Patch parser & file/line budgeter
│   ├── github/              # Check runs, CI checks, PR files & summary comments
│   ├── jobs/                # Lease-based job queue, dispatcher & recovery
│   ├── observability/       # Pino logger, /healthz, /dashboard UI, Slack notifier
│   ├── rag/                 # Gemini embeddings & PostgreSQL hybrid RAG store
│   ├── reviewer/            # Prompt builder, Gemini transport, Zod + line validator
│   ├── services/            # Outcome state machine, orchestrator & review worker
│   └── webhooks/            # PR, check_suite, check_run & review_comment listeners
└── tests/                   # Unit & integration test suite (Vitest)
```

</details>

---

<div align="center">

Built for cleaner, smarter pull requests · [Handoff Docs](HANDOFF.md) · [Deployment Runbook](docs/DEPLOYMENT_RUNBOOK.md)

</div>
