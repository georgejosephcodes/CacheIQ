// Frontend server: static files from public/, plus a proxy for API paths,
// so the browser sees one origin and needs no CORS.

import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = fileURLToPath(new URL('./public', import.meta.url));
const API_PATH = /^\/(api|admin|health)(\/|$)/;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
};

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
}

function proxy(req, res, backend) {
  const { host, ...headers } = req.headers;
  // Replaced, not appended, so a client cannot pick its own address for rate limiting.
  headers['x-forwarded-for'] = req.socket.remoteAddress;

  const client = backend.protocol === 'https:' ? https : http;
  const upstream = client.request(new URL(req.url, backend), { method: req.method, headers }, (reply) => {
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
    reply.on('error', () => res.destroy());
  });
  upstream.on('error', (err) => {
    if (res.headersSent || res.destroyed) return res.destroy();
    console.error(`[frontend] Backend at ${backend.origin} is not answering:`, err.code ?? err.message);
    res.writeHead(502, { 'Content-Type': 'application/json' }).end('{"error":"The backend is not answering."}');
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}

async function serveFile(res, pathname) {
  try {
    const file = join(PUBLIC, decodeURIComponent(pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(PUBLIC + sep)) return sendText(res, 404, 'Not found');
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache',
    }).end(body);
  } catch {
    sendText(res, 404, 'Not found');
  }
}

export function createServer(backendUrl) {
  const backend = new URL(backendUrl);
  return http.createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    if (API_PATH.test(pathname)) return proxy(req, res, backend);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
    return serveFile(res, pathname);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT ?? 18420;
  const backendUrl = process.env.BACKEND_URL ?? 'http://localhost:3000';
  const server = createServer(backendUrl).listen(port, () => {
    console.log(`[frontend] http://localhost:${port}, using backend ${backendUrl}`);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
}
