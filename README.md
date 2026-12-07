<div align="center">

<a href="https://github.com/praveen24lingam/PR-Reviewer-Agent">
  <img src="https://readme-typing-svg.demolab.com?font=Space+Grotesk&weight=700&size=34&duration=3200&pause=1000&color=38BDF8&center=true&vCenter=true&width=720&height=70&lines=ReviewPilot+%E2%80%94+AI+PR+Reviewer;CI-Gated.+Diff-Grounded.+Self-Learning.;Built+with+Gemini+%2B+Probot+%2B+RAG+%2B+Slack" alt="ReviewPilot Typing Banner" />
</a>

**An autonomous, CI-gated GitHub App that reviews PRs with Google Gemini, learns from human feedback via RAG, and alerts your team on Slack.**

[![CI](https://img.shields.io/github/actions/workflow/status/praveen24lingam/PR-Reviewer-Agent/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI%20Build)](https://github.com/praveen24lingam/PR-Reviewer-Agent/actions)
[![Last Commit](https://img.shields.io/github/last-commit/praveen24lingam/PR-Reviewer-Agent?style=flat-square&logo=git&logoColor=white&color=8B5CF6)](https://github.com/praveen24lingam/PR-Reviewer-Agent/commits/main)
[![GitHub Stars](https://img.shields.io/github/stars/praveen24lingam/PR-Reviewer-Agent?style=flat-square&logo=github&color=F59E0B)](https://github.com/praveen24lingam/PR-Reviewer-Agent/stargazers)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-10B981?style=flat-square)](https://github.com/praveen24lingam/PR-Reviewer-Agent/pulls)
[![Node 26](https://img.shields.io/badge/Node.js-26_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white)](.nvmrc)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)

<br />

**[Live Dashboard](https://pr-reviewer-agent-i3su.onrender.com/dashboard)** · **[Health Probe](https://pr-reviewer-agent-i3su.onrender.com/healthz)** · **[Architecture](docs/ARCHITECTURE.md)** · **[Report Issue](https://github.com/praveen24lingam/PR-Reviewer-Agent/issues)**

</div>

---

## What Makes ReviewPilot Different?

<table>
<tr>
<td width="50%" valign="top">

### CI-Gated, Zero-Waste Reviews
Waits for your configured CI checks before calling the LLM. If CI fails, it short-circuits immediately to `needs_fixes` — never wasting tokens on broken builds.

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

### Live Dashboard & Leaderboard
Read-only dark-themed UI at `GET /dashboard` tracking every PR review run, AI findings, check conclusions, and contributor review stats.

</td>
</tr>
</table>

---

## Live Output Preview

> **What happens when a PR is opened?**

```text
1. GitHub Check Run  →  "ReviewPilot PR Review — Needs fixes (2 findings)"
2. PR Conversation   →  Summary comment with CI status, findings & diff coverage
3. Slack DM to Author →  ⚠️ PR #42 needs fixes in praveen24lingam/PR-Reviewer-Agent (2 findings)
4. Human Replies     →  "False positive: handled upstream" → Saved to RAG (-1 score)
```

---

## How It Works Under the Hood

```mermaid
flowchart LR
    PR["PR Opened / Updated"] --> WH["Probot Webhook\n(HMAC Verified)"]
    WH --> Q["PostgreSQL Job Queue\n(Lease + Recovery)"]
    Q --> CI{"CI Checks\nPassed?"}
    CI -- No --> FIX["Check Run: needs_fixes\n+ Slack Author DM"]
    CI -- Yes --> DIFF["Bounded Diff\n(<=25 files, <=750 lines)"]
    DIFF --> RAG["RAG Memory\n(Top-4 Past Learnings)"]
    RAG --> AI["Gemini LLM\n(JSON + Line Grounded)"]
    AI --> PUB["Publish Check Run\n+ PR Comment + Slack"]
    HC["Human Inline Comment"] --> EMB["Gemini text-embedding-004\n-> review_learnings"]
    EMB -.-> RAG
```

---

## Deterministic Outcomes

| Outcome | GitHub Check | When It Triggers | Slack Alert Target |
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

Built with ❤️ for cleaner, smarter pull requests · [Handoff Docs](HANDOFF.md) · [Deployment Runbook](docs/DEPLOYMENT_RUNBOOK.md)

</div>
