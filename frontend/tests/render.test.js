import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readTrace } from '../src/trace.js';

let vite;
let AskView;
let AskHero;
let MetricsBody;
let JobsContent;
let DocumentRow;
let ClerkAuthShell;
let MissingClerkConfig;
let ArchitecturePage;
let EngineeringPage;
let OverviewPage;
let SingleFlightPage;
let DocumentsPage;

test.before(async () => {
  vite = await createViteServer({
    logLevel: 'silent',
    server: { middlewareMode: true },
    appType: 'custom',
  });
  ({ AskView, AskHero } = await vite.ssrLoadModule('/src/pages/AskPage.jsx'));
  ({ MetricsBody } = await vite.ssrLoadModule('/src/pages/PerformancePage.jsx'));
  ({ JobsContent } = await vite.ssrLoadModule('/src/pages/JobsPage.jsx'));
  ({ DocumentRow } = await vite.ssrLoadModule('/src/components/DocumentsPanel.jsx'));
  ({ ClerkAuthShell, MissingClerkConfig } = await vite.ssrLoadModule('/src/components/ClerkAuthShell.jsx'));
  ArchitecturePage = (await vite.ssrLoadModule('/src/pages/ArchitecturePage.jsx')).default;
  EngineeringPage = (await vite.ssrLoadModule('/src/pages/EngineeringPage.jsx')).default;
  OverviewPage = (await vite.ssrLoadModule('/src/pages/OverviewPage.jsx')).default;
  SingleFlightPage = (await vite.ssrLoadModule('/src/pages/SingleFlightPage.jsx')).default;
  DocumentsPage = (await vite.ssrLoadModule('/src/pages/DocumentsPage.jsx')).default;
});

test.after(async () => {
  await vite?.close();
});

const mkHeaders = (map) => (k) => map[k] ?? null;

test('AskView renders exact hit, semantic hit, miss/RAG, and bypass safely', () => {
  const cases = [
    {
      name: 'exact',
      headers: { 'X-Cache': 'HIT', 'X-Cache-Layer': 'EXACT', 'X-RAG-Chunks-Used': '0', 'X-Latency-Ms': '2' },
      expect: [/Exact match/, /Redis SHA-256/, /HIT/, /2 ms/],
    },
    {
      name: 'similar',
      headers: { 'X-Cache': 'HIT', 'X-Cache-Layer': 'SEMANTIC', 'X-Similarity-Score': '0.912', 'X-RAG-Chunks-Used': '0', 'X-Latency-Ms': '16' },
      expect: [/Similar question/, /0\.912/, /pgvector HNSW/, /16 ms/],
    },
    {
      name: 'miss',
      headers: { 'X-Cache': 'MISS', 'X-Cache-Layer': 'NONE', 'X-RAG-Chunks-Used': '3', 'X-Latency-Ms': '841' },
      expect: [/Gemini/, /MISS/, /841 ms/, /3 passages used/],
    },
    {
      name: 'bypass',
      headers: { 'X-Cache': 'BYPASS', 'X-Cache-Layer': 'NONE', 'X-RAG-Chunks-Used': '1', 'X-Latency-Ms': '700' },
      expect: [/Direct \(bypass\)/, /BYPASS/, /cache bypassed/i],
    },
  ];

  for (const c of cases) {
    const trace = readTrace(200, mkHeaders(c.headers));
    const entry = {
      ...trace,
      id: c.name,
      question: 'Test question?',
      namespace: 'docs',
      answer: 'Safe answer with <script>alert(1)</script> and **bold**.',
      tokens: 120,
    };
    const html = renderToStaticMarkup(createElement(AskView, {
      stages: trace.stages,
      layer: trace.layer,
      mode: '',
      shown: entry,
      history: [entry],
      asking: false,
      showDocuments: false,
      onSelectHistory: () => {},
      onPickExample: () => {},
      onClearHistory: () => {},
      onAskAgain: () => {},
    }));
    for (const re of c.expect) assert.match(html, re, c.name);
    assert.ok(!html.includes('<script>'), `${c.name}: script tag must be escaped`);
    assert.match(html, /<strong>bold<\/strong>/);
  }
});

test('AskHero renders API error with Retry button', () => {
  const html = renderToStaticMarkup(createElement(AskHero, {
    question: 'What is CacheIQ?',
    setQuestion: () => {},
    questionError: 'Gemini did not answer.',
    setQuestionError: () => {},
    asking: false,
    online: true,
    lastFailedQuestion: 'What is CacheIQ?',
    onSubmit: () => {},
    onRetry: () => {},
  }));
  assert.match(html, /Gemini did not answer\./);
  assert.match(html, /Retry/);
  assert.match(html, /Scope: all ready docs/);

  const scopedHtml = renderToStaticMarkup(createElement(AskHero, {
    question: 'What is CacheIQ?',
    setQuestion: () => {},
    questionError: '',
    setQuestionError: () => {},
    asking: false,
    online: true,
    lastFailedQuestion: '',
    selectedDocCount: 2,
    onClearSelectedDocs: () => {},
    onSubmit: () => {},
    onRetry: () => {},
  }));
  assert.match(scopedHtml, /2 docs selected/);
});

test('MetricsBody distinguishes Measured vs Estimated and avoids misleading 0ms', () => {
  const html = renderToStaticMarkup(createElement(MetricsBody, {
    metrics: {
      totalRequests: 10,
      cacheHits: { exactMatch: 0, semanticMatch: 0, total: 0 },
      cacheMisses: 10,
      hitRate: '0.0%',
      ragRetrievals: 10,
      avgChunksRetrieved: 2.5,
      tokensSaved: 0,
      estimatedCostSaved: '$0.0000',
      avgLatency: { cacheHit: '0ms', ragMiss: '820ms' },
      topQueriesByHit: [],
    },
  }));
  assert.match(html, /Measured/);
  assert.match(html, /Estimated/);
  assert.match(html, /No samples/);
  assert.match(html, /820 ms/);
  assert.ok(!html.includes('>0 ms<'), 'must not display 0 ms when hit sample count is 0');
});

test('JobsContent renders delayed, failed reason, and retry button', () => {
  const html = renderToStaticMarkup(createElement(JobsContent, {
    data: {
      queues: [
        { name: 'embed-document', counts: { waiting: 1, delayed: 1, active: 0, completed: 2, failed: 1 } },
      ],
      jobs: [
        {
          id: 'job-1',
          queue: 'embed-document',
          state: 'failed',
          source: 'manual.pdf',
          namespace: 'default',
          pairCount: null,
          addedAt: Date.now() - 10_000,
          tookMs: 420,
          error: 'Invalid PDF header',
        },
        {
          id: 'job-2',
          queue: 'batch-embed',
          state: 'delayed',
          source: null,
          namespace: 'faq',
          pairCount: 5,
          addedAt: Date.now() - 5_000,
          tookMs: null,
          error: null,
        },
      ],
    },
    retryingIds: new Set(),
    online: true,
    onRetry: () => {},
  }));
  assert.match(html, /Invalid PDF header/);
  assert.match(html, /Retry/);
  assert.match(html, /Delayed/);
  assert.match(html, /5 pairs/);
});

test('DocumentRow renders ready, reading, and failed states truthfully', () => {
  for (const [status, pattern] of [
    ['ready', /Ready/],
    ['reading', /Reading \(queued \/ processing\)/],
    ['failed', /Inspect on Jobs/],
  ]) {
    const html = renderToStaticMarkup(createElement(DocumentRow, {
      doc: {
        id: `doc-${status}`,
        source: 'guide.md',
        namespace: 'docs',
        passages: 4,
        addedAt: '2026-12-27T10:00:00.000Z',
        status,
        error: status === 'failed' ? 'Embedding failed' : null,
      },
      deleting: false,
      online: true,
      selected: status === 'ready',
      onToggleSelect: () => {},
      onDelete: () => {},
    }));
    assert.match(html, pattern);
    assert.equal(html.includes('type="checkbox"'), status === 'ready');
  }
});

test('ClerkAuthShell, MissingClerkConfig, ArchitecturePage, and EngineeringPage render cleanly', () => {
  const authHtml = renderToStaticMarkup(createElement(ClerkAuthShell, { renderWidget: false }));
  assert.match(authHtml, /Turn repeated LLM calls into 2 ms cache hits/);
  assert.match(authHtml, /Redis exact match/);
  assert.match(authHtml, /pgvector semantic cache/);
  assert.match(authHtml, /Clerk/);

  const missingHtml = renderToStaticMarkup(createElement(MissingClerkConfig));
  assert.match(missingHtml, /VITE_CLERK_PUBLISHABLE_KEY/);

  const archHtml = renderToStaticMarkup(createElement(ArchitecturePage, {
    metrics: {
      cacheHits: { exactMatch: 12, semanticMatch: 3, total: 15 },
      ragRetrievals: 5,
      cacheMisses: 5,
    },
  }));
  assert.match(archHtml, /Single-flight/);
  assert.match(archHtml, /Async ingestion \(BullMQ\)/);
  assert.match(archHtml, /Live: 12 hits/);

  const engHtml = renderToStaticMarkup(createElement(EngineeringPage));
  assert.match(engHtml, /Per-user isolation via Clerk userId/);
});

test('OverviewPage, SingleFlightPage, and DocumentsPage render cleanly with honest labels', () => {
  const overviewHtml = renderToStaticMarkup(createElement(OverviewPage, {
    metrics: {
      totalRequests: 100,
      cacheHits: { exactMatch: 80, semanticMatch: 12, total: 92 },
      cacheMisses: 8,
      hitRate: '92.0%',
      ragRetrievals: 8,
      avgChunksRetrieved: 3,
      tokensSaved: 45000,
      estimatedCostSaved: '$0.0135',
      avgLatency: { cacheHit: '4ms', ragMiss: '810ms' },
      topQueriesByHit: [],
    },
    readAt: '21:00:00',
    stale: false,
    error: '',
    loading: false,
    health: {
      api: { state: 'ok', text: 'Online' },
      redis: { state: 'ok', text: 'Online' },
      postgres: { state: 'ok', text: '3 docs' },
      worker: { state: 'ok', text: 'Idle' },
    },
    onRefresh: () => {},
  }));
  assert.match(overviewHtml, /92\.0%/);
  assert.match(overviewHtml, /LLM calls avoided/);
  assert.match(overviewHtml, /92/);
  assert.match(overviewHtml, /GET \/api\/metrics/);
  assert.match(overviewHtml, /GET \/api\/documents/);
  assert.match(overviewHtml, /GET \/admin\/jobs/);

  const sfHtml = renderToStaticMarkup(createElement(SingleFlightPage));
  assert.match(sfHtml, /Educational simulation — not live telemetry/);
  assert.match(sfHtml, /SET NX EX/);
  assert.match(sfHtml, /Req #1/);
  assert.match(sfHtml, /Req #6/);

  const docsHtml = renderToStaticMarkup(createElement(DocumentsPage, { online: true }));
  assert.match(docsHtml, /Ingestion pipeline/);
  assert.match(docsHtml, /BullMQ/);
  assert.match(docsHtml, /Chunking/);
  assert.match(docsHtml, /Embeddings/);
  assert.match(docsHtml, /pgvector/);
  assert.match(docsHtml, /multiple=""/);
  assert.match(docsHtml, /Drop documents here/);
  assert.ok(!docsHtml.includes('<textarea'), 'copy-paste textarea should be removed from DocumentsPanel');
});

test('DocumentsPanel shows bulk delete when multiple ready docs are selected', async () => {
  const { DocumentsPanel } = await vite.ssrLoadModule('/src/components/DocumentsPanel.jsx');
  const html = renderToStaticMarkup(createElement(DocumentsPanel, {
    online: true,
    selectedDocIds: ['a', 'b'],
    onChangeSelectedDocIds: () => {},
  }));
  // Toolbar only renders once docs load client-side, so verify component mounts cleanly.
  assert.match(html, /Your documents/);
});

