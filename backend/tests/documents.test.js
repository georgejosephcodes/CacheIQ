import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeDocuments } from '../src/services/documentList.js';

const job = (id, timestamp, extra = {}) => ({
  id, timestamp, data: { source: `${id}.md`, namespace: 'n', chunks: [{ content: 'SECRET' }, {}] }, ...extra,
});

test('mergeDocuments shows unfinished uploads, and trusts the database over a job', () => {
  const stored = [{ id: 'both', source: 'both.md', namespace: 'n', passages: 7, addedAt: new Date(2000) }];
  const list = mergeDocuments(
    stored,
    [job('new', 3000), undefined],
    [job('bad', 1000, { failedReason: 'boom' }), job('both', 2000, { failedReason: 'late error' })]
  );
  assert.deepEqual(list.map((d) => [d.id, d.status, d.passages, d.error]), [
    ['new', 'reading', 2, null],
    ['both', 'ready', 7, null],
    ['bad', 'failed', 2, 'boom'],
  ]);
  assert.doesNotMatch(JSON.stringify(list), /SECRET/);
});
