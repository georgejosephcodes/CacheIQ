// src/services/embeddings.js
// Embedding service using @xenova/transformers directly (runs locally, no API key needed).
// Model: Xenova/all-MiniLM-L6-v2 → 384-dimensional L2-normalized vectors.

import { env, pipeline } from '@xenova/transformers';

// Non-root Docker containers cannot write inside /app/node_modules
env.cacheDir = process.env.TRANSFORMERS_CACHE || '/tmp/transformers-cache';

// Singleton promise — loads once (~22MB), reused across requests even under concurrent cold start.
let extractorPromise = null;

function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2');
  }
  return extractorPromise;
}

/**
 * Embed a single string → 384-dim float array.
 * Used for: query embedding during cache lookup (synchronous, in request path).
 *
 * @param {string} text
 * @returns {Promise<number[]>} 384-dimensional embedding vector
 */
export async function embedText(text) {
  const [vector] = await embedBatch([text]);
  return vector;
}

const EMBED_BATCH_SIZE = 32;

/**
 * Embed multiple strings in bounded mini-batches → array of 384-dim float arrays.
 * Used for: document chunk embedding inside BullMQ workers (Phase 4).
 *
 * @param {string[]} texts
 * @returns {Promise<number[][]>}
 */
export async function embedBatch(texts) {
  if (!texts || texts.length === 0) return [];
  const extractor = await getExtractor();
  const vectors = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const output = await extractor(texts.slice(i, i + EMBED_BATCH_SIZE), {
      pooling: 'mean',
      normalize: true,
    });
    vectors.push(...output.tolist());
  }
  return vectors;
}

