// src/config/redis.js
// Shared ioredis client — used by exact-match cache, rate limiter, and BullMQ.

import Redis from 'ioredis';
import 'dotenv/config';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  maxRetriesPerRequest: null, // required by BullMQ
  lazyConnect: true,
});

redis.on('connect', () => console.log('[Redis] Connected'));
redis.on('error', (err) => console.error('[Redis] Error:', err.message));

export default redis;

