// tests/unit/enemy-movement.test.ts
// Simple pursuit increment: deterministic movement only, not Deep AI or skeleton AI.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor, type Actor } from '../../engine/sim/actor.js';
import { addActor, createWorld, type World } from '../../engine/sim/world.js';
import { tickEnemyMovement } from '../../engine/sim/enemy-movement.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import { dist } from '../../engine/core/math.js';
import { createEliteArena, createField, stepField, type FieldSession } from '../../game/field.js';
import { BOSS_COURT, FIELD_BOSS_POS } from '../../game/content/field.js';
import { createMapSession, stepMapSession } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function makeActor(
  id: string,
  kind: 'enemy' | 'boss' | 'elite' | 'minion' | 'player',
  team: 'enemy' | 'player',
  pos: { x: number; y: number },
  speed = 2,
  radius = 0.5,
): Actor {
  return createActor({
    id,
    def: { id, kind, team, maxHp: 100, radius, speed },
    pos,
  });
}

function pursuitWorld(obstacles: World['obstacles'] = []): World {
  return createWorld({
    seed: 17,
    bounds: { minX: -10, minY: -10, maxX: 10, maxY: 10 },
    obstacles,
  });
}

test('enemy movement: pursues the nearest living player and stops at body contact', () => {
  const world = pursuitWorld();
  const enemy = makeActor('enemy', 'enemy', 'enemy', { x: 0, y: 0 });
  const near = makeActor('near', 'player', 'player', { x: 4, y: 0 }, 6);
  const far = makeActor('far', 'player', 'player', { x: -6, y: 0 }, 6);
  addActor(world, enemy);
  addActor(world, near);
  addActor(world, far);

  tickEnemyMovement(world, FIXED_STEP_MS);
  const oneStep = 2 * FIXED_STEP_MS / 1000;
  assert.ok(Math.abs(enemy.pos.x - oneStep) < 1e-9, `expected ${oneStep}, got ${enemy.pos.x}`);
  assert.equal(enemy.pos.y, 0, 'nearest player is to the right, not the farther left player');

  for (let i = 0; i < 120; i++) tickEnemyMovement(world, FIXED_STEP_MS);
  const contact = dist(enemy.pos, near.pos);
  assert.ok(contact >= enemy.radius + near.radius - 1e-6, `actors must not overlap: ${contact}`);
  assert.ok(contact <= enemy.radius + near.radius + 0.1, `pursuit should stop at contact: ${contact}`);
  assert.equal(enemy.vel.x, 0);
  assert.equal(enemy.vel.y, 0);
  assert.deepEqual(far.pos, { x: -6, y: 0 });
});

test('enemy movement: a fresh per-pass target index observes direct actor map replacement', () => {
  const world = pursuitWorld();
  const enemy = makeActor('enemy', 'enemy', 'enemy', { x: 0, y: 0 }, 2);
  const originalPlayer = makeActor('player', 'player', 'player', { x: -8, y: 0 }, 0);
  addActor(world, enemy);
  addActor(world, originalPlayer);

  tickEnemyMovement(world, 100);
  const firstX = enemy.pos.x;
  assert.ok(firstX < 0, 'the initial target is on the left');

  // Deliberately bypass addActor/removeActor: the next fixed-step pass must not
  // retain a player list from the preceding pass.
  const replacementPlayer = makeActor('player', 'player', 'player', { x: 8, y: 0 }, 0);
  world.actors.set('player', replacementPlayer);
  tickEnemyMovement(world, 100);
  assert.ok(enemy.pos.x > firstX, 'pursuit reverses toward the replacement player');
  assert.ok(enemy.facing.x > 0);
});

test('enemy movement: statuses, casts, explicit rooting, zero speed and minions keep their owners', () => {
  const world = pursuitWorld();
  const enemy = makeActor('enemy', 'enemy', 'enemy', { x: 0, y: 0 });
  const player = makeActor('player', 'player', 'player', { x: 5, y: 0 }, 6);
  const stationary = makeActor('stationary', 'enemy', 'enemy', { x: -4, y: 0 }, 0);
  const minion = makeActor('minion', 'minion', 'enemy', { x: -4, y: 2 }, 2);
  addActor(world, enemy);
  addActor(world, player);
  addActor(world, stationary);
  addActor(world, minion);

  enemy.components.statuses = [{
    statusId: 'slow', sourceId: 'test', remainingMs: 1000, stacks: 1,
    tickAccumMs: 0, tickIndex: 0, modifiers: { speedMult: 0.5 },
  }];
  tickEnemyMovement(world, FIXED_STEP_MS);
  const slowedStep = 1 * FIXED_STEP_MS / 1000;
  assert.ok(Math.abs(enemy.pos.x - slowedStep) < 1e-9, 'status speed multiplier applies');

  enemy.components.abilities = {
    cooldowns: {},
    cast: { abilityId: 'test', startedAtMs: 0, completesAtMs: 1000 },
  };
  const castPos = { ...enemy.pos };
  tickEnemyMovement(world, FIXED_STEP_MS);
  assert.deepEqual(enemy.pos, castPos, 'timed cast roots pursuit');

  delete enemy.components.abilities.cast;
  delete enemy.components.statuses;
  tickEnemyMovement(world, FIXED_STEP_MS, { canMove: () => false });
  assert.deepEqual(enemy.pos, castPos, 'controller can root an actor');
  tickEnemyMovement(world, FIXED_STEP_MS);
  assert.ok(enemy.pos.x > castPos.x, 'pursuit resumes when ownership is released');

  assert.deepEqual(stationary.pos, { x: -4, y: 0 }, 'speed zero remains stationary');
  assert.deepEqual(minion.pos, { x: -4, y: 2 }, 'minions keep tickSummons ownership');
});

test('enemy movement: uses collision-safe navigation around a wall', () => {
  const world = pursuitWorld([{ id: 'wall', minX: 2, minY: -2, maxX: 3, maxY: 2 }]);
  const enemy = makeActor('enemy', 'enemy', 'enemy', { x: 0, y: 0 }, 3, 0.4);
  const player = makeActor('player', 'player', 'player', { x: 5, y: 0 }, 6, 0.4);
  addActor(world, enemy);
  addActor(world, player);

  for (let i = 0; i < 600; i++) {
    tickEnemyMovement(world, FIXED_STEP_MS);
    for (const obstacle of world.obstacles ?? []) {
      const nx = Math.min(obstacle.maxX, Math.max(obstacle.minX, enemy.pos.x));
      const ny = Math.min(obstacle.maxY, Math.max(obstacle.minY, enemy.pos.y));
      assert.ok(Math.hypot(enemy.pos.x - nx, enemy.pos.y - ny) >= enemy.radius - 1e-6,
        `enemy overlapped wall at step ${i}`);
    }
  }
  assert.ok(dist(enemy.pos, player.pos) <= enemy.radius + player.radius + 0.1,
    `enemy should round the wall and reach the player, got ${dist(enemy.pos, player.pos)}`);
});

test('field movement: dummies pursue while the boss stays dormant and leash reset restores spawn', () => {
  for (const make of [createField, createEliteArena] as const) {
    const field: FieldSession = make();
    const spawn = { ...field.boss.pos };
    field.player.pos = { x: 0, y: 8 };
    for (let i = 0; i < 10; i++) stepField(field, idle);
    assert.deepEqual(field.boss.pos, spawn, 'dormant boss/elite does not chase');

    field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
    field.ctl.forceNextPattern = 'slam';
    stepField(field, idle);
    assert.equal(field.fight.armed, true);
    assert.equal(field.ctl.attack?.stage, 'telegraph');
    const rooted = { ...field.boss.pos };
    for (let i = 0; i < 5; i++) stepField(field, idle);
    assert.deepEqual(field.boss.pos, rooted, 'telegraph roots the controlled actor');

    field.player.pos = { x: 0, y: 8 };
    stepField(field, idle);
    assert.equal(field.fight.armed, false);
    assert.deepEqual(field.boss.pos, FIELD_BOSS_POS, 'leash restores the original arena position');
  }

  const field = createField();
  const dummy = field.targets.find((actor) => actor.id === 'dummy_0')!;
  field.player.pos = { x: dummy.pos.x + 3, y: dummy.pos.y };
  const before = { ...dummy.pos };
  stepField(field, idle);
  assert.notDeepEqual(dummy.pos, before, 'ordinary dummy pursues outside an active boss fight');
});

test('field movement: recovery is a real repositioning window with parallel casts', () => {
  const field = createField();
  field.ctl.parallelThreats = true;
  field.ctl.forceNextPattern = 'cleave';
  field.ctl.forceNextParallelPattern = 'bolt';
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };

  let checked = false;
  for (let i = 0; i < 500 && !checked; i++) {
    field.player.hp = field.player.maxHp;
    field.boss.hp = field.boss.maxHp;
    stepField(field, idle);
    const attacks = [field.ctl.attack, field.ctl.backgroundAttack].filter((attack) => attack !== null);
    const freshRecovery = attacks.some((attack) => attack.stage === 'recovery' && attack.stageElapsedMs < 100);
    const noDangerousCast = attacks.every((attack) => attack.stage === 'recovery');
    if (!freshRecovery || !noDangerousCast) continue;

    checked = true;
    const before = { ...field.boss.pos };
    const mainCastCount = field.ctl.mainCastCount;
    for (let k = 0; k < 5; k++) {
      field.player.hp = field.player.maxHp;
      field.boss.hp = field.boss.maxHp;
      stepField(field, idle);
      assert.equal(field.ctl.mainCastCount, mainCastCount, 'a new main cast must wait for recovery');
    }
    assert.ok(dist(before, field.boss.pos) > 0.05, 'the boss visibly pursues during recovery');
  }
  assert.equal(checked, true, 'reached a fresh recovery window');
});

test('map movement: skeleton-backed debug enemies pursue through the canonical map', () => {
  for (const defId of ['trial_biped', 'trial_quadruped', 'trial_flyer', 'trial_crawler']) {
    const session = createMapSession();
    session.player.pos = { x: -10, y: 10, z: 0 } as typeof session.player.pos;
    const summoned = summonMapDebugActor(session, defId);
    assert.equal(summoned.ok, true, summoned.reason);
    const actor = session.world.actors.get(summoned.id!)!;
    actor.pos = { x: -5, y: 10, z: 0 } as typeof actor.pos;
    const before = { ...actor.pos };
    for (let i = 0; i < 3; i++) stepMapSession(session, idle);
    assert.notDeepEqual(actor.pos, before, `${defId} should pursue`);
    assert.equal(session.map.actors.get(actor.id), actor, 'the same canonical body is used');
  }
});

test('map movement: positions resume deterministically after a JSON round-trip', () => {
  const session = createMapSession();
  session.player.pos = { x: -5, y: 5, z: 0 } as typeof session.player.pos;
  const summoned = summonMapDebugActor(session, 'training_dummy');
  assert.equal(summoned.ok, true);
  const dummy = session.world.actors.get(summoned.id!)!;
  dummy.pos = { x: 5, y: 5, z: 0 } as typeof dummy.pos;
  dummy.speed = 0;
  for (let i = 0; i < 5; i++) stepMapSession(session, idle);
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredDummy = restored.world.actors.get(dummy.id)!;
  assert.deepEqual(restoredDummy.pos, dummy.pos);
  for (let i = 0; i < 10; i++) {
    stepMapSession(session, idle);
    stepMapSession(restored, idle);
  }
  assert.deepEqual(restoredDummy.pos, dummy.pos);
});
