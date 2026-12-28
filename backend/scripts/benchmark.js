// scripts/benchmark.js
// Benchmarks CacheIQ with 1000 queries (mix of misses, paraphrases, and exact repeats)
// and prints real hit rate + p50/p95/p99 latency breakdown.
//
// Usage:
//   RATE_LIMIT_MAX_REQUESTS=5000 docker compose up -d --build
//   CLERK_BENCHMARK_TOKEN=... npm run benchmark

import 'dotenv/config';
import { fileURLToPath } from 'url';

const BASE_URL = process.env.BENCHMARK_URL ?? 'http://localhost:3000';
const TOTAL_QUERIES = parseInt(process.env.BENCHMARK_COUNT ?? '1000', 10);
const NAMESPACE = `bench_${Date.now()}`;

const BENCHMARK_DOC = `
CacheIQ Product Guide:
1. Refunds: Annual plans include a 30-day full refund guarantee from the purchase date. Monthly plans can be canceled anytime with no cancellation fee.
2. Pricing: Starter plan costs $19/month for up to 50,000 requests. Pro plan costs $79/month for 500,000 requests and priority support.
3. Rate Limits: Default API rate limit is 60 requests per minute per IP using a Redis sliding window.
4. Embeddings: CacheIQ uses Xenova/all-MiniLM-L6-v2 locally to generate 384-dimensional vectors with zero external embedding API fees.
5. Cache Layers: Layer 1 is Redis exact-match via SHA-256 hash. Layer 2 is PostgreSQL pgvector cosine similarity with an HNSW index and a 0.85 threshold.
6. Async Workers: Document chunking and embedding run asynchronously on BullMQ workers backed by Redis.
7. Security: All endpoints validate request bodies with Zod and return HTTP 422 on invalid input.
8. Invalidation: Deleting a document or calling PUT /admin/invalidate bumps kb_version and purges stale cached answers for that namespace.
9. Fallback: When no RAG chunks match in the namespace, CacheIQ sets X-RAG-Chunks-Used to 0 and falls back to a plain LLM call.
10. Stampede Protection: Identical concurrent cache misses share a single-flight Redis SET NX EX lock so the LLM is only called once.
`.trim();

// 10 canonical queries + close paraphrases (expected semantic hits on first ask, exact hits after)
const TOPIC_GROUPS = [
  [
    'What is the refund policy for annual plans?',
    'What is your refund policy on annual plans?',
    'Tell me the refund policy for annual plans.',
  ],
  [
    'How much does the Starter plan cost?',
    'What is the price of the Starter plan?',
    'How much is the Starter plan per month?',
  ],
  [
    'What is the default API rate limit?',
    'What is your default rate limit per minute?',
    'How many requests per minute does the API allow?',
  ],
  [
    'Which embedding model does CacheIQ use?',
    'What model does CacheIQ use for embeddings?',
    'Which local embedding model is used by CacheIQ?',
  ],
  [
    'What are the two cache layers in CacheIQ?',
    'How do the two cache layers work in CacheIQ?',
    'What are Layer 1 and Layer 2 in CacheIQ?',
  ],
  [
    'How are document embeddings processed asynchronously?',
    'How does CacheIQ run document embedding in the background?',
    'What runs async document chunking and embedding?',
  ],
  [
    'How does CacheIQ validate API request bodies?',
    'What does CacheIQ use to validate request payloads?',
    'What HTTP status does CacheIQ return on invalid request body?',
  ],
  [
    'How does namespace cache invalidation work?',
    'What happens when PUT /admin/invalidate is called?',
    'How does kb_version handle stale cache invalidation?',
  ],
  [
    'What happens when no RAG chunks match a query?',
    'What does CacheIQ do if zero RAG chunks are found?',
    'How does fallback work when no RAG chunks match?',
  ],
  [
    'How does CacheIQ prevent cache stampedes?',
    'How does single-flight locking prevent duplicate LLM calls?',
    'What stops concurrent identical misses from calling the LLM repeatedly?',
  ],
];

let authHeader = {};

function initAuth() {
  const token = process.env.CLERK_BENCHMARK_TOKEN;
  if (!token) throw new Error('Set CLERK_BENCHMARK_TOKEN to a valid Clerk session JWT.');
  authHeader = { Authorization: `Bearer ${token}` };
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const avg = sorted.length
    ? Math.round(sorted.reduce((sum, v) => sum + v, 0) / sorted.length)
    : 0;
  return {
    count: sorted.length,
    avgMs: avg,
    p50Ms: Math.round(percentile(sorted, 50)),
    p95Ms: Math.round(percentile(sorted, 95)),
    p99Ms: Math.round(percentile(sorted, 99)),
  };
}

async function waitForDocReady(documentId) {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${BASE_URL}/admin/jobs`, { headers: authHeader });
    if (res.ok) {
      const data = await res.json();
      const embedQ = data.queues?.find((q) => q.name === 'embed-document');
      if (embedQ && embedQ.counts.active === 0 && embedQ.counts.waiting === 0) return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function sendChat(query) {
  const start = performance.now();
  const res = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader },
    body: JSON.stringify({
      namespace: NAMESPACE,
      messages: [{ role: 'user', content: query }],
    }),
  });
  await res.arrayBuffer();
  const latencyMs = performance.now() - start;

  return {
    status: res.status,
    cache: res.headers.get('x-cache') ?? 'NONE',
    layer: res.headers.get('x-cache-layer') ?? 'NONE',
    latencyMs,
  };
}

async function main() {
  console.log(`[benchmark] Target: ${BASE_URL}, Queries: ${TOTAL_QUERIES}, Namespace: ${NAMESPACE}`);

  initAuth();

  // 1. Upload benchmark knowledge-base document
  const docRes = await fetch(`${BASE_URL}/api/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader },
    body: JSON.stringify({
      namespace: NAMESPACE,
      source: 'benchmark-guide.md',
      content: BENCHMARK_DOC,
    }),
  });
  if (!docRes.ok) {
    throw new Error(`Document upload failed (${docRes.status}): ${await docRes.text()}`);
  }
  const { documentId } = await docRes.json();
  await waitForDocReady(documentId);
  console.log(`[benchmark] Uploaded & embedded doc ${documentId}`);

  // 2. Build 1000-query workload: ~65% exact repeats, ~35% paraphrases (first 10 canonical warm the topics)
  const queries = [];
  for (let i = 0; i < TOTAL_QUERIES; i++) {
    const group = TOPIC_GROUPS[i % TOPIC_GROUPS.length];
    const isParaphrase = i >= TOPIC_GROUPS.length && i % 3 === 0;
    const text = isParaphrase ? group[1 + (i % (group.length - 1))] : group[0];
    queries.push(text);
  }

  // 3. Execute workload
  const stats = { exact: [], semantic: [], miss: [], all: [], errors: 0, rateLimited: 0 };

  for (let i = 0; i < queries.length; i++) {
    const r = await sendChat(queries[i]);
    if (r.status === 429) {
      stats.rateLimited++;
      continue;
    }
    if (r.status !== 200) {
      stats.errors++;
      continue;
    }

    stats.all.push(r.latencyMs);
    if (r.cache === 'HIT' && r.layer === 'EXACT') stats.exact.push(r.latencyMs);
    else if (r.cache === 'HIT' && r.layer === 'SEMANTIC') stats.semantic.push(r.latencyMs);
    else stats.miss.push(r.latencyMs);

    if ((i + 1) % 200 === 0) {
      console.log(`[benchmark] Progress: ${i + 1}/${queries.length}`);
    }
  }

  const totalOk = stats.all.length;
  const totalHits = stats.exact.length + stats.semantic.length;
  const hitRate = totalOk > 0 ? ((totalHits / totalOk) * 100).toFixed(1) : '0.0';

  console.log('\n=== CacheIQ Benchmark Results ===');
  console.table({
    Overall: summarize(stats.all),
    'Exact Hit (Redis)': summarize(stats.exact),
    'Semantic Hit (pgvector)': summarize(stats.semantic),
    'Cache Miss (RAG + LLM)': summarize(stats.miss),
  });
  console.log(
    `Hit Rate: ${hitRate}% (${totalHits}/${totalOk}) | Errors: ${stats.errors} | Rate-limited (429): ${stats.rateLimited}`
  );

  // 4. Cleanup benchmark namespace + document
  await fetch(`${BASE_URL}/admin/invalidate`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeader },
    body: JSON.stringify({ namespace: NAMESPACE }),
  });
  await fetch(`${BASE_URL}/api/documents/${documentId}`, { method: 'DELETE', headers: authHeader });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[benchmark] Failed:', err.message);
    process.exit(1);
  });
}

