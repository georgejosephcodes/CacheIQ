// workers/worker.js
// BullMQ worker process — runs in a separate container from the API server.

import 'dotenv/config';
import { closeDocumentWorkers } from '../src/workers/documentWorker.js';
import { closeCacheWarmWorker } from '../src/workers/cacheWarmWorker.js';
import { closeBatchEmbedWorker } from '../src/workers/batchEmbedWorker.js';
import pool from '../src/config/db.js';
import redis from '../src/config/redis.js';

console.log('[worker] CacheIQ worker process started. Listening for BullMQ jobs...');

async function shutdown(signal) {
  console.log(`[worker] ${signal} received, closing workers gracefully...`);
  try {
    await Promise.all([
      closeDocumentWorkers(),
      closeCacheWarmWorker(),
      closeBatchEmbedWorker(),
    ]);
    await pool.end();
    redis.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('[worker] Error during shutdown:', err.message);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

