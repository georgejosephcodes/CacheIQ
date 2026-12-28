import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequireAuth } from '../src/middleware/requireAuth.js';

test('requireAuth attaches Clerk userId when valid session exists', () => {
  let calledNext = false;
  const req = {};
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() {} };
  const middleware = createRequireAuth({
    clerkAuth: (_req, _res, next) => next(),
    readAuth: () => ({ userId: 'user_clerk_123' }),
  });

  middleware(req, res, () => { calledNext = true; });
  assert.equal(calledNext, true);
  assert.equal(req.userId, 'user_clerk_123');
});

test('requireAuth fails closed with 401 on missing userId or middleware error', () => {
  const run = (opts) => {
    let passed = false;
    let body = null;
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(b) { body = b; return this; },
    };
    createRequireAuth(opts)({}, res, () => { passed = true; });
    return { passed, status: res.statusCode, body };
  };

  const missing = run({
    clerkAuth: (_req, _res, next) => next(),
    readAuth: () => ({ userId: null }),
  });
  assert.equal(missing.passed, false);
  assert.equal(missing.status, 401);
  assert.match(missing.body.error, /Authentication required/i);

  const errored = run({
    clerkAuth: (_req, _res, next) => next(new Error('bad jwt')),
    readAuth: () => ({ userId: 'user_should_not_pass' }),
  });
  assert.equal(errored.passed, false);
  assert.equal(errored.status, 401);
});

