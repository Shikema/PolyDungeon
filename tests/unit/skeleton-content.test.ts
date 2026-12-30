// tests/unit/skeleton-content.test.ts
// Content/view integration for the first static biped and quadruped examples.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateActorDef } from '../../engine/core/definitions.js';
import { validateSkeletonDef } from '../../engine/core/skeleton.js';
import {
  BIPED_SKELETON,
  QUADRUPED_SKELETON,
  WORLD_BIPED,
  WORLD_QUADRUPED,
  WORLD_SKELETONS,
} from '../../game/content/skeletons.js';
import { createWorldSession, goToWorldScene } from '../../game/world.js';
import { worldSessionView } from '../../game/world-view.js';

function closeVec(actual: { x: number; y: number; z: number }, expected: { x: number; y: number; z: number }): void {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-9, `x: ${actual.x} != ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) < 1e-9, `y: ${actual.y} != ${expected.y}`);
  assert.ok(Math.abs(actual.z - expected.z) < 1e-9, `z: ${actual.z} != ${expected.z}`);
}

test('skeleton content: biped and quadruped definitions and references are valid', () => {
  assert.deepEqual(validateSkeletonDef(BIPED_SKELETON), []);
  assert.deepEqual(validateSkeletonDef(QUADRUPED_SKELETON), []);
  assert.deepEqual(validateActorDef(WORLD_BIPED), []);
  assert.deepEqual(validateActorDef(WORLD_QUADRUPED), []);
  assert.equal(WORLD_SKELETONS.length, 2);

  const session = createWorldSession(undefined, { chunks: false });
  assert.deepEqual(session.defs.validateReferences(), []);
  assert.equal(session.defs.skeletons.size(), 2);
});

test('skeleton content: world view resolves attachments and preserves legacy actors', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'trial');
  const view = worldSessionView(session);
  const legacy = view.actors.find((actor) => actor.id === 'trial_guard_0')!;
  const quadruped = view.actors.find((actor) => actor.id === 'trial_guard_1')!;
  const biped = view.actors.find((actor) => actor.id === 'trial_guard_2')!;

  assert.equal(session.targets.length, 3, 'placements do not change target count');
  assert.equal(legacy.parts?.length, 6, 'legacy guard keeps its original assembly');
  assert.equal(biped.parts?.length, 8);
  assert.equal(quadruped.parts?.length, 8);
  assert.ok(biped.parts?.every((part) => part.socketId === undefined));
  assert.ok(quadruped.parts?.every((part) => part.socketId === undefined));

  closeVec(biped.parts!.find((part) => part.id === 'core')!.offset, { x: 0, y: 0, z: 0.55 });
  closeVec(biped.parts!.find((part) => part.id === 'head')!.offset, { x: 0, y: 0, z: 1.25 });
  closeVec(biped.parts!.find((part) => part.id === 'leg_left')!.offset, { x: -0.28, y: 0, z: 0.35 });
  closeVec(quadruped.parts!.find((part) => part.id === 'body')!.offset, { x: 0, y: 0, z: 0.55 });
  closeVec(quadruped.parts!.find((part) => part.id === 'head')!.offset, { x: 0, y: -0.65, z: 0.8 });
  closeVec(quadruped.parts!.find((part) => part.id === 'shell')!.offset, { x: 0, y: 0, z: 1 });

  const bipedActor = session.world.actors.get('trial_guard_2')!;
  const quadrupedActor = session.world.actors.get('trial_guard_1')!;
  assert.equal(bipedActor.defId, 'trial_biped');
  assert.equal(quadrupedActor.defId, 'trial_quadruped');
  assert.equal(bipedActor.hp, 80);
  assert.equal(quadrupedActor.hp, 80);
  assert.equal(bipedActor.speed, 0);
  assert.equal(quadrupedActor.speed, 0);

  const bipedDefinition = session.defs.actors.get('trial_biped').assembly!;
  assert.ok(bipedDefinition.parts.every((part) => part.socketId !== undefined), 'view resolution does not mutate content');
});
