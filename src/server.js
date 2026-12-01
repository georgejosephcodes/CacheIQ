// src/server.js
// Express entry point.

import 'dotenv/config';
import express from 'express';
import cors from 'cors';

import chatRouter from './routes/chat.js';
import documentsRouter from './routes/documents.js';
import metricsRouter from './routes/metrics.js';
import { bullBoardRouter } from './queues/bullBoard.js';
import { rateLimiter } from './middleware/rateLimiter.js';
import docsRouter from './docs/scalar.js';
import adminRouter from './routes/admin.js';
import pool from './config/db.js';
import redis from './config/redis.js';
import { closeQueues } from './queues/embeddingQueue.js';

const app = express();
const PORT = process.env.PORT ?? 3000;

// ── Middleware ────────────────────────────────
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ── Health check ──────────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));

// ── Routes ────────────────────────────────────
app.use('/api', rateLimiter);

// Phase 1: plain chat
app.use('/api/chat', chatRouter);

// Phase 3+: document ingestion
app.use('/api/documents', documentsRouter);

// Phase 4+: Bull Board admin UI
app.use('/admin/queues', bullBoardRouter);

// Phase 4+: metrics
app.use('/api/metrics', metricsRouter);

// Phase 6+: Scalar API docs
app.use('/docs', docsRouter);

// Phase 6+: admin (mounted after /admin/queues so Bull Board UI isn't rate-limited)
app.use('/admin', rateLimiter, adminRouter);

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
const server = app.listen(PORT, () => {
  console.log(`[server] CacheIQ running on http://localhost:${PORT}`);
  console.log(`[server] Health: http://localhost:${PORT}/health`);
});

async function shutdown(signal) {
  console.log(`[server] ${signal} received, shutting down...`);
  server.close(async () => {
    await Promise.allSettled([closeQueues(), pool.end()]);
    redis.disconnect();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

export default app;

