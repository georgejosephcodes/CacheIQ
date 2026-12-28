import { useEffect, useState } from 'react';
import { KindBadge } from '../components/ui.jsx';
import { useReducedMotion } from '../lib/hooks.js';

const TOTAL_REQUESTS = 6;
const STEP_MS = 1350;

const LOCKED_TIMELINE = [
  {
    title: '6 identical uncached requests arrive at once',
    detail: 'All six miss Redis exact-match cache simultaneously (cold key).',
    lockOwner: 'Unclaimed',
    llmCalls: 0,
    deduped: 0,
    lanes: [
      { id: 1, state: 'miss', label: 'Redis MISS', progress: 20 },
      { id: 2, state: 'miss', label: 'Redis MISS', progress: 20 },
      { id: 3, state: 'miss', label: 'Redis MISS', progress: 20 },
      { id: 4, state: 'miss', label: 'Redis MISS', progress: 20 },
      { id: 5, state: 'miss', label: 'Redis MISS', progress: 20 },
      { id: 6, state: 'miss', label: 'Redis MISS', progress: 20 },
    ],
  },
  {
    title: 'Request #1 acquires the Redis SET NX EX lock',
    detail: 'One leader owns the 30 s lease with a random UUID token. Requests #2–#6 detect the lock and wait.',
    lockOwner: 'Req #1 (token: 7f3a…)',
    llmCalls: 0,
    deduped: 5,
    lanes: [
      { id: 1, state: 'leader', label: 'Lock acquired (Leader)', progress: 42 },
      { id: 2, state: 'wait', label: 'Waiting on lock…', progress: 30 },
      { id: 3, state: 'wait', label: 'Waiting on lock…', progress: 30 },
      { id: 4, state: 'wait', label: 'Waiting on lock…', progress: 30 },
      { id: 5, state: 'wait', label: 'Waiting on lock…', progress: 30 },
      { id: 6, state: 'wait', label: 'Waiting on lock…', progress: 30 },
    ],
  },
  {
    title: 'Only the leader embeds, searches pgvector, and calls Gemini',
    detail: 'Five followers remain parked (up to 15 s poll budget). Zero duplicate LLM API calls are fired.',
    lockOwner: 'Req #1 (token: 7f3a…)',
    llmCalls: 1,
    deduped: 5,
    lanes: [
      { id: 1, state: 'llm', label: 'Embed → RAG → Gemini', progress: 70 },
      { id: 2, state: 'wait', label: 'Polling Redis (15s cap)', progress: 52 },
      { id: 3, state: 'wait', label: 'Polling Redis (15s cap)', progress: 52 },
      { id: 4, state: 'wait', label: 'Polling Redis (15s cap)', progress: 52 },
      { id: 5, state: 'wait', label: 'Polling Redis (15s cap)', progress: 52 },
      { id: 6, state: 'wait', label: 'Polling Redis (15s cap)', progress: 52 },
    ],
  },
  {
    title: 'Leader writes back to Redis + pgvector and releases lock via Lua',
    detail: 'The Lua script verifies the caller’s token before DEL so a slow worker can never delete another owner’s lock.',
    lockOwner: 'Released (Lua verified)',
    llmCalls: 1,
    deduped: 5,
    lanes: [
      { id: 1, state: 'hit', label: 'Stored & returned (841 ms)', progress: 100 },
      { id: 2, state: 'wait', label: 'Cache key ready…', progress: 76 },
      { id: 3, state: 'wait', label: 'Cache key ready…', progress: 76 },
      { id: 4, state: 'wait', label: 'Cache key ready…', progress: 76 },
      { id: 5, state: 'wait', label: 'Cache key ready…', progress: 76 },
      { id: 6, state: 'wait', label: 'Cache key ready…', progress: 76 },
    ],
  },
  {
    title: 'All 5 waiting requests read the freshly cached answer',
    detail: 'Total Gemini calls: 1 instead of 6. Five concurrent calls were deduplicated into fast Redis reads.',
    lockOwner: 'Released',
    llmCalls: 1,
    deduped: 5,
    lanes: [
      { id: 1, state: 'hit', label: 'Done · Leader (1 LLM call)', progress: 100 },
      { id: 2, state: 'hit', label: 'Redis HIT (0 LLM calls)', progress: 100 },
      { id: 3, state: 'hit', label: 'Redis HIT (0 LLM calls)', progress: 100 },
      { id: 4, state: 'hit', label: 'Redis HIT (0 LLM calls)', progress: 100 },
      { id: 5, state: 'hit', label: 'Redis HIT (0 LLM calls)', progress: 100 },
      { id: 6, state: 'hit', label: 'Redis HIT (0 LLM calls)', progress: 100 },
    ],
  },
];

const HERD_TIMELINE = [
  {
    title: '6 identical uncached requests arrive at once',
    detail: 'Without single-flight locking, every request sees a cold Redis key simultaneously.',
    lockOwner: 'Disabled',
    llmCalls: 0,
    deduped: 0,
    lanes: Array.from({ length: TOTAL_REQUESTS }, (_, i) => ({
      id: i + 1,
      state: 'miss',
      label: 'Redis MISS',
      progress: 20,
    })),
  },
  {
    title: 'All 6 requests bypass coordination and compute independently',
    detail: 'Every caller runs local MiniLM embedding and hits pgvector for the exact same prompt.',
    lockOwner: 'Disabled',
    llmCalls: 0,
    deduped: 0,
    lanes: Array.from({ length: TOTAL_REQUESTS }, (_, i) => ({
      id: i + 1,
      state: 'miss',
      label: 'Embedding + pgvector…',
      progress: 48,
    })),
  },
  {
    title: 'Thundering herd: 6 duplicate Gemini API calls fire',
    detail: 'Every single request pays external latency, token cost, and rate-limit quota for the exact same answer.',
    lockOwner: 'Disabled',
    llmCalls: 6,
    deduped: 0,
    lanes: Array.from({ length: TOTAL_REQUESTS }, (_, i) => ({
      id: i + 1,
      state: 'llm',
      label: 'Duplicate Gemini call',
      progress: 78,
    })),
  },
  {
    title: 'All 6 overwrite the same cache entry',
    detail: 'Total LLM cost is 6× higher than necessary under a 6-request burst (or 50× under a 50-request burst).',
    lockOwner: 'Disabled',
    llmCalls: 6,
    deduped: 0,
    lanes: Array.from({ length: TOTAL_REQUESTS }, (_, i) => ({
      id: i + 1,
      state: 'herd-done',
      label: 'Returned (wasted LLM call)',
      progress: 100,
    })),
  },
];

export default function SingleFlightPage() {
  const reduced = useReducedMotion();
  const [mode, setMode] = useState('locked'); // 'locked' | 'herd'
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);

  const timeline = mode === 'locked' ? LOCKED_TIMELINE : HERD_TIMELINE;
  const current = timeline[step] ?? timeline[0];
  const isLast = step === timeline.length - 1;

  useEffect(() => {
    if (!playing || reduced) return undefined;
    const id = setInterval(() => {
      setStep((prev) => {
        if (prev >= timeline.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, STEP_MS);
    return () => clearInterval(id);
  }, [playing, reduced, timeline.length]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setStep(0);
    setPlaying(false);
  };

  const triggerBurst = () => {
    if (reduced) {
      setStep(timeline.length - 1);
      setPlaying(false);
      return;
    }
    setStep(0);
    setPlaying(true);
  };

  return (
    <section data-page="single-flight">
      <div className="notice subtle-notice">
        <span>
          <strong>Educational simulation — not live telemetry.</strong>{' '}
          Internal lock acquisitions and follower waits are not exposed as real-time backend events; this interactive model demonstrates the exact Redis <code>SET NX EX</code> algorithm implemented in CacheIQ.
        </span>
        <KindBadge kind="simulated" />
      </div>

      <div className="toolbar-row">
        <div className="segmented" role="tablist" aria-label="Concurrency mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'locked'}
            onClick={() => switchMode('locked')}
          >
            With Single-Flight lock
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'herd'}
            onClick={() => switchMode('herd')}
          >
            Without lock (stampede)
          </button>
        </div>

        <div className="inline-actions">
          <button type="button" className="btn small" disabled={step === 0} onClick={() => { setPlaying(false); setStep((s) => Math.max(0, s - 1)); }}>
            Back
          </button>
          <button type="button" className="btn small" disabled={isLast} onClick={() => { setPlaying(false); setStep((s) => Math.min(timeline.length - 1, s + 1)); }}>
            Step
          </button>
          <button type="button" className="btn small primary" onClick={triggerBurst}>
            {playing ? 'Restart burst' : isLast ? 'Replay 6 requests' : 'Send 6 simultaneous requests'}
          </button>
        </div>
      </div>

      <div className="surface-card sf-card">
        <div className="sf-stats">
          <div>
            <span className="kpi-label">Lock state</span>
            <strong>{current.lockOwner}</strong>
          </div>
          <div>
            <span className="kpi-label">LLM calls fired</span>
            <strong className={current.llmCalls > 1 ? 'text-bad' : 'text-ok'}>{current.llmCalls} / {TOTAL_REQUESTS}</strong>
          </div>
          <div>
            <span className="kpi-label">Requests deduplicated</span>
            <strong className="text-lock">{current.deduped}</strong>
          </div>
          <div>
            <span className="kpi-label">Stage</span>
            <strong>{step + 1} / {timeline.length}</strong>
          </div>
        </div>

        <ol className="sf-lanes" aria-label="Concurrent request swimlanes">
          {current.lanes.map((lane) => (
            <li key={lane.id} data-sf={lane.state}>
              <span className="sf-req">Req #{lane.id}</span>
              <div className="sf-track" aria-hidden="true">
                <div
                  className="sf-bar"
                  style={{ width: `${lane.progress}%` }}
                />
              </div>
              <span className="sf-state">{lane.label}</span>
            </li>
          ))}
        </ol>

        <div className="sf-caption" aria-live="polite">
          <h3>{current.title}</h3>
          <p>{current.detail}</p>
        </div>
      </div>

      <div className="pair">
        <div className="surface-card">
          <h2>How the lock works in Redis</h2>
          <p className="help">Implemented in <code>backend/src/services/redisCache.js</code>.</p>
          <pre className="headers-drawer sf-code">
            <code>{`// 1. Atomic acquire with random ownership token & 30 s TTL
SET cacheiq:lock:<key> <uuid-token> NX EX 30

// 2. Followers poll Redis up to 15 s for leader's cached answer
// 3. Leader writes Redis + pgvector, then safely releases:
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end`}</code>
          </pre>
        </div>

        <div className="surface-card">
          <h2>Failure &amp; safety guarantees</h2>
          <dl className="sf-facts">
            <div>
              <dt>Token ownership</dt>
              <dd>Lua compare-and-delete prevents a delayed leader from releasing someone else’s lock.</dd>
            </div>
            <div>
              <dt>Wait cap (15 s)</dt>
              <dd>Followers stop waiting after 15 s and proceed independently so a stalled request never deadlocks users.</dd>
            </div>
            <div>
              <dt>Fail-open on Redis outage</dt>
              <dd>If Redis errors, the lock fails open immediately so traffic keeps flowing to RAG + Gemini.</dd>
            </div>
            <div>
              <dt>Verified by tests</dt>
              <dd>Covered in <code>backend/tests/core.test.js</code> (stampede deduplication &amp; token ownership).</dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
}

