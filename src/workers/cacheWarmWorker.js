// src/workers/cacheWarmWorker.js
// BullMQ worker for `cache-warm` jobs: pre-populates Redis + pgvector with FAQ Q&A pairs
// (or generates answers via RAG + LLM if a pair omits `response`).

import { Worker } from 'bullmq';
import { createRedisConnection } from '../config/redis.js';
import { QUEUE_NAMES } from '../queues/embeddingQueue.js';
import { seedCachePairs } from '../utils/seedCachePairs.js';
import { retrieveContextForText } from '../services/ragService.js';
import { plainCall, ragGroundedCall } from '../services/llmClient.js';
import { DEFAULT_LLM_MODEL } from '../config/constants.js';

const connection = createRedisConnection();

export const cacheWarmWorker = new Worker(
  QUEUE_NAMES.CACHE_WARM,
  async (job) => {
    const { namespace = 'default', model = DEFAULT_LLM_MODEL, pairs = [], ttlSeconds } = job.data;

    // Resolve any FAQ entries that only provided a `query` (warm via RAG + LLM)
    const resolvedPairs = [];
    for (const pair of pairs) {
      if (!pair?.query?.trim()) continue;

      if (pair.response?.trim()) {
        resolvedPairs.push(pair);
      } else {
        const chunks = await retrieveContextForText(pair.query, namespace);
        const { content } =
          chunks.length > 0
            ? await ragGroundedCall(pair.query, chunks, model)
            : await plainCall([{ role: 'user', content: pair.query }], model);
        resolvedPairs.push({ query: pair.query, response: content });
      }
    }

    const seededCount = await seedCachePairs({
      namespace,
      model,
      pairs: resolvedPairs,
      ttlSeconds,
    });

    return { namespace, seededCount };
  },
  {
    connection,
    concurrency: 2,
  }
);

cacheWarmWorker.on('completed', (job, result) => {
  console.log(
    `[cacheWarmWorker] Job ${job.id} warmed ${result.seededCount} entries (ns="${result.namespace}")`
  );
});

cacheWarmWorker.on('failed', (job, err) => {
  console.error(`[cacheWarmWorker] Job ${job?.id} failed:`, err.message);
});

export async function closeCacheWarmWorker() {
  await cacheWarmWorker.close();
}

