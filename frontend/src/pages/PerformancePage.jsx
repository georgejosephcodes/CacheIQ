import { AxisTicks, KindBadge, LoadingBlock, Scale } from '../components/ui.jsx';
import { LAYERS, cascade, formatCount, formatMs, parseMeasuredLatency } from '../trace.js';

const LAYER_NOTES = {
  exact: 'Redis SHA-256',
  similar: 'pgvector HNSW',
  gemini: 'RAG + Gemini',
};

export default function PerformancePage({
  metrics,
  readAt,
  stale,
  error,
  loading,
  onRefresh,
}) {
  return (
    <section data-page="performance">
      <div className="toolbar-row">
        <div className="toolbar-meta">
          <span className={`pill subtle${stale ? '' : ' is-live'}`} data-layer={stale ? 'gemini' : undefined}>
            <i className="key" aria-hidden="true" />
            {readAt ? (stale ? `Stale · last read ${readAt}` : `Live · read at ${readAt}`) : 'Waiting for data'}
          </span>
          <span className="help">Refreshes every 30 seconds while this tab is open.</span>
        </div>
        <button type="button" className="btn small" onClick={onRefresh} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && readAt ? (
        <p className="notice bad" role="alert">
          Could not refresh metrics ({error}). Showing the last successful snapshot from {readAt}.
        </p>
      ) : null}

      {loading && !metrics ? (
        <LoadingBlock label="Reading Redis metrics…" />
      ) : !metrics && error ? (
        <div className="empty" role="alert">
          <p>Metrics could not be read: {error}</p>
          <button type="button" className="btn" onClick={onRefresh}>Try again</button>
        </div>
      ) : !metrics ? (
        <LoadingBlock label="Reading metrics…" />
      ) : metrics.totalRequests === 0 ? (
        <div className="empty">
          <p>No questions have been recorded yet. Ask a question to populate live hit rates and latency.</p>
          <a className="btn primary" href="#/ask">Ask a question</a>
        </div>
      ) : (
        <MetricsBody metrics={metrics} />
      )}
    </section>
  );
}

export function MetricsBody({ metrics }) {
  const hitSamples = metrics.cacheHits?.total ?? 0;
  const missSamples = metrics.cacheMisses ?? 0;
  const hitMs = parseMeasuredLatency(metrics.avgLatency?.cacheHit, hitSamples);
  const missMs = parseMeasuredLatency(metrics.avgLatency?.ragMiss, missSamples);
  const rows = cascade(metrics);
  const topQueries = Array.isArray(metrics.topQueriesByHit) ? metrics.topQueriesByHit : [];

  return (
    <>
      <div className="surface-card cascade-card">
        <div className="headline-block">
          <p className="headline">
            <b>{metrics.hitRate}</b>
            <span>
              of {formatCount(metrics.totalRequests)}{' '}
              {metrics.totalRequests === 1 ? 'question' : 'questions'} answered without Gemini
            </span>
          </p>
          <div className="legend-inline">
            <KindBadge kind="measured" />
            <KindBadge kind="estimated" />
          </div>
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

      <dl className="figures surface-strip" aria-label="Measured and estimated totals">
        <div>
          <dt>
            <span>Tokens saved</span>
            <KindBadge kind="estimated" />
          </dt>
          <dd>{formatCount(metrics.tokensSaved)}</dd>
          <dd>Exact hits use average miss tokens (or 500 fallback)</dd>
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
            <span>RAG searches</span>
            <KindBadge kind="measured" />
          </dt>
          <dd>{formatCount(metrics.ragRetrievals)}</dd>
          <dd>One retrieval per uncached question</dd>
        </div>
        <div>
          <dt>
            <span>Passages / search</span>
            <KindBadge kind="measured" />
          </dt>
          <dd>{metrics.ragRetrievals > 0 ? String(metrics.avgChunksRetrieved) : '—'}</dd>
          <dd>{metrics.ragRetrievals > 0 ? 'Average chunks injected' : 'No RAG searches yet'}</dd>
        </div>
      </dl>

      <div className="pair">
        <div className="surface-card">
          <div className="subhead-row">
            <h2>Average latency</h2>
            <KindBadge kind="measured" />
          </div>
          <p className="help">
            Each tick is 10× slower. <code>cacheHit</code> blends exact and semantic hits as reported by <code>/api/metrics</code>.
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
            Saved questions matched by reworded queries in pgvector. Exact Redis matches are counted separately.
          </p>
          {topQueries.length === 0 ? (
            <p className="empty">No reworded question has matched in pgvector yet.</p>
          ) : (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Top semantic cache hits">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Question</th>
                    <th scope="col">Namespace</th>
                    <th scope="col">Hits</th>
                  </tr>
                </thead>
                <tbody>
                  {topQueries.map((q) => (
                    <tr key={`${q.namespace}:${q.query}`}>
                      <th scope="row">{q.query}</th>
                      <td><code>{q.namespace}</code></td>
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

