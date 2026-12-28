// src/services/metricsService.js
// Atomic Redis-backed metrics for cache performance, RAG usage, latency, and cost savings.
// Safe across horizontally scaled Express instances (all INCR/INCRBY ops are atomic).

import redis from '../config/redis.js';
import pool from '../config/db.js';
import { REDIS_METRICS_PREFIX } from '../config/constants.js';

const KEYS = {
  EXACT_HITS: `${REDIS_METRICS_PREFIX}:exact_hits`,
  SEMANTIC_HITS: `${REDIS_METRICS_PREFIX}:semantic_hits`,
  MISSES: `${REDIS_METRICS_PREFIX}:misses`,
  RAG_RETRIEVALS: `${REDIS_METRICS_PREFIX}:rag_retrievals`,
  RAG_CHUNKS_TOTAL: `${REDIS_METRICS_PREFIX}:rag_chunks_total`,
  TOKENS_SAVED: `${REDIS_METRICS_PREFIX}:tokens_saved`,
  MISS_TOKENS_TOTAL: `${REDIS_METRICS_PREFIX}:miss_tokens_total`,
  HIT_LATENCY_SUM: `${REDIS_METRICS_PREFIX}:hit_latency_sum_ms`,
  HIT_LATENCY_COUNT: `${REDIS_METRICS_PREFIX}:hit_latency_count`,
  MISS_LATENCY_SUM: `${REDIS_METRICS_PREFIX}:miss_latency_sum_ms`,
  MISS_LATENCY_COUNT: `${REDIS_METRICS_PREFIX}:miss_latency_count`,
};

// Blended gpt-4o-mini price estimate ($0.15 / 1M input + $0.60 / 1M output ≈ $0.30 / 1M blended)
const COST_PER_MILLION_TOKENS_USD = 0.3;
const FALLBACK_AVG_TOKENS_PER_QUERY = 500;

/**
 * Record a cache hit ('EXACT' or 'SEMANTIC') and its latency.
 */
export async function incrementHit(layer, latencyMs = 0) {
  try {
    const layerKey = layer === 'EXACT' ? KEYS.EXACT_HITS : KEYS.SEMANTIC_HITS;
    const pipeline = redis.pipeline();
    pipeline.incr(layerKey);
    if (latencyMs >= 0) {
      pipeline.incrby(KEYS.HIT_LATENCY_SUM, Math.round(latencyMs));
      pipeline.incr(KEYS.HIT_LATENCY_COUNT);
    }
    await pipeline.exec();
  } catch (err) {
    console.warn('[metrics] incrementHit failed:', err.message);
  }
}

/**
 * Record a cache miss, its total LLM latency, and tokens consumed.
 */
export async function incrementMiss(latencyMs = 0, tokensUsed = 0) {
  try {
    const pipeline = redis.pipeline();
    pipeline.incr(KEYS.MISSES);
    if (latencyMs >= 0) {
      pipeline.incrby(KEYS.MISS_LATENCY_SUM, Math.round(latencyMs));
      pipeline.incr(KEYS.MISS_LATENCY_COUNT);
    }
    if (tokensUsed > 0) {
      pipeline.incrby(KEYS.MISS_TOKENS_TOTAL, Math.round(tokensUsed));
    }
    await pipeline.exec();
  } catch (err) {
    console.warn('[metrics] incrementMiss failed:', err.message);
  }
}

/**
 * Record tokens saved by a cache hit.
 * If exact token count isn't known (e.g. Redis exact hit), estimates from observed miss avg.
 */
export async function recordTokensSaved(tokens = 0) {
  try {
    let saved = Math.round(tokens);
    if (saved <= 0) {
      const [missTokensRaw, missesRaw] = await redis.mget(KEYS.MISS_TOKENS_TOTAL, KEYS.MISSES);
      const missTokens = parseInt(missTokensRaw ?? '0', 10);
      const misses = parseInt(missesRaw ?? '0', 10);
      saved = misses > 0 && missTokens > 0
        ? Math.round(missTokens / misses)
        : FALLBACK_AVG_TOKENS_PER_QUERY;
    }
    await redis.incrby(KEYS.TOKENS_SAVED, saved);
  } catch (err) {
    console.warn('[metrics] recordTokensSaved failed:', err.message);
  }
}

/**
 * Record a RAG retrieval event and how many chunks were injected.
 */
export async function recordRagRetrieval(chunksUsed = 0) {
  try {
    const pipeline = redis.pipeline();
    pipeline.incr(KEYS.RAG_RETRIEVALS);
    if (chunksUsed > 0) {
      pipeline.incrby(KEYS.RAG_CHUNKS_TOTAL, chunksUsed);
    }
    await pipeline.exec();
  } catch (err) {
    console.warn('[metrics] recordRagRetrieval failed:', err.message);
  }
}

/**
 * Aggregate metrics across Redis counters and PostgreSQL hit_count stats.
 */
export async function getMetrics(namespace = null) {
  const orderedKeys = [
    KEYS.EXACT_HITS,
    KEYS.SEMANTIC_HITS,
    KEYS.MISSES,
    KEYS.RAG_RETRIEVALS,
    KEYS.RAG_CHUNKS_TOTAL,
    KEYS.TOKENS_SAVED,
    KEYS.HIT_LATENCY_SUM,
    KEYS.HIT_LATENCY_COUNT,
    KEYS.MISS_LATENCY_SUM,
    KEYS.MISS_LATENCY_COUNT,
  ];

  const rawValues = await redis.mget(...orderedKeys);
  const [
    exactMatch,
    semanticMatch,
    cacheMisses,
    ragRetrievals,
    ragChunksTotal,
    tokensSaved,
    hitLatencySum,
    hitLatencyCount,
    missLatencySum,
    missLatencyCount,
  ] = rawValues.map((v) => parseInt(v ?? '0', 10));

  const totalHits = exactMatch + semanticMatch;
  const totalRequests = totalHits + cacheMisses;
  const hitRatePct = totalRequests > 0 ? ((totalHits / totalRequests) * 100).toFixed(1) : '0.0';
  const avgChunksRetrieved =
    ragRetrievals > 0 ? Number((ragChunksTotal / ragRetrievals).toFixed(2)) : 0;

  const avgHitLatency = hitLatencyCount > 0 ? Math.round(hitLatencySum / hitLatencyCount) : 0;
  const avgMissLatency = missLatencyCount > 0 ? Math.round(missLatencySum / missLatencyCount) : 0;

  const costSaved = (tokensSaved / 1_000_000) * COST_PER_MILLION_TOKENS_USD;

  let topQueriesByHit = [];
  try {
    const { rows } = namespace
      ? await pool.query(
        `SELECT query_text, namespace, hit_count
         FROM cache_entries
         WHERE hit_count > 0 AND namespace = $1
         ORDER BY hit_count DESC
         LIMIT 5`,
        [namespace]
      )
      : await pool.query(
        `SELECT query_text, namespace, hit_count
         FROM cache_entries
         WHERE hit_count > 0
         ORDER BY hit_count DESC
         LIMIT 5`
      );
    topQueriesByHit = rows.map((r) => ({
      query: r.query_text,
      namespace: r.namespace,
      hits: r.hit_count,
    }));
  } catch (err) {
    console.warn('[metrics] Failed to fetch topQueriesByHit:', err.message);
  }

  return {
    totalRequests,
    cacheHits: {
      exactMatch,
      semanticMatch,
      total: totalHits,
    },
    cacheMisses,
    hitRate: `${hitRatePct}%`,
    ragRetrievals,
    avgChunksRetrieved,
    tokensSaved,
    estimatedCostSaved: `$${costSaved.toFixed(4)}`,
    avgLatency: {
      cacheHit: `${avgHitLatency}ms`,
      ragMiss: `${avgMissLatency}ms`,
    },
    topQueriesByHit,
  };
}

