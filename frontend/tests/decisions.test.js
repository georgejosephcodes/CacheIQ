import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { DECISIONS, PROOFS } from '../public/decisions.js';

const root = new URL('../../', import.meta.url);
const testsDir = new URL('backend/tests/', root);
const backendTests = readdirSync(testsDir).map((f) => readFileSync(new URL(f, testsDir), 'utf8')).join('\n');

test('every engineering claim points at real files, and "tested" ones at real tests', () => {
  for (const { title, proof, files, tests = [] } of DECISIONS) {
    assert.ok(PROOFS[proof], title);
    for (const file of files) assert.ok(existsSync(new URL(file, root)), `${title}: ${file} is missing`);
    assert.equal(proof === 'tested', tests.length > 0, title);
    for (const name of tests) assert.ok(backendTests.includes(`test('${name}'`), `${title}: no test "${name}"`);
  }
});
