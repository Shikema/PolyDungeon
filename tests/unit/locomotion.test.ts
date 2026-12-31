// tests/unit/locomotion.test.ts
// Opt-in autonomous ground/fly movement, collision boundaries and serialization.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { ActorDef } from '../../engine/core/definitions.js';
import { createDefinitionSet } from '../../engine/core/definitions.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { createLocomotionDef, validateLocomotionDef, type LocomotionDef } from '../../engine/core/locomotion.js';
import { createActor, createLocomotionComponent, type Actor } from '../../engine/sim/actor.js';
import { addActor, createWorld, deserializeWorld, serializeWorld, type World } from '../../engine/sim/world.js';
import { createSimulation, enqueueCommands, stepFixed, type Simulation } from '../../engine/sim/simulation.js';
import { setLocomotionTarget } from '../../engine/sim/locomotion.js';
import type { Obstacle } from '../../engine/sim/world.js';
import { createWorldSession, goToWorldScene, stepWorldSession } from '../../game/world.js';
import { worldSessionFromJSON, worldSessionToJSON } from '../../game/persistence.js';
import { placedEnemyCatalog } from './placed-enemy-catalog.js';

interface Harness {
  world: World;
  sim: Simulation;
  actor: Actor;
}

function makeHarness(
  mode: 'ground' | 'fly',
  options: { waypoints?: LocomotionDef['waypoints']; speed?: number; obstacles?: Obstacle[] } = {},
): Harness {
  const world = createWorld({
    seed: 7,
    bounds: { minX: -10, minY: -10, maxX: 10, maxY: 10 },
    obstacles: options.obstacles,
  });
  const def: ActorDef = {
    id: 'patrol_def',
    kind: 'enemy',
    team: 'enemy',
    maxHp: 20,
    radius: 0.5,
    speed: options.speed ?? 2,
    locomotion: {
      mode,
      waypoints: options.waypoints ?? [{ x: 4, y: 0 }],
      arrivalRadius: 0.05,
    },
  };
  const actor = createActor({ id: 'patrol', def, pos: { x: 0, y: 0 } });
  addActor(world, actor);
  const defs = createDefinitionSet();
  const sim = createSimulation(world, createCombatPipeline({ definitions: defs }));
  return { world, sim, actor };
}

function steps(sim: Simulation, count: number): void {
  for (let i = 0; i < count; i++) stepFixed(sim);
}

test('locomotion: definitions validate, clone and create independent live components', () => {
  const source: LocomotionDef = {
    mode: 'fly',
    waypoints: [{ x: 1, y: 2 }],
    speed: 3,
    arrivalRadius: 0.2,
  };
  assert.deepEqual(validateLocomotionDef(source), []);
  const created = createLocomotionDef(source);
  assert.notEqual(created.waypoints, source.waypoints);
  assert.notEqual(created.waypoints[0], source.waypoints[0]);
  created.waypoints[0].x = 99;
  assert.equal(source.waypoints[0].x, 1);

  const actor = createActor({
    id: 'patrol',
    def: {
      id: 'patrol_def', kind: 'enemy', team: 'enemy', maxHp: 20, radius: 0.5, speed: 2,
      locomotion: source,
    },
  });
  assert.notEqual(actor.components.locomotion?.waypoints, source.waypoints);
  assert.equal(actor.components.locomotion?.speed, 3);
  assert.equal(actor.components.locomotion?.arrivalRadius, 0.2);
  assert.ok(validateLocomotionDef({ ...source, waypoints: [] }).some((error) => error.includes('non-empty')));
  assert.ok(validateLocomotionDef({ ...source, mode: 'swim' }).some((error) => error.includes('mode')));
});

test('locomotion: ground actor reaches a destination and can be retargeted', () => {
  const { sim, actor } = makeHarness('ground', { waypoints: [{ x: 2, y: 0 }], speed: 2 });
  steps(sim, 120);
  assert.ok(actor.pos.x >= 1.9 && actor.pos.x <= 2, `unexpected arrival x=${actor.pos.x}`);
  assert.equal(actor.vel.x, 0);
  assert.equal(actor.vel.y, 0);

  assert.equal(setLocomotionTarget(actor, { x: 0, y: 0 }), true);
  steps(sim, 120);
  assert.ok(Math.abs(actor.pos.x) < 0.1, `unexpected retarget x=${actor.pos.x}`);
  assert.equal(setLocomotionTarget(createActor({
    id: 'plain',
    def: { id: 'plain', kind: 'enemy', team: 'enemy', maxHp: 1, radius: 1, speed: 1 },
  }), { x: 1, y: 1 }), false);
});

test('locomotion: fly mode crosses static walls while ground mode is blocked', () => {
  const wall: Obstacle = { id: 'wall', minX: 1, minY: -2, maxX: 2, maxY: 2 };
  const ground = makeHarness('ground', { obstacles: [wall], waypoints: [{ x: 4, y: 0 }], speed: 4 });
  const flyer = makeHarness('fly', { obstacles: [wall], waypoints: [{ x: 4, y: 0 }], speed: 4 });
  steps(ground.sim, 120);
  steps(flyer.sim, 120);

  assert.ok(ground.actor.pos.x < 1, `ground actor crossed wall: ${ground.actor.pos.x}`);
  assert.ok(flyer.actor.pos.x > 3.5, `flyer did not cross wall: ${flyer.actor.pos.x}`);
  assert.ok(flyer.actor.pos.x > ground.actor.pos.x + 2);
});

test('locomotion: autonomous movement owns input and applies status speed multipliers', () => {
  const { sim, actor } = makeHarness('ground', { waypoints: [{ x: 4, y: 0 }], speed: 2 });
  actor.components.statuses = [{
    statusId: 'slow', sourceId: 'test', remainingMs: 1000, stacks: 1,
    tickAccumMs: 0, tickIndex: 0, modifiers: { speedMult: 0.5 },
  }];
  enqueueCommands(sim, [{ actorId: 'patrol', moveX: 1, moveY: 0 }]);
  stepFixed(sim);
  const expected = 2 * 0.5 * (1000 / 60) / 1000;
  assert.ok(Math.abs(actor.pos.x - expected) < 1e-9, `unexpected x=${actor.pos.x}, expected=${expected}`);
  assert.ok(Math.abs(actor.vel.x - 1) < 1e-9);
});

test('locomotion: casts root autonomous movement and resume after the cast', () => {
  const { sim, actor } = makeHarness('ground', { waypoints: [{ x: 2, y: 0 }], speed: 2 });
  actor.components.abilities = {
    cooldowns: {},
    cast: { abilityId: 'test_cast', startedAtMs: 0, completesAtMs: 1000 },
  };
  steps(sim, 10);
  assert.deepEqual(actor.pos, { x: 0, y: 0 });
  assert.equal(actor.vel.x, 0);

  delete actor.components.abilities.cast;
  steps(sim, 10);
  assert.ok(actor.pos.x > 0);
});

test('locomotion: JSON world snapshots restore patrol state and continue deterministically', () => {
  const original = makeHarness('fly', { waypoints: [{ x: 3, y: 1 }], speed: 2 });
  steps(original.sim, 17);
  const snapshot = serializeWorld(original.world);
  const restored = deserializeWorld(snapshot);
  const restoredSim = createSimulation(restored, createCombatPipeline({ definitions: createDefinitionSet() }));
  assert.deepEqual(
    restored.actors.get('patrol')?.components.locomotion,
    original.actor.components.locomotion,
  );

  steps(original.sim, 23);
  steps(restoredSim, 23);
  assert.deepEqual(serializeWorld(restored), serializeWorld(original.world));
});

test('locomotion: full session JSON preserves an opt-in patrol and resumes it', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'trial');
  const actor = session.world.actors.get('trial_guard_2')!;
  actor.components.locomotion = createLocomotionComponent({
    mode: 'ground',
    waypoints: [{ x: 0, y: -8 }],
    speed: 2,
  }, actor.speed);

  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  const restoredActor = restored.world.actors.get('trial_guard_2')!;
  assert.deepEqual(restoredActor.components.locomotion, actor.components.locomotion);
  const before = { ...restoredActor.pos };
  stepWorldSession(restored, []);
  assert.notDeepEqual(restoredActor.pos, before);
});

test('locomotion: enemy patrol faces the hero while waypoint movement keeps ownership', () => {
  const { sim, world, actor } = makeHarness('ground', { waypoints: [{ x: 0, y: 2 }], speed: 2 });
  const player = createActor({
    id: 'hero',
    def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 0 },
    pos: { x: 3, y: 0 },
  });
  addActor(world, player);
  stepFixed(sim);
  assert.ok(actor.facing.x > 0.99 && Math.abs(actor.facing.y) < 0.05, 'facing is recomputed from the moved patrol position');
  assert.ok(actor.pos.y > 0, 'patrol still follows its waypoint rather than being retargeted');
});
