// src/workers/batchEmbedWorker.js
// BullMQ worker for `batch-embed` jobs: bulk-seeds Q&A pairs from POST /admin/batch-import
// with bounded concurrency to protect memory and CPU.

import { Worker } from 'bullmq';
import { createRedisConnection } from '../config/redis.js';
import { QUEUE_NAMES } from '../queues/embeddingQueue.js';
import { seedCachePairs } from '../utils/seedCachePairs.js';
import { DEFAULT_LLM_MODEL } from '../config/constants.js';

const connection = createRedisConnection();

export const batchEmbedWorker = new Worker(
  QUEUE_NAMES.BATCH_EMBED,
  async (job) => {
    const { namespace = 'default', model = DEFAULT_LLM_MODEL, pairs = [], ttlSeconds } = job.data;

    const seededCount = await seedCachePairs({
      namespace,
      model,
      pairs,
      ttlSeconds,
    });

    return { namespace, totalReceived: pairs.length, seededCount };
  },
  {
    connection,
    concurrency: 2, // bounded concurrency for bulk imports
  }
);

batchEmbedWorker.on('completed', (job, result) => {
  console.log(
    `[batchEmbedWorker] Job ${job.id} seeded ${result.seededCount}/${result.totalReceived} pairs (ns="${result.namespace}")`
  );
});

batchEmbedWorker.on('failed', (job, err) => {
  console.error(`[batchEmbedWorker] Job ${job?.id} failed:`, err.message);
});

export async function closeBatchEmbedWorker() {
  await batchEmbedWorker.close();
}

