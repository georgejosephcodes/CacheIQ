// The animated walkthrough on the Architecture page. Data only, no DOM.
// `at` indexes PLACES. Times are medians from the README 1,000-query benchmark.
// Every step maps to actual backend code — nothing fabricated.

export const PLACES = [
  { name: 'You', does: 'Ask a question', tech: 'Browser', key: 'client' },
  { name: 'API gate', does: 'Auth, rate limit & Zod', tech: 'Express', key: 'gate' },
  { name: 'Exact cache', does: 'SHA-256 + kb_version', tech: 'Redis', key: 'exact' },
  { name: 'Single-flight', does: 'SET NX EX lock', tech: 'Redis lock', key: 'lock' },
  { name: 'Embedder', does: '384-dim vector', tech: 'MiniLM-L6', key: 'embed' },
  { name: 'Semantic cache', does: 'Cosine ≥ 0.85', tech: 'pgvector', key: 'similar' },
  { name: 'RAG lookup', does: 'Top-K doc chunks', tech: 'pgvector', key: 'rag' },
  { name: 'Gemini', does: 'Generate & cache', tech: 'Google AI', key: 'gemini' },
];

const gate = {
  at: 1,
  title: 'Request checks run first',
  text: 'The API verifies the Clerk session token, checks the Redis sliding-window rate limit (429 if exceeded), and validates the body with Zod (422 if malformed).',
  detail: 'Multi-turn conversations skip both cache layers to prevent wrong context hits.',
  badge: 'Clerk · 429 · 422',
};

const exactMiss = {
  at: 2,
  title: 'No exact match in Redis',
  text: 'CacheIQ hashes the normalized query, model name, and namespace kb_version with SHA-256. No key exists yet, so execution moves forward.',
  detail: 'Key format: cacheiq:cache:<namespace>:v<kb_version>:<sha256>.',
  badge: 'MISS',
};

const lockAcquire = {
  at: 3,
  title: 'Single-flight lock prevents stampedes',
  text: 'If ten identical requests arrive at once, one leader acquires a 30s Redis SET NX EX lock. Followers wait up to 15s for the leader to populate Redis.',
  detail: 'Released via Lua token check so a late request can never delete another lock.',
  badge: 'SET NX EX',
};

const embedLocal = {
  at: 4,
  title: 'Local embedding (zero API cost)',
  text: 'Because Layer 1 missed, Xenova/all-MiniLM-L6-v2 runs in-process to turn the question into a 384-dimension vector.',
  detail: 'Exact repeats never pay this CPU step because Redis runs first.',
  badge: '384-dim local',
};

export const STORIES = [
  {
    label: 'Exact hit',
    layer: 'exact',
    time: '2 ms',
    summary: 'Repeated question answered straight from Redis without embedding or calling Gemini.',
    steps: [
      {
        at: 0,
        title: 'Someone asks a repeated question',
        text: '“What is your refund policy?” Another user asked this exact question inside the same namespace and knowledge-base version.',
        detail: 'Headers will show X-Cache: HIT and X-Cache-Layer: EXACT.',
      },
      gate,
      {
        at: 2,
        found: true,
        title: 'Found: exact match in Redis',
        text: 'The SHA-256 + kb_version key hits in Redis. Neither the local embedding model nor pgvector nor Gemini runs.',
        detail: 'Token cost: 0. Typical benchmark median: 2 ms (p95: 4 ms).',
        badge: 'HIT · EXACT',
      },
      {
        at: 0,
        title: 'Returned in ~2 ms',
        text: 'The cached answer returns immediately with X-Cache: HIT, X-Cache-Layer: EXACT, and X-RAG-Chunks-Used: 0.',
        detail: 'Around 400× faster than a fresh Gemini generation.',
        badge: '2 ms p50',
      },
    ],
  },
  {
    label: 'Semantic hit',
    layer: 'similar',
    time: '16 ms',
    summary: 'Reworded question misses Redis, matches by meaning in pgvector, and backfills Redis.',
    steps: [
      {
        at: 0,
        title: 'Someone rephrases the question',
        text: '“Can I get my money back?” Different wording, same meaning as a previously cached refund question.',
        detail: 'Headers will show X-Cache: HIT, X-Cache-Layer: SEMANTIC, and X-Similarity-Score.',
      },
      gate,
      exactMiss,
      lockAcquire,
      embedLocal,
      {
        at: 5,
        found: true,
        backfill: true,
        title: 'Found: similar meaning in pgvector',
        text: 'HNSW cosine similarity search finds a live entry in the same namespace, model, and kb_version scoring ≥ 0.85. Before releasing the lock, it backfills Redis.',
        detail: 'Backfilling ensures the next repeat of this phrasing hits Redis in ~2 ms.',
        badge: 'HIT · SEMANTIC',
      },
      {
        at: 0,
        title: 'Returned in ~16 ms',
        text: 'Gemini was not called and zero LLM tokens were spent. Redis now holds this exact phrasing too.',
        detail: 'Typical benchmark median: 16 ms (p95: 34 ms).',
        badge: '16 ms p50',
      },
    ],
  },
  {
    label: 'Miss + RAG',
    layer: 'gemini',
    time: '841 ms',
    summary: 'New question retrieves top-K document chunks, calls Gemini, and stores into both caches.',
    steps: [
      {
        at: 0,
        title: 'Someone asks a brand-new question',
        text: '“Do you deliver to islands?” Nothing exact or semantically close exists in the cache yet.',
        detail: 'Headers will show X-Cache: MISS, X-Cache-Layer: NONE, and X-RAG-Chunks-Used.',
      },
      gate,
      exactMiss,
      lockAcquire,
      embedLocal,
      {
        at: 5,
        title: 'No similar question above 0.85',
        text: 'pgvector HNSW search returns no matching cache entry in this namespace/model/version. We reuse the same 384-dim embedding for RAG.',
        detail: 'Reusing the query vector avoids computing embeddings twice.',
        badge: 'MISS',
      },
      {
        at: 6,
        title: 'Retrieve top-K document passages',
        text: 'CacheIQ fetches up to TOP_K_CHUNKS (default 3) relevant chunks from the documents table and fences them as untrusted reference data.',
        detail: 'If a namespace has no matching chunks, it falls back cleanly to plain Gemini.',
        badge: 'Top-K RAG',
      },
      {
        at: 7,
        found: true,
        title: 'Gemini generates a grounded answer',
        text: 'The model reads the fenced passages and writes an answer. Transient failures retry up to 2 times with exponential backoff before returning 503.',
        detail: 'This is the only step that calls an external paid LLM API.',
        badge: '841 ms p50',
      },
      {
        at: 7,
        found: true,
        save: true,
        title: 'Stored in Redis and pgvector',
        text: 'As the response is sent, both Redis (exact key) and pgvector (384-dim vector) are populated, then the single-flight lock is released.',
        detail: 'Subsequent repeats hit Redis (~2 ms); paraphrases hit pgvector (~16 ms).',
        badge: 'Write-back',
      },
      {
        at: 0,
        title: 'Returned in ~841 ms',
        text: 'Only the first asker pays generation latency and token cost. Everyone asking similarly after gets a cached answer.',
        detail: 'Benchmark median: 841 ms (p95: 4,513 ms).',
        badge: 'Saved',
      },
    ],
  },
];

export const INGESTION_STEPS = [
  {
    step: '1',
    name: 'Upload API',
    tech: 'POST /api/documents',
    title: 'Validate, parse, and chunk immediately',
    text: 'Express validates the payload with Zod, extracts text (UTF-8 or base64 PDF via pdf-parse), splits it into overlapping chunks, and responds with HTTP 202.',
    detail: 'Heavy embedding never blocks the HTTP event loop.',
    file: 'backend/src/routes/documents.js',
  },
  {
    step: '2',
    name: 'BullMQ queue',
    tech: 'embed-document',
    title: 'Queued with idempotent documentId',
    text: 'The job is pushed to Redis with jobId = documentId, 3 attempts, and exponential backoff (1s base). Retries skip cleanly if chunks already exist.',
    detail: 'Also used for invalidate-namespace (on DELETE) and batch-embed (Q&A seeding).',
    file: 'backend/src/queues/embeddingQueue.js',
  },
  {
    step: '3',
    name: 'Worker embed',
    tech: 'concurrency: 4',
    title: 'Batch-embed in separate worker process',
    text: 'The standalone worker container runs Xenova/all-MiniLM-L6-v2 across all document chunks in batches.',
    detail: 'Checks documentExists(documentId) first so retries never duplicate rows.',
    file: 'backend/src/workers/documentWorker.js',
  },
  {
    step: '4',
    name: 'pgvector insert',
    tech: 'PostgreSQL transaction',
    title: 'Transactional batch insert',
    text: 'Chunks are inserted into the documents table in slices of 500 rows (well under PostgreSQL’s 65,535 bind-parameter limit).',
    detail: 'All chunks share metadata.documentId for atomic single-document deletion.',
    file: 'backend/src/services/documentStore.js',
  },
  {
    step: '5',
    name: 'Version bump & purge',
    tech: 'kb_version++',
    title: 'Invalidate stale cached answers',
    text: 'Once chunks commit, the worker increments the namespace kb_version in Redis (making old answers unreachable immediately) and purges stale Redis & pgvector rows.',
    detail: 'The document now appears as Ready on Admin and answers future RAG queries.',
    file: 'backend/src/services/redisCache.js',
  },
];
