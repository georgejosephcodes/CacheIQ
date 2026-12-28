import { useRef, useState } from 'react';
import { DECISIONS, LIMITS, PROOFS } from '../decisions.js';

const STAGES = [
  {
    name: 'Request checks',
    short: 'Clerk auth, rate limit & Zod',
    what: 'Verifies the Clerk session JWT, enforces the Redis sliding-window rate limit (429), and validates the payload with Zod (422).',
    why: 'Stops unauthorized, malformed, or abusive traffic before any embedding or LLM cost.',
    fails: 'If Redis is down, rate limiting fails open so valid traffic keeps moving. Auth never fails open.',
    files: [
      'backend/src/middleware/requireAuth.js',
      'backend/src/middleware/rateLimiter.js',
      'backend/src/middleware/requestValidator.js',
    ],
  },
  {
    name: 'Exact match',
    short: 'Same words, in Redis',
    layer: 'exact',
    exit: 'Can answer here',
    what: 'Looks up SHA-256 of the normalized query, model, and namespace kb_version in Redis.',
    why: 'Runs before embedding so repeated queries avoid CPU inference and database round-trips.',
    fails: 'If Redis errors, a 5-second bypass cooldown skips the cache instead of stalling requests.',
    files: ['backend/src/services/redisCache.js', 'backend/src/utils/hashQuery.js'],
  },
  {
    name: 'Single-flight lock',
    short: 'Redis SET NX EX stampede guard',
    what: 'When many callers ask the same uncached question together, one leader computes the answer while followers wait.',
    why: 'Turns a burst of duplicate misses into a single Gemini API call.',
    fails: 'Followers stop waiting after 15 seconds. The lock auto-expires after 30 seconds and releases via Lua token check.',
    files: ['backend/src/services/redisCache.js'],
  },
  {
    name: 'Local embedding',
    short: '384-dim MiniLM vector',
    what: 'Runs Xenova/all-MiniLM-L6-v2 inside the Node.js process to turn the query into a 384-dimension vector.',
    why: 'Zero per-query embedding API cost and no extra external network hop.',
    fails: 'If embedding fails, semantic search is skipped and execution falls through.',
    files: ['backend/src/services/embeddings.js'],
  },
  {
    name: 'Semantic cache',
    short: 'Cosine ≥ 0.85 in pgvector',
    layer: 'similar',
    exit: 'Can answer here',
    what: 'HNSW cosine similarity search scoped by namespace, model, and kb_version. Hits backfill Redis before lock release.',
    why: 'Matches paraphrased questions while isolating tenants and document versions.',
    fails: 'If PostgreSQL fails, the request falls through cleanly to RAG + Gemini.',
    files: ['backend/src/middleware/semanticCache.js', 'backend/src/services/vectorStore.js'],
  },
  {
    name: 'RAG retrieval',
    short: 'Top-K document passages',
    what: 'Reuses the query embedding to fetch the closest document chunks from PostgreSQL.',
    why: 'Grounds Gemini in uploaded facts wrapped as untrusted reference context.',
    fails: 'Zero matching chunks or retrieval failure falls back to plain Gemini generation.',
    files: ['backend/src/services/ragService.js'],
  },
  {
    name: 'Gemini',
    short: 'Generates a new answer',
    layer: 'gemini',
    exit: 'Always answers here',
    what: 'Calls Google Gemini with fenced context passages (or conversation history on multi-turn bypass).',
    why: 'The slow, paid layer every cache stage above works to avoid.',
    fails: 'Retries transient failures up to 2 times with exponential backoff, then returns HTTP 503.',
    files: ['backend/src/services/llmClient.js', 'backend/src/routes/chat.js'],
  },
  {
    name: 'Write-back',
    short: 'Populate Redis & pgvector',
    what: 'Stores the new answer under both the exact Redis key and the pgvector semantic table, then releases the lock.',
    why: 'Ensures the next repeat hits Redis (~2 ms) and paraphrases hit pgvector (~16 ms).',
    fails: 'Write failures are logged without failing the user response.',
    files: ['backend/src/middleware/semanticCache.js'],
  },
];

export default function EngineeringPage() {
  const [selected, setSelected] = useState(1);
  const detailRef = useRef(null);
  const stage = STAGES[selected];

  return (
    <section data-page="engineering">
      <h2>Key decisions</h2>
      <p className="section-lead">
        Expand any decision to inspect the problem, trade-off, evidence level, and source files.
      </p>

      <ul className="legend" id="proof-legend" aria-label="Evidence levels">
        {Object.entries(PROOFS).map(([proof, [label, means]]) => (
          <li key={proof} data-proof={proof}>
            <i className="key" aria-hidden="true" />
            <span><strong>{label}:</strong> {means}</span>
          </li>
        ))}
      </ul>

      <div className="decisions">
        {DECISIONS.map((d, i) => (
          <details key={d.title} open={i === 0}>
            <summary>
              <span className="what">
                <strong>{d.title}</strong>
                <span>{d.choice}</span>
              </span>
              <span className="proof" data-proof={d.proof}>
                <i className="key" aria-hidden="true" />
                {PROOFS[d.proof][0]}
              </span>
            </summary>
            <dl>
              <div><dt>The problem</dt><dd>{d.problem}</dd></div>
              <div><dt>What it costs</dt><dd>{d.cost}</dd></div>
              <div><dt>Evidence</dt><dd>{d.evidence}</dd></div>
              <div>
                <dt>Source</dt>
                <dd>{d.files.map((f) => <code key={f}>{f}</code>)}</dd>
              </div>
            </dl>
          </details>
        ))}
      </div>

      <h2>Benchmark snapshot: 1,000 queries</h2>
      <p className="section-lead">
        Measured from the project README (10 FAQ topics with repeats and paraphrases, Docker Compose, 0 errors). Static reference — not live data.
      </p>
      <dl className="figures bare">
        <div><dt>Questions asked</dt><dd>1,000</dd><dd>0 errors</dd></div>
        <div><dt>Cache hit rate</dt><dd>98.5%</dd><dd>985 of 1,000</dd></div>
        <div><dt>Median, exact hit</dt><dd>2 ms</dd><dd>Redis</dd></div>
        <div><dt>Median, new answer</dt><dd>841 ms</dd><dd>RAG + Gemini</dd></div>
      </dl>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Benchmark results">
        <table>
          <thead>
            <tr>
              <th scope="col">Answered by</th>
              <th scope="col">Questions</th>
              <th scope="col">Median</th>
              <th scope="col">p95</th>
              <th scope="col">p99</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row"><i className="key" data-layer="exact" aria-hidden="true" />Exact match</th>
              <td>980</td><td>2 ms</td><td>4 ms</td><td>6 ms</td>
            </tr>
            <tr>
              <th scope="row"><i className="key" data-layer="similar" aria-hidden="true" />Semantic hit</th>
              <td>5</td><td>16 ms</td><td>34 ms</td><td>34 ms</td>
            </tr>
            <tr>
              <th scope="row"><i className="key" data-layer="gemini" aria-hidden="true" />RAG + Gemini</th>
              <td>15</td><td>841 ms</td><td>4,513 ms</td><td>4,513 ms</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Every step a request takes</h2>
      <p className="section-lead">
        Select a stage to inspect its failure behavior and implementation files. For the animated view, see <a href="#/architecture">Architecture</a>.
      </p>
      <div className="architecture">
        <ol className="spine">
          {STAGES.map((s, i) => (
            <li key={s.name} data-layer={s.layer}>
              <button
                type="button"
                aria-pressed={i === selected}
                onClick={() => {
                  setSelected(i);
                  detailRef.current?.scrollIntoView({ block: 'nearest' });
                }}
              >
                <span>
                  <strong>{s.name}</strong>
                  <small>{s.short}</small>
                </span>
                <em>{s.exit ?? ''}</em>
              </button>
            </li>
          ))}
        </ol>

        <div ref={detailRef} className="panel" aria-live="polite">
          <h3>{stage.name}</h3>
          <p>{stage.what}</p>
          <dl>
            <div><dt>Why it exists</dt><dd>{stage.why}</dd></div>
            <div><dt>Failure behavior</dt><dd>{stage.fails}</dd></div>
            <div>
              <dt>Source</dt>
              <dd>{stage.files.map((f) => <code key={f}>{f}</code>)}</dd>
            </div>
          </dl>
        </div>
      </div>

      <h2>Background queues (BullMQ)</h2>
      <p className="section-lead">
        A dedicated worker process executes slow jobs off the API event loop. Monitor live state on <a href="#/jobs">Jobs</a>.
      </p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Background jobs">
        <table className="prose">
          <thead>
            <tr>
              <th scope="col">Queue</th>
              <th scope="col">Triggered by</th>
              <th scope="col">Behavior</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row"><code>embed-document</code></th>
              <td>Document upload</td>
              <td>Embeds chunks, inserts transactionally, bumps <code>kb_version</code>, purges stale cache</td>
            </tr>
            <tr>
              <th scope="row"><code>invalidate-namespace</code></th>
              <td>Document delete</td>
              <td>Bumps namespace version and deletes stale Redis &amp; pgvector entries</td>
            </tr>
            <tr>
              <th scope="row"><code>batch-embed</code></th>
              <td>Cache seed</td>
              <td>Embeds Q&amp;A pairs with bounded concurrency into Redis &amp; pgvector</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Known limits</h2>
      <p className="section-lead">Honest trade-offs and current production gaps.</p>
      <dl className="limits">
        {LIMITS.map(([name, text]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

