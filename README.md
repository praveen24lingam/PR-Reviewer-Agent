<div align="center">

<a href="https://pr-reviewer-agent-i3su.onrender.com/dashboard">
  <img src="docs/assets/hero-banner.svg" alt="ReviewPilot Animated Hero Banner" />
</a>

<br />

<a href="https://github.com/praveen24lingam/PR-Reviewer-Agent">
  <img src="https://readme-typing-svg.demolab.com?font=Space+Grotesk&weight=600&size=20&duration=3000&pause=900&color=7DD3FC&center=true&vCenter=true&width=680&height=36&lines=Waits+for+CI+before+spending+LLM+tokens...;Grounds+every+finding+to+real+changed+diff+lines...;Learns+from+human+review+comments+via+RAG...;Alerts+PR+authors+%26+maintainers+on+Slack+automatically!" alt="ReviewPilot Live Capabilities" />
</a>

<br />

[![CI](https://img.shields.io/github/actions/workflow/status/praveen24lingam/PR-Reviewer-Agent/ci.yml?branch=main&style=for-the-badge&logo=githubactions&logoColor=white&label=CI%20Build)](https://github.com/praveen24lingam/PR-Reviewer-Agent/actions)
[![Last Commit](https://img.shields.io/github/last-commit/praveen24lingam/PR-Reviewer-Agent?style=for-the-badge&logo=git&logoColor=white&color=8B5CF6)](https://github.com/praveen24lingam/PR-Reviewer-Agent/commits/main)
[![GitHub Stars](https://img.shields.io/github/stars/praveen24lingam/PR-Reviewer-Agent?style=for-the-badge&logo=github&color=F59E0B)](https://github.com/praveen24lingam/PR-Reviewer-Agent/stargazers)

[![Node 26](https://img.shields.io/badge/Node.js-26_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white)](.nvmrc)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Probot](https://img.shields.io/badge/Probot-14-00B0D8?style=flat-square&logo=probot&logoColor=white)](package.json)
[![Gemini](https://img.shields.io/badge/Google-Gemini-8E75B2?style=flat-square&logo=googlegemini&logoColor=white)](src/reviewer/gemini-transport.ts)
[![Prisma](https://img.shields.io/badge/Prisma-PostgreSQL-2D3748?style=flat-square&logo=prisma&logoColor=white)](prisma/schema.prisma)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?style=flat-square&logo=docker&logoColor=white)](Dockerfile)
[![Render](https://img.shields.io/badge/Deployed_on-Render-46E3B7?style=flat-square&logo=render&logoColor=black)](render.yaml)

<br />

<a href="https://pr-reviewer-agent-i3su.onrender.com/dashboard"><img src="https://img.shields.io/badge/🚀_Live_Dashboard-0F172A?style=for-the-badge" alt="Live Dashboard" /></a>
<a href="https://pr-reviewer-agent-i3su.onrender.com/healthz"><img src="https://img.shields.io/badge/💚_Health_Probe-0F172A?style=for-the-badge" alt="Health Probe" /></a>
<a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/🏗️_Architecture-0F172A?style=for-the-badge" alt="Architecture" /></a>
<a href="https://github.com/praveen24lingam/PR-Reviewer-Agent/issues"><img src="https://img.shields.io/badge/🐛_Report_Bug-0F172A?style=for-the-badge" alt="Report Bug" /></a>

</div>

<br />

<div align="center">
  <img src="docs/assets/stats-strip.svg" alt="ReviewPilot at a glance: 15 min CI deadline, 25 file budget, 750 line budget, 4 RAG lessons, 3 outcomes, 0 auto-merges" />
</div>

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Navigation

![Section](https://img.shields.io/badge/01_•_NAVIGATION-1E293B?style=for-the-badge&logo=compass&logoColor=38BDF8)

<table>
<tr>
<td width="50%">

- [**Live Review Terminal**](#live-review-terminal)
- [**Architecture & Sequence**](#architecture--sequence)
- [**Core Capabilities**](#core-capabilities)
- [**Deterministic Outcomes**](#deterministic-outcomes)

</td>
<td width="50%">

- [**Slack Alerts & RAG Memory**](#slack-alerts--rag-memory)
- [**Tech Stack**](#tech-stack)
- [**Quick Start**](#quick-start)
- [**Reference & Docs**](#reference--docs)

</td>
</tr>
</table>

> [!TIP]
> **Live on Render:** Open the [ReviewPilot Operations Dashboard](https://pr-reviewer-agent-i3su.onrender.com/dashboard) to inspect real-time PR review runs, AI findings, and the contributor clean-pass leaderboard.

<div align="center">
  <a href="https://pr-reviewer-agent-i3su.onrender.com/dashboard">
    <img src="docs/assets/dashboard-preview.png" alt="ReviewPilot Live Operations Dashboard Screenshot" width="100%" />
  </a>
  <sub><i>👆 Click the screenshot to open the live dashboard</i></sub>
</div>

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Live Review Terminal

![Section](https://img.shields.io/badge/02_•_LIVE_REVIEW_TERMINAL-0284C7?style=for-the-badge&logo=gnubash&logoColor=white)

> [!NOTE]
> **End-to-End Trace:** From **GitHub Webhook** → **CI Gate** → **Gemini + RAG** → **Slack DM** in seconds.

<div align="center">
  <img src="docs/assets/review-terminal.svg" alt="Animated terminal showing a ReviewPilot review run from webhook to Slack DM" />
</div>

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Architecture & Sequence

![Section](https://img.shields.io/badge/03_•_ARCHITECTURE_%26_SEQUENCE-4F46E5?style=for-the-badge&logo=diagramsdotnet&logoColor=white)

<div align="center">
  <img src="docs/assets/pipeline-flow.svg" alt="ReviewPilot Animated Pipeline Flow" />
</div>

<details>
<summary><strong>Inspect full request sequence diagram (Mermaid)</strong></summary>

<br />

```mermaid
sequenceDiagram
    autonumber
    actor Dev as 👩‍💻 Developer
    participant GH as GitHub
    participant RP as ReviewPilot (Probot)
    participant DB as PostgreSQL
    participant AI as Gemini
    participant SL as Slack

    Dev->>GH: Open / push to pull request
    GH->>RP: pull_request webhook (HMAC-SHA256)
    RP->>DB: Enqueue review job (FOR UPDATE SKIP LOCKED)
    RP->>GH: Check run → in_progress
    GH-->>RP: check_suite / check_run completed
    alt Selected CI failed
        RP->>GH: Check → needs_fixes (no LLM call)
    else CI passed
        RP->>GH: Fetch PR files
        RP->>RP: Apply diff budget (25 files / 750 lines)
        RP->>DB: Retrieve top-4 repo lessons (hybrid RAG)
        RP->>AI: generateContent (diff + lessons)
        AI-->>RP: Structured JSON findings
        RP->>RP: Zod + changed-line validation
        RP->>GH: Check → pass / needs_fixes / needs_human_review
    end
    RP->>SL: DM author or maintainer (fallback channel)
    Dev->>GH: Human inline review comment
    GH->>RP: pull_request_review_comment
    RP->>AI: text-embedding-004
    RP->>DB: Store in review_learnings 🧠
```

</details>

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Core Capabilities

![Section](https://img.shields.io/badge/04_•_CORE_CAPABILITIES-059669?style=for-the-badge&logo=sparkles&logoColor=white)

<div align="center">
  <img src="docs/assets/feature-cards.svg" alt="ReviewPilot Animated Feature Cards" />
  <br /><br />
  <img src="docs/assets/guardrails-card.svg" alt="ReviewPilot Built-In Discipline and Hard Boundaries" />
</div>

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Deterministic Outcomes

![Section](https://img.shields.io/badge/05_•_DETERMINISTIC_OUTCOMES-D97706?style=for-the-badge&logo=git&logoColor=white)

<div align="center">
  <img src="docs/assets/outcome-engine.svg" alt="Animated outcome engine routing to pass, needs_fixes, or needs_human_review" />
</div>

| Outcome | GitHub Check | Trigger Condition | Slack Routing |
| :--- | :---: | :--- | :--- |
| ![pass](https://img.shields.io/badge/pass-10B981?style=flat-square) | `success` | **CI passed** + full diff coverage + **0 findings** | **`SLACK_MAINTAINER_ID` DM** → Fallback Channel |
| ![needs_fixes](https://img.shields.io/badge/needs__fixes-EF4444?style=flat-square) | `failure` | **CI failed** or AI found bugs / edge cases / missing tests | **PR Author DM** (`SLACK_USER_MAP_JSON`) → Fallback Channel |
| ![needs_human_review](https://img.shields.io/badge/needs__human__review-F59E0B?style=flat-square) | `neutral` | **CI timed out**, diff exceeded budget, or **AI unavailable** | **`SLACK_MAINTAINER_ID` DM** → Fallback Channel |

> [!NOTE]
> **Advisory Only:** ReviewPilot never merges, approves, or requests changes. Maintainers retain 100% control over every merge decision.

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Slack Alerts & RAG Memory

![Section](https://img.shields.io/badge/06_•_SLACK_%26_RAG_MEMORY-DB2777?style=for-the-badge&logo=slack&logoColor=white)

<div align="center">
  <img src="docs/assets/rag-and-slack.svg" alt="ReviewPilot Slack DMs and Self-Learning RAG" />
</div>

> [!IMPORTANT]
> **Self-Learning Loop:** Every human inline PR review comment (`pull_request_review_comment`) is automatically embedded with Gemini `text-embedding-004` and stored in `review_learnings`, with no `pgvector` extension required.

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Tech Stack

![Section](https://img.shields.io/badge/07_•_TECH_STACK-7C3AED?style=for-the-badge&logo=stackblitz&logoColor=white)

<div align="center">
  <img src="https://skillicons.dev/icons?i=ts,nodejs,postgres,prisma,docker,githubactions,vitest&perline=7" alt="Tech stack icons" />
</div>

<br />

| Layer | Technology | Role |
| :--- | :--- | :--- |
| ![Runtime](https://img.shields.io/badge/Runtime-0F172A?style=flat-square) | **Node.js 26 LTS · TypeScript 5.9** | Strict ESM codebase (`"type": "module"`) |
| ![GitHub](https://img.shields.io/badge/GitHub_App-1E293B?style=flat-square) | **Probot `^14.3.7` · Octokit REST** | HMAC-SHA256 webhooks, Check Runs & PR summary comments |
| ![AI](https://img.shields.io/badge/AI_%26_RAG-1D4ED8?style=flat-square) | **`@google/genai` (`generateContent` + `text-embedding-004`)** | Structured JSON code review + hybrid cosine/lexical RAG |
| ![DB](https://img.shields.io/badge/Database-047857?style=flat-square) | **PostgreSQL · Prisma `^7.10.1`** | Atomic `FOR UPDATE SKIP LOCKED` job queue + `review_learnings` |
| ![Slack](https://img.shields.io/badge/Slack-9D174D?style=flat-square) | **Slack Web API (`chat.postMessage`)** | Native `fetch` with 5s timeout, non-blocking DM & channel alerts |
| ![QA](https://img.shields.io/badge/QA_%26_Logs-6D28D9?style=flat-square) | **Pino · Vitest · ESLint 10 · Prettier 3** | Redacted structured JSON logs + unit & integration test suite |
| ![Host](https://img.shields.io/badge/Hosting-0369A1?style=flat-square) | **Docker · Render (`render.yaml`)** | Automated `npx prisma migrate deploy` on deploy |

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Quick Start

![Section](https://img.shields.io/badge/08_•_QUICK_START-0891B2?style=for-the-badge&logo=rocket&logoColor=white)

> [!TIP]
> **Local Dev Mode:** Keep `REVIEWER_MODE=fake` locally to test webhooks, job queues, and dashboard without spending Gemini quota.

```bash
nvm use                    # Node 26 LTS (.nvmrc)
npm ci                     # Install dependencies
npx prisma generate        # Generate Prisma client
cp .env.example .env       # Configure Postgres, GitHub App & Gemini key
npx prisma migrate deploy  # Apply database migrations
npm run dev                # Start ReviewPilot
```

## Reference & Docs

![Section](https://img.shields.io/badge/09_•_REFERENCE_%26_DOCS-334155?style=for-the-badge&logo=readthedocs&logoColor=white)

<details>
<summary><b>🧪 Testing & Verification Commands</b></summary>

<br />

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
<summary><b>🔐 Environment Variables Reference</b></summary>

<br />

| Variable | Required | Description |
| :--- | :---: | :--- |
| `NODE_ENV` | ✅ | `production` on Render (`fake` mode rejected in prod) |
| `DATABASE_URL` | ✅ | PostgreSQL connection URL |
| `APP_ID` / `WEBHOOK_SECRET` / `PRIVATE_KEY` | ✅ | GitHub App credentials |
| `PILOT_REPOSITORY` / `PILOT_TARGET_BRANCH` | ✅ | Target `owner/repo` and base branch (`main`) |
| `SELECTED_CI_CHECKS_JSON` | ✅ | JSON array of CI check names to wait for |
| `REVIEWER_MODE` / `LLM_PROVIDER` / `LLM_MODEL` / `LLM_API_KEY` | ✅ | `llm` / `gemini` / model / Gemini API key |
| `RAG_ENABLED` / `EMBEDDING_MODEL` | ➖ | `true` / `text-embedding-004` |
| `SLACK_BOT_TOKEN` / `SLACK_MAINTAINER_ID` / `SLACK_DEFAULT_CHANNEL` | ➖ | Slack Bot (`xoxb-...`) + DM/channel IDs |
| `SLACK_USER_MAP_JSON` | ➖ | `{"github-username":"SLACK_MEMBER_ID"}` |
| `POST_PR_COMMENT` / `DASHBOARD_TOKEN` | ➖ | `true`/`false` PR comment toggle & optional dashboard auth |

</details>

<details>
<summary><b>🗂️ Project Structure</b></summary>

<br />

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

<details>
<summary><b>📖 More Docs</b></summary>

<br />

| Doc | What's inside |
| :--- | :--- |
| [🏗️ Architecture](docs/ARCHITECTURE.md) | System design and module boundaries |
| [📜 Contracts](docs/CONTRACTS.md) | Outcome precedence and data contracts |
| [🚢 Deployment Runbook](docs/DEPLOYMENT_RUNBOOK.md) | Render + GitHub App setup, step by step |
| [✅ Acceptance Tests](docs/ACCEPTANCE_TESTS.md) | What "done" means for each feature |
| [🤝 Handoff](HANDOFF.md) | Current state and next steps |

</details>

<img src="docs/assets/divider.svg" alt="" width="100%" />

## Star History

![Section](https://img.shields.io/badge/10_•_STAR_HISTORY-F59E0B?style=for-the-badge&logo=github&logoColor=white)

<div align="center">
  <a href="https://star-history.com/#praveen24lingam/PR-Reviewer-Agent&Date">
    <img src="https://api.star-history.com/svg?repos=praveen24lingam/PR-Reviewer-Agent&type=Date&theme=dark" alt="Star History Chart" width="80%" />
  </a>
</div>

<br />

<div align="center">

**If ReviewPilot saves you review time, consider giving it a ⭐!**

Built for cleaner, smarter pull requests · [Handoff Docs](HANDOFF.md) · [Deployment Runbook](docs/DEPLOYMENT_RUNBOOK.md)

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:38BDF8,50:818CF8,100:34D399&height=120&section=footer" alt="" width="100%" />

</div>
