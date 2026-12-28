// src/routes/webhooks.js
// POST /api/webhooks/clerk — Svix-verified Clerk webhook.
// On user.deleted, purges the deleted user's documents, Redis cache, pgvector cache,
// and unfinished BullMQ jobs so no orphaned data remains.

import { Router } from 'express';
import { Webhook } from 'svix';
import { bumpKbVersion, deleteNamespaceCache } from '../services/redisCache.js';
import { deleteCacheByNamespace } from '../services/vectorStore.js';
import { deleteDocumentsByNamespace } from '../services/documentStore.js';

async function purgeJobsForNamespace(queues, namespace) {
  let removed = 0;
  for (const queue of queues) {
    const jobs = await queue.getJobs(['waiting', 'delayed', 'failed'], 0, 499);
    for (const job of jobs) {
      if (job?.data?.namespace === namespace) {
        try {
          await job.remove();
          removed += 1;
        } catch {
          // Job may have already transitioned or been removed concurrently.
        }
      }
    }
  }
  return removed;
}

export function createClerkWebhookHandler({
  secret = undefined,
  deleteDocs = deleteDocumentsByNamespace,
  bumpVersion = bumpKbVersion,
  deleteRedis = deleteNamespaceCache,
  deleteVector = deleteCacheByNamespace,
  queues = null,
} = {}) {
  return async (req, res) => {
    const webhookSecret = secret !== undefined ? secret : process.env.CLERK_WEBHOOK_SECRET;
    if (!webhookSecret) {
      console.error('[webhooks] CLERK_WEBHOOK_SECRET is not configured.');
      return res.status(500).json({ error: 'Webhook verification is not configured.' });
    }

    const svixId = req.headers['svix-id'];
    const svixTimestamp = req.headers['svix-timestamp'];
    const svixSignature = req.headers['svix-signature'];

    if (!svixId || !svixTimestamp || !svixSignature) {
      return res.status(400).json({ error: 'Missing svix headers.' });
    }

    let event;
    try {
      const payload = Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : String(req.body ?? '');
      const wh = new Webhook(webhookSecret);
      wh.verify(payload, {
        'svix-id': svixId,
        'svix-timestamp': svixTimestamp,
        'svix-signature': svixSignature,
      });
      event = JSON.parse(payload);
    } catch (err) {
      console.warn('[webhooks] Invalid Clerk signature:', err.message);
      return res.status(400).json({ error: 'Invalid webhook signature.' });
    }

    if (event?.type === 'user.deleted' && typeof event?.data?.id === 'string' && event.data.id.trim()) {
      const namespace = event.data.id.trim();
      try {
        const targetQueues = queues ?? (await import('../queues/embeddingQueue.js')).allQueues;
        await bumpVersion(namespace);
        await Promise.all([
          deleteDocs(namespace),
          deleteRedis(namespace),
          deleteVector(namespace),
          purgeJobsForNamespace(targetQueues, namespace),
        ]);
      } catch (err) {
        console.error('[webhooks] Failed to purge deleted user data:', err.message);
        return res.status(500).json({ error: 'Failed to clean up user data.' });
      }
    }

    return res.status(200).json({ received: true });
  };
}

const router = Router();
router.post('/clerk', createClerkWebhookHandler());

export default router;
