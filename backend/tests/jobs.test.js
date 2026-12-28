import test from 'node:test';
import assert from 'node:assert/strict';
import { listJobs, retryJob } from '../src/services/jobsService.js';

const fakeQueue = (name, byState) => ({
  name,
  getJobCounts: async () => ({ failed: byState.failed?.length ?? 0 }),
  getJobs: async ([state]) => byState[state] ?? [],
  getJob: async (id) => Object.values(byState).flat().find((j) => j?.id === id),
});

test('listJobs merges queues, newest first, without leaking document text', async () => {
  const { queues, jobs } = await listJobs([
    fakeQueue('embed-document', {
      completed: [
        { id: 'a', timestamp: 1, processedOn: 5, finishedOn: 25, data: { source: 'x.md', namespace: 'n', chunks: ['SECRET TEXT'] } },
        undefined,
      ],
    }),
    fakeQueue('batch-embed', { failed: [{ id: 'b', timestamp: 2, failedReason: 'boom', data: { pairs: [1, 2] } }] }),
  ]);
  assert.deepEqual(queues.map((q) => q.name), ['embed-document', 'batch-embed']);
  assert.deepEqual(jobs.map((j) => [j.id, j.state, j.tookMs, j.pairCount, j.error]), [
    ['b', 'failed', null, 2, 'boom'],
    ['a', 'completed', 20, null, null],
  ]);
  assert.doesNotMatch(JSON.stringify(jobs), /SECRET/);
});

test('retryJob only retries failed jobs', async () => {
  let retried = 0;
  const job = (id, failed, namespace = 'user_a') => ({
    id,
    data: { namespace },
    isFailed: async () => failed,
    retry: async () => { retried++; },
  });
  const queues = [fakeQueue('q', { failed: [job('bad', true)], completed: [job('good', false)] })];
  assert.equal(await retryJob(queues, 'q', 'bad', 'user_b'), 'not_found');
  assert.equal(await retryJob(queues, 'q', 'bad', 'user_a'), 'retried');
  assert.equal(await retryJob(queues, 'q', 'good', 'user_a'), 'not_failed');
  assert.equal(await retryJob(queues, 'q', 'none'), 'not_found');
  assert.equal(await retryJob(queues, 'other', 'bad'), 'not_found');
  assert.equal(retried, 1);
});

test('listJobs scopes jobs and counts to the requesting user namespace', async () => {
  const { queues, jobs } = await listJobs([
    fakeQueue('embed-document', {
      completed: [
        { id: 'mine', timestamp: 2, processedOn: 1, finishedOn: 5, data: { source: 'a.md', namespace: 'user_a' } },
        { id: 'other', timestamp: 3, processedOn: 1, finishedOn: 5, data: { source: 'b.md', namespace: 'user_b' } },
      ],
    }),
  ], 'user_a');
  assert.equal(queues[0].counts.completed, 1);
  assert.deepEqual(jobs.map((j) => j.id), ['mine']);
});
