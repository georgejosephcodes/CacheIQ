import { useCallback, useEffect, useRef, useState } from 'react';
import { DocumentsPanel } from '../components/DocumentsPanel.jsx';
import { api } from '../lib/api.js';
import { formatCount } from '../trace.js';

const INGEST_PIPELINE = [
  {
    id: 'upload',
    name: 'Upload',
    tech: 'POST /api/documents',
    desc: 'Express validates payload with Zod, accepts .txt/.md/.pdf (base64 up to 7 MB raw), and responds immediately with HTTP 202.',
  },
  {
    id: 'bullmq',
    name: 'BullMQ',
    tech: 'embed-document',
    desc: 'Job enqueued in Redis with idempotent jobId = documentId, 3 retries, and exponential backoff (1 s base).',
  },
  {
    id: 'worker',
    name: 'Worker',
    tech: 'concurrency: 4',
    desc: 'Dedicated worker container processes jobs off the API event loop and skips cleanly if chunks already exist.',
  },
  {
    id: 'chunking',
    name: 'Chunking',
    tech: 'Recursive splitter',
    desc: 'Splits raw or parsed PDF text into overlapping passages tagged with metadata.documentId for atomic delete.',
  },
  {
    id: 'embeddings',
    name: 'Embeddings',
    tech: 'MiniLM 384-dim',
    desc: 'Runs Xenova/all-MiniLM-L6-v2 locally in batches — zero external embedding API cost.',
  },
  {
    id: 'pgvector',
    name: 'pgvector',
    tech: 'TX insert + kb_version++',
    desc: 'Inserts chunks in 500-row transactions, bumps namespace kb_version, and purges stale cached answers.',
  },
];

export default function DocumentsPage({ online, onDocsCountChange }) {
  const [activeStage, setActiveStage] = useState(0);
  const [embedCounts, setEmbedCounts] = useState(null);
  const [selectedDocIds, setSelectedDocIds] = useState([]);
  const abortRef = useRef(null);

  const loadQueueCounts = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const res = await api('/admin/jobs', { signal: controller.signal, timeoutMs: 8_000, trackRateLimit: false });
    if (res.aborted || !res.ok) return;
    const embedQ = (res.data.queues ?? []).find((q) => q.name === 'embed-document');
    if (embedQ?.counts) setEmbedCounts(embedQ.counts);
  }, []);

  const hasActiveQueue = embedCounts
    ? ((embedCounts.waiting ?? 0) + (embedCounts.delayed ?? 0) + (embedCounts.active ?? 0)) > 0
    : false;

  useEffect(() => {
    loadQueueCounts();
    return () => abortRef.current?.abort();
  }, [loadQueueCounts]);

  // Only poll queue counts while jobs are waiting or active to preserve rate-limit quota.
  useEffect(() => {
    if (!hasActiveQueue) return undefined;
    const id = setInterval(() => {
      if (!document.hidden && online) loadQueueCounts();
    }, 5000);
    return () => clearInterval(id);
  }, [hasActiveQueue, online, loadQueueCounts]);

  const stage = INGEST_PIPELINE[activeStage];

  return (
    <section data-page="documents">
      <div className="pipeline-panel">
        <div className="pipeline-panel-head">
          <h2>Ingestion pipeline</h2>
          {embedCounts ? (
            <div className="queue-mini-stats" aria-label="Live embed-document queue counts">
              <span><strong>{formatCount((embedCounts.waiting ?? 0) + (embedCounts.delayed ?? 0))}</strong> waiting</span>
              <span><strong>{formatCount(embedCounts.active ?? 0)}</strong> active</span>
              <span><strong>{formatCount(embedCounts.completed ?? 0)}</strong> done</span>
              <span className={embedCounts.failed > 0 ? 'text-bad' : undefined}>
                <strong>{formatCount(embedCounts.failed ?? 0)}</strong> failed
              </span>
            </div>
          ) : (
            <a className="help scope-link" href="#/jobs">Inspect BullMQ queues →</a>
          )}
        </div>

        <ol className="ingest-flow" aria-label="Document ingestion stages">
          {INGEST_PIPELINE.map((item, i) => (
            <li key={item.id}>
              <button
                type="button"
                className="ingest-node"
                aria-pressed={activeStage === i}
                onClick={() => setActiveStage(i)}
              >
                <span className="ingest-num">{i + 1}</span>
                <strong>{item.name}</strong>
                <small>{item.tech}</small>
              </button>
              {i < INGEST_PIPELINE.length - 1 ? <span className="exec-arrow" aria-hidden="true">→</span> : null}
            </li>
          ))}
        </ol>

        <p className="ingest-detail" aria-live="polite">
          <strong>{stage.name}:</strong> {stage.desc}
        </p>
      </div>

      <DocumentsPanel
        online={online}
        defaultOpen
        selectedDocIds={selectedDocIds}
        onChangeSelectedDocIds={setSelectedDocIds}
        onDocsCountChange={onDocsCountChange}
      />
    </section>
  );
}

