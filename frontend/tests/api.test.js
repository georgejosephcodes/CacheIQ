import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  explainStatus,
  resolveApiUrl,
  setRateLimitListener,
  setTokenProvider,
  setUnauthorizedListener,
} from '../src/lib/api.js';

test('explainStatus produces clear actionable messages', () => {
  assert.match(explainStatus(401, {}), /authentication required/i);
  assert.match(explainStatus(409, { error: 'Document is active.' }), /active/);
  assert.match(explainStatus(413, {}), /10 MB/);
  assert.match(explainStatus(422, { details: { fieldErrors: { namespace: ['invalid chars'] } } }), /invalid chars/);
  assert.match(explainStatus(429, { retryAfterSeconds: 12 }), /12 seconds/);
  assert.match(explainStatus(502, {}), /not answering/i);
  assert.match(explainStatus(503, { detail: 'quota exceeded' }), /quota exceeded/);
  assert.match(explainStatus(504, {}), /not answering/i);
});

test('api forwards rate-limit headers and triggers unauthorized listener on 401', async (t) => {
  const originalFetch = globalThis.fetch;
  let seenLimit = null;
  let seenUnauth = null;
  setRateLimitListener((v) => { seenLimit = v; });
  setUnauthorizedListener((msg) => { seenUnauth = msg; });
  t.after(() => {
    globalThis.fetch = originalFetch;
    setRateLimitListener(null);
    setUnauthorizedListener(null);
  });

  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Sign in first.' }), {
    status: 401,
    headers: {
      'Content-Type': 'application/json',
      'X-RateLimit-Limit': '60',
      'X-RateLimit-Remaining': '58',
    },
  });

  const res = await api('/api/metrics');
  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
  assert.deepEqual(seenLimit, { remaining: '58', limit: '60' });
  assert.equal(seenUnauth, 'Sign in first.');

  seenUnauth = null;
  await api('/api/auth/me', { skipAuthRedirect: true });
  assert.equal(seenUnauth, null);
});

test('api distinguishes caller abort from network timeout', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });

  const controller = new AbortController();
  const pendingAbort = api('/api/metrics', { signal: controller.signal, timeoutMs: 500 });
  controller.abort();
  const aborted = await pendingAbort;
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.timedOut, false);

  const timedOut = await api('/api/metrics', { timeoutMs: 25 });
  assert.equal(timedOut.aborted, false);
  assert.equal(timedOut.timedOut, true);
  assert.match(timedOut.message, /No reply/);
});

test('api attaches Clerk Bearer token unless skipAuth is set', async (t) => {
  const originalFetch = globalThis.fetch;
  const seenAuth = [];
  setTokenProvider(async () => 'clerk_jwt_abc');
  t.after(() => {
    globalThis.fetch = originalFetch;
    setTokenProvider(null);
  });

  globalThis.fetch = async (_url, init) => {
    seenAuth.push(init?.headers?.Authorization ?? null);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  await api('/api/metrics');
  await api('/health', { skipAuth: true });
  assert.deepEqual(seenAuth, ['Bearer clerk_jwt_abc', null]);
});

test('resolveApiUrl prefixes relative paths only when a base URL is set', () => {
  assert.equal(resolveApiUrl('/api/chat', ''), '/api/chat');
  assert.equal(resolveApiUrl('/api/chat', 'https://cacheiq-api.onrender.com'), 'https://cacheiq-api.onrender.com/api/chat');
  assert.equal(resolveApiUrl('/api/chat', 'https://cacheiq-api.onrender.com///'), 'https://cacheiq-api.onrender.com/api/chat');
  assert.equal(resolveApiUrl('https://other.example/x', 'https://cacheiq-api.onrender.com'), 'https://other.example/x');
});

