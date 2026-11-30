// src/routes/chat.js
// POST /api/chat
// Phase 1: plain LLM call (no cache, no RAG).
// Phase 2: semanticCache middleware is wired in front of this route.

import { Router } from 'express';
import { plainCall } from '../services/llmClient.js';

const router = Router();

router.post('/', async (req, res) => {
  const { messages, namespace = 'default' } = req.body;

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: '`messages` array is required.' });
  }

  try {
    const { content, tokensUsed } = await plainCall(messages);

    return res.json({
      choices: [{ message: { role: 'assistant', content } }],
      usage: { total_tokens: tokensUsed },
      namespace,
    });
  } catch (err) {
    console.error('[chat] LLM error:', err.message);
    return res.status(502).json({ error: 'LLM call failed.', detail: err.message });
  }
});

export default router;

