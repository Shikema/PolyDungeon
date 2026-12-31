// tests/unit/chunks.test.ts
// Spatial grid and chunk lifecycle contracts.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  chunkAt,
  chunkBounds,
  chunksAround,
  createChunkManager,
  deserializeChunkManager,
  serializeChunkManager,
  updateChunkLoading,
} from '../../engine/sim/chunks.js';
import { createWorldSession, goToWorldScene, updateWorldChunks } from '../../game/world.js';
import { placedEnemyCatalog } from './placed-enemy-catalog.js';

test('chunks: grid coordinates, bounds and neighbourhood are clamped', () => {
  const manager = createChunkManager({ minX: 0, minY: 0, maxX: 40, maxY: 30 }, 10);
  assert.equal(manager.cols, 4);
  assert.equal(manager.rows, 3);
  assert.equal(chunkAt(manager, { x: 5, y: 5 }).id, '0:0');
  assert.equal(chunkAt(manager, { x: 39, y: 29 }).id, '3:2');
  assert.deepEqual(chunkBounds(manager, '3:2'), { minX: 30, minY: 20, maxX: 40, maxY: 30 });
  assert.deepEqual(chunksAround(manager, { x: 5, y: 5 }, 1).map((chunk) => chunk.id), ['0:0', '1:0', '0:1', '1:1']);
  assert.throws(() => createChunkManager({ minX: 0, minY: 0, maxX: 0, maxY: 1 }), /bounds/);
});

test('chunks: loading changes only the desired neighbourhood and snapshots round-trip', () => {
  const manager = createChunkManager({ minX: 0, minY: 0, maxX: 40, maxY: 40 }, 10);
  for (const chunk of manager.chunks.values()) chunk.loaded = false;
  const first = updateChunkLoading(manager, { x: 5, y: 5 }, 1);
  assert.deepEqual(first.loaded.sort(), ['0:0', '0:1', '1:0', '1:1']);
  assert.equal(first.unloaded.length, 0);
  const second = updateChunkLoading(manager, { x: 35, y: 35 }, 1);
  assert.deepEqual(second.loaded.sort(), ['2:2', '2:3', '3:2', '3:3']);
  assert.equal(second.unloaded.length, 4);

  const restored = deserializeChunkManager(serializeChunkManager(manager));
  assert.deepEqual(serializeChunkManager(restored), serializeChunkManager(manager));
  restored.chunks.get('0:0')!.loaded = true;
  assert.equal(manager.chunks.get('0:0')!.loaded, false, 'snapshot does not alias live chunks');
});

test('world chunks: unloaded actors retain state and reload in the same scene', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunkSize: 12, chunkRadius: 0 });
  goToWorldScene(session, 'training');
  const instance = session.scenes.get('training')!;
  const dummy = instance.targets.find((target) => target.id === 'training_dummy_0')!;
  updateWorldChunks(session);
  assert.equal(instance.world.actors.has(dummy.id), false, 'distant dummy is not live');
  assert.equal(instance.suspendedActors.get(dummy.id), dummy);

  dummy.hp = 17;
  session.player.pos = { x: -6, y: 7 };
  updateWorldChunks(session);
  assert.equal(instance.world.actors.get(dummy.id), dummy, 'nearby dummy is loaded again');
  assert.equal(dummy.hp, 17, 'HP survives unload/load');

  session.player.pos = { x: -17, y: 10 };
  updateWorldChunks(session);
  assert.equal(instance.world.actors.has(dummy.id), false);
  assert.equal(instance.suspendedActors.get(dummy.id)!.hp, 17);
});
