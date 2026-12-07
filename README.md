<div align="center">

# ReviewPilot

**AI-Powered, CI-Gated & Self-Learning GitHub PR Reviewer**

[![CI](https://img.shields.io/github/actions/workflow/status/praveen24lingam/PR-Reviewer-Agent/ci.yml?branch=main&style=for-the-badge&logo=githubactions&logoColor=white&label=CI)](https://github.com/praveen24lingam/PR-Reviewer-Agent/actions)
[![Last Commit](https://img.shields.io/github/last-commit/praveen24lingam/PR-Reviewer-Agent?style=for-the-badge&logo=git&logoColor=white)](https://github.com/praveen24lingam/PR-Reviewer-Agent/commits/main)
[![Node.js](https://img.shields.io/badge/Node.js-26_LTS-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](.nvmrc)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](tsconfig.json)
[![Prisma](https://img.shields.io/badge/Prisma-PostgreSQL-2D3748?style=for-the-badge&logo=prisma&logoColor=white)](prisma/schema.prisma)
[![Gemini](https://img.shields.io/badge/Google_Gemini-AI_%2B_Embeddings-4285F4?style=for-the-badge&logo=googlegemini&logoColor=white)](src/reviewer/gemini-transport.ts)

*Built with Probot, PostgreSQL, Google Gemini, Slack Web API, and a self-learning RAG feedback loop.*

[Live Dashboard](https://pr-reviewer-agent-i3su.onrender.com/dashboard) · [Health Check](https://pr-reviewer-agent-i3su.onrender.com/healthz) · [Report Bug](https://github.com/praveen24lingam/PR-Reviewer-Agent/issues) · [Handoff Docs](HANDOFF.md)

</div>

---

## Why ReviewPilot?

Generic AI reviewers spam style nitpicks, ignore whether CI is even green, and repeat the same false positives forever. **ReviewPilot** is a standalone GitHub App designed to act like a disciplined senior engineer:

- **CI-Gated Reviews:** Waits for your configured CI checks before spending LLM tokens. If CI fails, it short-circuits immediately; if CI passes, it runs AI review.
- **Zero Noise, Diff-Grounded:** Reviews only bounded changed lines (`<= 25` files, `<= 750` lines) and validates every finding with Zod + line-number grounding so the AI can never hallucinate file paths or untouched lines.
- **Self-Learning RAG Memory:** Captures human inline PR review comments (`pull_request_review_comment`), embeds them with Gemini `text-embedding-004`, stores them in PostgreSQL (`review_learnings`), and injects top-4 relevant past learnings (both missed bugs and rejected false positives) into future PR prompts.
- **Outcome-Routed Slack Alerts:** Sends direct Slack DMs to PR authors when fixes are needed (via `SLACK_USER_MAP_JSON` — no email-matching headaches) or to maintainers on `pass` / `needs_human_review`, with automatic fallback to `SLACK_DEFAULT_CHANNEL`.
- **Live Operations Dashboard:** Built-in read-only UI at `GET /dashboard` showing recent PR runs, conclusions, and a contributor leaderboard.
- **Security-First:** HMAC-SHA256 webhook signature verification, `<UNTRUSTED_PR_DATA>` & `<REPO_LEARNINGS>` delimiter escaping against prompt injection, and zero secret/source-code logging.

---

## End-to-End Architecture

```mermaid
flowchart TD
    A["GitHub PR Event (opened / synchronize / reopened / ready_for_review)"] --> B["Probot Webhook Handler (HMAC-SHA256 Verified)"]
    B --> C{"Matches PILOT_REPOSITORY, Target Branch & Non-Draft?"}
    C -- No --> D["Record Delivery as Ignored"]
    C -- Yes --> E["Upsert ReviewRun + Enqueue ReviewJob (PostgreSQL)"]
    E --> F["Lease-Based Job Dispatcher"]
    F --> G{"Selected CI Checks Complete?"}
    G -- Pending --> H["Publish In-Progress Check Run + Schedule Poll"]
    G -- Failed --> I["Outcome: needs_fixes"]
    G -- Timed Out --> J["Outcome: needs_human_review"]
    G -- Passed --> K["Fetch Changed Files + Apply Diff Budget"]
    K --> L["Retrieve Top-4 RAG Learnings (Gemini Embeddings + Lexical Fallback)"]
    L --> M["Call Google Gemini (Strict JSON Schema + 20s Timeout)"]
    M --> N["Zod + Diff-Line Validation (Max 3 Findings)"]
    N --> O["Publish GitHub Check Run + Optional PR Summary Comment"]
    O --> P["Send Non-Blocking Slack DM / Channel Alert"]

    Q["Human Inline PR Comment (pull_request_review_comment)"] --> R["Classify: human_feedback vs rejected_pattern"]
    R --> S["Embed & Store in PostgreSQL (review_learnings)"]
    S -.-> L
```

---

## Deterministic Review Outcomes

| Outcome | GitHub Check Conclusion | Trigger Condition | Slack Notification Target |
| :--- | :--- | :--- | :--- |
| **`pass`** | `success` | Selected CI passed, diff coverage complete, and 0 findings | `SLACK_MAINTAINER_ID` DM → `SLACK_DEFAULT_CHANNEL` |
| **`needs_fixes`** | `failure` | Selected CI failed **or** AI found high-confidence bugs / edge cases / missing tests | PR Author DM (`SLACK_USER_MAP_JSON`) → `SLACK_DEFAULT_CHANNEL` |
| **`needs_human_review`** | `neutral` / `action_required` | CI deadline exceeded, diff exceeded budget, AI unavailable, or invalid findings discarded | `SLACK_MAINTAINER_ID` DM → `SLACK_DEFAULT_CHANNEL` |

---

## Tech Stack & Integrations

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Runtime & Language** | Node.js 26 LTS (`>=26 <27`), TypeScript 5.9 | Strict ESM codebase (`"type": "module"`) |
| **GitHub App** | Probot `^14.3.7` + Octokit REST | Webhook verification, Check Runs, PR files, PR summary comments |
| **Database & Queue** | PostgreSQL + Prisma `^7.10.1` (`@prisma/adapter-pg`) | Durable job queue (`FOR UPDATE SKIP LOCKED`), run history, RAG memory |
| **AI & Embeddings** | Google GenAI SDK (`@google/genai` `^3.7.0`) | `generateContent` for reviews + `text-embedding-004` for RAG vectors |
| **Notifications** | Slack Web API (`chat.postMessage`) | Built-in `fetch` with 5s timeout, non-blocking DM & channel alerts |
| **Validation & Logging** | Zod `^4.6.7`, Pino `^10.4.0` | Runtime env/output validation + structured redacted JSON logs |
| **Testing & Quality** | Vitest `^5.1.2`, ESLint 10, Prettier 3 | Unit & integration tests, lint, strict typecheck |
| **Deployment** | Docker + Render (`render.yaml`) | Automated `prisma migrate deploy` on deploy |

---

## Project Structure

```text
├── prisma/
│   ├── schema.prisma                # WebhookDelivery, ReviewRun, ReviewJob, ReviewLearning
│   └── migrations/                  # 0001_init .. 0004_rag_learnings
├── src/
│   ├── config/                      # Zod env validation & pilot repo config
│   ├── database/                    # Prisma + pg pool client & readiness probe
│   ├── diff/                        # Unified patch parser & file/line budgeter
│   ├── github/                      # Check runs, CI inspection, PR files & summary comments
│   ├── jobs/                        # Lease-based job repository, dispatcher, recovery & processor
│   ├── observability/               # Pino logger, /healthz, /dashboard UI, Slack notifier
│   ├── rag/                         # Gemini embeddings & PostgreSQL hybrid RAG store
│   ├── reviewer/                    # Prompt builder, Gemini transport, Zod + line validation
│   ├── services/                    # Outcome state machine, review orchestrator & worker
│   └── webhooks/                    # pull_request, check_suite, check_run, review_comment handlers
├── tests/
│   ├── unit/                        # Unit tests for reviewer, worker, RAG, Slack, dashboard, env
│   └── integration/                 # Probot HMAC signature & PostgreSQL integration tests
├── Dockerfile
└── render.yaml
```

---

## Quick Start (Local Development)

### 1. Install dependencies & generate Prisma client
```bash
nvm use                              # Node 26 LTS (.nvmrc)
npm ci
npx prisma generate
```

### 2. Configure environment
```bash
cp .env.example .env
# Edit .env with your local PostgreSQL URL, GitHub App test credentials, and Gemini key
npx prisma migrate deploy
```

### 3. Run in development
```bash
npm run dev
```

---

## Verification & Testing

```bash
npm run format:check                 # Prettier check
npm run lint                         # ESLint check
npm run typecheck                    # TypeScript strict check
npm test                             # Unit & Probot integration tests (DB tests skipped unless TEST_DATABASE_URL is set)
npm run build                        # Compile to dist/
```

To also run the PostgreSQL integration suite (`tests/integration/database.test.ts`) against a disposable local container:

```bash
docker run -d --rm --name ngpr-test-pg \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ngpr_test \
  -p 127.0.0.1:55432:5432 postgres:17-alpine

DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/ngpr_test npx prisma migrate deploy
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/ngpr_test npm test
```

---

## Environment Variables

<details>
<summary><strong>Click to expand complete Environment Variables Reference</strong></summary>

### Core & GitHub App (Required)
| Variable | Default | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | `production` rejects `REVIEWER_MODE=fake` and placeholder repos |
| `DATABASE_URL` | — | PostgreSQL connection string |
| `APP_ID` | — | Numeric GitHub App ID |
| `WEBHOOK_SECRET` | — | GitHub webhook HMAC secret |
| `PRIVATE_KEY` | — | GitHub App private key (PEM or base64), or use `PRIVATE_KEY_PATH` |
| `PILOT_REPOSITORY` | `OWNER/REPOSITORY` | Target repository (`owner/repo`) |
| `PILOT_TARGET_BRANCH` | `main` | Target base branch to review |
| `SELECTED_CI_CHECKS_JSON` | `[]` | JSON array of CI check run names to wait for |

### AI Reviewer & RAG
| Variable | Default | Description |
| :--- | :--- | :--- |
| `REVIEWER_MODE` | `fake` | Use `llm` in production (`fake` is local/test only) |
| `LLM_PROVIDER` | — | `gemini` |
| `LLM_MODEL` | — | Gemini model name (e.g., `gemini-2.5-flash`) |
| `LLM_API_KEY` | — | Google Gemini API key (used for reviews + RAG embeddings) |
| `RAG_ENABLED` | `true` | Enable/disable self-learning RAG memory |
| `EMBEDDING_MODEL` | `text-embedding-004` | Gemini embedding model for RAG |

### Slack Notifications, PR Comments & Dashboard (Optional)
| Variable | Default | Description |
| :--- | :--- | :--- |
| `SLACK_BOT_TOKEN` | — | Slack Bot OAuth token (`xoxb-...`, requires `chat:write`) |
| `SLACK_MAINTAINER_ID` | — | Slack Member ID (`U...`) for `pass` / `needs_human_review` DMs |
| `SLACK_DEFAULT_CHANNEL` | — | Fallback Slack Channel ID (`C...`) for unmapped users |
| `SLACK_USER_MAP_JSON` | `{}` | JSON map `{"github-username":"SLACK_MEMBER_ID"}` for author DMs |
| `POST_PR_COMMENT` | `false` | Set `true` to post/update a summary comment on the PR Conversation tab |
| `DASHBOARD_TOKEN` | — | Optional bearer/query token protecting `GET /dashboard` |
| `JOB_LEASE_SECONDS` | `300` | Worker job lease duration (30–3600s) |
| `MAX_JOB_ATTEMPTS` | `4` | Max retry attempts per job (1–10) |

</details>

---

## HTTP Endpoints

- **`GET /healthz`** — Liveness probe (`200 {"status":"ok"}`)
- **`GET /readyz`** — Database readiness probe
- **`GET /dashboard`** — Read-only operations dashboard & contributor leaderboard

---

## Documentation

- [`HANDOFF.md`](HANDOFF.md) — Maintainer handoff & acceptance status
- [`docs/PRD.md`](docs/PRD.md) — Product requirements & MVP scope
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture & reliability design
- [`docs/DEPLOYMENT_RUNBOOK.md`](docs/DEPLOYMENT_RUNBOOK.md) — Render deployment, secrets & operations runbook
