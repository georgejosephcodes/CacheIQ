// src/services/documentStore.js
// CRUD operations for the `documents` pgvector table (RAG knowledge base).
// Logical documents are split into multiple chunk rows; all chunks from the
// same upload share `metadata.documentId` so they can be queried or deleted as one unit.

import { randomUUID } from 'crypto';
import pool from '../config/db.js';
import { toPgVector } from './vectorStore.js';

const INSERT_BATCH_SIZE = 500;

/**
 * Batch-insert embedded document chunks into the `documents` table in one transaction.
 *
 * @param {object} params
 * @param {string} [params.documentId] - Logical document UUID (generated if omitted)
 * @param {string} params.namespace
 * @param {string} [params.source='unknown'] - Filename or source identifier
 * @param {Array<{content: string, chunkIndex: number, embedding: number[]}>} params.chunks
 * @param {object} [params.metadata={}]
 * @returns {Promise<{documentId: string, insertedCount: number}>}
 */
export async function insertChunks({
  documentId = randomUUID(),
  namespace,
  source = 'unknown',
  chunks,
  metadata = {},
}) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return { documentId, insertedCount: 0 };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const chunkMetadata = JSON.stringify({ ...metadata, documentId });
    let insertedCount = 0;

    // Slice below PostgreSQL's 65,535 bind-parameter limit (500 * 6 = 3,000 params/query)
    for (let start = 0; start < chunks.length; start += INSERT_BATCH_SIZE) {
      const slice = chunks.slice(start, start + INSERT_BATCH_SIZE);
      const values = [];
      const placeholders = slice.map((chunk, i) => {
        const offset = i * 6;
        values.push(
          namespace,
          chunk.content,
          toPgVector(chunk.embedding),
          source,
          chunk.chunkIndex ?? start + i,
          chunkMetadata
        );
        return `($${offset + 1}, $${offset + 2}, $${offset + 3}::vector, $${offset + 4}, $${offset + 5}, $${offset + 6}::jsonb)`;
      });

      const result = await client.query(
        `INSERT INTO documents (namespace, content, embedding, source, chunk_index, metadata)
         VALUES ${placeholders.join(', ')}`,
        values
      );
      insertedCount += result.rowCount ?? slice.length;
    }

    await client.query('COMMIT');
    return { documentId, insertedCount };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Check whether chunks for a given logical `documentId` already exist.
 * Used to keep BullMQ embed-document jobs idempotent on retries.
 *
 * @param {string} documentId
 * @returns {Promise<boolean>}
 */
export async function documentExists(documentId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM documents WHERE metadata->>'documentId' = $1 LIMIT 1`,
    [documentId]
  );
  return rows.length > 0;
}

export const DOCUMENT_LIST_LIMIT = 200;

/**
 * List logical documents across all namespaces, newest first.
 * The id falls back to the row id exactly as deleteByDocumentId() does.
 *
 * @returns {Promise<Array<{id: string, source: string, namespace: string, passages: number, addedAt: Date}>>}
 */
export async function listDocuments(namespace = null) {
  const { rows } = namespace
    ? await pool.query(
      `SELECT COALESCE(metadata->>'documentId', id::text) AS id,
              MIN(source) AS source,
              namespace,
              COUNT(*)::int AS passages,
              MIN(created_at) AS "addedAt"
       FROM documents
       WHERE namespace = $1
       GROUP BY 1, namespace
       ORDER BY "addedAt" DESC
       LIMIT $2`,
      [namespace, DOCUMENT_LIST_LIMIT]
    )
    : await pool.query(
      `SELECT COALESCE(metadata->>'documentId', id::text) AS id,
              MIN(source) AS source,
              namespace,
              COUNT(*)::int AS passages,
              MIN(created_at) AS "addedAt"
       FROM documents
       GROUP BY 1, namespace
       ORDER BY "addedAt" DESC
       LIMIT $1`,
      [DOCUMENT_LIST_LIMIT]
    );
  return rows;
}

/**
 * Delete all chunks belonging to a logical `documentId` (or matching a single chunk row `id`).
 * When `namespace` is provided, only deletes chunks owned by that namespace.
 *
 * @param {string} id - Logical documentId or chunk UUID
 * @param {string|null} [namespace=null]
 * @returns {Promise<{deletedCount: number, namespace: string|null}>}
 */
export async function deleteByDocumentId(id, namespace = null) {
  const { rows } = namespace
    ? await pool.query(
      `DELETE FROM documents
       WHERE (metadata->>'documentId' = $1 OR id::text = $1)
         AND namespace = $2
       RETURNING namespace`,
      [id, namespace]
    )
    : await pool.query(
      `DELETE FROM documents
       WHERE metadata->>'documentId' = $1 OR id::text = $1
       RETURNING namespace`,
      [id]
    );

  return {
    deletedCount: rows.length,
    namespace: rows[0]?.namespace ?? null,
  };
}

/**
 * Delete all document chunks belonging to a namespace (used by Clerk user.deleted webhook).
 *
 * @param {string} namespace
 * @returns {Promise<number>}
 */
export async function deleteDocumentsByNamespace(namespace) {
  const result = await pool.query('DELETE FROM documents WHERE namespace = $1', [namespace]);
  return result.rowCount ?? 0;
}

