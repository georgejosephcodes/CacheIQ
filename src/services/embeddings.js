// src/services/embeddings.js
// Embedding service using LangChain + @xenova/transformers (runs locally, no API key needed).
// Model: all-MiniLM-L6-v2 → 384-dimensional vectors
//
// Critical design rule:
//   The SAME model must be used for BOTH document chunks AND query strings.
//   Vectors are only comparable if they live in the same embedding space.
//   Mixing models = garbage similarity scores.
//
// Why local model instead of OpenAI embeddings?
//   - Zero extra API cost on every query
//   - No network latency for embedding
//   - all-MiniLM-L6-v2 is fast (~5ms) and accurate enough for semantic cache
//
// Query embeddings: called SYNCHRONOUSLY in the request path (after Redis miss)
// Document embeddings: called inside BullMQ workers (async, Phase 4)

import { HuggingFaceTransformersEmbeddings } from '@langchain/community/embeddings/hf_transformers';

// Singleton — model loads once at startup (~22MB), reused for every request.
// Loading on first call would add ~2s latency to the first request.
let embedder = null;

function getEmbedder() {
  if (!embedder) {
    embedder = new HuggingFaceTransformersEmbeddings({
      modelName: 'Xenova/all-MiniLM-L6-v2',
    });
  }
  return embedder;
}

/**
 * Embed a single string → 384-dim float array.
 * Used for: query embedding during cache lookup (synchronous, in request path).
 *
 * @param {string} text
 * @returns {Promise<number[]>} 384-dimensional embedding vector
 */
export async function embedText(text) {
  const model = getEmbedder();
  const [vector] = await model.embedDocuments([text]);
  return vector;
}

/**
 * Embed multiple strings in one batch → array of 384-dim float arrays.
 * Used for: document chunk embedding inside BullMQ workers (Phase 4).
 *
 * @param {string[]} texts
 * @returns {Promise<number[][]>}
 */
export async function embedBatch(texts) {
  const model = getEmbedder();
  return model.embedDocuments(texts);
}

