// workers/worker.js
// BullMQ worker process — runs in a separate container from the API server.
// Phase 4: workers are wired in here one by one.

import 'dotenv/config';

console.log('[worker] CacheIQ worker process started. Waiting for jobs...');

// Phase 4 imports go here:
// import '../src/workers/documentWorker.js';
// import '../src/workers/cacheWarmWorker.js';
// import '../src/workers/batchEmbedWorker.js';

// Keep the process alive
process.on('SIGTERM', () => {
  console.log('[worker] SIGTERM received, shutting down gracefully...');
  process.exit(0);
});

