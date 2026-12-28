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
import { CACHE_HEADER, LATENCY_HEADER, RAG_CHUNKS_HEADER } from '../config/constants.js';

const router = Router();

const scopeNamespace = (req, _res, next) => {
  if (req.userId) req.body.namespace = req.userId;
  next();
};

router.post('/', validate(chatSchema), scopeNamespace, semanticCache, async (req, res) => {
  const { messages, namespace, model } = req.body;
  const routeStart = Date.now();

  try {
    const userQuery = req.cacheContext?.queryText ?? String(messages[messages.length - 1]?.content ?? '');

    const documentIds = req.cacheContext?.documentIds ?? req.body.documentIds ?? null;
    const hasDocFilter = Array.isArray(documentIds) && documentIds.length > 0;
    // Retrieve relevant RAG chunks (reusing query embedding from semanticCache if available)
    let chunks = [];
    try {
      chunks = req.cacheContext?.embedding
        ? await retrieveContext(req.cacheContext.embedding, namespace, undefined, { documentIds })
        : await retrieveContextForText(userQuery, namespace, undefined, { documentIds });
    } catch (ragErr) {
      console.warn('[chat] RAG retrieval failed, falling back to plain LLM:', ragErr.message);
    }

    res.set(RAG_CHUNKS_HEADER, String(chunks.length));
    recordRagRetrieval(chunks.length).catch(() => {});

    const sources = [...new Set(chunks.map((c) => c.source ?? 'unknown'))];
    console.log(
      `[chat] docScope=${hasDocFilter ? documentIds.length : 'all'} chunks=${chunks.length} sources=${JSON.stringify(sources)}`
    );

    const { content, tokensUsed } =
      chunks.length > 0
        ? await ragGroundedCall(userQuery, chunks, model)
        : hasDocFilter
          ? { content: SCOPED_NO_MATCH_REPLY, tokensUsed: 0 }
          : await plainCall(messages, model);

    if (res.getHeader(CACHE_HEADER) === 'BYPASS') {
      res.set(LATENCY_HEADER, String(Date.now() - routeStart));
    }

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

export const SCOPED_NO_MATCH_REPLY = "I don't have that information in the selected documents.";

export default router;

