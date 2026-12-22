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

test('serves the UI and nothing outside public/', async (t) => {
  const server = createServer('http://127.0.0.1:1');
  t.after(() => server.close());
  const base = await listen(server);

  const page = await fetch(base);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /CacheIQ/);
  assert.match((await fetch(`${base}/app.js`)).headers.get('content-type'), /javascript/);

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
