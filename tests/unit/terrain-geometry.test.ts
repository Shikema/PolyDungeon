// tests/unit/terrain-geometry.test.ts
// Renderer geometry regressions for real elevation changes and recessed pits.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildTerrainGeometries } from '../../game/render/terrain-geometry.js';
import type { ViewTerrainCell } from '../../game/view-state.js';

function cell(id: string, x: number, y: number, elevation = 0): ViewTerrainCell {
  return {
    id,
    chunkId: '0:0',
    minX: x * 2,
    minY: y * 2,
    maxX: x * 2 + 2,
    maxY: y * 2 + 2,
    elevation,
    baseElevation: 0,
    kind: 'floor',
    pitDepth: 0,
    collapsed: false,
  };
}

test('terrain geometry: flat cells are batched without unnecessary side faces', () => {
  const cells = [cell('a', 0, 0), cell('b', 1, 0), cell('c', 0, 1), cell('d', 1, 1)];
  const geometry = buildTerrainGeometries(cells);
  assert.equal(geometry.solid.attributes.position.count, 24, 'four top quads, no vertical sides');
  assert.equal(geometry.liquid.attributes.position.count, 0);
  geometry.solid.dispose();
  geometry.liquid.dispose();
});

test('terrain geometry: raised cell emits real vertical transition faces', () => {
  const cells = [cell('a', 0, 0), cell('b', 1, 0), cell('c', 0, 1), cell('d', 1, 1, 1)];
  const geometry = buildTerrainGeometries(cells);
  assert.equal(geometry.solid.attributes.position.count, 36, 'four tops plus two exposed sides');
  const positions = geometry.solid.attributes.position.array;
  assert.ok(Array.from(positions).some((value) => value === 1), 'raised top height is present');
  geometry.solid.dispose();
  geometry.liquid.dispose();
});

test('terrain geometry: pit has a bottom, walls and a lower liquid surface', () => {
  const pit = {
    ...cell('pit', 0, 0),
    kind: 'pit' as const,
    pitDepth: 2,
    collapsed: true,
    liquid: { kind: 'water', depth: 1, surfaceElevation: -1 },
  };
  const geometry = buildTerrainGeometries([pit]);
  assert.equal(geometry.solid.attributes.position.count, 30, 'bottom plus four walls');
  assert.equal(geometry.liquid.attributes.position.count, 6, 'one liquid quad');
  const solidY = Array.from(geometry.solid.attributes.position.array).filter((_, index) => index % 3 === 1);
  const liquidY = Array.from(geometry.liquid.attributes.position.array).filter((_, index) => index % 3 === 1);
  assert.ok(solidY.includes(-2));
  assert.ok(liquidY.every((value) => value === -1));
  geometry.solid.dispose();
  geometry.liquid.dispose();
});
