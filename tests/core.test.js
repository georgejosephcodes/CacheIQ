// tests/core.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hashQuery } from '../src/utils/hashQuery.js';
import { createRateLimiter } from '../src/middleware/rateLimiter.js';
import { DEFAULT_LLM_MODEL } from '../src/config/constants.js';

test('hashQuery normalizes case and whitespace identically', () => {
  const a = hashQuery('What is your   refund policy?');
  const b = hashQuery('  what is your refund policy?  ');
  const c = hashQuery('What is your shipping policy?');

  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a.length, 64); // SHA-256 hex digest
});

// Minimal in-memory sliding-window mock matching SLIDING_WINDOW_LUA semantics
function createMockRedis() {
  const store = new Map();
  return {
    async eval(_script, _numKeys, key, now, windowStart, windowMs, limit, member) {
      const entries = (store.get(key) ?? []).filter((e) => e.score > windowStart);
      if (entries.length >= limit) {
        const retryAfterMs = Math.max(1, entries[0].score + windowMs - now);
        store.set(key, entries);
        return [0, entries.length, retryAfterMs];
      }
      entries.push({ score: now, member });
      store.set(key, entries);
      return [1, entries.length, 0];
    },
  };
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    set(key, val) {
      if (typeof key === 'object') Object.assign(this.headers, key);
      else this.headers[key] = val;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('rateLimiter allows within limit, blocks with 429 over limit, and recovers after window', async () => {
  let now = 100_000;
  const limiter = createRateLimiter({
    max: 2,
    windowMs: 60_000,
    client: createMockRedis(),
    nowFn: () => now,
  });

  const run = async (ip = '10.0.0.1') => {
    let nextCalled = false;
    const res = mockRes();
    await limiter({ ip }, res, () => { nextCalled = true; });
    return { nextCalled, res };
  };

  const r1 = await run();
  assert.equal(r1.nextCalled, true);
  assert.equal(r1.res.headers['X-RateLimit-Remaining'], '1');

  const r2 = await run();
  assert.equal(r2.nextCalled, true);
  assert.equal(r2.res.headers['X-RateLimit-Remaining'], '0');

  const r3 = await run();
  assert.equal(r3.nextCalled, false);
  assert.equal(r3.res.statusCode, 429);
  assert.equal(r3.res.headers['Retry-After'], '60');

  now += 60_001;
  const r4 = await run();
  assert.equal(r4.nextCalled, true);
});

test('rateLimiter fails open when Redis throws', async () => {
  const brokenRedis = { eval: async () => { throw new Error('ECONNREFUSED'); } };
  const limiter = createRateLimiter({ client: brokenRedis });
  let nextCalled = false;
  await limiter({ ip: '10.0.0.2' }, mockRes(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});

test('openapi.json is valid OpenAPI 3.1 with core endpoints', () => {
  const spec = JSON.parse(readFileSync(new URL('../src/docs/openapi.json', import.meta.url), 'utf8'));
  assert.equal(spec.openapi, '3.1.0');
  for (const path of [
    '/health',
    '/api/chat',
    '/api/documents',
    '/api/documents/{id}',
    '/api/metrics',
    '/admin/batch-import',
    '/admin/invalidate',
  ]) {
    assert.ok(spec.paths[path], `missing path: ${path}`);
  }
});

test('DEFAULT_LLM_MODEL defaults to gemini-3.5-flash-lite', () => {
  assert.equal(DEFAULT_LLM_MODEL, 'gemini-3.5-flash-lite');
});

