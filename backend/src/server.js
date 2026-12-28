// src/server.js
// Express entry point.

import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import express from 'express';
import cors from 'cors';

import chatRouter from './routes/chat.js';
import documentsRouter from './routes/documents.js';
import metricsRouter from './routes/metrics.js';
import webhooksRouter from './routes/webhooks.js';
import { apiRateLimiter } from './middleware/rateLimiter.js';
import { requireAuth } from './middleware/requireAuth.js';
import { embedText } from './services/embeddings.js';
import adminRouter from './routes/admin.js';
import pool from './config/db.js';
import redis from './config/redis.js';
import { closeQueues } from './queues/embeddingQueue.js';

const app = express();
const PORT = process.env.PORT ?? 3000;

// Only set this behind a proxy you control: it makes X-Forwarded-For decide req.ip.
// Express reads a number as a count of proxies, and text as addresses.
const { TRUST_PROXY } = process.env;
if (TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(TRUST_PROXY) ? Number(TRUST_PROXY) : TRUST_PROXY);

// ── Middleware ────────────────────────────────
app.disable('x-powered-by');
const corsOrigins = (process.env.CLIENT_ORIGINS ?? '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);
if (corsOrigins.length > 0) {
  app.use(cors({
    origin: corsOrigins,
    credentials: true,
    exposedHeaders: [
      'X-Cache',
      'X-Cache-Layer',
      'X-Similarity-Score',
      'X-RAG-Chunks-Used',
      'X-Latency-Ms',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'Retry-After',
    ],
  }));
}

// Clerk webhook must receive the exact raw JSON body for Svix HMAC verification.
app.use('/api/webhooks', express.raw({ type: 'application/json', limit: '1mb' }), webhooksRouter);

app.use(express.json({ limit: '10mb' }));

// ── Health check ──────────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));

// ── Routes ────────────────────────────────────
app.use('/api', apiRateLimiter, requireAuth);

// Phase 1: plain chat
app.use('/api/chat', chatRouter);

// Phase 3+: document ingestion
app.use('/api/documents', documentsRouter);

// Phase 4+: metrics
app.use('/api/metrics', metricsRouter);

// Phase 6+: admin
app.use('/admin', apiRateLimiter, requireAuth, adminRouter);

// ── 404 handler ───────────────────────────────
app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));

// ── Error handler ─────────────────────────────
app.use((err, _req, res, _next) => {
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error('[server] Unhandled error:', err.message);
  return res.status(500).json({ error: 'Internal server error.' });
});

// ── Start ─────────────────────────────────────
const initSql = await readFile(new URL('../sql/init.sql', import.meta.url), 'utf8');
await pool.query(initSql);
await pool.query('ALTER TABLE cache_entries ADD COLUMN IF NOT EXISTS doc_scope TEXT');
if (!process.env.CLERK_SECRET_KEY || !process.env.CLERK_PUBLISHABLE_KEY) {
  console.warn('[server] Warning: CLERK_PUBLISHABLE_KEY or CLERK_SECRET_KEY is not set; protected routes will reject requests.');
}

// Optional in-process BullMQ workers (useful for single-service / free-tier deploys).
// Leave unset when running the dedicated `npm run worker` service.
let closeWorkers = null;
if (process.env.RUN_WORKER === 'true') {
  const [{ closeDocumentWorkers }, { closeCacheWarmWorker }, { closeBatchEmbedWorker }] =
    await Promise.all([
      import('./workers/documentWorker.js'),
      import('./workers/cacheWarmWorker.js'),
      import('./workers/batchEmbedWorker.js'),
    ]);
  closeWorkers = () => Promise.allSettled([
    closeDocumentWorkers(),
    closeCacheWarmWorker(),
    closeBatchEmbedWorker(),
  ]);
  console.log('[server] RUN_WORKER=true — BullMQ workers started in-process.');
}

const server = app.listen(PORT, () => {
  console.log(`[server] CacheIQ running on http://localhost:${PORT}`);
  console.log(`[server] Health: http://localhost:${PORT}/health`);
  // Warm MiniLM in the background so the first request skips the ~15s cold start.
  embedText('warmup').catch((err) => console.warn('[server] Embedding warm-up failed:', err.message));
});

async function shutdown(signal) {
  console.log(`[server] ${signal} received, shutting down...`);
  server.close(async () => {
    await Promise.allSettled([
      closeWorkers?.(),
      closeQueues(),
      pool.end(),
    ]);
    redis.disconnect();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

export default app;

