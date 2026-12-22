// Pure logic for the UI: what the API headers mean, chart maths, input parsing.
// No DOM access, so frontend/tests/ui.test.js can run it in Node.

export const LAYERS = {
  exact: 'Exact match',
  similar: 'Similar question',
  gemini: 'Gemini',
};

const AXIS_MAX_MS = 30_000;
export const AXIS_TICKS = [
  [1, '1 ms'],
  [10, '10 ms'],
  [100, '100 ms'],
  [1000, '1 s'],
  [10_000, '10 s'],
];

/** Position of a duration on the shared log axis, 0 to 100. */
export function logPosition(ms) {
  const clamped = Math.min(Math.max(ms, 1), AXIS_MAX_MS);
  return (Math.log10(clamped) / Math.log10(AXIS_MAX_MS)) * 100;
}

export function formatMs(ms) {
  if (ms < 1) return 'under 1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

const stage = (state, note) => ({ state, note });

export const IDLE_STAGES = [
  stage('idle', 'Same words, kept in Redis'),
  stage('idle', 'Same meaning, found with pgvector'),
  stage('idle', 'Passages from what you added'),
  stage('idle', 'Writes a new answer'),
];

/**
 * Turn a /api/chat response into the path the question took.
 * @param {number} status HTTP status
 * @param {(name: string) => string|null} header reads a response header
 */
export function readTrace(status, header) {
  const cacheLayer = header('X-Cache-Layer');
  const chunks = Number(header('X-RAG-Chunks-Used') ?? 0);
  const ms = Number(header('X-Latency-Ms') ?? 0);
  const passages = stage(
    'passed',
    chunks === 0 ? 'No passages found' : `${chunks} ${chunks === 1 ? 'passage' : 'passages'} used`
  );

  if (status >= 200 && status < 300 && cacheLayer === 'EXACT') {
    return {
      layer: 'exact',
      ms,
      stages: [
        stage('answered', 'Matched'),
        stage('unused', 'Not needed'),
        stage('unused', 'Not needed'),
        stage('unused', 'Not called'),
      ],
    };
  }

  if (status >= 200 && status < 300 && cacheLayer === 'SEMANTIC') {
    return {
      layer: 'similar',
      ms,
      stages: [
        stage('passed', 'No match'),
        stage('answered', `Matched, similarity ${header('X-Similarity-Score')}`),
        stage('unused', 'Not needed'),
        stage('unused', 'Not called'),
      ],
    };
  }

  if (status >= 200 && status < 300) {
    return {
      layer: 'gemini',
      ms,
      stages: [
        stage('passed', 'No match'),
        stage('passed', 'Nothing close enough'),
        passages,
        stage('answered', 'Wrote the answer'),
      ],
    };
  }

  // The route sets the passages header just before it calls Gemini.
  if (header('X-RAG-Chunks-Used') !== null) {
    return {
      layer: null,
      ms: 0,
      stages: [
        stage('passed', 'No match'),
        stage('passed', 'Nothing close enough'),
        passages,
        stage('failed', 'Did not answer'),
      ],
    };
  }

  return { layer: null, ms: 0, stages: IDLE_STAGES };
}

/** Each layer starts where the previous one stopped, so the bars add up to the total. */
export function cascade({ cacheHits, cacheMisses, totalRequests }) {
  let done = 0;
  return [
    ['exact', cacheHits.exactMatch],
    ['similar', cacheHits.semanticMatch],
    ['gemini', cacheMisses],
  ].map(([layer, answered]) => {
    const share = totalRequests > 0 ? 100 / totalRequests : 0;
    const row = {
      layer,
      answered,
      arrived: totalRequests - done,
      start: done * share,
      width: answered * share,
    };
    done += answered;
    return row;
  });
}

const MAX_PAIRS = 5000;

/** Read a pasted JSON list of { query, response }. Returns { pairs } or { error }. */
export function parsePairs(text) {
  if (!text.trim()) return { error: 'Paste a JSON list, or open a file.' };

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: 'This is not valid JSON. Check for a missing comma, quote or bracket.' };
  }

  const pairs = Array.isArray(data) ? data : data?.pairs;
  if (!Array.isArray(pairs) || pairs.length === 0) {
    return { error: 'Use a list with at least one pair: [{ "query": "…", "response": "…" }]' };
  }
  if (pairs.length > MAX_PAIRS) {
    return { error: `This list has ${pairs.length} pairs. The limit is ${MAX_PAIRS} at a time.` };
  }

  const filled = (value) => typeof value === 'string' && value.trim() !== '';
  const bad = pairs.findIndex((p) => !filled(p?.query) || !filled(p?.response));
  if (bad !== -1) {
    return { error: `Pair ${bad + 1} needs both "query" and "response" as text.` };
  }
  return { pairs };
}
