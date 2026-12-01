// src/queues/embeddingQueue.js
// Central BullMQ queue definitions for async background processing:
//   - embed-document       : chunk + embed uploaded docs into `documents` table
//   - cache-warm           : pre-populate cache_entries from FAQ lists
//   - batch-embed          : bulk Q&A cache seeding
//   - invalidate-namespace : purge stale cache_entries + Redis keys on doc changes

import { Queue } from 'bullmq';
import { createRedisConnection } from '../config/redis.js';

const connection = createRedisConnection();

const defaultJobOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 1000,
  },
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 500 },
};

export const QUEUE_NAMES = {
  EMBED_DOCUMENT: 'embed-document',
  CACHE_WARM: 'cache-warm',
  BATCH_EMBED: 'batch-embed',
  INVALIDATE_NAMESPACE: 'invalidate-namespace',
};

export const embedDocumentQueue = new Queue(QUEUE_NAMES.EMBED_DOCUMENT, {
  connection,
  defaultJobOptions,
});

export const cacheWarmQueue = new Queue(QUEUE_NAMES.CACHE_WARM, {
  connection,
  defaultJobOptions,
});

export const batchEmbedQueue = new Queue(QUEUE_NAMES.BATCH_EMBED, {
  connection,
  defaultJobOptions,
});

export const invalidateNamespaceQueue = new Queue(QUEUE_NAMES.INVALIDATE_NAMESPACE, {
  connection,
  defaultJobOptions,
});

export const allQueues = [
  embedDocumentQueue,
  cacheWarmQueue,
  batchEmbedQueue,
  invalidateNamespaceQueue,
];

export async function closeQueues() {
  await Promise.allSettled(allQueues.map((q) => q.close()));
  connection.disconnect();
}

