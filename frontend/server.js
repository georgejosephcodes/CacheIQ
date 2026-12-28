// Frontend server: the built UI from dist/, plus a proxy for API paths,
// so the browser sees one origin and needs no CORS.

import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = resolve(fileURLToPath(new URL('./dist', import.meta.url)));
const API_PATH = /^\/(api|admin|health)(\/|$)/;
const DEFAULT_PROXY_TIMEOUT_MS = 65_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' https://*.clerk.accounts.dev https://*.clerk.com https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: https://img.clerk.com https://*.clerk.com; connect-src 'self' https://*.clerk.accounts.dev https://*.clerk.com https://clerk-telemetry.com; frame-src 'self' https://*.clerk.accounts.dev https://*.clerk.com https://challenges.cloudflare.com; worker-src 'self' blob:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

function cacheControlFor(pathname) {
  if (pathname === '/' || pathname.endsWith('.html')) return 'no-cache';
  if (pathname.startsWith('/assets/') || pathname.startsWith('/fonts/')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }).end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  }).end(text);
}

function proxy(req, res, backend, timeoutMs) {
  const { host, ...headers } = req.headers;
  // Replaced, not appended, so a client cannot pick its own address for rate limiting.
  headers['x-forwarded-for'] = req.socket.remoteAddress;

  const client = backend.protocol === 'https:' ? https : http;
  const upstream = client.request(new URL(req.url, backend), { method: req.method, headers }, (reply) => {
    const replyHeaders = { ...reply.headers };
    if (!replyHeaders['cache-control']) replyHeaders['cache-control'] = 'no-store';
    if (!replyHeaders['x-content-type-options']) replyHeaders['x-content-type-options'] = 'nosniff';
    res.writeHead(reply.statusCode, replyHeaders);
    if (req.method === 'HEAD') {
      reply.resume();
      return res.end();
    }
    reply.pipe(res);
    reply.on('error', () => res.destroy());
  });

  upstream.setTimeout(timeoutMs, () => {
    upstream.destroy(Object.assign(new Error('Upstream timeout'), { code: 'ETIMEDOUT' }));
  });

  upstream.on('error', (err) => {
    if (res.headersSent || res.destroyed) return res.destroy();
    const timedOut = err.code === 'ETIMEDOUT';
    console.error(`[frontend] Backend at ${backend.origin} ${timedOut ? 'timed out' : 'is not answering'}:`, err.code ?? err.message);
    if (timedOut) {
      return sendJson(res, 504, { error: 'The backend took too long to answer.' });
    }
    return sendJson(res, 502, { error: 'The backend is not answering.' });
  });

  res.on('close', () => {
    if (!res.writableEnded) upstream.destroy();
  });

  req.pipe(upstream);
}

async function serveFile(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    return sendText(res, 404, 'Not found');
  }
  if (decoded.includes('\0')) return sendText(res, 404, 'Not found');

  const file = resolve(join(DIST, decoded));
  if (!file.startsWith(DIST + sep)) return sendText(res, 404, 'Not found');

  try {
    const body = await readFile(file);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': cacheControlFor(decoded),
      'Content-Length': body.byteLength,
    });
    return req.method === 'HEAD' ? res.end() : res.end(body);
  } catch {
    return sendText(res, 404, 'Not found');
  }
}

export function createServer(backendUrl, { proxyTimeoutMs = DEFAULT_PROXY_TIMEOUT_MS } = {}) {
  const backend = new URL(backendUrl);
  return http.createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (API_PATH.test(pathname)) return proxy(req, res, backend, proxyTimeoutMs);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
    return serveFile(req, res, pathname);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 18420);
  const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:3000';
  const server = createServer(backendUrl).listen(port, () => {
    console.log(`[frontend] http://localhost:${port}, using backend ${backendUrl}`);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
}
