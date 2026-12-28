// src/workers/documentWorker.js
// BullMQ workers for async document ingestion and namespace cache invalidation.
// Runs inside the dedicated `worker` container so CPU-bound embedding never
// blocks the Express API event loop.

import { Worker } from 'bullmq';
import { createRedisConnection } from '../config/redis.js';
import { QUEUE_NAMES } from '../queues/embeddingQueue.js';
import { embedBatch } from '../services/embeddings.js';
import { insertChunks, documentExists } from '../services/documentStore.js';
import { deleteNamespaceCache, bumpKbVersion } from '../services/redisCache.js';
import { deleteCacheByNamespace } from '../services/vectorStore.js';

const workerConnection = createRedisConnection();
const invalidationConnection = createRedisConnection();

/**
 * Worker 1: `embed-document`
 * Embeds chunk texts in batch and inserts them into `documents`, then purges
 * stale cached answers for the affected namespace.
 */
export const documentWorker = new Worker(
  QUEUE_NAMES.EMBED_DOCUMENT,
  async (job) => {
    const { documentId, namespace, source, chunks, metadata = {} } = job.data;

    // Idempotency guard: if a retry fires after DB insert succeeded, skip cleanly
    if (await documentExists(documentId)) {
      console.log(`[documentWorker] Document ${documentId} already exists, skipping.`);
      return { documentId, status: 'already_exists', insertedCount: 0 };
    }

    const embeddings = await embedBatch(chunks.map((c) => c.content));
    const embeddedChunks = chunks.map((chunk, i) => ({
      ...chunk,
      embedding: embeddings[i],
    }));

    const { insertedCount } = await insertChunks({
      documentId,
      namespace,
      source,
      chunks: embeddedChunks,
      metadata,
    });

    // Bump kb_version so older cached answers are skipped immediately, then purge stale rows
    const nextVersion = await bumpKbVersion(namespace);
    await Promise.all([
      deleteNamespaceCache(namespace),
      deleteCacheByNamespace(namespace, nextVersion),
    ]);

    return { documentId, namespace, insertedCount, status: 'ingested' };
  },
  {
    connection: workerConnection,
    concurrency: Number(process.env.WORKER_CONCURRENCY) || 4,
  }
);

documentWorker.on('completed', (job, result) => {
  console.log(
    `[documentWorker] Job ${job.id} completed (${result.insertedCount} chunks, ns="${job.data.namespace}")`
  );
});

documentWorker.on('failed', (job, err) => {
  console.error(`[documentWorker] Job ${job?.id} failed:`, err.message);
});

/**
 * Worker 2: `invalidate-namespace`
 * Purges both Redis and pgvector caches for a namespace (triggered on doc delete).
 */
export const invalidateWorker = new Worker(
  QUEUE_NAMES.INVALIDATE_NAMESPACE,
  async (job) => {
    const { namespace } = job.data;

    const nextVersion = await bumpKbVersion(namespace);
    const [, deletedRows] = await Promise.all([
      deleteNamespaceCache(namespace),
      deleteCacheByNamespace(namespace, nextVersion),
    ]);

    return { namespace, deletedRows };
  },
  {
    connection: invalidationConnection,
    concurrency: 2,
  }
);

invalidateWorker.on('completed', (job, result) => {
  console.log(
    `[invalidateWorker] Purged cache for ns="${result.namespace}" (${result.deletedRows} pgvector rows)`
  );
});

invalidateWorker.on('failed', (job, err) => {
  console.error(`[invalidateWorker] Job ${job?.id} failed:`, err.message);
});

export async function closeDocumentWorkers() {
  await Promise.all([documentWorker.close(), invalidateWorker.close()]);
}

