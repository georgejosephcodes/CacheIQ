// src/middleware/semanticCache.js
// Core two-layer semantic cache middleware for POST /api/chat.
//
// Execution order (P0-corrected flow):
//   1. Extract & validate single-turn user query
//   2. Normalize + SHA-256 hash → Layer 1: Redis exact-match (<5ms, zero embedding CPU)
//   3. On Redis miss → generate 384-dim query embedding (sync)
//   4. Layer 2: pgvector cosine similarity search (~25ms)
//   5. On semantic hit → backfill Redis + return cached response
//   6. On cache miss → attach `req.cacheContext` (reused by RAG in Phase 3),
//      intercept response via `res.json`, and populate both cache layers.

import { hashQuery } from '../utils/hashQuery.js';
import { getExactMatch, setExactMatch } from '../services/redisCache.js';
import { embedText } from '../services/embeddings.js';
import { searchSimilar, insertCacheEntry } from '../services/vectorStore.js';
import {
  incrementHit,
  incrementMiss,
  recordTokensSaved,
} from '../services/metricsService.js';
import {
  SIMILARITY_THRESHOLD,
  DEFAULT_LLM_MODEL,
  CACHE_HEADER,
  CACHE_LAYER_HEADER,
  SIMILARITY_HEADER,
  RAG_CHUNKS_HEADER,
  LATENCY_HEADER,
} from '../config/constants.js';

export async function semanticCache(req, res, next) {
  const startTime = Date.now();
  const { messages, namespace = 'default', model = DEFAULT_LLM_MODEL } = req.body ?? {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return next();
  }

  // Only cache stateless single-turn user queries.
  // Multi-turn conversations depend on prior context and would risk false cache hits.
  const isSingleTurnUser = messages.length === 1 && messages[0]?.role === 'user';
  if (!isSingleTurnUser) {
    res.set({
      [CACHE_HEADER]: 'BYPASS',
      [CACHE_LAYER_HEADER]: 'NONE',
    });
    return next();
  }

  const userQuery = String(messages[0].content ?? '').trim();
  if (!userQuery) {
    return next();
  }

  // Include model in exact-match hash so different models don't collide
  const queryHash = hashQuery(`${model}:${userQuery}`);

  // ── Layer 1: Redis Exact-Match (BEFORE embedding) ──────────────────────
  const exactHit = await getExactMatch(namespace, queryHash);
  if (exactHit !== null) {
    const latencyMs = Date.now() - startTime;
    incrementHit('EXACT', latencyMs).catch(() => {});
    recordTokensSaved(0).catch(() => {});

    res.set({
      [CACHE_HEADER]: 'HIT',
      [CACHE_LAYER_HEADER]: 'EXACT',
      [RAG_CHUNKS_HEADER]: '0',
      [LATENCY_HEADER]: String(latencyMs),
    });

    return res.json({
      choices: [{ message: { role: 'assistant', content: exactHit } }],
      usage: { total_tokens: 0 },
      namespace,
    });
  }

  // ── Layer 2: Embedding + pgvector Semantic Search ──────────────────────
  let embedding = null;
  try {
    embedding = await embedText(userQuery);
    const semanticHit = await searchSimilar(embedding, namespace, SIMILARITY_THRESHOLD, { model });

    if (semanticHit) {
      const latencyMs = Date.now() - startTime;

      incrementHit('SEMANTIC', latencyMs).catch(() => {});
      recordTokensSaved(semanticHit.tokensUsed ?? 0).catch(() => {});

      // Backfill Redis so exact repeats of this phrasing hit Layer 1 next time
      setExactMatch(namespace, queryHash, semanticHit.response).catch(() => {});

      res.set({
        [CACHE_HEADER]: 'HIT',
        [CACHE_LAYER_HEADER]: 'SEMANTIC',
        [SIMILARITY_HEADER]: semanticHit.similarity.toFixed(3),
        [RAG_CHUNKS_HEADER]: '0',
        [LATENCY_HEADER]: String(latencyMs),
      });

      return res.json({
        choices: [{ message: { role: 'assistant', content: semanticHit.response } }],
        usage: { total_tokens: 0 },
        namespace,
      });
    }
  } catch (err) {
    console.warn('[semanticCache] Layer 2 lookup failed, falling through to LLM:', err.message);
  }

  // ── Cache Miss: hand off to RAG / LLM route ────────────────────────────
  // Attach context so downstream RAG service can reuse the query embedding
  req.cacheContext = {
    namespace,
    queryText: userQuery,
    queryHash,
    embedding,
    model,
    startTime,
  };

  // Intercept res.json to set miss headers and store the generated response
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    const responseText = body?.choices?.[0]?.message?.content;

    if (res.statusCode >= 200 && res.statusCode < 300 && responseText) {
      const latencyMs = Date.now() - startTime;
      const tokensUsed = body?.usage?.total_tokens ?? 0;

      res.set({
        [CACHE_HEADER]: 'MISS',
        [CACHE_LAYER_HEADER]: 'NONE',
        [LATENCY_HEADER]: String(latencyMs),
      });

      incrementMiss(latencyMs, tokensUsed).catch(() => {});

      const cacheWrites = [setExactMatch(namespace, queryHash, responseText)];
      if (embedding) {
        cacheWrites.push(
          insertCacheEntry({
            namespace,
            queryText: userQuery,
            queryHash,
            embedding,
            response: responseText,
            model,
            tokensUsed,
          })
        );
      }

      Promise.all(cacheWrites).catch((err) => {
        console.warn('[semanticCache] Failed to populate cache:', err.message);
      });
    }

    return originalJson(body);
  };

  return next();
}

