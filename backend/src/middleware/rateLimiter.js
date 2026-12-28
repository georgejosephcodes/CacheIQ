// src/middleware/rateLimiter.js
// Redis-backed sliding window rate limiter (60 req/min per IP by default).
// Fails open if Redis is unavailable so cache/Redis outages never block API traffic.

import { randomUUID } from 'crypto';
import {
  REDIS_RATE_LIMIT_PREFIX,
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS,
} from '../config/constants.js';

// Atomic sliding-window log: prunes expired entries, checks count before adding,
// so rejected (429) requests do not consume window quota.
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowStart = tonumber(ARGV[2])
local windowMs = tonumber(ARGV[3])
local limit = tonumber(ARGV[4])
local member = ARGV[5]

redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfterMs = windowMs
  if oldest[2] then
    retryAfterMs = math.max(1, tonumber(oldest[2]) + windowMs - now)
  end
  return {0, count, retryAfterMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs)
return {1, count + 1, 0}
`;

export function createRateLimiter({
  max = RATE_LIMIT_MAX_REQUESTS,
  windowMs = RATE_LIMIT_WINDOW_MS,
  client = null,
  prefix = REDIS_RATE_LIMIT_PREFIX,
  nowFn = Date.now,
} = {}) {
  return async (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${prefix}:${ip}`;
    const now = nowFn();
    const windowStart = now - windowMs;
    const member = `${now}:${randomUUID()}`;

    try {
      const redisClient = client ?? (await import('../config/redis.js')).default;
      const [allowed, count, retryAfterMs] = await redisClient.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        now,
        windowStart,
        windowMs,
        max,
        member
      );

      res.set({
        'X-RateLimit-Limit': String(max),
        'X-RateLimit-Remaining': String(Math.max(0, max - count)),
      });

      if (!allowed) {
        const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
        res.set('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          error: 'Too many requests. Rate limit exceeded.',
          retryAfterSeconds,
        });
      }

      return next();
    } catch (err) {
      console.warn('[rateLimiter] Redis unavailable, bypassing rate limit:', err.message);
      return next();
    }
  };
}

export const rateLimiter = createRateLimiter();

// Separate generous bucket for read-only dashboard/status GETs so refreshing the UI
// or polling status never drains the 60 req/min chat/mutation quota.
export const readRateLimiter = createRateLimiter({
  max: Math.max(RATE_LIMIT_MAX_REQUESTS * 5, 300),
  prefix: `${REDIS_RATE_LIMIT_PREFIX}:read`,
});

export function apiRateLimiter(req, res, next) {
  return req.method === 'GET' || req.method === 'HEAD'
    ? readRateLimiter(req, res, next)
    : rateLimiter(req, res, next);
}
