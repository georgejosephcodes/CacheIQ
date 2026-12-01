// tests/core.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashQuery } from '../src/utils/hashQuery.js';

test('hashQuery normalizes case and whitespace identically', () => {
  const a = hashQuery('What is your   refund policy?');
  const b = hashQuery('  what is your refund policy?  ');
  const c = hashQuery('What is your shipping policy?');

  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a.length, 64); // SHA-256 hex digest
});

