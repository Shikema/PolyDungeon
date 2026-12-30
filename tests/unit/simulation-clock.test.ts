import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sanitizeTimeScale, scaleElapsedTime } from '../../game/simulation-clock.js';

test('clock: time scales below 1 really reduce simulated elapsed time', () => {
  assert.equal(scaleElapsedTime(40, 0.25), 10);
  assert.equal(scaleElapsedTime(40, 0.5), 20);
  assert.equal(scaleElapsedTime(40, 1), 40);
  assert.equal(scaleElapsedTime(40, 2), 80);
});

test('clock: frame cap and invalid values cannot create a catch-up burst', () => {
  assert.equal(scaleElapsedTime(1000, 0.25), 25);
  assert.equal(scaleElapsedTime(-20, 1), 0);
  assert.equal(scaleElapsedTime(Number.NaN, 1), 0);
  assert.equal(sanitizeTimeScale(0), 1);
  assert.equal(sanitizeTimeScale(-1), 1);
  assert.equal(sanitizeTimeScale(Number.NaN), 1);
  assert.equal(sanitizeTimeScale(Number.POSITIVE_INFINITY), 1);
});
