import test from 'node:test';
import assert from 'node:assert/strict';
import { Webhook } from 'svix';
import { createClerkWebhookHandler } from '../src/routes/webhooks.js';

const TEST_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

function sign(payloadObj) {
  const body = JSON.stringify(payloadObj);
  const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const timestamp = new Date();
  const signature = new Webhook(TEST_SECRET).sign(msgId, timestamp, body);
  return {
    body: Buffer.from(body, 'utf8'),
    headers: {
      'svix-id': msgId,
      'svix-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
      'svix-signature': signature,
    },
  };
}

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

test('webhook rejects missing secret with 500 and bad/missing signatures with 400', async () => {
  const noSecretRes = makeRes();
  await createClerkWebhookHandler({ secret: '' })({ headers: {}, body: Buffer.from('{}') }, noSecretRes);
  assert.equal(noSecretRes.statusCode, 500);

  const missingHeadersRes = makeRes();
  await createClerkWebhookHandler({ secret: TEST_SECRET })({ headers: {}, body: Buffer.from('{}') }, missingHeadersRes);
  assert.equal(missingHeadersRes.statusCode, 400);

  const badSigRes = makeRes();
  await createClerkWebhookHandler({ secret: TEST_SECRET })({
    headers: {
      'svix-id': 'msg_bad',
      'svix-timestamp': String(Math.floor(Date.now() / 1000)),
      'svix-signature': 'v1,invalid',
    },
    body: Buffer.from('{"type":"user.deleted","data":{"id":"user_1"}}'),
  }, badSigRes);
  assert.equal(badSigRes.statusCode, 400);
});

test('webhook purges docs, Redis cache, pgvector cache, and user jobs on user.deleted', async () => {
  const calls = [];
  const removedJobs = [];
  const fakeQueues = [{
    getJobs: async () => [
      { id: 'j1', data: { namespace: 'user_del_1' }, remove: async () => removedJobs.push('j1') },
      { id: 'j2', data: { namespace: 'user_keep' }, remove: async () => removedJobs.push('j2') },
      undefined,
    ],
  }];

  const handler = createClerkWebhookHandler({
    secret: TEST_SECRET,
    bumpVersion: async (ns) => calls.push(['bump', ns]),
    deleteDocs: async (ns) => calls.push(['docs', ns]),
    deleteRedis: async (ns) => calls.push(['redis', ns]),
    deleteVector: async (ns) => calls.push(['vector', ns]),
    queues: fakeQueues,
  });

  const req = sign({ type: 'user.deleted', data: { id: 'user_del_1' } });
  const res = makeRes();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
  assert.deepEqual(calls.sort(), [
    ['bump', 'user_del_1'],
    ['docs', 'user_del_1'],
    ['redis', 'user_del_1'],
    ['vector', 'user_del_1'],
  ]);
  assert.deepEqual(removedJobs, ['j1']);
});

test('webhook acknowledges non-delete events without purging data', async () => {
  let called = false;
  const handler = createClerkWebhookHandler({
    secret: TEST_SECRET,
    bumpVersion: async () => { called = true; },
    deleteDocs: async () => { called = true; },
    deleteRedis: async () => { called = true; },
    deleteVector: async () => { called = true; },
    queues: [],
  });

  const req = sign({ type: 'user.created', data: { id: 'user_new' } });
  const res = makeRes();
  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { received: true });
  assert.equal(called, false);
});

