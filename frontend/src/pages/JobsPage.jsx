import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { LoadingBlock } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatCount, formatMs, formatRelativeTime } from '../trace.js';

const QUEUES = {
  'embed-document': ['Read new documents', 'Chunks, embeds, and indexes uploaded files'],
  'batch-embed': ['Save seeded answers', 'Embeds and stores Q&A pairs from Cache page'],
  'invalidate-namespace': ['Clear old answers', 'Bumps kb_version and purges stale cache rows'],
  'cache-warm': ['Warm common answers', 'Defined worker queue (not triggered by UI yet)'],
};

const JOB_STATES = [
  ['waiting', 'Waiting', 'queued or delayed for retry'],
  ['active', 'Running', 'processing now'],
  ['completed', 'Done', 'finished'],
  ['failed', 'Failed', 'stopped after retries'],
];

function jobSubject({ source, pairCount }) {
  if (source) return source;
  if (pairCount !== null && pairCount !== undefined) {
    return `${formatCount(pairCount)} ${pairCount === 1 ? 'pair' : 'pairs'}`;
  }
  return 'Account job';
}

export const JobRow = memo(function JobRow({ job, retrying, online, onRetry }) {
  const state = job.state === 'delayed' ? 'waiting' : job.state;
  const stateLabel = JOB_STATES.find(([s]) => s === state)?.[1] ?? state;
  const took = job.tookMs !== null && job.tookMs !== undefined ? `took ${formatMs(job.tookMs)}, ` : '';

  return (
    <li data-job={state}>
      <i className="key" aria-hidden="true" />
      <div>
        <strong>{QUEUES[job.queue]?.[0] ?? job.queue}</strong>
        <small>
          {jobSubject(job)} · <code>{job.queue}</code>
        </small>
        {job.error ? <small className="why">Failure reason: {job.error}</small> : null}
      </div>
      <span>
        {job.state === 'delayed' ? 'Delayed' : stateLabel}
        <small>{took}added {formatRelativeTime(job.addedAt)}</small>
      </span>
      {state === 'failed' ? (
        <button
          type="button"
          className="btn small"
          data-job-retry={job.id}
          disabled={retrying || !online}
          onClick={() => onRetry(job)}
        >
          {retrying ? 'Starting…' : 'Retry'}
        </button>
      ) : null}
    </li>
  );
});

export function JobsContent({ data, retryingIds, online, onRetry }) {
  const queues = Array.isArray(data?.queues) ? data.queues : [];
  const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
  const totalFor = (counts, state) => (counts?.[state] ?? 0) + (state === 'waiting' ? (counts?.delayed ?? 0) : 0);

  return (
    <>
      <ul className="legend" aria-label="Job state legend">
        {JOB_STATES.map(([state, label, means]) => (
          <li key={state} data-job={state}>
            <i className="key" aria-hidden="true" />
            {label}: {means}
          </li>
        ))}
      </ul>

      <div className="table-wrap" tabIndex={0} role="region" aria-label="BullMQ queue counts">
        <table className="queues">
          <thead>
            <tr>
              <th scope="col">Queue</th>
              {JOB_STATES.map(([, label]) => (
                <th key={label} scope="col">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {queues.map((q) => {
              const [name, does] = QUEUES[q.name] ?? [q.name, ''];
              return (
                <tr key={q.name}>
                  <th scope="row">
                    {name}
                    <small>{does}</small>
                  </th>
                  {JOB_STATES.map(([state]) => {
                    const n = totalFor(q.counts, state);
                    return n > 0 ? (
                      <td key={state} data-job={state}>
                        <i className="key" aria-hidden="true" />
                        {formatCount(n)}
                      </td>
                    ) : (
                      <td key={state}>0</td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="help">
        Queue retention covers the latest 200 completed and 500 failed jobs per queue.
      </p>

      <h2>Recent jobs</h2>
      {jobs.length === 0 ? (
        <div className="empty">
          <p>No jobs yet. Upload a document or seed Q&amp;A pairs to watch background work run.</p>
          <a className="btn" href="#/ask">Add a document</a>
        </div>
      ) : (
        <ul className="job-list">
          {jobs.map((job) => (
            <JobRow
              key={`${job.queue}:${job.id}`}
              job={job}
              retrying={retryingIds.has(`${job.queue}:${job.id}`)}
              online={online}
              onRetry={onRetry}
            />
          ))}
        </ul>
      )}
    </>
  );
}

export default function JobsPage({ online }) {
  const [data, setData] = useState(null);
  const [readAt, setReadAt] = useState(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState({ text: '', bad: false });
  const [retryingIds, setRetryingIds] = useState(() => new Set());
  const abortRef = useRef(null);

  const refreshJobs = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const res = await api('/admin/jobs', { signal: controller.signal, timeoutMs: 8_000, trackRateLimit: false });
    if (res.aborted) return;

    if (res.ok) {
      setData(res.data);
      setReadAt(new Date().toLocaleTimeString('en-GB'));
      setError('');
    } else {
      setError(res.message);
    }
  }, []);

  const hasActiveJobs = Boolean(data?.queues?.some(
    (q) => (q.counts?.waiting ?? 0) + (q.counts?.delayed ?? 0) + (q.counts?.active ?? 0) > 0
  ));

  useEffect(() => {
    refreshJobs();
    return () => abortRef.current?.abort();
  }, [refreshJobs]);

  useEffect(() => {
    const intervalMs = hasActiveJobs ? 4000 : 30_000;
    const id = setInterval(() => {
      if (!document.hidden && online) refreshJobs();
    }, intervalMs);
    return () => clearInterval(id);
  }, [hasActiveJobs, online, refreshJobs]);

  const handleRetry = useCallback(async (job) => {
    const key = `${job.queue}:${job.id}`;
    if (retryingIds.has(key)) return;

    setRetryingIds((prev) => new Set(prev).add(key));
    setResult({ text: '', bad: false });
    try {
      const path = `/admin/jobs/${encodeURIComponent(job.queue)}/${encodeURIComponent(job.id)}/retry`;
      const res = await api(path, { method: 'POST' });
      if (res.ok) {
        setResult({ text: `Retry confirmed by backend for job ${job.id} (${job.queue}).`, bad: false });
        await refreshJobs();
      } else {
        setResult({ text: `Retry failed: ${res.message}`, bad: true });
      }
    } finally {
      setRetryingIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, [refreshJobs, retryingIds]);

  return (
    <section data-page="jobs">
      <div className="toolbar-row">
        <div className="toolbar-meta">
          <span className={`pill subtle${error ? '' : ' is-live'}`} data-layer={error ? 'gemini' : undefined}>
            <i className="key" aria-hidden="true" />
            {readAt ? (error ? `Stale · last read ${readAt}` : `Live · read at ${readAt}`) : 'Waiting for data'}
          </span>
          <span className="help">Polls every 4 s when jobs run, 30 s when idle.</span>
        </div>
        <button type="button" className="btn small" onClick={refreshJobs}>
          Refresh
        </button>
      </div>

      {error && readAt ? (
        <p className="notice bad" role="alert">
          Could not refresh jobs ({error}). Showing last snapshot from {readAt}.
        </p>
      ) : null}

      {result.text ? (
        <p id="jobs-result" className={`result${result.bad ? ' bad' : ''}`} role="status">
          {result.text}
        </p>
      ) : null}

      {!data && !error ? (
        <LoadingBlock label="Reading BullMQ queues…" />
      ) : !data && error ? (
        <div className="empty" role="alert">
          <p>Jobs could not be read: {error}</p>
          <button type="button" className="btn" onClick={refreshJobs}>Try again</button>
        </div>
      ) : (
        <JobsContent data={data} retryingIds={retryingIds} online={online} onRetry={handleRetry} />
      )}
    </section>
  );
}
