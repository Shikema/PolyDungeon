// Presentation/view regressions for the authored MapRuntime terrain.
// These tests intentionally do not instantiate a renderer or a legacy scene.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMapSession } from '../../game/map-session.js';
import { mapSessionView } from '../../game/map-view.js';
import {
  makeFloorGeometry,
  makeGridVertices,
  pitPresentations,
} from '../../game/render/pit.js';
import type { ViewZone } from '../../game/view-state.js';

test('map view: water pit exposes recessed liquid metadata without a floating water label', () => {
  const view = mapSessionView(createMapSession());
  const pits = view.zones.filter((zone) => zone.color === 'pit');
  assert.equal(pits.length, 1);
  const pit = pits[0];
  assert.equal(pit.label, '');
  assert.equal(pit.depth, 2);
  assert.equal(pit.rimElevation, 0);
  assert.deepEqual(pit.liquid, {
    kind: 'water',
    depth: 1,
    surfaceElevation: -1,
  });
  assert.equal((view.labels ?? []).some((label) => /water/i.test(label.text)), false);
});

test('pit presentation cuts the floor and clips grid lines at the opening', () => {
  const zone: ViewZone = {
    shape: { shape: 'aabb', w: 2, h: 2 },
    offset: { x: 0, y: 0 },
    color: 'pit',
    radius: 0,
    opacity: 1,
    depth: 2,
  };
  const [presentation] = pitPresentations([zone]);
  assert.ok(presentation);
  const geometry = makeFloorGeometry(10, 10, [presentation.footprint]);
  assert.ok(geometry.attributes.position.count > 4, 'the floor triangulation includes the hole');
  geometry.dispose();

  const vertices = makeGridVertices(10, 10, [presentation.footprint]);
  assert.ok(vertices.length > 0);
  for (let i = 0; i < vertices.length; i += 6) {
    const [x1, , z1, x2, , z2] = vertices.slice(i, i + 6);
    if (x1 === 0 && x2 === 0) assert.ok(!(z1 < -1 && z2 > 1), 'vertical grid crosses the pit');
    if (z1 === 0 && z2 === 0) assert.ok(!(x1 < -1 && x2 > 1), 'horizontal grid crosses the pit');
  }
});
