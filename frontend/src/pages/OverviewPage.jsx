import { AxisTicks, KindBadge, LoadingBlock, Scale, StatusDot } from '../components/ui.jsx';
import { LAYERS, cascade, formatCount, formatMs, parseMeasuredLatency } from '../trace.js';

const LAYER_NOTES = {
  exact: 'Redis SHA-256',
  similar: 'pgvector HNSW',
  gemini: 'RAG + Gemini',
};

export function OverviewHealthStrip({ health }) {
  const items = [
    {
      name: 'Express API',
      state: health?.api?.state ?? 'wait',
      value: health?.api?.text ?? 'Checking',
      source: 'GET /health',
    },
    {
      name: 'Redis cache',
      state: health?.redis?.state ?? 'wait',
      value: health?.redis?.text ?? 'Checking',
      source: 'GET /api/metrics',
    },
    {
      name: 'PostgreSQL / pgvector',
      state: health?.postgres?.state ?? 'wait',
      value: health?.postgres?.text ?? 'Checking',
      source: 'GET /api/documents',
    },
    {
      name: 'BullMQ queues',
      state: health?.worker?.state ?? 'wait',
      value: health?.worker?.text ?? 'Checking',
      source: 'GET /admin/jobs',
    },
  ];

  return (
    <div className="health-strip" role="region" aria-label="System health derived from live API responses">
      {items.map((item) => (
        <div key={item.name} className="health-cell">
          <div className="health-cell-top">
            <span className="health-name">{item.name}</span>
            <StatusDot state={item.state} label={item.value} />
          </div>
          <small className="health-source">via <code>{item.source}</code></small>
        </div>
      ))}
    </div>
  );
}

export function OverviewBody({ metrics }) {
  const exactHits = metrics.cacheHits?.exactMatch ?? 0;
  const semanticHits = metrics.cacheHits?.semanticMatch ?? 0;
  const llmAvoided = exactHits + semanticHits;
  const missSamples = metrics.cacheMisses ?? 0;
  const hitMs = parseMeasuredLatency(metrics.avgLatency?.cacheHit, llmAvoided);
  const missMs = parseMeasuredLatency(metrics.avgLatency?.ragMiss, missSamples);
  const rows = cascade(metrics);
  const topQueries = Array.isArray(metrics.topQueriesByHit) ? metrics.topQueriesByHit : [];

  return (
    <>
      <div className="overview-hero-card">
        <div className="overview-hit-rate">
          <div className="overview-hit-label">
            <span>Cache hit rate</span>
            <KindBadge kind="measured" />
          </div>
          <b className="hero-figure">{metrics.hitRate}</b>
          <p className="help">
            {formatCount(llmAvoided)} of {formatCount(metrics.totalRequests)}{' '}
            {metrics.totalRequests === 1 ? 'query' : 'queries'} served without calling Gemini.
          </p>
        </div>

        <div className="overview-kpi-grid">
          <div className="kpi-cell">
            <span className="kpi-label">Total queries</span>
            <strong className="kpi-val">{formatCount(metrics.totalRequests)}</strong>
            <small>Global Redis counter</small>
          </div>
          <div className="kpi-cell" data-layer="exact">
            <span className="kpi-label"><i className="key" aria-hidden="true" />Exact cache hits</span>
            <strong className="kpi-val">{formatCount(exactHits)}</strong>
            <small>Redis SHA-256</small>
          </div>
          <div className="kpi-cell" data-layer="similar">
            <span className="kpi-label"><i className="key" aria-hidden="true" />Semantic hits</span>
            <strong className="kpi-val">{formatCount(semanticHits)}</strong>
            <small>pgvector HNSW</small>
          </div>
          <div className="kpi-cell" data-layer="gemini">
            <span className="kpi-label"><i className="key" aria-hidden="true" />Cache misses</span>
            <strong className="kpi-val">{formatCount(missSamples)}</strong>
            <small>RAG + Gemini calls</small>
          </div>
        </div>
      </div>

      <dl className="figures surface-strip" aria-label="Savings and RAG usage">
        <div>
          <dt>
            <span>LLM calls avoided</span>
            <KindBadge kind="measured" />
          </dt>
          <dd>{formatCount(llmAvoided)}</dd>
          <dd>Exact + semantic cache hits</dd>
        </div>
        <div>
          <dt>
            <span>Tokens saved</span>
            <KindBadge kind="estimated" />
          </dt>
          <dd>{formatCount(metrics.tokensSaved)}</dd>
          <dd>Exact hits use avg miss tokens (500 fallback)</dd>
        </div>
        <div>
          <dt>
            <span>Cost saved</span>
            <KindBadge kind="estimated" />
          </dt>
          <dd>{metrics.estimatedCostSaved ?? '—'}</dd>
          <dd>Blended estimate at $0.30 / 1M tokens</dd>
        </div>
        <div>
          <dt>
            <span>Avg RAG passages</span>
            <KindBadge kind="measured" />
          </dt>
          <dd>{metrics.ragRetrievals > 0 ? String(metrics.avgChunksRetrieved) : '—'}</dd>
          <dd>Across {formatCount(metrics.ragRetrievals)} RAG searches</dd>
        </div>
      </dl>

      <div className="surface-card cascade-card">
        <div className="subhead-row">
          <div>
            <h2>Request resolution cascade</h2>
            <p className="help">How incoming queries resolved across CacheIQ’s two-layer cache and Gemini.</p>
          </div>
          <KindBadge kind="measured" />
        </div>

        <ol className="cascade" aria-label="Questions answered by each layer, in order">
          {rows.map((row) => (
            <li key={row.layer} data-layer={row.layer}>
              <div>
                <strong>{LAYERS[row.layer]}</strong>
                <small>{LAYER_NOTES[row.layer]}</small>
              </div>
              <div
                className="track"
                aria-hidden="true"
                style={{ '--start': `${Math.min(row.start, 99.8)}%` }}
              >
                {row.answered > 0 ? (
                  <div
                    className="bar"
                    style={{ left: `min(${row.start}%, 100% - 3px)`, width: `${row.width}%` }}
                  />
                ) : null}
              </div>
              <div className="n">
                <strong>{formatCount(row.answered)} answered</strong>
                <small>of {formatCount(row.arrived)} reaching layer</small>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div className="pair">
        <div className="surface-card">
          <div className="subhead-row">
            <h2>Average latency</h2>
            <KindBadge kind="measured" />
          </div>
          <p className="help">
            Shared log scale (10× per tick). <code>cacheHit</code> blends exact and semantic hits as reported by <code>/api/metrics</code>.
          </p>
          <div className="waits">
            <div className="row">
              <span>Cache hit (all)</span>
              {hitMs === null ? <span /> : <Scale ms={hitMs} layer="exact" />}
              <span>{hitMs === null ? 'No samples' : formatMs(hitMs)}</span>
            </div>
            <div className="row">
              <span>RAG + Gemini</span>
              {missMs === null ? <span /> : <Scale ms={missMs} layer="gemini" />}
              <span>{missMs === null ? 'No samples' : formatMs(missMs)}</span>
            </div>
            <div className="row">
              <span />
              <AxisTicks />
              <span />
            </div>
          </div>
        </div>

        <div className="surface-card">
          <div className="subhead-row">
            <h2>Top semantic cache hits</h2>
            <KindBadge kind="measured" />
          </div>
          <p className="help">
            Reworded queries matched inside pgvector. Scoped to your account.
          </p>
          {topQueries.length === 0 ? (
            <p className="empty">No reworded question has matched in pgvector yet.</p>
          ) : (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Top semantic cache hits">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Question</th>
                    <th scope="col">Hits</th>
                  </tr>
                </thead>
                <tbody>
                  {topQueries.map((q) => (
                    <tr key={`${q.namespace}:${q.query}`}>
                      <th scope="row">{q.query}</th>
                      <td>{formatCount(q.hits)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default function OverviewPage({
  metrics,
  readAt,
  stale,
  error,
  loading,
  health,
  onRefresh,
}) {
  return (
    <section data-page="overview">
      <div className="toolbar-row">
        <div className="toolbar-meta">
          <span className={`pill subtle${stale ? '' : ' is-live'}`} data-layer={stale ? 'gemini' : undefined}>
            <i className="key" aria-hidden="true" />
            {readAt ? (stale ? `Stale · last read ${readAt}` : `Live · read at ${readAt}`) : 'Waiting for data'}
          </span>
          <span className="help">Aggregate counters come from Redis; top hits are scoped to your account.</span>
        </div>
        <div className="inline-actions">
          <a className="btn small primary" href="#/ask">Open Playground</a>
          <button type="button" className="btn small" onClick={onRefresh} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      <OverviewHealthStrip health={health} />

      {error && readAt ? (
        <p className="notice bad" role="alert">
          Could not refresh metrics ({error}). Showing snapshot from {readAt}.
        </p>
      ) : null}

      {loading && !metrics ? (
        <LoadingBlock label="Reading Redis metrics…" />
      ) : !metrics && error ? (
        <div className="surface-card empty" role="alert">
          <p>Metrics could not be read: {error}</p>
          <button type="button" className="btn" onClick={onRefresh}>Try again</button>
        </div>
      ) : !metrics ? (
        <LoadingBlock label="Reading metrics…" />
      ) : metrics.totalRequests === 0 ? (
        <div className="surface-card empty">
          <p>No queries recorded yet. Run a prompt in the Playground to populate live hit rates and latency.</p>
          <a className="btn primary" href="#/ask">Run first query</a>
        </div>
      ) : (
        <OverviewBody metrics={metrics} />
      )}
    </section>
  );
}

