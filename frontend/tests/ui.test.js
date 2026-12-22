import test from 'node:test';
import assert from 'node:assert/strict';
import { cascade, formatMs, logPosition, parsePairs, readTrace } from '../public/trace.js';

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
