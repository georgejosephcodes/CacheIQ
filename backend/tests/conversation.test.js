import test from 'node:test';
import assert from 'node:assert/strict';
import redis from '../src/config/redis.js';
import { semanticCache } from '../src/middleware/semanticCache.js';

const user = (content) => ({ role: 'user', content });

test('conversations skip the cache and go straight to the LLM', async () => {
  const conversations = [
    [user('Tell me about the Pro plan'), { role: 'assistant', content: 'It has priority support.' }, user('How much is it?')],
    [{ role: 'system', content: 'Answer in French.' }, user('How much is it?')],
  ];

  for (const messages of conversations) {
    const headers = {};
    const json = () => {};
    const res = { set: (values) => Object.assign(headers, values), json };
    let passedOn = 0;
    await semanticCache({ body: { messages, namespace: 'test' } }, res, () => { passedOn++; });

    assert.equal(passedOn, 1);
    assert.equal(headers['X-Cache'], 'BYPASS');
    assert.equal(res.json, json, 'the answer must not be saved either');
    assert.equal(redis.status, 'wait', 'Redis must not even be contacted');
  }
});
