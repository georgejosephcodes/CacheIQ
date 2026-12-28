// src/config/redis.js
// Shared ioredis client + factory for BullMQ connections.
// BullMQ workers use blocking commands (BZPOPMIN), so they must not share
// the exact-match cache connection.

import Redis from 'ioredis';
import 'dotenv/config';

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
// Managed Redis (e.g. Upstash / Heroku) uses TLS on rediss:// URLs.
const tlsOptions = REDIS_URL.startsWith('rediss://')
  ? { tls: { rejectUnauthorized: false } }
  : {};

export function createRedisConnection() {
  const client = new Redis(REDIS_URL, {
    ...tlsOptions,
    maxRetriesPerRequest: null, // required by BullMQ
  });
  client.on('error', (err) => console.error('[Redis:BullMQ] Error:', err.message));
  return client;
}

const redis = new Redis(REDIS_URL, {
  ...tlsOptions,
  // Fail fast on cache commands so a Redis outage bypasses cache instead of hanging requests
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  commandTimeout: 1500,
  lazyConnect: true,
});

redis.on('connect', () => console.log('[Redis] Connected'));
redis.on('error', (err) => console.error('[Redis] Error:', err.message));

export default redis;

