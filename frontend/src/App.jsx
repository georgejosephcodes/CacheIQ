import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { ClerkProvider, useAuth } from '@clerk/react';
import { AuthMenu } from './components/AuthMenu.jsx';
import { ClerkAuthShell, MissingClerkConfig } from './components/ClerkAuthShell.jsx';
import { BrandMark, ErrorBoundary, Kbd, LoadingBlock, NavIcon, StatusDot } from './components/ui.jsx';
import { api, setRateLimitListener, setTokenProvider, setUnauthorizedListener } from './lib/api.js';
import { useOnlineStatus } from './lib/hooks.js';
import { AskHero, AskView, useAskController } from './pages/AskPage.jsx';

// Route-level code splitting for secondary views so the initial Playground stays fast.
const OverviewPage = lazy(() => import('./pages/OverviewPage.jsx'));
const PerformancePage = lazy(() => import('./pages/PerformancePage.jsx'));
const DocumentsPage = lazy(() => import('./pages/DocumentsPage.jsx'));
const CachePage = lazy(() => import('./pages/CachePage.jsx'));
const JobsPage = lazy(() => import('./pages/JobsPage.jsx'));
const ArchitecturePage = lazy(() => import('./pages/ArchitecturePage.jsx'));
const SingleFlightPage = lazy(() => import('./pages/SingleFlightPage.jsx'));
const EngineeringPage = lazy(() => import('./pages/EngineeringPage.jsx'));

const PUBLISHABLE_KEY = typeof import.meta !== 'undefined'
  ? import.meta.env?.VITE_CLERK_PUBLISHABLE_KEY
  : '';

const NAV_GROUPS = [
  {
    label: 'Workspace',
    items: [
      ['overview', 'Overview'],
      ['ask', 'Playground'],
      ['documents', 'Documents'],
      ['cache', 'Invalidation'],
      ['jobs', 'Jobs'],
    ],
  },
  {
    label: 'System',
    items: [
      ['architecture', 'Architecture'],
      ['single-flight', 'Single-Flight'],
      ['engineering', 'Engineering'],
    ],
  },
];

const MOBILE_NAV_ITEMS = [
  ['overview', 'Overview'],
  ['ask', 'Playground'],
  ['documents', 'Docs'],
  ['cache', 'Cache'],
  ['architecture', 'Arch'],
];

const PUBLIC_PAGES = new Set(['architecture', 'single-flight', 'engineering']);

const PAGES = {
  overview: {
    title: 'Overview',
    lead: () => 'Live cache hit rates, latency comparisons, LLM calls avoided, and infrastructure health.',
  },
  ask: {
    title: 'Cache Playground',
    lead: () => 'Submit a query and trace Redis exact match, pgvector semantic search, RAG retrieval, and Gemini.',
  },
  performance: {
    title: 'Performance',
    lead: ({ metricsReadAt, metricsStale }) => (metricsReadAt
      ? `Global Redis counters + your top semantic hits. ${metricsStale ? 'Stale — last updated' : 'Updated'} at ${metricsReadAt}.`
      : 'Global Redis counters + your top semantic hits.'),
  },
  documents: {
    title: 'Documents',
    lead: () => 'Upload private knowledge sources and trace BullMQ chunking, local embeddings, and pgvector storage.',
  },
  cache: {
    title: 'Invalidation',
    lead: () => 'Manage kb_version invalidation, namespace purges, and bulk Q&A cache pre-seeding.',
  },
  jobs: {
    title: 'Jobs',
    lead: () => 'Monitor live BullMQ queues for document ingestion, batch embedding, and cache invalidation.',
  },
  architecture: {
    title: 'Architecture',
    lead: () => 'Interactive walkthrough of CacheIQ’s two-layer cache pipeline and async BullMQ ingestion.',
  },
  'single-flight': {
    title: 'Single-Flight',
    lead: () => 'Visual walkthrough of how Redis SET NX EX locking prevents thundering-herd LLM calls.',
  },
  engineering: {
    title: 'Engineering',
    lead: () => 'Architectural decisions, measured benchmarks, failure behavior, and honest trade-offs.',
  },
};

function readRoute() {
  if (typeof window === 'undefined') return 'ask';
  const raw = window.location.hash.replace(/^#\/?/, '');
  if (!raw || raw === 'main' || raw === 'admin') return 'ask';
  return Object.hasOwn(PAGES, raw) ? raw : 'ask';
}

const POLL_MS = 30_000;

function Workspace({ page, setPage, isSignedIn }) {
  const online = useOnlineStatus();
  const [apiState, setApiState] = useState({ state: 'wait', text: 'Checking' });
  const [pgState, setPgState] = useState({ state: 'wait', text: 'Checking' });
  const [workerState, setWorkerState] = useState({ state: 'wait', text: 'Checking' });
  const [rateLimit, setRateLimit] = useState(null);
  const [metricsState, setMetricsState] = useState({
    data: null,
    readAt: null,
    stale: false,
    error: '',
    loading: false,
  });

  const titleRef = useRef(null);
  const firstRouteRef = useRef(true);
  const metricsAbortRef = useRef(null);
  const healthAbortRef = useRef(null);
  const infraAbortRef = useRef(null);

  useEffect(() => {
    setRateLimitListener(setRateLimit);
    return () => setRateLimitListener(null);
  }, []);

  useEffect(() => {
    document.title = `${PAGES[page].title} · CacheIQ`;
    if (firstRouteRef.current) {
      firstRouteRef.current = false;
      return;
    }
    window.scrollTo(0, 0);
    titleRef.current?.focus({ preventScroll: true });
  }, [page]);

  // Instant keyboard shortcut: `/` or `⌘K` jumps to Playground query input (no animation).
  useEffect(() => {
    const onKeyDown = (e) => {
      const target = e.target;
      const inField = target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      );

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        window.location.hash = '#/ask';
        setPage('ask');
        setTimeout(() => document.getElementById('question')?.focus(), 0);
      } else if (e.key === '/' && !inField && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (page !== 'ask') {
          window.location.hash = '#/ask';
          setPage('ask');
          setTimeout(() => document.getElementById('question')?.focus(), 0);
        } else {
          document.getElementById('question')?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [page, setPage]);

  const refreshHealth = useCallback(async () => {
    healthAbortRef.current?.abort();
    const controller = new AbortController();
    healthAbortRef.current = controller;

    const res = await api('/health', {
      signal: controller.signal,
      timeoutMs: 8_000,
      skipAuth: true,
      skipAuthRedirect: true,
    });
    if (res.aborted) return;
    setApiState(res.ok
      ? { state: 'ok', text: 'Online' }
      : { state: 'bad', text: res.offline ? 'Offline' : 'Unreachable' });
  }, []);

  const refreshMetrics = useCallback(async () => {
    if (!isSignedIn) return;
    metricsAbortRef.current?.abort();
    const controller = new AbortController();
    metricsAbortRef.current = controller;

    setMetricsState((prev) => ({ ...prev, loading: !prev.readAt }));
    const res = await api('/api/metrics', { signal: controller.signal, timeoutMs: 8_000, trackRateLimit: false });
    if (res.aborted) return;

    if (res.ok) {
      setMetricsState({
        data: res.data,
        readAt: new Date().toLocaleTimeString('en-GB'),
        stale: false,
        error: '',
        loading: false,
      });
    } else {
      setMetricsState((prev) => ({
        ...prev,
        stale: Boolean(prev.readAt),
        error: res.status === 429 ? 'Rate limited — waiting to retry.' : res.message,
        loading: false,
      }));
    }
  }, [isSignedIn]);

  // Honest reachability checks using existing endpoints (no fabricated health endpoints).
  const refreshInfra = useCallback(async () => {
    if (!isSignedIn) return;
    infraAbortRef.current?.abort();
    const controller = new AbortController();
    infraAbortRef.current = controller;

    const [docsRes, jobsRes] = await Promise.all([
      api('/api/documents', { signal: controller.signal, timeoutMs: 8_000, trackRateLimit: false }),
      api('/admin/jobs', { signal: controller.signal, timeoutMs: 8_000, trackRateLimit: false }),
    ]);

    if (!docsRes.aborted) {
      setPgState(docsRes.ok
        ? { state: 'ok', text: `${(docsRes.data.documents ?? []).length} docs` }
        : { state: 'bad', text: 'Unavailable' });
    }
    if (!jobsRes.aborted) {
      if (jobsRes.ok) {
        const totals = (jobsRes.data.queues ?? []).reduce((acc, q) => ({
          active: acc.active + (q.counts?.active ?? 0),
          waiting: acc.waiting + (q.counts?.waiting ?? 0) + (q.counts?.delayed ?? 0),
          failed: acc.failed + (q.counts?.failed ?? 0),
        }), { active: 0, waiting: 0, failed: 0 });
        setWorkerState({
          state: totals.failed > 0 ? 'bad' : totals.active > 0 ? 'wait' : 'ok',
          text: totals.active > 0
            ? `${totals.active} active`
            : totals.failed > 0
              ? `${totals.failed} failed`
              : totals.waiting > 0
                ? `${totals.waiting} queued`
                : 'Idle',
        });
      } else {
        setWorkerState({ state: 'bad', text: 'Unavailable' });
      }
    }
  }, [isSignedIn]);

  useEffect(() => {
    refreshHealth();
    if (isSignedIn) {
      refreshMetrics();
      refreshInfra();
    }
    return () => {
      healthAbortRef.current?.abort();
      metricsAbortRef.current?.abort();
      infraAbortRef.current?.abort();
    };
  }, [isSignedIn, refreshHealth, refreshMetrics, refreshInfra]);

  useEffect(() => {
    const tick = () => {
      if (document.hidden || !online) return;
      refreshHealth();
      if (isSignedIn && (page === 'overview' || page === 'performance' || page === 'architecture')) {
        refreshMetrics();
      }
      if (isSignedIn && page === 'overview') {
        refreshInfra();
      }
    };
    const id = setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [isSignedIn, online, page, refreshHealth, refreshMetrics, refreshInfra]);

  const ask = useAskController({
    onMetricsDirty: () => {
      if (page === 'overview' || page === 'performance' || page === 'architecture') refreshMetrics();
    },
  });

  const handleDocsCountChange = useCallback((count) => {
    setPgState({ state: 'ok', text: `${count} ${count === 1 ? 'doc' : 'docs'}` });
  }, []);

  const pageMeta = PAGES[page];
  const redisState = !isSignedIn
    ? { state: 'none', text: 'Sign in' }
    : metricsState.error
      ? { state: metricsState.error.includes('Rate limited') ? 'wait' : 'bad', text: metricsState.readAt ? 'Stale' : 'Offline' }
      : metricsState.readAt
        ? { state: 'ok', text: 'Online' }
        : { state: 'wait', text: 'Checking' };

  const healthSummary = {
    api: apiState,
    redis: redisState,
    postgres: isSignedIn ? pgState : { state: 'none', text: 'Sign in' },
    worker: isSignedIn ? workerState : { state: 'none', text: 'Sign in' },
  };

  return (
    <div className="app-shell">
      <a className="skip" href="#main">Skip to content</a>

      <aside className="sidebar" aria-label="Workspace navigation">
        <div className="sidebar-brand-row">
          <a className="brand" href="#/ask">
            <BrandMark />
            <span>CacheIQ</span>
          </a>
          <Kbd>⌘K</Kbd>
        </div>

        <nav className="sidebar-nav" aria-label="Main">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="nav-group">
              <span className="nav-group-label">{group.label}</span>
              {group.items.map(([key, label]) => (
                <a
                  key={key}
                  href={`#/${key}`}
                  aria-current={page === key || (key === 'overview' && page === 'performance') ? 'page' : undefined}
                  onClick={() => setPage(key)}
                >
                  <NavIcon page={key} />
                  <span>{label}</span>
                </a>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-health" aria-label="System health">
            <div className="sidebar-health-row">
              <span>API</span>
              <StatusDot state={healthSummary.api.state} label={healthSummary.api.text} />
            </div>
            <div className="sidebar-health-row">
              <span>Redis</span>
              <StatusDot state={healthSummary.redis.state} label={healthSummary.redis.text} />
            </div>
            <div className="sidebar-health-row">
              <span>Postgres</span>
              <StatusDot state={healthSummary.postgres.state} label={healthSummary.postgres.text} />
            </div>
            <div className="sidebar-health-row">
              <span>BullMQ</span>
              <StatusDot state={healthSummary.worker.state} label={healthSummary.worker.text} />
            </div>
            {rateLimit ? (
              <div className="sidebar-health-row quota-row">
                <span>Chat quota</span>
                <code>{rateLimit.remaining}/{rateLimit.limit}</code>
              </div>
            ) : null}
          </div>

          {isSignedIn ? (
            <AuthMenu placement="sidebar" />
          ) : (
            <a className="btn small primary sidebar-signin" href="#/ask">Sign in</a>
          )}
        </div>
      </aside>

      <div className="app-main-col">
        <header className="mobile-topbar">
          <a className="brand" href="#/ask">
            <BrandMark />
            <span>CacheIQ</span>
          </a>
          <div className="mobile-topbar-right">
            <StatusDot state={healthSummary.api.state} />
            {isSignedIn ? (
              <AuthMenu />
            ) : (
              <a className="btn small primary" href="#/ask">Sign in</a>
            )}
          </div>
        </header>

        {!online ? (
          <p className="banner" role="alert">
            You are offline. Requests are paused until your connection returns.
          </p>
        ) : apiState.state === 'bad' ? (
          <p className="banner" role="alert">
            The API is not answering. This view will keep checking automatically.
          </p>
        ) : null}

        <main id="main" tabIndex={-1}>
          <div className={`hero${page === 'ask' ? ' is-playground' : ''}`}>
            <div className="hero-beams" aria-hidden="true">
              <span className="beam beam-1" />
              <span className="beam beam-2" />
              <span className="beam-glow" />
            </div>
            <header className="page-head">
              <div>
                <h1 id="title" ref={titleRef} tabIndex={-1}>{pageMeta.title}</h1>
                <p className="lead">
                  {pageMeta.lead({ metricsReadAt: metricsState.readAt, metricsStale: metricsState.stale })}
                </p>
              </div>
            </header>

            {page === 'ask' ? (
              <AskHero
                question={ask.question}
                setQuestion={ask.setQuestion}
                questionError={ask.questionError}
                setQuestionError={ask.setQuestionError}
                asking={ask.asking}
                online={online}
                lastFailedQuestion={ask.lastFailedQuestion}
                selectedDocCount={ask.selectedDocIds.length}
                selectedDocNames={ask.selectedDocNames}
                onClearSelectedDocs={() => ask.setSelectedDocIds([])}
                onSubmit={ask.submitQuestion}
                onRetry={() => ask.submitQuestion(ask.lastFailedQuestion)}
              />
            ) : null}
          </div>

          <ErrorBoundary>
            {page === 'ask' ? (
              <AskView
                stages={ask.traceState.stages}
                layer={ask.traceState.layer}
                mode={ask.traceState.mode}
                shown={ask.shown}
                history={ask.history}
                asking={ask.asking}
                online={online}
                selectedDocIds={ask.selectedDocIds}
                onChangeSelectedDocIds={ask.setSelectedDocIds}
                onReadyDocsChange={ask.setReadyDocs}
                onDocsCountChange={handleDocsCountChange}
                onSelectHistory={ask.selectHistory}
                onPickExample={(q) => {
                  ask.setQuestion(q);
                  ask.setQuestionError('');
                  document.getElementById('question')?.focus();
                }}
                onClearHistory={ask.clearHistory}
                onAskAgain={(q) => {
                  ask.setQuestion(q);
                  ask.submitQuestion(q);
                }}
              />
            ) : (
              <Suspense fallback={<section><LoadingBlock label={`Loading ${pageMeta.title}…`} /></section>}>
                {page === 'overview' ? (
                  <OverviewPage
                    metrics={metricsState.data}
                    readAt={metricsState.readAt}
                    stale={metricsState.stale}
                    error={metricsState.error}
                    loading={metricsState.loading}
                    health={healthSummary}
                    onRefresh={() => {
                      refreshHealth();
                      refreshMetrics();
                      refreshInfra();
                    }}
                  />
                ) : null}
                {page === 'performance' ? (
                  <PerformancePage
                    metrics={metricsState.data}
                    readAt={metricsState.readAt}
                    stale={metricsState.stale}
                    error={metricsState.error}
                    loading={metricsState.loading}
                    onRefresh={refreshMetrics}
                  />
                ) : null}
                {page === 'documents' ? (
                  <DocumentsPage online={online} onDocsCountChange={handleDocsCountChange} />
                ) : null}
                {page === 'cache' ? (
                  <CachePage online={online} />
                ) : null}
                {page === 'jobs' ? (
                  <JobsPage online={online} />
                ) : null}
                {page === 'architecture' ? (
                  <ArchitecturePage metrics={metricsState.data} />
                ) : null}
                {page === 'single-flight' ? (
                  <SingleFlightPage />
                ) : null}
                {page === 'engineering' ? (
                  <EngineeringPage />
                ) : null}
              </Suspense>
            )}
          </ErrorBoundary>
        </main>

        <footer className="app-footer">
          <dl className="status">
            <div>
              <dt>API</dt>
              <dd data-state={apiState.state}>{apiState.text}</dd>
            </div>
            <div>
              <dt>Metrics (Redis)</dt>
              <dd data-state={redisState.state}>{metricsState.readAt ? `Read at ${metricsState.readAt}` : redisState.text}</dd>
            </div>
            <div>
              <dt>Chat quota</dt>
              <dd data-state="none">{rateLimit ? `${rateLimit.remaining} of ${rateLimit.limit} left` : '60/min'}</dd>
            </div>
          </dl>
        </footer>
      </div>

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        {MOBILE_NAV_ITEMS.map(([key, label]) => (
          <a
            key={key}
            href={`#/${key}`}
            aria-current={page === key ? 'page' : undefined}
            onClick={() => setPage(key)}
          >
            <NavIcon page={key} />
            <span>{label}</span>
          </a>
        ))}
      </nav>
    </div>
  );
}

function ClerkAppInner() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const [page, setPage] = useState(readRoute);
  const [authNotice, setAuthNotice] = useState('');

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash === '#main') return;
      setPage(readRoute());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    setTokenProvider(() => getToken());
    return () => setTokenProvider(null);
  }, [getToken]);

  useEffect(() => {
    setUnauthorizedListener((message) => {
      setAuthNotice(message || 'Your session expired. Sign in again.');
    });
    return () => setUnauthorizedListener(null);
  }, []);

  useEffect(() => {
    if (isSignedIn) setAuthNotice('');
  }, [isSignedIn]);

  if (!isLoaded) {
    return (
      <div className="auth-checking">
        <span className="brand">
          <BrandMark />
          CacheIQ
        </span>
        <LoadingBlock label="Loading your workspace…" />
      </div>
    );
  }

  // Architecture, Single-Flight & Engineering are viewable publicly (no protected API calls).
  if (!isSignedIn && !PUBLIC_PAGES.has(page)) {
    return <ClerkAuthShell notice={authNotice} />;
  }

  return <Workspace page={page} setPage={setPage} isSignedIn={Boolean(isSignedIn)} />;
}

export function Root() {
  if (!PUBLISHABLE_KEY) {
    return <MissingClerkConfig />;
  }
  return (
    <ClerkProvider publishableKey={PUBLISHABLE_KEY}>
      <ClerkAppInner />
    </ClerkProvider>
  );
}
