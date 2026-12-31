import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAMERA_DISTANCE_DEFAULT,
  CAMERA_DISTANCE_MAX,
  CAMERA_DISTANCE_MIN,
  cameraOffset,
  sanitizeCameraDistance,
} from '../../game/render/camera-settings.js';

test('camera distance: invalid values use the slightly closer default', () => {
  assert.equal(sanitizeCameraDistance(Number.NaN), CAMERA_DISTANCE_DEFAULT);
  assert.equal(sanitizeCameraDistance(Number.POSITIVE_INFINITY), CAMERA_DISTANCE_DEFAULT);
  assert.equal(CAMERA_DISTANCE_DEFAULT < 1, true);
});

test('camera distance: user values are clamped to near and high overview limits', () => {
  assert.equal(sanitizeCameraDistance(-10), CAMERA_DISTANCE_MIN);
  assert.equal(sanitizeCameraDistance(0), CAMERA_DISTANCE_MIN);
  assert.equal(sanitizeCameraDistance(10), CAMERA_DISTANCE_MAX);
  assert.equal(sanitizeCameraDistance(1.25), 1.25);
});

test('camera offset: distance changes range without changing the camera angle', () => {
  const original = cameraOffset(1, 1);
  const closer = cameraOffset(1, CAMERA_DISTANCE_DEFAULT);
  const near = cameraOffset(1, CAMERA_DISTANCE_MIN);
  const far = cameraOffset(2, CAMERA_DISTANCE_MAX);

  assert.deepEqual(original, { height: 13, back: 8.5 });
  assert.ok(closer.height < original.height && closer.back < original.back);
  assert.ok(near.height < closer.height && near.back < closer.back);
  assert.ok(far.height > original.height && far.back > original.back);
  assert.ok(Math.abs(closer.height / closer.back - original.height / original.back) < 1e-12);
  assert.equal(far.height, 13 * 2 * CAMERA_DISTANCE_MAX);
  assert.equal(far.back, 8.5 * 2 * CAMERA_DISTANCE_MAX);
});
