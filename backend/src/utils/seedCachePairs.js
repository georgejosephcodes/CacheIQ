// src/utils/seedCachePairs.js
// Shared helper used by cacheWarmWorker and batchEmbedWorker to batch-embed
// Q&A pairs and populate both Redis (Layer 1) and pgvector (Layer 2).

import { hashQuery } from './hashQuery.js';
import { embedBatch } from '../services/embeddings.js';
import { setExactMatch, getKbVersion } from '../services/redisCache.js';
import { insertCacheEntry } from '../services/vectorStore.js';
import { CACHE_TTL_SECONDS, DEFAULT_LLM_MODEL } from '../config/constants.js';

const BATCH_SIZE = 20;

/**
 * Embed and store an array of { query, response } pairs in bounded mini-batches.
 *
 * @param {object} params
 * @param {string} [params.namespace='default']
 * @param {string} [params.model=DEFAULT_LLM_MODEL]
 * @param {Array<{query: string, response: string}>} params.pairs
 * @param {number} [params.ttlSeconds=CACHE_TTL_SECONDS]
 * @returns {Promise<number>} Count of seeded pairs
 */
export async function seedCachePairs({
  namespace = 'default',
  model = DEFAULT_LLM_MODEL,
  pairs = [],
  ttlSeconds = CACHE_TTL_SECONDS,
}) {
  const validPairs = pairs.filter(
    (p) => typeof p?.query === 'string' && p.query.trim() && typeof p?.response === 'string' && p.response.trim()
  );

  const kbVersion = (await getKbVersion(namespace)) ?? 1;
  let seeded = 0;

  // Process in bounded mini-batches to avoid memory spikes on large imports
  for (let i = 0; i < validPairs.length; i += BATCH_SIZE) {
    const batch = validPairs.slice(i, i + BATCH_SIZE);
    const embeddings = await embedBatch(batch.map((p) => p.query.trim()));

    await Promise.all(
      batch.map(async (pair, idx) => {
        const queryText = pair.query.trim();
        const response = pair.response.trim();
        const queryHash = hashQuery(`${model}:${queryText}`);

        await Promise.all([
          setExactMatch(namespace, `v${kbVersion}:${queryHash}`, response, ttlSeconds),
          insertCacheEntry({
            namespace,
            queryText,
            queryHash,
            embedding: embeddings[idx],
            response,
            model,
            kbVersion,
            ttlSeconds,
          }),
        ]);
        seeded += 1;
      })
    );
  }

  return seeded;
}

