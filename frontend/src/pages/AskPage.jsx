import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { DocumentsPanel } from '../components/DocumentsPanel.jsx';
import { Markdown } from '../components/Markdown.jsx';
import { AxisTicks, Kbd, LayerBadge, Scale } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { readStorage, removeStorage, writeStorage } from '../lib/hooks.js';
import {
  IDLE_STAGES,
  LAYERS,
  LAYER_TECH,
  formatCount,
  formatMs,
  readTrace,
} from '../trace.js';

const HISTORY_LIMIT = 30;

const EXAMPLE_QUESTIONS = [
  'What is semantic caching?',
  'Explain how single-flight locking prevents stampedes.',
  'How are uploaded documents ingested?',
];

/**
 * Derive the full 8-stage execution trace honestly from the 4 header-backed stages.
 * Non-observable internal steps (single-flight lock, local MiniLM embedding) are
 * labeled as inferred from the cache layer rather than fabricated live telemetry.
 */
function buildPipelineTrace(stages, entry, asking) {
  const sExact = stages[0] ?? IDLE_STAGES[0];
  const sSimilar = stages[1] ?? IDLE_STAGES[1];
  const sRag = stages[2] ?? IDLE_STAGES[2];
  const sGemini = stages[3] ?? IDLE_STAGES[3];
  const layer = entry?.layer ?? null;

  if (asking) {
    return [
      { id: 'query', name: 'Query', tech: 'POST /api/chat', state: 'passed', note: 'Dispatched' },
      { id: 'redis', name: 'Redis exact', tech: 'SHA-256 + kb_version', state: 'checking', note: 'Checking…' },
      { id: 'lock', name: 'Single-flight', tech: 'SET NX EX', state: 'checking', note: 'Standby' },
      { id: 'embed', name: 'Embedding', tech: 'MiniLM 384-dim', state: 'checking', note: 'Standby' },
      { id: 'pgvector', name: 'pgvector', tech: 'HNSW ≥ 0.85', state: 'checking', note: 'Standby' },
      { id: 'rag', name: 'RAG retrieval', tech: 'Top-K chunks', state: 'checking', note: 'Standby' },
      { id: 'gemini', name: 'Gemini', tech: 'Completion', state: 'checking', note: 'Standby' },
      { id: 'response', name: 'Response', tech: 'HTTP headers', state: 'idle', note: 'Waiting' },
    ];
  }

  const isIdle = !layer && sExact.state === 'idle' && sGemini.state !== 'failed';
  if (isIdle) {
    return [
      { id: 'query', name: 'Query', tech: 'POST /api/chat', state: 'idle', note: 'Ready' },
      { id: 'redis', name: 'Redis exact', tech: 'SHA-256 + kb_version', state: 'idle', note: 'Same words, kept in Redis' },
      { id: 'lock', name: 'Single-flight', tech: 'SET NX EX', state: 'idle', note: 'Stampede lock (internal)' },
      { id: 'embed', name: 'Embedding', tech: 'MiniLM 384-dim', state: 'idle', note: 'In-process vector' },
      { id: 'pgvector', name: 'pgvector', tech: 'HNSW ≥ 0.85', state: 'idle', note: 'Same meaning, found with pgvector' },
      { id: 'rag', name: 'RAG retrieval', tech: 'Top-K chunks', state: 'idle', note: 'Passages from what you added' },
      { id: 'gemini', name: 'Gemini', tech: 'Completion', state: 'idle', note: 'Writes a new answer' },
      { id: 'response', name: 'Response', tech: 'HTTP headers', state: 'idle', note: 'Answer + latency trace' },
    ];
  }

  const isExact = layer === 'exact';
  const isSimilar = layer === 'similar';
  const isBypass = layer === 'bypass';
  const isMiss = layer === 'gemini';
  const isFailed = sGemini.state === 'failed';

  const lockState = isExact || isBypass ? 'unused' : (isSimilar || isMiss || isFailed ? 'inferred' : 'idle');
  const lockNote = isExact
    ? 'Not needed'
    : isBypass
      ? 'Bypassed (multi-turn)'
      : 'Lock path (not exposed in headers)';

  const embedState = isExact ? 'unused' : (isBypass ? 'inferred' : (isSimilar || isMiss || isFailed ? 'inferred' : 'idle'));
  const embedNote = isExact
    ? 'Skipped (saved CPU)'
    : isBypass
      ? 'For RAG query only'
      : 'Local 384-dim vector (inferred)';

  const responseState = isFailed ? 'failed' : (entry ? 'answered' : 'idle');
  const responseNote = isFailed
    ? 'Error returned'
    : entry
      ? `${formatMs(entry.ms)} · ${entry.cacheStatus ?? 'OK'}`
      : 'Waiting';

  return [
    { id: 'query', name: 'Query', tech: 'POST /api/chat', state: 'passed', note: 'Validated (Zod + Clerk)' },
    { id: 'redis', name: 'Exact match', tech: 'Redis SHA-256', state: sExact.state, note: sExact.note },
    { id: 'lock', name: 'Single-flight', tech: 'SET NX EX', state: lockState, note: lockNote },
    { id: 'embed', name: 'Embedding', tech: 'MiniLM 384-dim', state: embedState, note: embedNote },
    { id: 'pgvector', name: 'Similar question', tech: 'pgvector HNSW', state: sSimilar.state, note: sSimilar.note },
    { id: 'rag', name: 'RAG retrieval', tech: 'Top-K chunks', state: sRag.state, note: sRag.note },
    { id: 'gemini', name: 'Gemini', tech: 'Google AI', state: sGemini.state, note: sGemini.note },
    { id: 'response', name: 'Response', tech: 'HTTP headers', state: responseState, note: responseNote },
  ];
}

function verdictText(entry) {
  switch (entry.layer) {
    case 'exact':
      return 'from Redis exact cache. Embedding and Gemini were skipped.';
    case 'similar':
      return entry.similarity !== null
        ? `from pgvector semantic cache (similarity ${entry.similarity.toFixed(3)}). Gemini was not called.`
        : 'from pgvector semantic cache. Gemini was not called.';
    case 'bypass':
      return `direct from Gemini (cache bypassed for multi-turn context), using ${formatCount(entry.tokens)} tokens.`;
    default:
      if (entry.tokens === 0 && (entry.chunks ?? 0) === 0) {
        return 'no matching passages in the selected documents; Gemini was not called.';
      }
      return `from Gemini, using ${formatCount(entry.tokens)} tokens. Cached for future repeats.`;
  }
}

const HistoryRow = memo(function HistoryRow({ entry, selected, onSelect }) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(entry)}
      >
        <span className="q" title={entry.question}>
          <i className="hist-dot" data-layer={entry.layer} aria-hidden="true" />
          {entry.question}
        </span>
        <Scale ms={entry.ms} layer={entry.layer} />
        <span className="t">
          <strong>{formatMs(entry.ms)}</strong>
          <small>{LAYERS[entry.layer] ?? entry.layer}</small>
        </span>
      </button>
    </li>
  );
});

export function AskHero({
  question,
  setQuestion,
  questionError,
  setQuestionError,
  asking,
  online,
  lastFailedQuestion,
  selectedDocCount = 0,
  selectedDocNames = [],
  onClearSelectedDocs,
  onSubmit,
  onRetry,
}) {
  const handleKeyDown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  };

  return (
    <form
      id="ask-form"
      className="command-shell"
      onSubmit={(e) => {
        e.preventDefault();
        if (!asking) onSubmit(question);
      }}
      noValidate
    >
      <div className="command-head">
        <label htmlFor="question">Query command</label>
        <span className="command-hints" aria-hidden="true">
          <Kbd>/</Kbd> focus · <Kbd>↵</Kbd> send · <Kbd>⇧↵</Kbd> newline
        </span>
      </div>

      <div className="ask-row">
        <textarea
          id="question"
          rows={2}
          value={question}
          placeholder="Ask about your documents, then re-run to watch MISS → HIT…"
          aria-invalid={Boolean(questionError)}
          aria-describedby="question-error question-help"
          onKeyDown={handleKeyDown}
          onChange={(e) => {
            setQuestion(e.target.value);
            if (questionError) setQuestionError('');
          }}
        />
        <button className="btn primary" id="ask-button" type="submit" disabled={asking || !online}>
          {asking ? 'Running…' : 'Run query'}
        </button>
      </div>

      {questionError ? (
        <div className="error-row" role="alert">
          <p className="error" id="question-error">{questionError}</p>
          {lastFailedQuestion && online ? (
            <button
              type="button"
              className="btn small"
              disabled={asking}
              onClick={onRetry}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : (
        <p className="error" id="question-error" hidden />
      )}

      <div className="ask-scope-line">
        <p className="help" id="question-help">
          Repeat the exact question for a Redis HIT, or rephrase it to test pgvector similarity.
        </p>
        {selectedDocCount > 0 ? (
          <span
            className="pill subtle"
            data-layer="exact"
            title={selectedDocNames.length > 0 ? selectedDocNames.join(', ') : undefined}
          >
            <i className="key" aria-hidden="true" />
            {selectedDocCount === 1 && selectedDocNames[0]
              ? selectedDocNames[0]
              : `${selectedDocCount} ${selectedDocCount === 1 ? 'doc' : 'docs'} selected`}
            <button
              type="button"
              className="pill-clear"
              aria-label="Clear selected documents and search all"
              onClick={onClearSelectedDocs}
            >
              ×
            </button>
          </span>
        ) : (
          <a className="help scope-link" href="#your-documents">
            Scope: all ready docs
          </a>
        )}
      </div>
    </form>
  );
}

export function AskView({
  stages,
  layer,
  mode,
  shown,
  history,
  asking,
  online = true,
  showDocuments = true,
  selectedDocIds = [],
  onChangeSelectedDocIds,
  onReadyDocsChange,
  onDocsCountChange,
  onSelectHistory,
  onPickExample,
  onClearHistory,
  onAskAgain,
}) {
  const [showHeaders, setShowHeaders] = useState(false);
  const pipeline = buildPipelineTrace(stages, shown, asking);

  return (
    <section data-page="ask">
      <div className="pipeline-panel">
        <div className="pipeline-panel-head">
          <h2>Execution trace</h2>
          <span className="help">
            Live stages derived from <code>POST /api/chat</code> response headers.
          </span>
        </div>

        <ol className={`exec-flow ${mode}`.trim()} aria-label="Cache and RAG request trace">
          {pipeline.map((step, i) => (
            <li
              key={step.id}
              data-state={step.state}
              data-layer={step.state === 'answered' ? layer : undefined}
              style={{ '--i': i }}
            >
              <div className="exec-node">
                <div className="exec-bar" aria-hidden="true" />
                <div className="exec-copy">
                  <strong>{step.name}</strong>
                  <small className="exec-tech">{step.tech}</small>
                  <span className="exec-note">{step.note}</span>
                </div>
              </div>
              {i < pipeline.length - 1 ? (
                <span className="exec-arrow" aria-hidden="true">→</span>
              ) : null}
            </li>
          ))}
        </ol>

        <ul className="legend" aria-label="What the colors mean">
          <li data-layer="exact"><i className="key" aria-hidden="true" />Exact match (Redis)</li>
          <li data-layer="similar"><i className="key" aria-hidden="true" />Semantic hit (pgvector)</li>
          <li data-layer="gemini"><i className="key" aria-hidden="true" />Cache miss (RAG + Gemini)</li>
          <li className="is-passed"><i className="key" aria-hidden="true" />Checked / missed</li>
          <li className="is-inferred"><i className="key" aria-hidden="true" />Internal (inferred)</li>
          <li className="is-unused"><i className="key" aria-hidden="true" />Skipped</li>
        </ul>
      </div>

      <div className="ask-results">
        <div className="surface-card answer-card">
          <div className="subhead-row">
            <h2>Response</h2>
            <div className="inline-actions">
              {shown ? (
                <button
                  type="button"
                  className="btn small ghost"
                  aria-expanded={showHeaders}
                  onClick={() => setShowHeaders((v) => !v)}
                >
                  {showHeaders ? 'Hide headers' : 'Headers'}
                </button>
              ) : null}
              {shown && !asking ? (
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => onAskAgain(shown.question)}
                >
                  Ask again (test cache)
                </button>
              ) : null}
            </div>
          </div>

          <div aria-live="polite" aria-busy={asking}>
            {asking ? (
              <div className="empty answer-loading" role="status">
                <span className="spinner" aria-hidden="true" />
                <p>Checking Redis exact match, then pgvector semantic cache…</p>
              </div>
            ) : !shown ? (
              <div className="empty empty-playground">
                <p>
                  Submit a question above to trace every layer in real time. Repeat the exact query
                  to observe a 2 ms Redis hit, or rephrase it to trigger pgvector similarity search.
                </p>
                <div className="example-chips" role="group" aria-label="Example questions">
                  {EXAMPLE_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="btn small"
                      onClick={() => onPickExample(q)}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div className="verdict" data-layer={shown.layer}>
                  <b>{formatMs(shown.ms)}</b>
                  <LayerBadge layer={shown.layer} />
                  <span>{verdictText(shown)}</span>
                </div>

                <dl className="meta-strip" aria-label="Response metadata">
                  <div>
                    <dt>Layer</dt>
                    <dd>{LAYER_TECH[shown.layer] ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>X-Cache</dt>
                    <dd><code>{shown.cacheStatus ?? '—'}</code></dd>
                  </div>
                  <div>
                    <dt>Similarity</dt>
                    <dd>{shown.similarity !== null ? shown.similarity.toFixed(3) : '—'}</dd>
                  </div>
                  <div>
                    <dt>RAG chunks</dt>
                    <dd>{formatCount(shown.chunks ?? 0)}</dd>
                  </div>
                  <div>
                    <dt>Tokens</dt>
                    <dd>{formatCount(shown.tokens ?? 0)}</dd>
                  </div>
                </dl>

                {showHeaders ? (
                  <pre className="headers-drawer">
                    <code>{`X-Cache: ${shown.cacheStatus ?? 'NONE'}
X-Cache-Layer: ${shown.layer === 'exact' ? 'EXACT' : shown.layer === 'similar' ? 'SEMANTIC' : 'NONE'}
X-Similarity-Score: ${shown.similarity !== null ? shown.similarity.toFixed(4) : '(omitted)'}
X-RAG-Chunks-Used: ${shown.chunks ?? 0}
X-Latency-Ms: ${shown.ms}`}</code>
                  </pre>
                ) : null}

                <p className="asked">{shown.question}</p>
                <Markdown text={shown.answer} />
              </>
            )}
          </div>
        </div>

        <div className="surface-card history-card">
          <div className="subhead-row">
            <h2>This session</h2>
            {history.length > 0 ? (
              <button type="button" className="btn small ghost" onClick={onClearHistory}>
                Clear
              </button>
            ) : null}
          </div>
          <p className="help">Compare real latency across layers on a shared log scale (10× per tick).</p>

          {history.length === 0 ? (
            <p className="empty">Every query you submit appears here so you can contrast MISS vs HIT side by side.</p>
          ) : (
            <div className="history">
              <div className="axis-row">
                <span />
                <AxisTicks />
                <span />
              </div>
              <ol>
                {history.map((entry) => (
                  <HistoryRow
                    key={entry.id}
                    entry={entry}
                    selected={shown?.id === entry.id}
                    onSelect={onSelectHistory}
                  />
                ))}
              </ol>
            </div>
          )}
        </div>
      </div>

      {showDocuments ? (
        <DocumentsPanel
          online={online}
          selectedDocIds={selectedDocIds}
          onChangeSelectedDocIds={onChangeSelectedDocIds}
          onReadyDocsChange={onReadyDocsChange}
          onDocsCountChange={onDocsCountChange}
        />
      ) : null}
    </section>
  );
}

export function useAskController({ onMetricsDirty }) {
  const [question, setQuestion] = useState('');
  const [questionError, setQuestionError] = useState('');
  const [asking, setAsking] = useState(false);
  const [history, setHistory] = useState(() => {
    const saved = readStorage(sessionStorage, 'cacheiq:history', []);
    return Array.isArray(saved) ? saved.map((item, i) => ({
      id: item.id ?? `legacy-${i}-${item.ms ?? 0}`,
      chunks: item.chunks ?? 0,
      similarity: item.similarity ?? null,
      cacheStatus: item.cacheStatus ?? (item.layer === 'gemini' ? 'MISS' : 'HIT'),
      ...item,
    })) : [];
  });
  const [shownId, setShownId] = useState(() => history[0]?.id ?? null);
  const [traceState, setTraceState] = useState(() => {
    const first = history[0];
    return first
      ? { stages: first.stages, layer: first.layer, mode: '' }
      : { stages: IDLE_STAGES, layer: null, mode: '' };
  });
  const [lastFailedQuestion, setLastFailedQuestion] = useState('');
  const [selectedDocIds, setSelectedDocIds] = useState([]);
  const [readyDocs, setReadyDocs] = useState([]);

  const selectedDocNames = selectedDocIds
    .map((id) => readyDocs.find((d) => d.id === id)?.source)
    .filter(Boolean);

  const inFlightRef = useRef(false);
  const activeAskRef = useRef(null);

  const shown = history.find((e) => e.id === shownId) ?? null;

  useEffect(() => () => {
    activeAskRef.current?.abort();
  }, []);

  const submitQuestion = useCallback(async (rawQuestion) => {
    if (inFlightRef.current) return;
    const trimmed = String(rawQuestion ?? '').trim();
    if (!trimmed) {
      setQuestionError('Type a question first.');
      document.getElementById('question')?.focus();
      return;
    }

    inFlightRef.current = true;
    setAsking(true);
    setQuestionError('');
    setLastFailedQuestion('');
    setTraceState({
      stages: IDLE_STAGES.map((s) => ({ ...s, note: 'Checking' })),
      layer: null,
      mode: 'checking',
    });

    activeAskRef.current?.abort();
    const controller = new AbortController();
    activeAskRef.current = controller;

    try {
      const payload = { messages: [{ role: 'user', content: trimmed }] };
      if (selectedDocIds.length > 0) payload.documentIds = selectedDocIds;
      const res = await api('/api/chat', {
        method: 'POST',
        body: payload,
        signal: controller.signal,
        timeoutMs: 60_000,
      });
      if (res.aborted) return;

      const trace = readTrace(res.status, res.header);
      if (!res.ok) {
        setShownId(null);
        setTraceState({ stages: trace.stages, layer: null, mode: '' });
        setQuestionError(res.message);
        setLastFailedQuestion(trimmed);
        return;
      }

      const entry = {
        ...trace,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        question: trimmed,
        answer: res.data.choices?.[0]?.message?.content ?? '',
        tokens: res.data.usage?.total_tokens ?? 0,
      };
      setHistory((prev) => {
        const next = [entry, ...prev].slice(0, HISTORY_LIMIT);
        writeStorage(sessionStorage, 'cacheiq:history', next);
        return next;
      });
      setShownId(entry.id);
      setTraceState({ stages: trace.stages, layer: trace.layer, mode: 'fresh' });
      onMetricsDirty?.();
    } finally {
      inFlightRef.current = false;
      setAsking(false);
    }
  }, [onMetricsDirty, selectedDocIds]);

  const selectHistory = useCallback((entry) => {
    setShownId(entry.id);
    setTraceState({ stages: entry.stages, layer: entry.layer, mode: '' });
    setQuestionError('');
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    setShownId(null);
    setTraceState({ stages: IDLE_STAGES, layer: null, mode: '' });
    removeStorage(sessionStorage, 'cacheiq:history');
  }, []);

  return {
    question,
    setQuestion,
    questionError,
    setQuestionError,
    asking,
    shown,
    history,
    traceState,
    lastFailedQuestion,
    selectedDocIds,
    setSelectedDocIds,
    selectedDocNames,
    setReadyDocs,
    submitQuestion,
    selectHistory,
    clearHistory,
  };
}
