# CacheIQ

A Node.js RAG backend with a two-layer semantic cache (Redis exact-match + PostgreSQL `pgvector` cosine similarity), async BullMQ document ingestion, and local `all-MiniLM-L6-v2` embeddings.

## Architecture

```text
Client ─▶ Express API (Zod 422 + Redis sliding-window 429)
              │
              ▼
   [1] Redis Exact-Match (SHA-256 + kb_version) ── HIT ──▶ ~2ms p50 (0 LLM calls)
              │ MISS
              ▼
   [2] Redis Single-Flight Lock (SET NX EX) ─────── WAIT ─▶ deduplicates stampedes
              │ LEADER
              ▼
   [3] Embed (local all-MiniLM-L6-v2, 384-dim)
              │
              ▼
   [4] pgvector HNSW Search (cosine >= 0.85) ───── HIT ──▶ ~16ms p50 (backfills Redis)
              │ MISS
              ▼
   [5] RAG Top-K Chunks ─▶ Gemini (retry + backoff) ─▶ store Redis + pgvector ─▶ ~841ms p50

Async BullMQ Workers (separate container):
  POST /api/documents      ──▶ embed-document (chunk → embed → bulk insert + kb_version bump)
  DELETE /api/documents/:id ─▶ invalidate-namespace (bump kb_version + purge Redis & pgvector)
  POST /admin/batch-import ──▶ batch-embed (bounded concurrency Q&A cache seeding)
```

## Measured Benchmark (`scripts/benchmark.js`)

Run against Docker Compose (`cacheiq_app` + `cacheiq_worker` + `pgvector:pg16` + `redis:7-alpine`, `gemini-3.5-flash-lite`, 1,000-query workload mixing 10 canonical FAQ topics, paraphrases, and repeats, `0` errors):

| Path | Count | Avg | p50 | p95 | p99 |
|---|---:|---:|---:|---:|---:|
| **Overall** | 1,000 | 19 ms | 2 ms | 5 ms | 807 ms |
| **Exact Hit (Redis)** | 980 | 2 ms | 2 ms | 4 ms | 6 ms |
| **Semantic Hit (pgvector HNSW)** | 5 | 19 ms | 16 ms | 34 ms | 34 ms |
| **Cache Miss (RAG + Gemini)** | 15 | 1,088 ms | 841 ms | 4,513 ms | 4,513 ms |

- **Hit rate:** `98.5%` (`985/1000`) on the 10-topic FAQ repeat/paraphrase workload (`74.6%` on a 59-query cold mix).

## Layout

```text
backend/    Express API, BullMQ workers, SQL, benchmark (Node.js)
frontend/   Static web UI, and a small Node.js server that proxies API paths to the backend
```

## Quick Start

```bash
cp backend/.env.example backend/.env   # set GEMINI_API_KEY
docker compose up --build
```

If port 18420 or 3000 is taken, pick others: `FRONTEND_PORT=18421 BACKEND_PORT=3090 docker compose up`.

**Without Docker for the app code** (restarts on every change, one terminal each):

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up postgres redis   # databases only
cd backend && npm install && npm run dev              # API on http://localhost:3000
cd backend && npm run worker:dev                      # background jobs
cd frontend && npm run dev                            # UI on http://localhost:18420
```

**Endpoints & UIs:**
- **Web UI:** `http://localhost:18420/` (ask questions, see which layer answered, manage documents and cache)
- **Admin (add and delete documents):** `http://localhost:18420/#/admin`
- **Background jobs:** `http://localhost:18420/#/jobs`
- **Animated architecture:** `http://localhost:18420/#/architecture`
- **Engineering decisions:** `http://localhost:18420/#/engineering`
- **Metrics:** `http://localhost:18420/api/metrics`
- **Health:** `http://localhost:18420/health`

**Tests & Benchmark:**
```bash
(cd frontend && npm test)
cd backend && npm install && npm test
# Temporarily raise RATE_LIMIT_MAX_REQUESTS=5000 in backend/.env before benchmarking 1,000 queries:
npm run benchmark
```

## API Reference

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Service health check |
| `POST` | `/api/chat` | Cache check (`EXACT` → `SEMANTIC`) → RAG retrieval → Gemini completion |
| `POST` | `/api/documents` | Chunk & queue document for async embedding (`202`) |
| `GET` | `/api/documents` | List documents in every namespace, with status (`ready`, `reading`, `failed`) |
| `DELETE` | `/api/documents/:id` | Delete document chunks & queue namespace cache invalidation |
| `GET` | `/api/metrics` | Hit rates, RAG usage, latency averages, and estimated token savings |
| `POST` | `/admin/batch-import` | Bulk-seed Q&A pairs via BullMQ (`202`) |
| `PUT` | `/admin/invalidate` | Bump `kb_version` and purge namespace cache in Redis + pgvector |
| `GET` | `/admin/jobs` | Queue counts and the 20 most recent jobs |
| `POST` | `/admin/jobs/:queue/:id/retry` | Run a failed job again |

### Chat Response Headers

`X-Cache` (`HIT` \| `MISS` \| `BYPASS`) · `X-Cache-Layer` (`EXACT` \| `SEMANTIC` \| `NONE`) · `X-Similarity-Score` · `X-RAG-Chunks-Used` · `X-Latency-Ms` · `X-RateLimit-Limit` · `X-RateLimit-Remaining`

## Engineering Highlights

- **Two-layer cache order:** SHA-256 Redis exact-match runs *before* local embedding to avoid vectorizing exact repeats (`2ms` p50).
- **Local embeddings (`$0` API cost):** `Xenova/all-MiniLM-L6-v2` (384-dim) runs in-process via `@xenova/transformers` for both queries and worker-ingested chunks.
- **Stampede protection:** Redis `SET NX EX` single-flight lock with Lua token-verified release deduplicates concurrent identical misses.
- **Versioned invalidation (`kb_version`):** Document uploads, deletions, and `PUT /admin/invalidate` atomically increment the namespace `kb_version` and purge stale entries.
- **Graceful degradation:** Redis outages trip a `5s` bypass cooldown and fall straight through to RAG + LLM; zero-chunk namespaces fall back to plain LLM (`X-RAG-Chunks-Used: 0`); transient LLM errors retry with exponential backoff before returning `503`.
- **Resilient workers:** BullMQ jobs use `documentId` idempotency checks, `3` exponential-backoff retries, and bounded worker concurrency.

## Resume Bullets (Measured)

```text
CacheIQ — RAG Pipeline with Two-Layer Semantic Caching
Node.js · Express · PostgreSQL (pgvector) · Redis · BullMQ · Gemini · Docker

• Built a two-layer semantic cache (Redis SHA-256 exact match + pgvector HNSW cosine similarity)
  in front of a RAG pipeline, cutting p50 latency from 841ms on LLM misses to 2ms on Redis
  hits and 16ms on semantic hits across a 1,000-query benchmark (98.5% hit rate, 0 errors).
• Eliminated embedding API cost by running Xenova/all-MiniLM-L6-v2 (384-dim) locally and
  offloading document chunking/ingestion to idempotent, bounded-concurrency BullMQ workers.
• Implemented namespace-scoped kb_version invalidation, Redis SET NX EX single-flight stampede
  locking, Zod request validation (422), Redis Lua sliding-window rate limiting (429), and
  fail-open Redis outage bypass with exponential-backoff LLM retries.
• Built a web UI with an animated architecture walkthrough, a BullMQ jobs view with retry,
  and live cache metrics from Redis-backed /api/metrics.
```

