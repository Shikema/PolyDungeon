// Procedural enemy mesh contracts and content integration.
// Geometry is presentation-only; these tests do not require a WebGL context.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ENEMY_PROCEDURAL_MESHES,
  cloneEnemyAssembly,
  validateEnemyAssemblyDef,
} from '../../engine/core/assembly.js';
import { createActor } from '../../engine/sim/actor.js';
import { MAP_GUARD } from '../../game/content/map.js';
import {
  WORLD_BIPED,
  WORLD_CRAWLER,
  WORLD_FLYER,
  WORLD_QUADRUPED,
} from '../../game/content/skeletons.js';
import { assemblyViewParts } from '../../game/assembly-view.js';
import { createMapSession } from '../../game/map-session.js';
import { createProceduralMeshGeometry } from '../../game/render/procedural-mesh.js';

function close(actual: number, expected: number): void {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
}

test('procedural mesh: every geometry is finite, centered and normalized to unit bounds', () => {
  for (const id of ENEMY_PROCEDURAL_MESHES) {
    const geometry = createProceduralMeshGeometry(id);
    const position = geometry.getAttribute('position');
    assert.ok(position.count > 0, `${id} has vertices`);
    assert.ok(Array.from(position.array).every(Number.isFinite), `${id} has finite positions`);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    for (const axis of ['x', 'y', 'z'] as const) {
      close(box.min[axis], -0.5);
      close(box.max[axis], 0.5);
    }
    geometry.dispose();
  }
});

test('procedural mesh: four skeleton actors carry mesh metadata without changing their primitive fallback', () => {
  const expected = new Map([
    [WORLD_BIPED.id, new Set(['capsule', 'faceted', 'shard'])],
    [WORLD_QUADRUPED.id, new Set(['capsule', 'faceted', 'shell', 'shard'])],
    [WORLD_FLYER.id, new Set(['faceted', 'shard', 'wing'])],
    [WORLD_CRAWLER.id, new Set(['capsule', 'faceted'])],
  ]);
  const session = createMapSession();
  for (const def of [WORLD_BIPED, WORLD_QUADRUPED, WORLD_FLYER, WORLD_CRAWLER]) {
    assert.ok(def.assembly);
    const actual = new Set(def.assembly.parts
      .map((part) => part.proceduralMesh)
      .filter((mesh) => mesh !== undefined));
    assert.deepEqual(actual, expected.get(def.id), def.id);
    assert.ok(def.assembly.parts.every((part) => part.shape.length > 0));

    const actor = createActor({ id: `preview_${def.id}`, def });
    const parts = assemblyViewParts(actor, session.defs, 0)!;
    assert.deepEqual(
      parts.map((part) => part.proceduralMesh),
      def.assembly.parts.map((part) => part.proceduralMesh),
      'view resolution preserves presentation metadata',
    );
  }
  assert.ok(MAP_GUARD.assembly?.parts.every((part) => part.proceduralMesh === undefined),
    'the separate Sentinel assembly is intentionally unchanged');
});

test('procedural mesh: metadata is validated, cloned and JSON-safe', () => {
  const assembly = cloneEnemyAssembly(WORLD_BIPED.assembly!);
  assert.equal(assembly.parts[0].proceduralMesh, 'capsule');
  assert.notEqual(assembly.parts[0], WORLD_BIPED.assembly!.parts[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(assembly)), assembly);
  assert.deepEqual(validateEnemyAssemblyDef(assembly), []);

  const invalid = JSON.parse(JSON.stringify(assembly)) as typeof assembly;
  invalid.parts[0].proceduralMesh = 'imported_model' as never;
  assert.ok(validateEnemyAssemblyDef(invalid).some((error) => error.includes('proceduralMesh')));
});
