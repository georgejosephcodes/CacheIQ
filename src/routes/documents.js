// src/routes/documents.js
// POST /api/documents  — ingest plain text, markdown, or base64 PDF into the RAG KB
// DELETE /api/documents/:id — delete document chunks and purge stale namespace cache

import { Router } from 'express';
import { randomUUID } from 'crypto';
import pdfParse from 'pdf-parse';
import { chunkText } from '../services/chunker.js';
import { embedBatch } from '../services/embeddings.js';
import { insertChunks, deleteByDocumentId } from '../services/documentStore.js';
import { deleteNamespaceCache } from '../services/redisCache.js';
import { deleteCacheByNamespace } from '../services/vectorStore.js';

const router = Router();

/**
 * Extract plain text from either raw text/markdown or a base64-encoded PDF.
 */
async function extractDocumentText({ content, contentType }) {
  if (contentType === 'application/pdf') {
    const buffer = Buffer.from(content, 'base64');
    const parsed = await pdfParse(buffer);
    return parsed.text;
  }
  return String(content ?? '');
}

/**
 * Invalidate both cache layers for a namespace after knowledge-base changes.
 */
async function invalidateNamespace(namespace) {
  await Promise.all([
    deleteNamespaceCache(namespace),
    deleteCacheByNamespace(namespace),
  ]);
}

router.post('/', async (req, res) => {
  const {
    namespace = 'default',
    source = 'untitled',
    content,
    contentType = 'text/plain',
    metadata = {},
  } = req.body ?? {};

  if (!content || typeof content !== 'string' || !content.trim()) {
    return res.status(400).json({ error: '`content` string is required.' });
  }

  try {
    const rawText = await extractDocumentText({ content, contentType });
    const chunks = await chunkText(rawText);

    if (chunks.length === 0) {
      return res.status(400).json({ error: 'Document produced zero non-empty chunks.' });
    }

    const documentId = randomUUID();
    const embeddings = await embedBatch(chunks.map((c) => c.content));

    const embeddedChunks = chunks.map((chunk, i) => ({
      ...chunk,
      embedding: embeddings[i],
    }));

    await insertChunks({
      documentId,
      namespace,
      source,
      chunks: embeddedChunks,
      metadata,
    });

    // Purge stale cached answers for this namespace so new knowledge takes effect
    await invalidateNamespace(namespace);

    return res.status(201).json({
      documentId,
      namespace,
      source,
      chunkCount: chunks.length,
      status: 'ingested',
    });
  } catch (err) {
    console.error('[documents] Ingestion error:', err.message);
    return res.status(500).json({ error: 'Document ingestion failed.', detail: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  const { id } = req.params;

  try {
    const { deletedCount, namespace } = await deleteByDocumentId(id);

    if (deletedCount === 0) {
      return res.status(404).json({ error: 'Document not found.' });
    }

    if (namespace) {
      await invalidateNamespace(namespace);
    }

    return res.json({
      documentId: id,
      namespace,
      deletedChunks: deletedCount,
      status: 'deleted',
    });
  } catch (err) {
    console.error('[documents] Delete error:', err.message);
    return res.status(500).json({ error: 'Failed to delete document.', detail: err.message });
  }
});

export default router;

