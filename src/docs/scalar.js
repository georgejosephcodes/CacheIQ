// src/docs/scalar.js
// Serves the OpenAPI 3.1 spec and Scalar interactive API playground at /docs.

import { Router } from 'express';
import { readFileSync } from 'fs';

const openapiRaw = readFileSync(new URL('./openapi.json', import.meta.url), 'utf8');

// shortcut: loads Scalar UI from jsDelivr CDN to avoid an extra npm dependency; swap to @scalar/express-api-reference if air-gapped hosting is needed
const SCALAR_HTML = `<!doctype html>
<html>
  <head>
    <title>CacheIQ API Docs</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <script id="api-reference" data-url="/docs/openapi.json"></script>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </body>
</html>`;

const docsRouter = Router();

docsRouter.get('/openapi.json', (_req, res) => {
  res.type('application/json').send(openapiRaw);
});

docsRouter.get('/', (_req, res) => {
  res.type('text/html').send(SCALAR_HTML);
});

export default docsRouter;

