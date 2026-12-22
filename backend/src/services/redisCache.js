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
import {
  REDIS_CACHE_PREFIX,
  REDIS_LOCK_PREFIX,
  REDIS_KB_VERSION_PREFIX,
  CACHE_TTL_SECONDS,
} from '../config/constants.js';

const LOCK_TTL_SECONDS = 30;
const LOCK_POLL_INTERVAL_MS = 100;
const LOCK_WAIT_TIMEOUT_MS = 15_000;
const REDIS_BYPASS_COOLDOWN_MS = 5_000;

let bypassUntil = 0;

const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/**
 * Run a Redis operation safely; on outage, log and trip a short bypass cooldown
 * so downstream cache calls fail open in 0ms instead of stacking connect timeouts.
 */
async function withRedis(client, label, fallback, fn) {
  if (!client && Date.now() < bypassUntil) return fallback;
  try {
    const redis = client ?? (await import('../config/redis.js')).default;
    return await fn(redis);
  } catch (err) {
    if (!client) bypassUntil = Date.now() + REDIS_BYPASS_COOLDOWN_MS;
    console.warn(`[redisCache] ${label} failed, bypassing cache:`, err.message);
    return fallback;
  }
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

function buildVersionKey(namespace) {
  return `${REDIS_KB_VERSION_PREFIX}:${namespace}`;
}

/**
 * Get the current knowledge-base version for a namespace (defaults to 1).
 * Returns `null` if Redis is unavailable so callers can skip version filtering gracefully.
 */
export function getKbVersion(namespace, client = null) {
  return withRedis(client, 'getKbVersion', null, async (redis) => {
    const raw = await redis.get(buildVersionKey(namespace));
    return raw ? parseInt(raw, 10) || 1 : 1;
  });
}

/**
 * Atomically increment the namespace knowledge-base version (starting baseline at 1 → 2).
 * Invalidates older cached answers whenever documents are added, updated, or deleted.
 */
export function bumpKbVersion(namespace, client = null) {
  const key = buildVersionKey(namespace);
  return withRedis(client, 'bumpKbVersion', null, async (redis) => {
    const results = await redis.pipeline().set(key, '1', 'NX').incr(key).exec();
    return results?.[1]?.[1] ?? null;
  });
}

/**
 * Look up an exact-match cache entry.
 * @param {string} namespace
 * @param {string} hash  - SHA-256 of the normalized query
 * @returns {Promise<string|null>} cached response string, or null on miss
 */
export function getExactMatch(namespace, hash, client = null) {
  return withRedis(client, 'get', null, async (redis) => {
    const value = await redis.get(buildKey(namespace, hash));
    return value ?? null;
  });
}

/**
 * Store a response in the exact-match cache with a TTL.
 * @param {string} namespace
 * @param {string} hash
 * @param {string} response  - LLM response text to cache
 * @param {number} [ttl]     - seconds; defaults to CACHE_TTL_SECONDS
 */
export function setExactMatch(namespace, hash, response, ttl = CACHE_TTL_SECONDS, client = null) {
  return withRedis(client, 'set', undefined, (redis) =>
    redis.set(buildKey(namespace, hash), response, 'EX', ttl)
  );
}

/**
 * Delete all exact-match cache keys for a namespace.
 * Called when documents are updated/deleted (cache invalidation).
 * Uses SCAN instead of KEYS to avoid blocking Redis on large datasets.
 *
 * @param {string} namespace
 */
export function deleteNamespaceCache(namespace, client = null) {
  const pattern = `${REDIS_CACHE_PREFIX}:${namespace}:*`;
  return withRedis(client, 'deleteNamespaceCache', undefined, async (redis) => {
    let cursor = '0';
    let deleted = 0;
    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        await redis.del(...keys);
        deleted += keys.length;
      }
    } while (cursor !== '0');
    console.log(`[redisCache] Deleted ${deleted} keys for namespace "${namespace}"`);
  });
}

/**
 * Try to acquire a single-flight distributed lock for an in-flight query (`SET NX EX`).
 * Returns `{ acquired: true, token }` for the leader, `{ acquired: false, token: null }`
 * for concurrent followers, or `{ acquired: true, token: null }` (fail-open) if Redis is down.
 */
export function acquireLock(namespace, hash, ttlSeconds = LOCK_TTL_SECONDS, client = null) {
  const token = randomUUID();
  return withRedis(client, 'acquireLock', { acquired: true, token: null }, async (redis) => {
    const result = await redis.set(buildLockKey(namespace, hash), token, 'EX', ttlSeconds, 'NX');
    return result === 'OK' ? { acquired: true, token } : { acquired: false, token: null };
  });
}

/**
 * Release a distributed lock only if it still belongs to `token` (prevents deleting a newer lock after TTL expiry).
 */
export function releaseLock(namespace, hash, token, client = null) {
  if (!token) return Promise.resolve();
  return withRedis(client, 'releaseLock', undefined, (redis) =>
    redis.eval(RELEASE_LOCK_LUA, 1, buildLockKey(namespace, hash), token)
  );
}

/**
 * Wait for the in-flight lock holder to populate Redis or release the lock.
 * Returns the cached response if populated, or `null` if the lock was released/timed out.
 */
export function waitForCacheOrLock(
  namespace,
  hash,
  { timeoutMs = LOCK_WAIT_TIMEOUT_MS, pollMs = LOCK_POLL_INTERVAL_MS, client = null } = {}
) {
  const cacheKey = buildKey(namespace, hash);
  const lockKey = buildLockKey(namespace, hash);
  const deadline = Date.now() + timeoutMs;

  return withRedis(client, 'waitForCacheOrLock', null, async (redis) => {
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      const [cached, lockVal] = await redis.mget(cacheKey, lockKey);
      if (cached !== null && cached !== undefined) return cached;
      if (!lockVal) return null;
    }
    return null;
  });
}

