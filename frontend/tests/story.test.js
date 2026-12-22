import test from 'node:test';
import assert from 'node:assert/strict';
import { PLACES, STORIES } from '../public/story.js';

test('every story starts and ends with the person, and finds its answer at the furthest place', () => {
  for (const { label, steps } of STORIES) {
    assert.equal(steps[0].at, 0, label);
    assert.equal(steps.at(-1).at, 0, label);
    const middle = steps.slice(1, -1).map((s) => s.at);
    assert.deepEqual(middle, [...middle].sort((a, b) => a - b), `${label} never goes backwards`);
    assert.ok(middle.every((at) => PLACES[at]), label);
    assert.deepEqual([...new Set(steps.filter((s) => s.found).map((s) => s.at))], [Math.max(...middle)], label);
  }
});
