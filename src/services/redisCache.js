// src/services/redisCache.js
// Layer 1 of the two-layer cache: exact-match via Redis.
//
// Flow:
//   1. Hash the query string (hashQuery.js)
//   2. Check Redis: HIT → return immediately, no embedding needed
//   3. MISS → fall through to pgvector semantic lookup (Layer 2)
//
// Keys follow the pattern:
//   cacheiq:cache:<namespace>:<hash>
// This gives us namespace isolation for free — deleting a namespace
// only nukes its own keys.

import redis from '../config/redis.js';
import { REDIS_CACHE_PREFIX, CACHE_TTL_SECONDS } from '../config/constants.js';

/**
 * Build the Redis key for a given namespace + query hash.
 */
function buildKey(namespace, hash) {
  return `${REDIS_CACHE_PREFIX}:${namespace}:${hash}`;
}

/**
 * Look up an exact-match cache entry.
 * @param {string} namespace
 * @param {string} hash  - SHA-256 of the normalized query
 * @returns {Promise<string|null>} cached response string, or null on miss
 */
export async function getExactMatch(namespace, hash) {
  try {
    const key = buildKey(namespace, hash);
    const value = await redis.get(key);
    return value ?? null;
  } catch (err) {
    // Redis being down must never crash the app — just bypass cache
    console.warn('[redisCache] get failed, bypassing:', err.message);
    return null;
  }
}

/**
 * Store a response in the exact-match cache with a TTL.
 * @param {string} namespace
 * @param {string} hash
 * @param {string} response  - LLM response text to cache
 * @param {number} [ttl]     - seconds; defaults to CACHE_TTL_SECONDS
 */
export async function setExactMatch(namespace, hash, response, ttl = CACHE_TTL_SECONDS) {
  try {
    const key = buildKey(namespace, hash);
    await redis.set(key, response, 'EX', ttl);
  } catch (err) {
    console.warn('[redisCache] set failed, skipping cache write:', err.message);
  }
}

/**
 * Delete all exact-match cache keys for a namespace.
 * Called when documents are updated/deleted (cache invalidation).
 * Uses SCAN instead of KEYS to avoid blocking Redis on large datasets.
 *
 * @param {string} namespace
 */
export async function deleteNamespaceCache(namespace) {
  const pattern = `${REDIS_CACHE_PREFIX}:${namespace}:*`;
  let cursor = '0';
  let deleted = 0;

  try {
    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;

      if (keys.length > 0) {
        await redis.del(...keys);
        deleted += keys.length;
      }
    } while (cursor !== '0');

    console.log(`[redisCache] Deleted ${deleted} keys for namespace "${namespace}"`);
  } catch (err) {
    console.warn('[redisCache] deleteNamespaceCache failed:', err.message);
  }
}

