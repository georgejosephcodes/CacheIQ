// src/routes/chat.js
// POST /api/chat
// Phase 3: semanticCache middleware runs first; on cache miss, retrieves RAG chunks
// from pgvector and calls ragGroundedCall (or falls back to plainCall if no chunks match).

import { Router } from 'express';
import { validate, chatSchema } from '../middleware/requestValidator.js';
import { semanticCache } from '../middleware/semanticCache.js';
import { plainCall, ragGroundedCall } from '../services/llmClient.js';
import { retrieveContext, retrieveContextForText } from '../services/ragService.js';
import { recordRagRetrieval } from '../services/metricsService.js';
import { RAG_CHUNKS_HEADER } from '../config/constants.js';

const router = Router();

router.post('/', validate(chatSchema), semanticCache, async (req, res) => {
  const { messages, namespace, model } = req.body;

  try {
    const userQuery = req.cacheContext?.queryText ?? String(messages[messages.length - 1]?.content ?? '');

    // Retrieve relevant RAG chunks (reusing query embedding from semanticCache if available)
    let chunks = [];
    try {
      chunks = req.cacheContext?.embedding
        ? await retrieveContext(req.cacheContext.embedding, namespace)
        : await retrieveContextForText(userQuery, namespace);
    } catch (ragErr) {
      console.warn('[chat] RAG retrieval failed, falling back to plain LLM:', ragErr.message);
    }

    res.set(RAG_CHUNKS_HEADER, String(chunks.length));
    recordRagRetrieval(chunks.length).catch(() => {});

    const { content, tokensUsed } =
      chunks.length > 0
        ? await ragGroundedCall(userQuery, chunks, model)
        : await plainCall(messages, model);

    return res.json({
      choices: [{ message: { role: 'assistant', content } }],
      usage: { total_tokens: tokensUsed },
      namespace,
      ragChunksUsed: chunks.length,
    });
  } catch (err) {
    console.error('[chat] LLM error:', err.message);
    return res.status(err.status ?? 503).json({
      error: 'LLM service temporarily unavailable.',
      detail: err.message,
    });
  }
});

export default router;

