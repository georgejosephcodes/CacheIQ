import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_FILE_BYTES,
  cascade,
  formatBytes,
  formatMs,
  formatRelativeTime,
  getFileContentType,
  getFileProblem,
  isValidNamespace,
  logPosition,
  parseMeasuredLatency,
  parsePairs,
  readTrace,
} from '../src/trace.js';

const headers = (map) => (name) => map[name] ?? null;
const states = (trace) => trace.stages.map((s) => s.state);

test('readTrace stops at the layer that answered', () => {
  const exact = readTrace(200, headers({ 'X-Cache-Layer': 'EXACT', 'X-Latency-Ms': '2', 'X-RAG-Chunks-Used': '0' }));
  assert.equal(exact.layer, 'exact');
  assert.equal(exact.ms, 2);
  assert.deepEqual(states(exact), ['answered', 'unused', 'unused', 'unused']);

  const similar = readTrace(200, headers({ 'X-Cache-Layer': 'SEMANTIC', 'X-Similarity-Score': '0.912' }));
  assert.deepEqual(states(similar), ['passed', 'answered', 'unused', 'unused']);
  assert.match(similar.stages[1].note, /0\.912/);

  const miss = readTrace(200, headers({ 'X-Cache-Layer': 'NONE', 'X-RAG-Chunks-Used': '1' }));
  assert.deepEqual(states(miss), ['passed', 'passed', 'passed', 'answered']);
  assert.equal(miss.stages[2].note, '1 passage used');
});

test('readTrace blames Gemini only when the request got that far', () => {
  assert.deepEqual(states(readTrace(503, headers({ 'X-RAG-Chunks-Used': '0' }))), ['passed', 'passed', 'passed', 'failed']);
  assert.deepEqual(states(readTrace(429, headers({}))), ['idle', 'idle', 'idle', 'idle']);
});

test('cascade rows are contiguous and add up to the total', () => {
  const rows = cascade({ cacheHits: { exactMatch: 980, semanticMatch: 5 }, cacheMisses: 15, totalRequests: 1000 });
  assert.deepEqual(rows.map((r) => r.arrived), [1000, 20, 15]);
  assert.equal(rows[1].start, 98);
  assert.ok(Math.abs(rows[2].start + rows[2].width - 100) < 1e-9);
});

test('log axis is clamped and evenly spaced per decade', () => {
  assert.equal(logPosition(0), 0);
  assert.equal(logPosition(1e9), 100);
  assert.ok(Math.abs(logPosition(100) - 2 * logPosition(10)) < 1e-9);
  assert.equal(formatMs(0), 'under 1 ms');
  assert.equal(formatMs(841), '841 ms');
  assert.equal(formatMs(1088), '1.09 s');
});

test('parsePairs accepts the API shape and names the broken pair', () => {
  const pair = { query: 'q', response: 'r' };
  assert.deepEqual(parsePairs(JSON.stringify([pair])).pairs, [pair]);
  assert.deepEqual(parsePairs(JSON.stringify({ pairs: [pair] })).pairs, [pair]);
  assert.match(parsePairs('[{').error, /not valid JSON/);
  assert.match(parsePairs('[]').error, /at least one pair/);
  assert.match(parsePairs(JSON.stringify([pair, { query: 'q' }])).error, /Pair 2/);
});

test('readTrace distinguishes X-Cache BYPASS for multi-turn conversations', () => {
  const bypass = readTrace(200, headers({
    'X-Cache': 'BYPASS',
    'X-Cache-Layer': 'NONE',
    'X-RAG-Chunks-Used': '2',
    'X-Latency-Ms': '650',
  }));
  assert.equal(bypass.layer, 'bypass');
  assert.equal(bypass.cacheStatus, 'BYPASS');
  assert.equal(bypass.chunks, 2);
  assert.equal(bypass.ms, 650);
  assert.deepEqual(states(bypass), ['unused', 'unused', 'passed', 'answered']);
});

test('parseMeasuredLatency never returns a misleading 0 when samples are 0', () => {
  assert.equal(parseMeasuredLatency('0ms', 0), null);
  assert.equal(parseMeasuredLatency('19ms', 0), null);
  assert.equal(parseMeasuredLatency(null, 5), null);
  assert.equal(parseMeasuredLatency('19ms', 5), 19);
  assert.equal(parseMeasuredLatency('0ms', 2), 0);
});

test('namespace, file validation, bytes, and relative time helpers behave cleanly', () => {
  assert.equal(isValidNamespace('default'), true);
  assert.equal(isValidNamespace('docs_v2-prod'), true);
  assert.equal(isValidNamespace('bad space'), false);
  assert.equal(isValidNamespace(''), false);

  assert.equal(getFileProblem({ name: 'a.txt', size: 10 }), '');
  assert.match(getFileProblem({ name: 'a.exe', size: 10 }), /not a text/i);
  assert.match(getFileProblem({ name: 'empty.md', size: 0 }), /empty/i);
  assert.match(getFileProblem({ name: 'big.pdf', size: MAX_FILE_BYTES + 1 }), /7 MB/);

  assert.equal(getFileContentType({ name: 'a.PDF' }), 'application/pdf');
  assert.equal(getFileContentType({ name: 'a.md' }), 'text/markdown');
  assert.equal(getFileContentType({ name: 'a.txt' }), 'text/plain');

  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.0 MB');

  const now = 1_000_000;
  assert.equal(formatRelativeTime(now - 2_000, now), 'just now');
  assert.equal(formatRelativeTime(now - 30_000, now), '30 s ago');
  assert.equal(formatRelativeTime(now - 120_000, now), '2 min ago');
});
