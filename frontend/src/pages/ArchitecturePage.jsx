import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useReducedMotion } from '../lib/hooks.js';
import { INGESTION_STEPS, PLACES, STORIES } from '../story.js';
import { formatCount } from '../trace.js';

const STEP_MS = 4200;

export default function ArchitecturePage({ metrics }) {
  const [view, setView] = useState('query'); // 'query' | 'ingestion'

  return (
    <section data-page="architecture">
      <div className="section-head">
        <div>
          <h2>How CacheIQ works</h2>
          <p className="section-lead">
            Follow a real request through Redis, the single-flight lock, local MiniLM embeddings, pgvector, RAG, and Gemini — or inspect async BullMQ ingestion.
          </p>
        </div>

        <div className="segmented" role="tablist" aria-label="Architecture flow">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'query'}
            onClick={() => setView('query')}
          >
            Query pipeline
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'ingestion'}
            onClick={() => setView('ingestion')}
          >
            Async ingestion (BullMQ)
          </button>
        </div>
      </div>

      {view === 'query' ? <QueryWalkthrough metrics={metrics} /> : <IngestionWalkthrough />}

      <h2>Typical latency (benchmark medians)</h2>
      <p className="section-lead">
        Bars are scaled linearly from the 1,000-query README benchmark (Docker Compose, <code>gemini-3.5-flash-lite</code>, 0 errors).
      </p>
      <div className="race">
        {STORIES.map(({ label, layer, time }) => {
          const slowest = parseFloat(STORIES.at(-1).time);
          return (
            <div className="row" data-layer={layer} key={label}>
              <span>{label}</span>
              <div className="track" aria-hidden="true">
                <div className="bar" style={{ width: `${(parseFloat(time) / slowest) * 100}%` }} />
              </div>
              <strong>{time}</strong>
            </div>
          );
        })}
      </div>

      <p className="more">
        Want the trade-offs and source files behind each choice? <a href="#/engineering">Read the engineering decisions</a>
      </p>
    </section>
  );
}

function QueryWalkthrough({ metrics }) {
  const calm = useReducedMotion();
  const [route, setRoute] = useState(0);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(() => !calm);

  const storyRef = useRef(null);
  const stopRefs = useRef([]);
  const dotMainRef = useRef(null);
  const dotCopyARef = useRef(null);
  const dotCopyBRef = useRef(null);

  const story = STORIES[route];
  const current = story.steps[step];
  const isLast = step === story.steps.length - 1;
  const seen = story.steps.slice(0, step + 1);
  const furthest = Math.max(...seen.map((s) => s.at));
  const answered = seen.some((s) => s.found);

  const liveCounts = metrics ? {
    2: `${formatCount(metrics.cacheHits?.exactMatch ?? 0)} hits`,
    5: `${formatCount(metrics.cacheHits?.semanticMatch ?? 0)} hits`,
    6: `${formatCount(metrics.ragRetrievals ?? 0)} searches`,
    7: `${formatCount(metrics.cacheMisses ?? 0)} calls`,
  } : {};

  const placeDots = useCallback(() => {
    const stage = storyRef.current;
    const dotMain = dotMainRef.current;
    const dotA = dotCopyARef.current;
    const dotB = dotCopyBRef.current;
    if (!stage || !dotMain || !dotA || !dotB) return;

    const from = stage.getBoundingClientRect();
    const moveTo = (el, placeIdx) => {
      const stopEl = stopRefs.current[placeIdx];
      if (!stopEl) return;
      const to = stopEl.getBoundingClientRect();
      el.style.transform = `translate(${to.left - from.left + to.width / 2}px, ${to.top - from.top + to.height / 2}px)`;
    };

    moveTo(dotMain, current.at);
    // Backfill dot travels from pgvector (5) -> Redis (2).
    // Save dot travels from Gemini (7) -> Redis (2) & pgvector (5).
    if (current.save) {
      moveTo(dotA, 2);
      moveTo(dotB, 5);
    } else if (current.backfill) {
      moveTo(dotA, 2);
      moveTo(dotB, 5);
    } else {
      moveTo(dotA, 5);
      moveTo(dotB, 7);
    }
  }, [current.at, current.backfill, current.save]);

  useLayoutEffect(() => {
    placeDots();
  }, [placeDots, route, step]);

  useEffect(() => {
    const stage = storyRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return undefined;
    let prevWidth = 0;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width === prevWidth) return;
      prevWidth = width;
      stage.classList.add('still');
      placeDots();
      stage.getBoundingClientRect();
      stage.classList.remove('still');
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [placeDots]);

  useEffect(() => {
    if (!playing || calm) return undefined;
    const id = setInterval(() => {
      if (document.hidden) return;
      setStep((s) => {
        if (s >= STORIES[route].steps.length - 1) {
          setPlaying(false);
          return s;
        }
        return s + 1;
      });
    }, STEP_MS);
    return () => clearInterval(id);
  }, [playing, calm, route]);

  useEffect(() => {
    if (calm) setPlaying(false);
  }, [calm]);

  const startScenario = (idx) => {
    setRoute(idx);
    setStep(0);
    setPlaying(!calm);
  };

  const playLabel = playing
    ? 'Pause'
    : !isLast
      ? 'Play'
      : route < STORIES.length - 1
        ? `Next: ${STORIES[route + 1].label}`
        : 'Start over';

  return (
    <>
      <div className="scenario-row">
        <div className="segmented" role="group" aria-label="Choose a request scenario">
          {STORIES.map((s, idx) => (
            <button
              key={s.label}
              type="button"
              aria-pressed={route === idx}
              onClick={() => startScenario(idx)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <p className="help">{story.summary}</p>
      </div>

      <div
        ref={storyRef}
        className={`story${answered ? ' answered' : ''}${(current.save || current.backfill) ? ' saving' : ''}${calm ? ' still' : ''}`}
        data-layer={story.layer}
      >
        <i ref={dotMainRef} className="dot" aria-hidden="true" />
        <i ref={dotCopyARef} className="dot copy" aria-hidden="true" />
        <i ref={dotCopyBRef} className="dot copy" aria-hidden="true" />

        <ol className="places places-8" aria-label="Pipeline stages">
          {PLACES.map((p, i) => {
            const end = answered && i === furthest;
            const state = end ? 'answered' : i <= furthest ? 'passed' : answered ? 'unused' : 'idle';
            const isNow = i === current.at;
            const lit = i < furthest;
            const stepIndexForPlace = story.steps.findIndex((s) => s.at === i);

            return (
              <li
                key={p.key}
                data-state={state}
                className={`${isNow ? 'now' : ''}${lit ? ' lit' : ''}`.trim() || undefined}
              >
                <span
                  ref={(el) => { stopRefs.current[i] = el; }}
                  className="stop"
                  aria-hidden="true"
                />
                <button
                  type="button"
                  className="place"
                  disabled={stepIndexForPlace === -1}
                  aria-current={isNow ? 'step' : undefined}
                  onClick={() => {
                    if (stepIndexForPlace !== -1) {
                      setPlaying(false);
                      setStep(stepIndexForPlace);
                    }
                  }}
                >
                  <strong>{p.name}</strong>
                  <span>{p.does}</span>
                  <small>{p.tech}</small>
                  {liveCounts[i] ? <small className="live">Live: {liveCounts[i]}</small> : null}
                </button>
              </li>
            );
          })}
        </ol>

        <div className="caption">
          <div id="caption" aria-live={playing ? 'off' : 'polite'}>
            <p className="help caption-meta">
              {story.label}: step {step + 1} of {story.steps.length}
              {current.badge ? <span className="pill subtle caption-badge" data-layer={story.layer}>{current.badge}</span> : null}
            </p>
            <h3>{current.title}</h3>
            <p>{current.text}</p>
            {current.detail ? <p className="help caption-detail">{current.detail}</p> : null}
          </div>

          <div className="story-controls">
            <button
              type="button"
              className="btn"
              disabled={step === 0}
              onClick={() => { setPlaying(false); setStep((s) => Math.max(0, s - 1)); }}
            >
              Back
            </button>
            <button
              type="button"
              className="btn"
              disabled={isLast}
              onClick={() => { setPlaying(false); setStep((s) => Math.min(story.steps.length - 1, s + 1)); }}
            >
              Next
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                if (playing) {
                  setPlaying(false);
                } else if (!isLast) {
                  setPlaying(true);
                } else {
                  startScenario((route + 1) % STORIES.length);
                }
              }}
            >
              {playLabel}
            </button>
          </div>
        </div>

        <ul className="legend" aria-label="Walkthrough color key">
          <li className="is-question"><i className="key" aria-hidden="true" />Active request</li>
          <li data-layer="exact"><i className="key" aria-hidden="true" />Exact Redis hit</li>
          <li data-layer="similar"><i className="key" aria-hidden="true" />pgvector semantic hit</li>
          <li data-layer="gemini"><i className="key" aria-hidden="true" />RAG + Gemini miss</li>
          <li className="is-passed"><i className="key" aria-hidden="true" />Checked / missed</li>
          <li className="is-unused"><i className="key" aria-hidden="true" />Skipped</li>
        </ul>
      </div>
    </>
  );
}

function IngestionWalkthrough() {
  const calm = useReducedMotion();
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const current = INGESTION_STEPS[step];
  const isLast = step === INGESTION_STEPS.length - 1;

  useEffect(() => {
    if (!playing || calm) return undefined;
    const id = setInterval(() => {
      if (document.hidden) return;
      setStep((s) => {
        if (s >= INGESTION_STEPS.length - 1) {
          setPlaying(false);
          return s;
        }
        return s + 1;
      });
    }, STEP_MS);
    return () => clearInterval(id);
  }, [playing, calm]);

  useEffect(() => {
    if (calm) setPlaying(false);
  }, [calm]);

  return (
    <div className="story ingestion-story" data-layer="exact">
      <ol className="ingestion-grid" aria-label="BullMQ ingestion pipeline">
        {INGESTION_STEPS.map((s, idx) => {
          const state = idx < step ? 'passed' : idx === step ? 'answered' : 'idle';
          return (
            <li key={s.step} data-state={state} className={idx === step ? 'now' : undefined}>
              <button
                type="button"
                className="place ingestion-card"
                aria-current={idx === step ? 'step' : undefined}
                onClick={() => { setPlaying(false); setStep(idx); }}
              >
                <span className="step-num">{s.step}</span>
                <strong>{s.name}</strong>
                <small>{s.tech}</small>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="caption">
        <div aria-live={playing ? 'off' : 'polite'}>
          <p className="help">
            Async ingestion: step {step + 1} of {INGESTION_STEPS.length}
          </p>
          <h3>{current.title}</h3>
          <p>{current.text}</p>
          <p className="help caption-detail">
            {current.detail} · Source: <code>{current.file}</code>
          </p>
        </div>

        <div className="story-controls">
          <button
            type="button"
            className="btn"
            disabled={step === 0}
            onClick={() => { setPlaying(false); setStep((s) => Math.max(0, s - 1)); }}
          >
            Back
          </button>
          <button
            type="button"
            className="btn"
            disabled={isLast}
            onClick={() => { setPlaying(false); setStep((s) => Math.min(INGESTION_STEPS.length - 1, s + 1)); }}
          >
            Next
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (playing) setPlaying(false);
              else if (!isLast) setPlaying(true);
              else { setStep(0); setPlaying(!calm); }
            }}
          >
            {playing ? 'Pause' : isLast ? 'Start over' : 'Play'}
          </button>
        </div>
      </div>
    </div>
  );
}
