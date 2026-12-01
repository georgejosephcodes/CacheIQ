// src/services/documentStore.js
// CRUD operations for the `documents` pgvector table (RAG knowledge base).
// Logical documents are split into multiple chunk rows; all chunks from the
// same upload share `metadata.documentId` so they can be queried or deleted as one unit.

import { randomUUID } from 'crypto';
import pool from '../config/db.js';
import { toPgVector } from './vectorStore.js';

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

    // Build parameterized multi-row VALUES clause
    const values = [];
    const placeholders = chunks.map((chunk, i) => {
      const offset = i * 6;
      const chunkMetadata = JSON.stringify({ ...metadata, documentId });
      values.push(
        namespace,
        chunk.content,
        toPgVector(chunk.embedding),
        source,
        chunk.chunkIndex ?? i,
        chunkMetadata
      );
      return `($${offset + 1}, $${offset + 2}, $${offset + 3}::vector, $${offset + 4}, $${offset + 5}, $${offset + 6}::jsonb)`;
    });

    const result = await client.query(
      `INSERT INTO documents (namespace, content, embedding, source, chunk_index, metadata)
       VALUES ${placeholders.join(', ')}`,
      values
    );

    await client.query('COMMIT');
    return { documentId, insertedCount: result.rowCount ?? chunks.length };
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

/**
 * Delete all chunks belonging to a logical `documentId` (or matching a single chunk row `id`).
 * Returns the affected namespace so callers can trigger cache invalidation.
 *
 * @param {string} id - Logical documentId or chunk UUID
 * @returns {Promise<{deletedCount: number, namespace: string|null}>}
 */
export async function deleteByDocumentId(id) {
  const { rows } = await pool.query(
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
 * Delete all document chunks for an entire namespace.
 *
 * @param {string} namespace
 * @returns {Promise<number>}
 */
export async function deleteByNamespace(namespace) {
  const result = await pool.query(
    `DELETE FROM documents WHERE namespace = $1`,
    [namespace]
  );
  return result.rowCount ?? 0;
}

