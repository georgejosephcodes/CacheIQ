// workers/worker.js
// BullMQ worker process — runs in a separate container from the API server.

import 'dotenv/config';
import { closeDocumentWorkers } from '../src/workers/documentWorker.js';

console.log('[worker] CacheIQ worker process started. Listening for BullMQ jobs...');

// Commit 13 workers will be added here:
// import '../src/workers/cacheWarmWorker.js';
// import '../src/workers/batchEmbedWorker.js';

async function shutdown(signal) {
  console.log(`[worker] ${signal} received, closing workers gracefully...`);
  try {
    await closeDocumentWorkers();
    process.exit(0);
  } catch (err) {
    console.error('[worker] Error during shutdown:', err.message);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

