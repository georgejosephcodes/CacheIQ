// src/services/vectorStore.js
// Layer 2 of the two-layer cache: semantic similarity via PostgreSQL + pgvector.
//
// Operates on the `cache_entries` table (separate from `documents` RAG table).
// Uses the cosine distance operator `<=>` backed by an HNSW index.
// Note: cosine similarity = 1 - cosine distance.

import pool from '../config/db.js';
import { SIMILARITY_THRESHOLD, CACHE_TTL_SECONDS, DEFAULT_LLM_MODEL } from '../config/constants.js';

/**
 * Format a numeric embedding array into pgvector's string literal format: "[0.1,0.2,...]".
 * @param {number[]|Float32Array} embedding
 * @returns {string}
 */
export function toPgVector(embedding) {
  return `[${Array.from(embedding).join(',')}]`;
}

/**
 * Search `cache_entries` for a semantically similar cached query within the same namespace.
 * Increments `hit_count` on match.
 *
 * @param {number[]|Float32Array} embedding - 384-dim query vector
 * @param {string} namespace - Tenant/app namespace
 * @param {number} [threshold=SIMILARITY_THRESHOLD] - Minimum cosine similarity (0..1)
 * @param {object} [options]
 * @param {string} [options.model] - Optional model filter
 * @param {number} [options.kbVersion] - Optional knowledge-base version filter
 * @returns {Promise<{id: string, queryText: string, response: string, model: string, similarity: number, tokensUsed: number}|null>}
 */
export async function searchSimilar(
  embedding,
  namespace,
  threshold = SIMILARITY_THRESHOLD,
  { model = null, kbVersion = null, docScope = null } = {}
) {
  const vectorStr = toPgVector(embedding);

  const { rows } = await pool.query(
    `SELECT
       id,
       query_text,
       response,
       model,
       kb_version,
       tokens_used,
       1 - (embedding <=> $1::vector) AS similarity
     FROM cache_entries
     WHERE namespace = $2
       AND (expires_at IS NULL OR expires_at > NOW())
       AND ($4::text IS NULL OR model = $4)
       AND ($5::int IS NULL OR kb_version = $5)
       AND doc_scope IS NOT DISTINCT FROM $6
       AND 1 - (embedding <=> $1::vector) >= $3
     ORDER BY embedding <=> $1::vector ASC
     LIMIT 1`,
    [vectorStr, namespace, threshold, model, kbVersion, docScope]
  );

  if (rows.length === 0) {
    return null;
  }

  const match = rows[0];

  // Track hit count in the background; don't block cache response latency
  pool.query(`UPDATE cache_entries SET hit_count = hit_count + 1 WHERE id = $1`, [match.id]).catch(
    (err) => console.warn('[vectorStore] Failed to increment hit_count:', err.message)
  );

  return {
    id: match.id,
    queryText: match.query_text,
    response: match.response,
    model: match.model,
    kbVersion: match.kb_version,
    tokensUsed: match.tokens_used,
    similarity: parseFloat(match.similarity),
  };
}

/**
 * Store a newly generated query/response pair in `cache_entries`.
 *
 * @param {object} entry
 * @param {string} entry.namespace
 * @param {string} entry.queryText
 * @param {string} entry.queryHash
 * @param {number[]|Float32Array} entry.embedding
 * @param {string} entry.response
 * @param {string} [entry.model=DEFAULT_LLM_MODEL]
 * @param {number} [entry.kbVersion=1]
 * @param {number} [entry.tokensUsed=0]
 * @param {number|null} [entry.ttlSeconds=CACHE_TTL_SECONDS]
 * @returns {Promise<string>} Inserted entry UUID
 */
export async function insertCacheEntry({
  namespace,
  queryText,
  queryHash,
  embedding,
  response,
  model = DEFAULT_LLM_MODEL,
  kbVersion = 1,
  docScope = null,
  tokensUsed = 0,
  ttlSeconds = CACHE_TTL_SECONDS,
}) {
  const vectorStr = toPgVector(embedding);
  const ttl = ttlSeconds && ttlSeconds > 0 ? ttlSeconds : null;

  const { rows } = await pool.query(
    `INSERT INTO cache_entries
       (namespace, query_text, query_hash, embedding, response, model, kb_version, doc_scope, tokens_used, expires_at)
     VALUES
       ($1, $2, $3, $4::vector, $5, $6, $7, $8, $9,
        CASE WHEN $10::int IS NOT NULL THEN NOW() + ($10 * INTERVAL '1 second') ELSE NULL END)
     RETURNING id`,
    [namespace, queryText, queryHash, vectorStr, response, model, kbVersion, docScope, tokensUsed, ttl]
  );

  return rows[0].id;
}

/**
 * Purge cached entries for a namespace (e.g., on document deletion or KB version bump).
 *
 * @param {string} namespace
 * @param {number|null} [kbVersion=null] - If provided, deletes only entries older than this version
 * @returns {Promise<number>} Number of deleted rows
 */
export async function deleteCacheByNamespace(namespace, kbVersion = null) {
  if (kbVersion !== null && kbVersion !== undefined) {
    const result = await pool.query(
      `DELETE FROM cache_entries WHERE namespace = $1 AND kb_version < $2`,
      [namespace, kbVersion]
    );
    return result.rowCount ?? 0;
  }

  const result = await pool.query(
    `DELETE FROM cache_entries WHERE namespace = $1`,
    [namespace]
  );
  return result.rowCount ?? 0;
}

