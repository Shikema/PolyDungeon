// Projectile foundation: continuous collision, deterministic combat, persistence,
// and the opt-in automatic ranged scene vertical slice. Pure Node unless noted.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createDefinitionSet,
  validateAbilityDef,
  type DefinitionSet,
} from '../../engine/core/definitions.js';
import { validateProjectileDef, type ProjectileDef } from '../../engine/core/projectile.js';
import { sweptCircleAabb, sweptCircleCircle } from '../../engine/core/math.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import { requestAbility } from '../../engine/sim/abilities.js';
import { spawnProjectile, tickProjectiles } from '../../engine/sim/projectiles.js';
import { createSimulation, stepFixed, type Simulation } from '../../engine/sim/simulation.js';
import {
  addActor,
  createWorld,
  deserializeWorld,
  serializeWorld,
  type World,
} from '../../engine/sim/world.js';
import { createMapSession, stepMapSession } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

interface Runtime {
  defs: DefinitionSet;
  world: World;
  sim: Simulation;
  player: Actor;
  enemy: Actor;
}

function makeRuntime(projectile: Partial<ProjectileDef> = {}): Runtime {
  const defs = createDefinitionSet();
  defs.projectiles.register({
    id: 'test_bolt',
    speed: 100,
    radius: 0.1,
    lifetimeMs: 1000,
    range: 30,
    ...projectile,
  });
  defs.abilities.register({
    id: 'test_bolt',
    attackType: 'projectile',
    projectileId: 'test_bolt',
    damageType: 'physical',
    baseAmount: 10,
    range: 30,
    targeting: 'nearestEnemy',
    autoCast: true,
  });
  defs.actors.register({
    id: 'hero',
    kind: 'player',
    team: 'player',
    maxHp: 100,
    radius: 0.5,
    speed: 0,
    abilityIds: ['test_bolt'],
  });
  defs.actors.register({ id: 'enemy', kind: 'enemy', team: 'enemy', maxHp: 100, radius: 0.5, speed: 0 });
  defs.actors.register({ id: 'ally', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 0 });
  defs.actors.register({ id: 'neutral', kind: 'enemy', team: 'neutral', maxHp: 100, radius: 0.5, speed: 0 });
  defs.actors.register({ id: 'floor', kind: 'hazard', team: 'enemy', maxHp: 100, radius: 0.5, speed: 0, summonBehavior: { groundZone: true } });
  const world = createWorld({ seed: 42, bounds: { minX: -100, minY: -100, maxX: 100, maxY: 100 } });
  const player = createActor({ id: 'player', def: defs.actors.get('hero'), pos: { x: 0, y: 0 } });
  const enemy = createActor({ id: 'enemy', def: defs.actors.get('enemy'), pos: { x: 5, y: 0 } });
  addActor(world, player);
  addActor(world, enemy);
  const pipeline = createCombatPipeline({ definitions: defs });
  const sim = createSimulation(world, pipeline);
  return { defs, world, sim, player, enemy };
}

function fire(rt: Runtime, targetId = 'enemy') {
  return requestAbility(rt.world, rt.defs, rt.sim.pipeline, rt.player.id, {
    abilityId: 'test_bolt',
    targetId,
  });
}

test('projectile definitions validate motion, ability attack type and references', () => {
  const valid: ProjectileDef = { id: 'bolt', speed: 20, radius: 0.2, lifetimeMs: 500, range: 10 };
  assert.deepEqual(validateProjectileDef(valid), []);
  assert.ok(validateProjectileDef({ ...valid, speed: 0 }).some((error) => error.includes('speed')));
  assert.ok(validateProjectileDef({ ...valid, radius: Number.NaN }).some((error) => error.includes('radius')));
  assert.ok(validateProjectileDef({ ...valid, lifetimeMs: -1 }).some((error) => error.includes('lifetimeMs')));
  assert.ok(validateProjectileDef({ ...valid, range: 0 }).some((error) => error.includes('range')));
  assert.ok(validateAbilityDef({ id: 'bad', attackType: 'projectile', damageType: 'physical', baseAmount: 1 }).some((error) => error.includes('projectileId')));
  assert.ok(validateAbilityDef({ id: 'bad', attackType: 'instant', projectileId: 'bolt', damageType: 'physical', baseAmount: 1 }).some((error) => error.includes('projectileId')));

  const defs = createDefinitionSet();
  defs.abilities.register({ id: 'bad', attackType: 'projectile', projectileId: 'missing', damageType: 'physical', baseAmount: 1 });
  assert.ok(defs.validateReferences().some((error) => error.includes('missing')));
});

test('swept math finds high-speed circle hits and exact rounded AABB corners', () => {
  const t = sweptCircleCircle({ x: 0, y: 0 }, { x: 10, y: 0 }, 0.1, { x: 5, y: 0 }, 0.5);
  assert.ok(t !== null && t > 0 && t < 1, 'the shot hits between endpoints, not only at the endpoint');
  assert.equal(sweptCircleCircle({ x: 0, y: 0 }, { x: 1, y: 0 }, 0.1, { x: 5, y: 0 }, 0.5), null);

  const rect = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  // This diagonal passes through the inflated corner square but outside the
  // actual quarter-circle; inflating the AABB would incorrectly report a hit.
  assert.equal(sweptCircleAabb({ x: -2, y: 1.85 }, { x: 1.85, y: -2 }, 0.1, rect), null);
  assert.ok(sweptCircleAabb({ x: -2, y: 1.95 }, { x: 1.95, y: -2 }, 0.1, rect) !== null);
});

test('projectile activation spawns a shot and swept hit resolves through damage pipeline', () => {
  const rt = makeRuntime();
  const result = fire(rt);
  assert.equal(result.accepted, true);
  assert.equal(result.projectile?.abilityId, 'test_bolt');
  assert.equal(rt.enemy.hp, 100, 'activation does not apply instant damage');
  assert.equal(rt.world.projectiles?.length, 1);

  // 100 ms at speed 100 crosses the target and ends beyond it. Swept collision
  // must still register the hit instead of tunnelling through the actor.
  stepFixed(rt.sim, 100);
  assert.equal(rt.enemy.hp, 90);
  assert.equal(rt.world.projectiles, undefined, 'non-piercing shot expires on hit');
});

test('timed projectile casts spawn only when the cast completes', () => {
  const rt = makeRuntime();
  rt.defs.abilities.get('test_bolt').castTimeMs = 50;
  const result = fire(rt);
  assert.equal(result.accepted, true);
  assert.ok(result.cast);
  assert.equal(result.projectile, undefined);
  assert.equal(rt.world.projectiles?.length ?? 0, 0);
  stepFixed(rt.sim, 50);
  assert.equal(rt.world.projectiles?.length, 1);
  stepFixed(rt.sim, 100);
  assert.equal(rt.enemy.hp, 90);
});

test('projectile walls stop shots before targets behind cover', () => {
  const rt = makeRuntime();
  rt.world.obstacles = [{ id: 'cover', minX: 2, minY: -1, maxX: 3, maxY: 1 }];
  rt.enemy.pos = { x: 5, y: 0 };
  assert.equal(fire(rt).accepted, true);
  stepFixed(rt.sim, 100);
  assert.equal(rt.enemy.hp, 100);
  assert.equal(rt.world.projectiles, undefined);
});

test('piercing shots hit each opposing actor once in deterministic order', () => {
  const rt = makeRuntime({ pierce: true, range: 20 });
  const second = createActor({ id: 'enemy_2', def: rt.defs.actors.get('enemy'), pos: { x: 8, y: 0 } });
  addActor(rt.world, second);
  assert.equal(fire(rt).accepted, true);
  stepFixed(rt.sim, 100);
  assert.equal(rt.enemy.hp, 90);
  assert.equal(second.hp, 90);
  const shot = rt.world.projectiles?.[0];
  assert.ok(shot);
  assert.deepEqual(shot.hitIds, ['enemy', 'enemy_2']);
  stepFixed(rt.sim, 100);
  assert.equal(rt.enemy.hp, 90, 'pierce history prevents duplicate hits');
  assert.equal(second.hp, 90);
});

test('projectiles ignore allies, neutral actors and ground effects', () => {
  const rt = makeRuntime();
  const ally = createActor({ id: 'ally', def: rt.defs.actors.get('ally'), pos: { x: 2, y: 0 } });
  const neutral = createActor({ id: 'neutral', def: rt.defs.actors.get('neutral'), pos: { x: 3, y: 0 } });
  const floor = createActor({ id: 'floor', def: rt.defs.actors.get('floor'), pos: { x: 4, y: 0 } });
  for (const actor of [ally, neutral, floor]) addActor(rt.world, actor);
  assert.equal(fire(rt).accepted, true);
  stepFixed(rt.sim, 100);
  assert.equal(ally.hp, 100);
  assert.equal(neutral.hp, 100);
  assert.equal(floor.hp, 100);
  rt.enemy.pos = { x: 20, y: 0 };
  assert.equal(fire(rt).accepted, true);
  stepFixed(rt.sim, 100);
  assert.equal(rt.enemy.hp, 90, 'the opposing target is still hit through scenery');
});

test('projectile range and lifetime expire without a hidden instant hit', () => {
  const rt = makeRuntime({ range: 2, lifetimeMs: 1000 });
  rt.enemy.pos = { x: 5, y: 0 };
  assert.equal(fire(rt).accepted, true);
  stepFixed(rt.sim, 100);
  assert.equal(rt.enemy.hp, 100, 'a short-range shot expires before reaching the target');
  assert.equal(rt.world.projectiles, undefined);

  const timed = makeRuntime({ range: 30, lifetimeMs: 50 });
  timed.enemy.pos = { x: 20, y: 0 };
  assert.equal(fire(timed).accepted, true);
  stepFixed(timed.sim, 100);
  assert.equal(timed.enemy.hp, 100);
  assert.equal(timed.world.projectiles, undefined);
});

test('projectile bounds and explicit hit statuses use the same lifetime pipeline', () => {
  const bounded = makeRuntime({ range: 30, lifetimeMs: 1000 });
  bounded.world.bounds = { minX: -2, minY: -2, maxX: 2, maxY: 2 };
  bounded.enemy.pos = { x: 5, y: 0 };
  assert.equal(fire(bounded).accepted, true);
  stepFixed(bounded.sim, 100);
  assert.equal(bounded.enemy.hp, 100);
  assert.equal(bounded.world.projectiles, undefined, 'arena exit consumes the shot instead of leaving it alive');

  const statusRuntime = makeRuntime();
  statusRuntime.defs.statuses.register({ id: 'chilled', kind: 'slow', durationMs: 1000, modifiers: { speedMult: 0.5 } });
  statusRuntime.defs.abilities.get('test_bolt').appliesStatusIds = ['chilled'];
  assert.equal(fire(statusRuntime).accepted, true);
  stepFixed(statusRuntime.sim, 100);
  assert.equal(statusRuntime.enemy.hp, 90);
  assert.equal(statusRuntime.enemy.components.statuses?.[0]?.statusId, 'chilled');
});

test('projectile broadphase and reusable hit buffers preserve simultaneous pierce results', () => {
  const rt = makeRuntime({ pierce: true, range: 20 });
  const second = createActor({ id: 'enemy_2', def: rt.defs.actors.get('enemy'), pos: { x: 8, y: 0 } });
  addActor(rt.world, second);
  // Cross the grid threshold without putting filler bodies on the shot path.
  for (let i = 0; i < 62; i += 1) {
    addActor(rt.world, createActor({
      id: `filler_${i}`,
      def: rt.defs.actors.get('enemy'),
      pos: { x: -40 + (i % 10), y: 40 + Math.floor(i / 10) },
    }));
  }
  const ability = rt.defs.abilities.get('test_bolt');
  const projectileDef = rt.defs.projectiles.get('test_bolt');
  spawnProjectile(rt.world, projectileDef, ability, rt.player, { x: 8, y: 0 });
  spawnProjectile(rt.world, projectileDef, ability, rt.player, { x: 8, y: 0 });

  const results = tickProjectiles(rt.world, rt.sim.pipeline, 100);
  assert.equal(rt.enemy.hp, 80);
  assert.equal(second.hp, 80);
  assert.equal(results.length, 4, 'both shots resolve both hits in order');
  assert.deepEqual(rt.world.projectiles?.map((shot) => shot.hitIds), [
    ['enemy', 'enemy_2'],
    ['enemy', 'enemy_2'],
  ]);
});

test('projectile JSON round-trip continues the same deterministic flight', () => {
  const rt = makeRuntime();
  assert.equal(fire(rt).accepted, true);
  const restoredWorld = deserializeWorld(serializeWorld(rt.world));
  const restoredSim = createSimulation(restoredWorld, rt.sim.pipeline);
  assert.equal(restoredWorld.projectiles?.length, 1);
  stepFixed(rt.sim, 40);
  stepFixed(restoredSim, 40);
  assert.equal(JSON.stringify(serializeWorld(rt.world)), JSON.stringify(serializeWorld(restoredWorld)));
  assert.equal(restoredWorld.actors.get('enemy')?.hp, rt.world.actors.get('enemy')?.hp);
});

test('automatic ranged fallback runs in the replacement map and survives session JSON', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'training_dummy');
  assert.equal(summoned.ok, true);
  const dummy = session.world.actors.get(summoned.id!)!;
  dummy.pos = { x: 5, y: 5, z: 0 } as typeof dummy.pos;
  dummy.speed = 0;
  session.player.pos = { x: -5, y: 5, z: 0 } as typeof session.player.pos;
  session.player.hp = 100_000;
  session.player.maxHp = 100_000;
  session.attackCooldownMs = 0;

  stepMapSession(session, idle);
  assert.ok(session.world.projectiles?.some((projectile) => projectile.abilityId === 'arc_bolt'),
    'automatic fallback creates a real projectile without an input action');
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.ok(restored.world.projectiles?.some((projectile) => projectile.abilityId === 'arc_bolt'));
  const restoredDummy = restored.targets.find((target) => target.id === dummy.id)!;
  const before = dummy.hp;
  for (let i = 0; i < 60; i++) {
    stepMapSession(session, idle);
    stepMapSession(restored, idle);
  }
  assert.ok(dummy.hp < before, 'the live scene projectile damages its target');
  assert.equal(restoredDummy.hp, dummy.hp, 'full session restore continues the same hit');
});
