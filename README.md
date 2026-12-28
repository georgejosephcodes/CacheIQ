# CacheIQ

[![CI](https://github.com/georgejosephcodes/CacheIQ/actions/workflows/ci.yml/badge.svg)](https://github.com/georgejosephcodes/CacheIQ/actions/workflows/ci.yml)

**RAG Pipeline × Two-Layer Semantic Caching**

CacheIQ is a full-stack Node.js and React RAG platform with a two-layer semantic cache (Redis exact-match + PostgreSQL `pgvector` HNSW cosine similarity), Redis single-flight stampede protection, local `all-MiniLM-L6-v2` embeddings, Clerk authentication with per-user namespace isolation, and async BullMQ document ingestion.

---

## Key Capabilities

- **Two-Layer Semantic Cache (`POST /api/chat`)**: Checks Redis SHA-256 exact match (`~2ms` p50) *before* computing embeddings, then falls back to `pgvector` HNSW cosine similarity (`>= 0.85`, `~16ms` p50) and backfills Redis on semantic hits.
- **Single-Flight Stampede Protection**: Redis `SET NX EX` locking with Lua token-verified release deduplicates concurrent identical cache misses so only one leader calls the embedding model and LLM.
- **Local 384-dim Embeddings (`$0` API cost)**: Runs `Xenova/all-MiniLM-L6-v2` in-process via `@xenova/transformers` for both query embeddings and BullMQ document chunk ingestion.
- **Clerk Auth & Per-User Isolation**: `@clerk/react` frontend + `@clerk/express` JWT verification scopes documents, cache entries, metrics, and jobs to each user's Clerk ID, with optional `documentIds` scoping per query.
- **Async BullMQ Pipeline**: Dedicated worker process (`workers/worker.js`, or optional `RUN_WORKER=true` in-process) handles `embed-document`, `invalidate-namespace`, `batch-embed`, and `cache-warm` jobs with retries and `documentId` idempotency.
- **Versioned Invalidation (`kb_version`)**: Document uploads, deletions, and `PUT /admin/invalidate` atomically increment the namespace `kb_version` and purge stale Redis + `pgvector` cache rows.
- **Security & Resilience**: Prompt-fence sanitization in `buildRAGPrompt`, Zod request validation (`422`), Redis Lua sliding-window rate limiting (`429`, separate read/write buckets), fail-open Redis outage bypass, exponential-backoff LLM retries (`503`), and Svix-verified Clerk `user.deleted` cleanup webhooks.
- **Interactive React 19 + Vite UI**: Live trace playground, overview/performance metrics, document manager, invalidation & batch-seed tools, BullMQ job monitor with retry, animated architecture walkthrough, single-flight visualizer, and engineering trade-off notes.

---

## System Architecture

```mermaid
flowchart TB
    User["User Browser (React 19 + Vite 8)"]

    subgraph FE["Frontend (Vercel or Docker server.js Proxy)"]
        Playground["Playground (#/ask)"]
        Overview["Overview & Metrics (#/overview)"]
        Docs["Documents (#/documents)"]
        Cache["Invalidation & Batch Seed (#/cache)"]
        Jobs["Jobs Monitor (#/jobs)"]
        Public["Architecture · Single-Flight · Engineering"]
    end

    subgraph BE["Express API (Node.js 22 — Render)"]
        MW["CORS · Rate Limiter (Lua) · Clerk JWT Auth"]
        SC["Semantic Cache Middleware"]
        Chat["POST /api/chat (RAG + LLM)"]
        DocAPI["/api/documents (parse + chunk + enqueue)"]
        AdminAPI["/admin/* (jobs · retry · invalidate · batch)"]
        Webhook["POST /api/webhooks/clerk (Svix)"]
        Embed["Local MiniLM-L6-v2 (384-dim)"]
    end

    subgraph Worker["BullMQ Worker Process (workers/worker.js)"]
        W1["embed-document"]
        W2["invalidate-namespace"]
        W3["batch-embed"]
        W4["cache-warm"]
    end

    subgraph Data["Data Layer"]
        Redis[("Redis\nExact Cache · Locks · Rate Limits · BullMQ")]
        PG[("PostgreSQL + pgvector\ndocuments · cache_entries (HNSW)")]
    end

    subgraph External["External Services"]
        Clerk["Clerk Auth"]
        Gemini["Google Gemini"]
    end

    User --> FE
    FE <-->|"HTTPS / Bearer JWT"| Clerk
    Clerk -->|"Svix Signed Events"| Webhook
    Webhook --> Redis & PG

    Playground -->|"POST /api/chat"| MW
    Overview & Docs & Cache & Jobs --> MW
    MW --> SC & DocAPI & AdminAPI
    SC --> Chat
    SC --> Embed
    Chat --> Gemini
    Chat --> PG
    SC <--> Redis
    SC <--> PG
    MW <--> Redis

    DocAPI & AdminAPI -->|"Enqueue Jobs"| Redis
    Redis -->|"BZPOPMIN"| Worker
    Worker --> Embed
    Worker <--> PG
    Worker <--> Redis
    W4 -.->|"if response omitted"| Gemini
```

---

## Request Flow (`POST /api/chat`)

```mermaid
flowchart TD
    Start(["POST /api/chat"]) --> Auth["Rate Limit (Lua sliding window) + Clerk Auth + Zod Validation"]
    Auth -->|"Invalid / Unauthorized / Throttled"| Err["401 / 422 / 429"]
    Auth --> Turn{"Single-turn\nuser message?"}
    Turn -->|"No (multi-turn)"| Bypass["Set X-Cache: BYPASS\nSkip cache"]
    Bypass --> RAG

    Turn -->|"Yes"| Hash["Hash model + query\nKey: v{kb_version}[:d{docScope}]:{hash}"]
    Hash --> L1{"Layer 1: Redis\nExact-Match"}
    L1 -->|"HIT"| Exact(["Return 200\nX-Cache: HIT · EXACT (~2ms p50)"])

    L1 -->|"MISS"| Lock{"Acquire Redis\nSET NX EX Lock"}
    Lock -->|"Follower (busy)"| Wait["Poll Redis / lock release"]
    Wait -->|"Populated"| Exact
    Wait -->|"Timeout"| Embed

    Lock -->|"Leader"| Embed["Embed Query\nXenova/all-MiniLM-L6-v2 (384-dim)"]
    Embed --> L2{"Layer 2: pgvector HNSW\ncosine >= 0.85"}
    L2 -->|"HIT"| Backfill["Backfill Redis + Release Lock"]
    Backfill --> Sem(["Return 200\nX-Cache: HIT · SEMANTIC (~16ms p50)"])

    L2 -->|"MISS"| RAG["Retrieve Top-K Chunks\n(reuse query embedding)"]
    RAG --> Ground{"Chunks > 0?"}
    Ground -->|"Yes"| LLM["ragGroundedCall (Gemini)\nwith context fence escaping"]
    Ground -->|"No + doc filter"| ScopedReply["Return scoped no-match reply"]
    Ground -->|"No filter"| Plain["plainCall (Gemini)\nretry + exponential backoff"]

    LLM & ScopedReply & Plain --> Write["Store in Redis + pgvector\nRelease Lock (Lua token check)"]
    Write --> Miss(["Return 200\nX-Cache: MISS (~841ms p50)"])
```

---

## Single-Flight Stampede Protection

When multiple identical cache misses arrive simultaneously, only the leader runs embedding and LLM generation:

```mermaid
sequenceDiagram
    participant C1 as Request A (Leader)
    participant C2 as Request B (Follower)
    participant R as Redis
    participant PG as pgvector + Gemini

    par Concurrent Misses
        C1->>R: GET exact key (MISS)
        C2->>R: GET exact key (MISS)
    end

    C1->>R: SET lock NX EX (ACQUIRED + token)
    C2->>R: SET lock NX EX (BUSY)

    C2->>R: Poll cache / lock until ready
    C1->>PG: Embed → pgvector search → RAG → Gemini
    PG-->>C1: Response
    C1->>R: SET exact key + EVAL Lua release (verify token)
    C1-->>C1: 200 OK (MISS)

    R-->>C2: Exact key now present
    C2-->>C2: 200 OK (HIT · EXACT)
```

---

## Async Document Ingestion & Cache Invalidation

```mermaid
flowchart LR
    Upload["POST /api/documents\n(text / markdown / base64 PDF)"] --> Parse["Parse & Chunk Text"]
    Parse --> Q1["BullMQ: embed-document\n(202 Accepted)"]
    Q1 --> W1["documentWorker\nidempotency check → embedBatch → insertChunks"]
    W1 --> Inv["Bump kb_version\nPurge Redis + old pgvector rows"]

    Del["DELETE /api/documents/:id"] --> DeleteDB["Delete doc chunks\n(409 if active job)"]
    DeleteDB --> Q2["BullMQ: invalidate-namespace"]
    Q2 --> W2["invalidateWorker\nbump kb_version + purge caches"]

    Batch["POST /admin/batch-import"] --> Q3["BullMQ: batch-embed\n(202 Accepted)"]
    Q3 --> W3["batchEmbedWorker\nbounded-concurrency Q&A seeding"]
```

---

## Measured Benchmark (`scripts/benchmark.js`)

Run against Docker Compose (`pgvector:pg16` + `redis:7-alpine`, `gemini-3.5-flash-lite`, 1,000-query workload mixing 10 canonical FAQ topics, paraphrases, and repeats, `0` errors):

| Path | Count | Avg | p50 | p95 | p99 |
|---|---:|---:|---:|---:|---:|
| **Overall** | 1,000 | 19 ms | 2 ms | 5 ms | 807 ms |
| **Exact Hit (Redis)** | 980 | 2 ms | 2 ms | 4 ms | 6 ms |
| **Semantic Hit (pgvector HNSW)** | 5 | 19 ms | 16 ms | 34 ms | 34 ms |
| **Cache Miss (RAG + Gemini)** | 15 | 1,088 ms | 841 ms | 4,513 ms | 4,513 ms |

- **Hit rate:** `98.5%` (`985/1000`) on the 10-topic FAQ repeat/paraphrase workload (`74.6%` on a 59-query cold mix).

---

## Project Structure

```text
CacheIQ/
├── .github/workflows/ci.yml        # GitHub Actions (backend tests + frontend lint/build/tests)
├── render.yaml                     # Render Blueprint (API, worker, Key Value, Postgres)
├── docker-compose.yml              # Full local stack (postgres, redis, backend, worker, frontend)
├── backend/
│   ├── Dockerfile                  # API container (Node 22 slim)
│   ├── Dockerfile.worker           # Worker container (Node 22 slim)
│   ├── sql/init.sql                # pgvector extension + documents & cache_entries tables (HNSW)
│   ├── scripts/benchmark.js        # 1,000-query latency & hit-rate benchmark
│   ├── workers/worker.js           # Standalone BullMQ worker entrypoint
│   ├── tests/                      # 21 Node built-in test runner tests
│   └── src/
│       ├── server.js               # Express entry point (optional RUN_WORKER=true)
│       ├── config/                 # constants, pg Pool, ioredis clients
│       ├── middleware/             # requireAuth, rateLimiter, requestValidator, semanticCache
│       ├── queues/                 # BullMQ queue definitions
│       ├── routes/                 # chat, documents, metrics, admin, webhooks
│       ├── services/               # chunker, embeddings, llmClient, ragService, redisCache, vectorStore, ...
│       ├── utils/                  # hashQuery, seedCachePairs
│       └── workers/                # documentWorker, batchEmbedWorker, cacheWarmWorker
└── frontend/
    ├── vercel.json                 # Vercel SPA rewrites, cache & security headers
    ├── server.js                   # Production static + reverse-proxy server for Docker
    ├── vite.config.js              # Vite 8 config + local API dev proxy
    ├── tests/                      # 28 tests (API client, server proxy, SSR render, trace/story)
    └── src/
        ├── App.jsx                 # ClerkProvider, hash routing, health polling, shell
        ├── lib/                    # api.js (optional VITE_API_BASE_URL), hooks.js
        ├── pages/                  # Overview, Ask, Performance, Documents, Cache, Jobs,
        │                           # Architecture, SingleFlight, Engineering
        ├── components/             # AuthMenu, ClerkAuthShell, DocumentsPanel, Markdown, ui
        ├── trace.js                # Chat response header → pipeline trace parser
        ├── story.js                # Architecture walkthrough state data
        ├── decisions.js            # Engineering decisions & trade-offs data
        └── styles.css              # Design tokens & responsive layout
```

---

## API Reference

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | Public | Service health check |
| `POST` | `/api/chat` | Clerk JWT | Cache check (`EXACT` → `SEMANTIC`) → RAG retrieval → Gemini completion |
| `POST` | `/api/documents` | Clerk JWT | Parse, chunk & queue document for async embedding (`202`) |
| `GET` | `/api/documents` | Clerk JWT | List user's documents with status (`ready`, `reading`, `failed`) |
| `DELETE` | `/api/documents/:id` | Clerk JWT | Delete document chunks & queue namespace cache invalidation |
| `GET` | `/api/metrics` | Clerk JWT | Hit rates, RAG usage, latency averages, and estimated token savings |
| `POST` | `/admin/batch-import` | Clerk JWT | Bulk-seed Q&A pairs via BullMQ (`202`) |
| `PUT` | `/admin/invalidate` | Clerk JWT | Bump `kb_version` and purge namespace cache in Redis + `pgvector` |
| `GET` | `/admin/jobs` | Clerk JWT | User-scoped queue counts and recent jobs |
| `POST` | `/admin/jobs/:queue/:id/retry` | Clerk JWT | Retry a failed job |
| `POST` | `/api/webhooks/clerk` | Svix HMAC | Cleans up user documents, caches, and jobs on `user.deleted` |

### Chat Response Headers

`X-Cache` (`HIT` \| `MISS` \| `BYPASS`) · `X-Cache-Layer` (`EXACT` \| `SEMANTIC` \| `NONE`) · `X-Similarity-Score` · `X-RAG-Chunks-Used` · `X-Latency-Ms` · `X-RateLimit-Limit` · `X-RateLimit-Remaining` · `Retry-After`

---

## Local Setup

### Option A — Docker Compose

```bash
cp backend/.env.example backend/.env     # set GEMINI_API_KEY & Clerk keys
cp frontend/.env.example frontend/.env   # set VITE_CLERK_PUBLISHABLE_KEY
docker compose up --build
```

If ports `18420` or `3000` are taken: `FRONTEND_PORT=18421 BACKEND_PORT=3090 docker compose up`.

### Option B — Without Docker for App Code

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up postgres redis
cd backend && npm install && npm run dev        # API on http://localhost:3000
cd backend && npm run worker:dev                # BullMQ worker process
cd frontend && npm install && npm run dev       # UI on http://localhost:18420
```

**UI Routes:** `#/ask` (Playground) · `#/overview` · `#/documents` · `#/cache` · `#/jobs` · `#/architecture` · `#/single-flight` · `#/engineering`

---

## Deployment (Vercel + Render)

1. **Frontend (Vercel)** — Import the repo with **Root Directory** `frontend` ([`frontend/vercel.json`](frontend/vercel.json) configures build, SPA rewrites, and security headers). Set `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_API_BASE_URL` (your Render API URL, no trailing slash).
2. **Backend (Render)** — Create a Blueprint from [`render.yaml`](render.yaml) (provisions `cacheiq-api`, `cacheiq-worker`, `cacheiq-redis` with `noeviction`, and `cacheiq-db`). Set `GEMINI_API_KEY`, Clerk keys, and `CLIENT_ORIGINS` (your Vercel URL, no trailing slash).
3. **One-time DB init** — Run [`backend/sql/init.sql`](backend/sql/init.sql) once against the Render Postgres external URL:
   ```bash
   psql "<EXTERNAL_DATABASE_URL>" -f backend/sql/init.sql
   ```
   *(Free-tier alternative: drop `cacheiq-worker` from `render.yaml` and set `RUN_WORKER=true` on `cacheiq-api`, keeping the 512 MB RAM limit in mind.)*

---

## Testing & CI

GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs on pushes to `main` / `feat/**` and pull requests to `main`:

- **Backend (`21/21` passing)**: `node --check` entry points + `npm test`
- **Frontend (`28/28` passing)**: `npm run lint` + `vite build` + `npm test`

```bash
(cd backend && npm test)
(cd frontend && npm run lint && npm test)
# Raise RATE_LIMIT_MAX_REQUESTS=5000 in backend/.env before benchmarking 1,000 queries:
(cd backend && npm run benchmark)
```

---

## Engineering Highlights

- **Two-layer cache order**: SHA-256 Redis exact-match runs *before* local embedding to avoid vectorizing exact repeats (`2ms` p50).
- **Document-scoped caching**: Selected `documentIds` are hashed into `docScope` in both Redis keys and `pgvector` rows so filtered and unfiltered queries never collide.
- **Prompt-injection hardening**: `buildRAGPrompt` escapes `<context>` breakout tags and sanitizes source labels before sending retrieved chunks to Gemini.
- **Dual rate-limit buckets**: Read-only `GET`/`HEAD` requests use a separate, higher sliding-window quota so UI polling never drains the `60/min` chat/mutation limit.
- **Graceful degradation**: Redis outages fail open on cache and rate limiting; zero-chunk namespaces fall back to plain LLM (`X-RAG-Chunks-Used: 0`); transient LLM errors retry with exponential backoff before returning `503`.
- **Resilient workers**: BullMQ jobs use `documentId` idempotency checks, `3` exponential-backoff retries, and bounded concurrency.

---

## Resume Bullets (Measured)

```text
CacheIQ — RAG Pipeline with Two-Layer Semantic Caching
Node.js · Express · PostgreSQL (pgvector) · Redis · BullMQ · Gemini · Clerk · React · Docker

• Built a two-layer semantic cache (Redis SHA-256 exact match + pgvector HNSW cosine similarity)
  in front of a RAG pipeline, cutting p50 latency from 841ms on LLM misses to 2ms on Redis
  hits and 16ms on semantic hits across a 1,000-query benchmark (98.5% hit rate, 0 errors).
• Eliminated embedding API cost by running Xenova/all-MiniLM-L6-v2 (384-dim) locally and
  offloading document chunking/ingestion to idempotent, bounded-concurrency BullMQ workers.
• Implemented Clerk auth with per-user namespace isolation, document-scoped kb_version
  invalidation, Redis SET NX EX single-flight locking, Lua sliding-window rate limiting (429),
  prompt-fence sanitization, and Svix-verified user-deletion cleanup webhooks.
• Built a React 19 + Vite web UI with a live cache-trace playground, BullMQ jobs monitor with
  retry, animated architecture and single-flight walkthroughs, and Redis-backed metrics.
```
