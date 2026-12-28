import { useRef, useState } from 'react';
import { ConfirmButton } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatCount, parsePairs } from '../trace.js';

const SEED_EXAMPLE = [
  { query: 'What is your refund policy?', response: 'You can return any item within 30 days.' },
  { query: 'Do you ship abroad?', response: 'Yes, to most countries. Delivery takes 5 to 10 days.' },
];

export default function CachePage({ online }) {
  const [seedText, setSeedText] = useState('');
  const [seedError, setSeedError] = useState('');
  const [seedResult, setSeedResult] = useState({ text: '', bad: false });
  const [seeding, setSeeding] = useState(false);

  const [clearResult, setClearResult] = useState({ text: '', bad: false });

  const fileRef = useRef(null);
  const textRef = useRef(null);
  const seedingRef = useRef(false);

  const parsedPreview = seedText.trim() ? parsePairs(seedText) : null;

  const checkSeed = (raw = seedText) => {
    const result = parsePairs(raw);
    setSeedError(result.error ?? '');
    return result.pairs ?? null;
  };

  const handleSeed = async (e) => {
    e.preventDefault();
    if (seedingRef.current) return;
    setSeedResult({ text: '', bad: false });
    const pairs = checkSeed();
    if (!pairs) {
      textRef.current?.focus();
      return;
    }

    seedingRef.current = true;
    setSeeding(true);
    try {
      const res = await api('/admin/batch-import', {
        method: 'POST',
        body: { pairs },
      });
      if (!res.ok) {
        setSeedResult({ text: res.message, bad: true });
        return;
      }
      const n = res.data.pairCount ?? pairs.length;
      setSeedResult({
        text: `${formatCount(n)} ${n === 1 ? 'pair' : 'pairs'} queued for your account. They become active once the BullMQ batch-embed worker finishes.`,
        bad: false,
      });
    } finally {
      seedingRef.current = false;
      setSeeding(false);
    }
  };

  const handleClear = async () => {
    setClearResult({ text: '', bad: false });
    const res = await api('/admin/invalidate', {
      method: 'PUT',
      body: {},
    });
    if (res.ok) {
      const n = res.data.deletedEntries ?? 0;
      setClearResult({
        text: `Cache invalidated: bumped kb_version and removed ${formatCount(n)} ${n === 1 ? 'entry' : 'entries'} from pgvector along with Redis keys.`,
        bad: false,
      });
    } else {
      setClearResult({ text: res.message, bad: true });
    }
  };

  return (
    <section data-page="cache">
      <div className="invalidation-mechanics">
        <div className="surface-card mech-card">
          <div className="mech-visual">
            <code>kb_version: v1</code>
            <span aria-hidden="true">→</span>
            <code className="text-ok">v2</code>
          </div>
          <h3>Atomic kb_version bump</h3>
          <p className="help">
            Every cache key embeds your namespace version. Incrementing <code>kb_version</code> makes all stale answers unreachable immediately in O(1) before background deletion completes.
          </p>
        </div>

        <div className="surface-card mech-card">
          <div className="mech-visual">
            <code>cacheiq:cache:&lt;userId&gt;:v&lt;n&gt;</code>
          </div>
          <h3>Namespace isolation</h3>
          <p className="help">
            Your verified Clerk <code>userId</code> derives the backend namespace automatically. Invalidating your cache never affects other users’ entries.
          </p>
        </div>

        <div className="surface-card mech-card">
          <div className="mech-visual">
            <code>DELETE /api/documents/:id</code>
            <span aria-hidden="true">→</span>
            <code className="text-similar">invalidate-namespace</code>
          </div>
          <h3>Document deletion cascade</h3>
          <p className="help">
            Deleting a document removes its chunks atomically and queues a BullMQ invalidation job to bump <code>kb_version</code> and purge stale Redis &amp; pgvector rows.
          </p>
        </div>
      </div>

      <div className="split">
        <div className="surface-card">
          <h2>Invalidate your cache</h2>
          <p className="help">
            Calls <code>PUT /admin/invalidate</code> to atomically bump your account’s <code>kb_version</code> and purge cached answers from both Redis and pgvector.
            Your uploaded documents stay intact.
          </p>

          <div className="clear-block">
            <ConfirmButton
              label="Invalidate saved answers"
              question="Bump kb_version and clear every cached answer under your account?"
              confirmLabel="Clear answers"
              busyLabel="Clearing…"
              disabled={!online}
              onConfirm={handleClear}
            />
          </div>

          {clearResult.text ? (
            <p className={`result${clearResult.bad ? ' bad' : ''}`} role="status">{clearResult.text}</p>
          ) : null}
        </div>

        <form className="surface-card" onSubmit={handleSeed} noValidate>
          <h2>Seed answers ahead of time</h2>
          <p className="help">
            Queues a BullMQ <code>batch-embed</code> job via <code>POST /admin/batch-import</code> that embeds each question locally and populates both Redis and pgvector.
          </p>

          <div className="field">
            <div className="label-row">
              <label htmlFor="seed-text">Q&amp;A pairs (JSON)</label>
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  const example = JSON.stringify(SEED_EXAMPLE, null, 2);
                  setSeedText(example);
                  setSeedError('');
                }}
              >
                Load example
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => fileRef.current?.click()}
              >
                Open file
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const text = await file.text();
                    setSeedText(text);
                    checkSeed(text);
                  } catch {
                    setSeedError('The JSON file could not be read.');
                  }
                }}
              />
            </div>

            <textarea
              ref={textRef}
              id="seed-text"
              className="code"
              rows={9}
              spellCheck="false"
              value={seedText}
              placeholder='[{"query": "…", "response": "…"}]'
              aria-invalid={Boolean(seedError)}
              aria-describedby="seed-help seed-error"
              onChange={(e) => {
                setSeedText(e.target.value);
                if (seedError) setSeedError('');
              }}
              onBlur={() => {
                if (seedText.trim()) checkSeed();
              }}
            />

            <p className="help" id="seed-help">
              {parsedPreview?.pairs
                ? `${formatCount(parsedPreview.pairs.length)} ${parsedPreview.pairs.length === 1 ? 'pair' : 'pairs'} valid and ready to queue.`
                : 'Accepts a JSON array or { "pairs": [...] }, up to 5,000 pairs per request.'}
            </p>
            {seedError ? <p className="error" id="seed-error" role="alert">{seedError}</p> : <p className="error" id="seed-error" hidden />}
          </div>

          <button type="submit" className="btn primary" disabled={seeding || !online}>
            {seeding ? 'Queueing…' : 'Seed cache'}
          </button>
          {seedResult.text ? (
            <p className={`result${seedResult.bad ? ' bad' : ''}`} role="status">{seedResult.text}</p>
          ) : null}
        </form>
      </div>
    </section>
  );
}
