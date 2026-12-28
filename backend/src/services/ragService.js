// src/services/ragService.js
// Retrieval-Augmented Generation (RAG) service.
// Runs on cache misses: searches the `documents` pgvector table for the top-k
// most relevant chunks in the caller's namespace using the already-computed
// query embedding.

import pool from '../config/db.js';
import { TOP_K_CHUNKS } from '../config/constants.js';
import { toPgVector } from './vectorStore.js';
import { embedText } from './embeddings.js';

const DEFAULT_MIN_SIMILARITY = 0.2;

/**
 * Retrieve the top-K most relevant document chunks for a query embedding.
 *
 * @param {number[]|Float32Array} queryEmbedding - 384-dim query vector
 * @param {string} namespace - Tenant/app namespace
 * @param {number} [topK=TOP_K_CHUNKS] - Max number of chunks to return
 * @param {object} [options]
 * @param {number} [options.minSimilarity=0.2] - Minimum cosine similarity to include a chunk
 * @returns {Promise<Array<{id: string, content: string, source: string, chunkIndex: number, similarity: number}>>}
 */
export async function retrieveContext(
  queryEmbedding,
  namespace,
  topK = TOP_K_CHUNKS,
  { minSimilarity = DEFAULT_MIN_SIMILARITY, documentIds = null } = {}
) {
  if (!queryEmbedding) {
    return [];
  }

  const vectorStr = toPgVector(queryEmbedding);
  const hasDocFilter = Array.isArray(documentIds) && documentIds.length > 0;

  const { rows } = hasDocFilter
    ? await pool.query(
      `SELECT
         id,
         content,
         source,
         chunk_index,
         1 - (embedding <=> $1::vector) AS similarity
       FROM documents
       WHERE namespace = $2
         AND embedding IS NOT NULL
         AND 1 - (embedding <=> $1::vector) >= $4
         AND COALESCE(metadata->>'documentId', id::text) = ANY($5::text[])
       ORDER BY embedding <=> $1::vector ASC
       LIMIT $3`,
      [vectorStr, namespace, topK, minSimilarity, documentIds]
    )
    : await pool.query(
      `SELECT
         id,
         content,
         source,
         chunk_index,
         1 - (embedding <=> $1::vector) AS similarity
       FROM documents
       WHERE namespace = $2
         AND embedding IS NOT NULL
         AND 1 - (embedding <=> $1::vector) >= $4
       ORDER BY embedding <=> $1::vector ASC
       LIMIT $3`,
      [vectorStr, namespace, topK, minSimilarity]
    );

  return rows.map((row) => ({
    id: row.id,
    content: row.content,
    source: row.source,
    chunkIndex: row.chunk_index,
    similarity: parseFloat(row.similarity),
  }));
}

/**
 * Convenience wrapper when the caller only has raw text (no pre-computed embedding).
 *
 * @param {string} queryText
 * @param {string} namespace
 * @param {number} [topK=TOP_K_CHUNKS]
 * @param {object} [options]
 * @returns {Promise<Array<{id: string, content: string, source: string, chunkIndex: number, similarity: number}>>}
 */
export async function retrieveContextForText(queryText, namespace, topK = TOP_K_CHUNKS, options = {}) {
  const queryEmbedding = await embedText(queryText);
  return retrieveContext(queryEmbedding, namespace, topK, options);
}

