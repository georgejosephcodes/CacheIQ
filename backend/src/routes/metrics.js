// src/routes/metrics.js
// GET /api/metrics — cache hit/miss rates, RAG usage, latency, and estimated token savings.

import { Router } from 'express';
import { getMetrics } from '../services/metricsService.js';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const metrics = await getMetrics(req.userId ?? null);
    return res.json(metrics);
  } catch (err) {
    console.error('[metrics] Failed to read metrics:', err.message);
    return res.status(500).json({ error: 'Failed to retrieve metrics.', detail: err.message });
  }
});

export default router;

