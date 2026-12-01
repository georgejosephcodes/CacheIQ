// src/routes/documents.js
// POST /api/documents      — parse + chunk doc, then enqueue async BullMQ `embed-document` job
// DELETE /api/documents/:id — delete doc chunks + enqueue async `invalidate-namespace` job

import { Router } from 'express';
import { randomUUID } from 'crypto';
import pdfParse from 'pdf-parse';
import { chunkText } from '../services/chunker.js';
import { deleteByDocumentId } from '../services/documentStore.js';
import { embedDocumentQueue, invalidateNamespaceQueue } from '../queues/embeddingQueue.js';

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

    // Non-blocking: offload CPU-heavy embedding + DB insert to BullMQ worker pool
    await embedDocumentQueue.add(
      'embed-document',
      { documentId, namespace, source, chunks, metadata },
      { jobId: documentId }
    );

    return res.status(202).json({
      documentId,
      namespace,
      source,
      chunkCount: chunks.length,
      status: 'ingestion_queued',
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
      await invalidateNamespaceQueue.add('invalidate-namespace', { namespace });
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

