import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server.js';

const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
});

// fetch() tidies "../" away before sending, so send the raw path.
const rawStatus = (base, path) => new Promise((resolve, reject) => {
  const { hostname, port } = new URL(base);
  http.get({ hostname, port, path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

test('serves the UI and nothing outside dist/', async (t) => {
  const server = createServer('http://127.0.0.1:1');
  t.after(() => server.close());
  const base = await listen(server);

  const page = await fetch(base);
  assert.match(page.headers.get('content-type'), /text\/html/);
  const html = await page.text();
  assert.match(html, /CacheIQ/);
  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
  assert.match((await fetch(`${base}${script}`)).headers.get('content-type'), /javascript/);

  for (const path of ['/../server.js', '/..%2fserver.js', '/%2e%2e/package.json', '/%', '//', '/fonts', '/nope']) {
    assert.equal(await rawStatus(base, path), 404, path);
  }
});

test('forwards API requests, with the real client address', async (t) => {
  const backend = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(202, { 'X-Cache': 'HIT', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ method: req.method, url: req.url, body, ip: req.headers['x-forwarded-for'] }));
  });
  const server = createServer(await listen(backend));
  t.after(() => { server.close(); backend.close(); });
  const base = await listen(server);

  const res = await fetch(`${base}/api/chat?a=1`, { method: 'POST', body: 'hi', headers: { 'X-Forwarded-For': '9.9.9.9' } });
  assert.equal(res.status, 202);
  assert.equal(res.headers.get('x-cache'), 'HIT');
  assert.deepEqual(await res.json(), { method: 'POST', url: '/api/chat?a=1', body: 'hi', ip: '127.0.0.1' });
});

test('answers 502 when the backend is down', async (t) => {
  const server = createServer('http://127.0.0.1:1');
  t.after(() => server.close());
  assert.equal((await fetch(`${await listen(server)}/health`)).status, 502);
});

test('sets security headers and proper static asset cache control', async (t) => {
  const server = createServer('http://127.0.0.1:1');
  t.after(() => server.close());
  const base = await listen(server);

  const page = await fetch(base);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('referrer-policy'), 'same-origin');
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);

  const html = await page.text();
  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
  const asset = await fetch(`${base}${script}`);
  assert.match(asset.headers.get('cache-control'), /immutable/);

  const head = await fetch(`${base}${script}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('defaults proxied API responses to no-store and returns 504 on upstream timeout', async (t) => {
  const slowBackend = http.createServer((_req, res) => {
    const timer = setTimeout(() => res.end('{"late":true}'), 500);
    res.on('close', () => clearTimeout(timer));
  });
  const okBackend = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });

  const slowBase = await listen(slowBackend);
  const okBase = await listen(okBackend);
  const slowProxy = createServer(slowBase, { proxyTimeoutMs: 60 });
  const okProxy = createServer(okBase);
  t.after(() => {
    slowProxy.close();
    okProxy.close();
    slowBackend.close();
    okBackend.close();
  });

  const okRes = await fetch(`${await listen(okProxy)}/api/metrics`);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
  assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');

  const slowRes = await fetch(`${await listen(slowProxy)}/api/chat`);
  assert.equal(slowRes.status, 504);
  assert.match((await slowRes.json()).error, /too long/i);
});
