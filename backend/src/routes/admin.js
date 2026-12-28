// src/routes/admin.js
// Admin endpoints:
//   POST /admin/batch-import — seed cache_entries + Redis with Q&A pairs via BullMQ
//   PUT  /admin/invalidate   — purge all Redis + pgvector cache entries for a namespace
//   GET  /admin/jobs         — queue counts and the most recent jobs
//   POST /admin/jobs/:queue/:id/retry — run a failed job again

import { Router } from 'express';
import { validate, batchImportSchema, invalidateSchema } from '../middleware/requestValidator.js';
import { allQueues, batchEmbedQueue } from '../queues/embeddingQueue.js';
import { listJobs, retryJob } from '../services/jobsService.js';
import { deleteNamespaceCache, bumpKbVersion } from '../services/redisCache.js';
import { deleteCacheByNamespace } from '../services/vectorStore.js';

const router = Router();

router.post('/batch-import', validate(batchImportSchema), async (req, res) => {
  const { model, pairs } = req.body;
  const namespace = req.userId ?? req.body.namespace;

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
  const namespace = req.userId ?? req.body.namespace;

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

router.get('/jobs', async (req, res) => {
  try {
    return res.json(await listJobs(allQueues, req.userId ?? null));
  } catch (err) {
    console.error('[admin] jobs failed:', err.message);
    return res.status(500).json({ error: 'Failed to read jobs.', detail: err.message });
  }
});

router.post('/jobs/:queue/:id/retry', async (req, res) => {
  try {
    const result = await retryJob(allQueues, req.params.queue, req.params.id, req.userId ?? null);
    if (result === 'not_found') return res.status(404).json({ error: 'Job not found.' });
    if (result === 'not_failed') return res.status(409).json({ error: 'Only a failed job can run again.' });
    return res.json({ id: req.params.id, status: 'retried' });
  } catch (err) {
    console.error('[admin] retry failed:', err.message);
    return res.status(500).json({ error: 'Failed to retry job.', detail: err.message });
  }
});

export default router;

