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
import {
  getExactMatch,
  setExactMatch,
  acquireLock,
  releaseLock,
  waitForCacheOrLock,
  getKbVersion,
} from '../services/redisCache.js';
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

function sendExactHit(res, namespace, content, startTime) {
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
    choices: [{ message: { role: 'assistant', content } }],
    usage: { total_tokens: 0 },
    namespace,
  });
}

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

  // Include model + normalized doc selection in cache keys so different doc subsets never collide.
  const documentIds = Array.isArray(req.body?.documentIds) && req.body.documentIds.length > 0
    ? [...new Set(req.body.documentIds)].sort()
    : null;
  const docScope = documentIds ? hashQuery(documentIds.join(',')).slice(0, 16) : null;
  const queryHash = hashQuery(`${model}:${userQuery}`);
  const kbVersion = await getKbVersion(namespace);
  const cacheKeyHash = docScope
    ? `v${kbVersion ?? 1}:d${docScope}:${queryHash}`
    : `v${kbVersion ?? 1}:${queryHash}`;

  // ── Layer 1: Redis Exact-Match (BEFORE embedding) ──────────────────────
  const exactHit = await getExactMatch(namespace, cacheKeyHash);
  if (exactHit !== null) {
    return sendExactHit(res, namespace, exactHit, startTime);
  }

  // ── Cache Stampede Protection: single-flight distributed lock ──────────
  const { acquired, token: lockToken } = await acquireLock(namespace, cacheKeyHash);
  if (!acquired) {
    const waitedHit = await waitForCacheOrLock(namespace, cacheKeyHash);
    if (waitedHit !== null) {
      return sendExactHit(res, namespace, waitedHit, startTime);
    }
  }

  let lockReleased = false;
  let lockReleaseHandled = false;
  const releaseOnce = () => {
    if (lockToken && !lockReleased) {
      lockReleased = true;
      return releaseLock(namespace, cacheKeyHash, lockToken);
    }
    return undefined;
  };

  if (lockToken) {
    // Re-check once in case the previous lock holder populated Redis right before releasing
    const postLockHit = await getExactMatch(namespace, cacheKeyHash);
    if (postLockHit !== null) {
      await releaseOnce();
      return sendExactHit(res, namespace, postLockHit, startTime);
    }

    res.on('finish', () => { if (!lockReleaseHandled) releaseOnce(); });
    res.on('close', () => { if (!lockReleaseHandled) releaseOnce(); });
  }

  // ── Layer 2: Embedding + pgvector Semantic Search ──────────────────────
  let embedding = null;
  try {
    embedding = await embedText(userQuery);
    const semanticHit = await searchSimilar(embedding, namespace, SIMILARITY_THRESHOLD, {
      model,
      kbVersion,
      docScope,
    });

    if (semanticHit) {
      const latencyMs = Date.now() - startTime;
      lockReleaseHandled = true;

      incrementHit('SEMANTIC', latencyMs).catch(() => {});
      recordTokensSaved(semanticHit.tokensUsed ?? 0).catch(() => {});

      // Backfill Redis before releasing lock so waiting followers hit Layer 1 immediately
      await setExactMatch(namespace, cacheKeyHash, semanticHit.response).catch(() => {});
      await releaseOnce();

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
    documentIds,
    docScope,
    startTime,
  };

  // Intercept res.json to set miss headers and store the generated response
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    const responseText = body?.choices?.[0]?.message?.content;

    if (res.statusCode >= 200 && res.statusCode < 300 && responseText) {
      lockReleaseHandled = true;
      const latencyMs = Date.now() - startTime;
      const tokensUsed = body?.usage?.total_tokens ?? 0;

      res.set({
        [CACHE_HEADER]: 'MISS',
        [CACHE_LAYER_HEADER]: 'NONE',
        [LATENCY_HEADER]: String(latencyMs),
      });

      incrementMiss(latencyMs, tokensUsed).catch(() => {});

      const cacheWrites = [setExactMatch(namespace, cacheKeyHash, responseText)];
      if (embedding) {
        cacheWrites.push(
          insertCacheEntry({
            namespace,
            queryText: userQuery,
            queryHash,
            embedding,
            response: responseText,
            model,
            kbVersion: kbVersion ?? 1,
            docScope,
            tokensUsed,
          })
        );
      }

      Promise.all(cacheWrites)
        .catch((err) => {
          console.warn('[semanticCache] Failed to populate cache:', err.message);
        })
        .finally(() => releaseOnce());
    }

    return originalJson(body);
  };

  return next();
}

