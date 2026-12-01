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

import { randomUUID } from 'crypto';
import { REDIS_CACHE_PREFIX, REDIS_LOCK_PREFIX, CACHE_TTL_SECONDS } from '../config/constants.js';

const LOCK_TTL_SECONDS = 30;
const LOCK_POLL_INTERVAL_MS = 100;
const LOCK_WAIT_TIMEOUT_MS = 15_000;

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

async function getClient(client) {
  return client ?? (await import('../config/redis.js')).default;
}

/**
 * Build the Redis key for a given namespace + query hash.
 */
function buildKey(namespace, hash) {
  return `${REDIS_CACHE_PREFIX}:${namespace}:${hash}`;
}

function buildLockKey(namespace, hash) {
  return `${REDIS_LOCK_PREFIX}:${namespace}:${hash}`;
}

/**
 * Look up an exact-match cache entry.
 * @param {string} namespace
 * @param {string} hash  - SHA-256 of the normalized query
 * @returns {Promise<string|null>} cached response string, or null on miss
 */
export async function getExactMatch(namespace, hash, client = null) {
  try {
    const redis = await getClient(client);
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
export async function setExactMatch(namespace, hash, response, ttl = CACHE_TTL_SECONDS, client = null) {
  try {
    const redis = await getClient(client);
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
export async function deleteNamespaceCache(namespace, client = null) {
  const pattern = `${REDIS_CACHE_PREFIX}:${namespace}:*`;
  let cursor = '0';
  let deleted = 0;

  try {
    const redis = await getClient(client);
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

/**
 * Try to acquire a single-flight distributed lock for an in-flight query (`SET NX EX`).
 * Returns `{ acquired: true, token }` for the leader, `{ acquired: false, token: null }`
 * for concurrent followers, or `{ acquired: true, token: null }` (fail-open) if Redis is down.
 */
export async function acquireLock(namespace, hash, ttlSeconds = LOCK_TTL_SECONDS, client = null) {
  const token = randomUUID();
  try {
    const redis = await getClient(client);
    const result = await redis.set(buildLockKey(namespace, hash), token, 'EX', ttlSeconds, 'NX');
    return result === 'OK' ? { acquired: true, token } : { acquired: false, token: null };
  } catch (err) {
    console.warn('[redisCache] acquireLock failed, bypassing lock:', err.message);
    return { acquired: true, token: null };
  }
}

/**
 * Release a distributed lock only if it still belongs to `token` (prevents deleting a newer lock after TTL expiry).
 */
export async function releaseLock(namespace, hash, token, client = null) {
  if (!token) return;
  try {
    const redis = await getClient(client);
    await redis.eval(RELEASE_LOCK_LUA, 1, buildLockKey(namespace, hash), token);
  } catch (err) {
    console.warn('[redisCache] releaseLock failed:', err.message);
  }
}

/**
 * Wait for the in-flight lock holder to populate Redis or release the lock.
 * Returns the cached response if populated, or `null` if the lock was released/timed out.
 */
export async function waitForCacheOrLock(
  namespace,
  hash,
  { timeoutMs = LOCK_WAIT_TIMEOUT_MS, pollMs = LOCK_POLL_INTERVAL_MS, client = null } = {}
) {
  const cacheKey = buildKey(namespace, hash);
  const lockKey = buildLockKey(namespace, hash);
  const deadline = Date.now() + timeoutMs;

  try {
    const redis = await getClient(client);
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      const [cached, lockVal] = await redis.mget(cacheKey, lockKey);
      if (cached !== null && cached !== undefined) return cached;
      if (!lockVal) return null;
    }
  } catch (err) {
    console.warn('[redisCache] waitForCacheOrLock failed:', err.message);
  }
  return null;
}

