// src/routes/admin.js
// Admin endpoints:
//   POST /admin/batch-import — seed cache_entries + Redis with Q&A pairs via BullMQ
//   PUT  /admin/invalidate   — purge all Redis + pgvector cache entries for a namespace

import { Router } from 'express';
import { validate, batchImportSchema, invalidateSchema } from '../middleware/requestValidator.js';
import { batchEmbedQueue } from '../queues/embeddingQueue.js';
import { deleteNamespaceCache, bumpKbVersion } from '../services/redisCache.js';
import { deleteCacheByNamespace } from '../services/vectorStore.js';

const router = Router();

router.post('/batch-import', validate(batchImportSchema), async (req, res) => {
  const { namespace, model, pairs } = req.body;

  try {
    const job = await batchEmbedQueue.add('batch-embed', { namespace, model, pairs });
    return res.status(202).json({
      jobId: job.id,
      namespace,
      pairCount: pairs.length,
      status: 'batch_import_queued',
    });
  } catch (err) {
    console.error('[admin] batch-import failed:', err.message);
    return res.status(500).json({ error: 'Failed to queue batch import.', detail: err.message });
  }
});

router.put('/invalidate', validate(invalidateSchema), async (req, res) => {
  const { namespace } = req.body;

  try {
    await bumpKbVersion(namespace);
    const [, deletedEntries] = await Promise.all([
      deleteNamespaceCache(namespace),
      deleteCacheByNamespace(namespace),
    ]);

    return res.json({
      namespace,
      deletedEntries,
      status: 'invalidated',
    });
  } catch (err) {
    console.error('[admin] invalidate failed:', err.message);
    return res.status(500).json({ error: 'Failed to invalidate namespace.', detail: err.message });
  }
});

export default router;

