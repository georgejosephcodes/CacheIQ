// Pure logic for the UI: API headers, chart math, validation, formatting.
// No DOM access, so frontend/tests/*.test.js can run it in Node.

export const LAYERS = {
  exact: 'Exact match',
  similar: 'Similar question',
  gemini: 'Gemini',
  bypass: 'Direct (bypass)',
};

export const LAYER_TECH = {
  exact: 'Redis SHA-256',
  similar: 'pgvector HNSW',
  gemini: 'RAG + Gemini',
  bypass: 'Multi-turn LLM',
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
  const clamped = Math.min(Math.max(Number(ms) || 0, 1), AXIS_MAX_MS);
  return (Math.log10(clamped) / Math.log10(AXIS_MAX_MS)) * 100;
}

export function formatMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1) return 'under 1 ms';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(n < 10_000 ? 2 : 1)} s`;
}

export function formatCount(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('en-US');
}

export function formatRelativeTime(timestamp, now = Date.now()) {
  if (!timestamp) return '—';
  const ts = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(ts)) return '—';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Parse backend latency strings like "19ms" only when real samples exist.
 * Returns null when sampleCount is 0 so the UI never displays a misleading 0 ms.
 */
export function parseMeasuredLatency(raw, sampleCount) {
  if (!sampleCount || sampleCount <= 0 || raw === null || raw === undefined) return null;
  const parsed = parseFloat(String(raw));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function isValidNamespace(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value.trim());
}

export const MAX_FILE_BYTES = 7 * 1024 * 1024; // API accepts 10 MB JSON; base64 adds ~33%.

export function getFileProblem(file) {
  if (!file) return 'Choose a file first.';
  if (!/\.(txt|md|pdf)$/i.test(file.name)) {
    return `${file.name} is not a text (.txt), Markdown (.md), or PDF (.pdf) file.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_FILE_BYTES) {
    return `${file.name} is ${formatBytes(file.size)}, over the 7 MB upload limit.`;
  }
  return '';
}

export function getFileContentType(file) {
  if (!file) return 'text/plain';
  if (/\.pdf$/i.test(file.name)) return 'application/pdf';
  if (/\.md$/i.test(file.name)) return 'text/markdown';
  return 'text/plain';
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
  const cacheStatus = header('X-Cache');
  const cacheLayer = header('X-Cache-Layer');
  const rawSimilarity = header('X-Similarity-Score');
  const rawChunks = header('X-RAG-Chunks-Used');
  const rawLatency = header('X-Latency-Ms');

  const chunks = rawChunks !== null && Number.isFinite(Number(rawChunks)) ? Number(rawChunks) : 0;
  const ms = rawLatency !== null && Number.isFinite(Number(rawLatency)) ? Number(rawLatency) : 0;
  const similarity = rawSimilarity !== null && Number.isFinite(Number(rawSimilarity))
    ? Number(rawSimilarity)
    : null;
  const passages = stage(
    'passed',
    chunks === 0 ? 'No passages found' : `${chunks} ${chunks === 1 ? 'passage' : 'passages'} used`
  );

  if (status >= 200 && status < 300 && cacheLayer === 'EXACT') {
    return {
      layer: 'exact',
      cacheStatus: cacheStatus ?? 'HIT',
      similarity: null,
      chunks,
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
      cacheStatus: cacheStatus ?? 'HIT',
      similarity,
      chunks,
      ms,
      stages: [
        stage('passed', 'No match'),
        stage('answered', rawSimilarity ? `Matched, similarity ${rawSimilarity}` : 'Matched by meaning'),
        stage('unused', 'Not needed'),
        stage('unused', 'Not called'),
      ],
    };
  }

  if (status >= 200 && status < 300 && cacheStatus === 'BYPASS') {
    return {
      layer: 'bypass',
      cacheStatus: 'BYPASS',
      similarity: null,
      chunks,
      ms,
      stages: [
        stage('unused', 'Bypassed (multi-turn)'),
        stage('unused', 'Bypassed (multi-turn)'),
        passages,
        stage('answered', 'Wrote the answer'),
      ],
    };
  }

  if (status >= 200 && status < 300) {
    return {
      layer: 'gemini',
      cacheStatus: cacheStatus ?? 'MISS',
      similarity: null,
      chunks,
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
  if (rawChunks !== null) {
    return {
      layer: null,
      cacheStatus: cacheStatus ?? 'NONE',
      similarity: null,
      chunks,
      ms: 0,
      stages: [
        stage('passed', 'No match'),
        stage('passed', 'Nothing close enough'),
        passages,
        stage('failed', 'Did not answer'),
      ],
    };
  }

  return {
    layer: null,
    cacheStatus: null,
    similarity: null,
    chunks: 0,
    ms: 0,
    stages: IDLE_STAGES,
  };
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
