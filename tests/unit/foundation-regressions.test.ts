// tests/unit/foundation-regressions.test.ts
// Regressions for the shared foundation: ground effects, lifecycle events, and facing.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor, type Actor } from '../../engine/sim/actor.js';
import { validateBossPatternDef } from '../../engine/core/definitions.js';
import { addActor, createWorld, type World } from '../../engine/sim/world.js';
import { ACTOR_GRID_THRESHOLD, moveActor, pushOutOfRect, queryCircle, resolveMove } from '../../engine/sim/collision.js';
import { tickEnemyMovement } from '../../engine/sim/enemy-movement.js';
import { tickBoss } from '../../engine/sim/boss.js';
import {
  clearSummons,
  DEFAULT_GROUND_EFFECT_LIFETIME_MS,
  spawnSummons,
  tickSummons,
} from '../../engine/sim/summons.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import { damageEvent, type CombatEvent } from '../../engine/core/events.js';
import { createField, stepField } from '../../game/field.js';
import { fieldView } from '../../game/field-view.js';
import { groundZoneView } from '../../game/ground-zone-view.js';
import { autoCastSlash } from '../../game/auto-cast.js';
import { assemblyViewParts } from '../../game/assembly-view.js';
import { createWorldSession, goToWorldScene } from '../../game/world.js';
import { summonDebugActor } from '../../game/debug-content.js';
import { deserializeWorldState, serializeWorldState } from '../../game/persistence.js';
import { BOSS_COURT } from '../../game/content/field.js';

function body(
  id: string,
  kind: 'player' | 'enemy' | 'hazard' | 'deployable',
  team: 'player' | 'enemy',
  pos: { x: number; y: number },
  speed = 2,
  groundZone = false,
): Actor {
  return createActor({
    id,
    def: {
      id,
      kind,
      team,
      maxHp: 100,
      radius: 0.5,
      speed,
      ...(kind === 'hazard' || kind === 'deployable'
        ? { summonBehavior: { groundZone, effectRange: 2 } }
        : {}),
    },
    pos,
  });
}

function collisionWorld(withGrid: boolean): { world: World; mover: Actor } {
  const world = createWorld({ seed: 11, bounds: { minX: -100, minY: -100, maxX: 100, maxY: 100 } });
  const mover = body('mover', 'player', 'player', { x: 0, y: 0 });
  const pool = body('pool', 'hazard', 'enemy', { x: 5, y: 0 }, 0, true);
  addActor(world, mover);
  addActor(world, pool);
  if (withGrid) {
    // Cross the spatial-hash threshold without putting fillers near the test lane.
    for (let i = 0; i < ACTOR_GRID_THRESHOLD; i++) {
      addActor(world, body(`filler_${i}`, 'enemy', 'enemy', {
        x: -80 + (i % 8) * 2,
        y: 40 + Math.floor(i / 8) * 2,
      }, 0));
    }
  }
  return { world, mover };
}

test('foundation: summon spec validates the explicit lifetime override', () => {
  const errors = validateBossPatternDef({
    summon: [{ defId: 'lava_pool', count: 1, infiniteLifetime: 'yes' }],
  });
  assert.ok(errors.some((error) => error.includes('summon[0].infiniteLifetime must be boolean')));
});

test('foundation: ground effects never block movement or spatial body queries', () => {
  for (const withGrid of [false, true]) {
    const { world, mover } = collisionWorld(withGrid);
    const resolved = resolveMove(world, mover, { x: 5, y: 0 });
    assert.equal(resolved.x, 5, `ground pool must not push the mover (grid=${withGrid})`);
    assert.equal(resolved.y, 0);
    assert.equal(queryCircle(world, { x: 5, y: 0 }, 1).some((actor) => actor.id === 'pool'), false);
    const pool = world.actors.get('pool')!;
    const solid = world.actors.get('mover')!;
    solid.pos = { x: 5, y: 0 };
    assert.deepEqual(resolveMove(world, pool, { x: 5, y: 0 }), { x: 5, y: 0 }, 'a floor effect is not pushed by a solid body');
  }
});

test('foundation: actor separation cannot leave a mover inside a static wall', () => {
  const world = createWorld({ seed: 11, bounds: { minX: -100, minY: -100, maxX: 100, maxY: 100 } });
  const mover = body('mover', 'player', 'player', { x: 0, y: 0 });
  mover.radius = 1;
  const blocker = body('blocker', 'enemy', 'enemy', { x: -0.2, y: 0 });
  blocker.radius = 1;
  addActor(world, mover);
  addActor(world, blocker);
  world.obstacles = [{ id: 'wall', minX: 1, maxX: 2, minY: -2, maxY: 2 }];

  const resolved = resolveMove(world, mover, { x: 0, y: 0 });
  assert.deepEqual(
    pushOutOfRect(resolved, mover.radius, 1, -2, 2, 2),
    resolved,
    'the final position must satisfy static collision after actor separation',
  );
  assert.ok(Math.hypot(resolved.x - blocker.pos.x, resolved.y - blocker.pos.y) >= mover.radius + blocker.radius - 1e-9);
});

test('foundation: wall resolution cannot reintroduce overlap in a tight corridor', () => {
  for (const withGrid of [false, true]) {
    const world = createWorld({ seed: 11, bounds: { minX: -100, minY: -1, maxX: 100, maxY: 1 } });
    const mover = body('mover', 'player', 'player', { x: 0, y: 0 });
    const blocker = body('blocker', 'enemy', 'enemy', { x: -0.5, y: 0 });
    mover.radius = 1;
    blocker.radius = 1;
    addActor(world, mover);
    addActor(world, blocker);
    if (withGrid) {
      for (let i = 0; i < ACTOR_GRID_THRESHOLD; i++) {
        addActor(world, body(`filler_${i}`, 'enemy', 'enemy', { x: -90 + (i % 8) * 2, y: 0 }, 0));
      }
    }
    world.obstacles = [{ id: 'wall', minX: 2, maxX: 3, minY: -2, maxY: 2 }];

    const resolved = resolveMove(world, mover, { x: 1, y: 0 });
    assert.deepEqual(pushOutOfRect(resolved, mover.radius, 2, -2, 3, 2), resolved);
    assert.ok(
      Math.hypot(resolved.x - blocker.pos.x, resolved.y - blocker.pos.y) >= mover.radius + blocker.radius - 1e-7,
      `wall and actor constraints must both hold (grid=${withGrid}, position=${resolved.x},${resolved.y})`,
    );
  }
});

test('foundation: sequential large-scene moves keep the spatial hash current', () => {
  const world = createWorld({ seed: 11, bounds: { minX: -200, minY: -200, maxX: 200, maxY: 200 } });
  const first = body('first', 'enemy', 'enemy', { x: 100, y: 0 }, 0);
  const second = body('second', 'enemy', 'enemy', { x: 101, y: 0 }, 0);
  addActor(world, first);
  addActor(world, second);
  for (let i = 0; i < ACTOR_GRID_THRESHOLD; i++) {
    addActor(world, body(`filler_${i}`, 'enemy', 'enemy', {
      x: -150 + (i % 10) * 2,
      y: 100 + Math.floor(i / 10) * 2,
    }, 0));
  }

  moveActor(world, first, { x: 0, y: 0 });
  moveActor(world, second, { x: 0, y: 0 });
  assert.ok(
    Math.hypot(first.pos.x - second.pos.x, first.pos.y - second.pos.y) >= first.radius + second.radius - 1e-9,
    'the second move must see the first actor at its new position',
  );
});

test('foundation: summoned ground effects are floor zones, not rendered cubes', () => {
  const s = createField();
  const [id] = spawnSummons(s.world, s.defs, s.pipe, { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y }, s.boss.id, [
    { defId: 'acid_pool', count: 1, radius: 0.1, jitter: 0 },
  ]);
  const actor = s.world.actors.get(id)!;
  // Debug summons are also scene targets; the view must not draw them twice.
  s.targets.push(actor);
  const zone = groundZoneView(actor, s.defs);
  assert.ok(zone);
  assert.equal(zone.shape.shape, 'circle');
  assert.equal(zone.radius, 2.4);
  assert.deepEqual(zone.offset, actor.pos);
  const view = fieldView(s);
  assert.equal(view.actors.some((candidate) => candidate.id === id), false);
  assert.ok(view.zones.some((candidate) => candidate.offset?.x === actor.pos.x && candidate.offset.y === actor.pos.y && candidate.shape.shape === 'circle'));
  const isSpawnedGroundZone = (candidate: (typeof view.zones)[number]) =>
    candidate.offset?.x === actor.pos.x
    && candidate.offset.y === actor.pos.y
    && candidate.radius === 2.4
    && candidate.opacity === 0.22;
  assert.equal(view.zones.filter(isSpawnedGroundZone).length, 1, 'target-list and summon paths do not duplicate a cube/zone');
  actor.alive = false;
  actor.hp = 0;
  assert.equal(fieldView(s).zones.filter(isSpawnedGroundZone).length, 0, 'dead ground effect has no lingering miniature');
});

test('foundation: ground lifetimes are finite by default, infinite only when explicit, and removal is event-driven', () => {
  const s = createField();
  const events: CombatEvent[] = [];
  const resolve = s.pipe.resolveEvent;
  s.pipe.resolveEvent = (world, event) => {
    events.push(event);
    return resolve(world, event);
  };
  s.defs.actors.register({
    id: 'test_pool',
    kind: 'hazard',
    team: 'enemy',
    maxHp: 1,
    radius: 0.5,
    speed: 0,
    summonBehavior: { armMs: 100, pulseMs: 1000, effectRange: 1 },
  });
  const [id] = spawnSummons(s.world, s.defs, s.pipe, { x: 0, y: 0 }, s.boss.id, [
    { defId: 'test_pool', count: 1, offsets: [{ x: 0, y: 0 }] },
  ]);
  const [lavaId] = spawnSummons(s.world, s.defs, s.pipe, { x: 2, y: 0 }, s.boss.id, [
    { defId: 'lava_pool', count: 1, offsets: [{ x: 0, y: 0 }], infiniteLifetime: true },
  ]);
  const inst = s.world.summons!.byId.get(id)!;
  assert.equal(inst.expiresAtMs, s.world.timeMs + 100 + DEFAULT_GROUND_EFFECT_LIFETIME_MS);
  assert.equal(s.world.summons!.byId.get(lavaId)!.expiresAtMs, null, 'lava opts into fight-lifetime presence');

  s.world.timeMs = inst.expiresAtMs!;
  tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  assert.equal(s.world.summons!.byId.has(id), false);
  assert.equal(s.world.actors.has(id), false);
  assert.ok(events.some((event) => event.kind === 'summonRemove' && event.targetId === id && event.reason === 'expired'));

  s.world.timeMs += 100000;
  tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  assert.equal(s.world.summons!.byId.has(lavaId), true, 'explicit infinite lava does not expire on a timer');
  clearSummons(s.world, s.pipe, s.boss.id);
  assert.equal(s.world.summons!.byId.has(lavaId), false);
  assert.ok(events.some((event) => event.kind === 'summonRemove' && event.targetId === lavaId && event.reason === 'reset'));
});

test('foundation: old ground records without a timer receive the finite default', () => {
  const s = createField();
  s.defs.actors.register({
    id: 'old_pool',
    kind: 'hazard',
    team: 'enemy',
    maxHp: 1,
    radius: 0.5,
    speed: 0,
    summonBehavior: { armMs: 100, pulseMs: 1000 },
  });
  const [id] = spawnSummons(s.world, s.defs, s.pipe, { x: 0, y: 0 }, s.boss.id, [
    { defId: 'old_pool', count: 1, offsets: [{ x: 0, y: 0 }] },
  ]);
  s.defs.actors.register({
    id: 'legacy_infinite_pool',
    kind: 'hazard',
    team: 'enemy',
    maxHp: 1,
    radius: 0.5,
    speed: 0,
    summonBehavior: { armMs: 100, pulseMs: 1000, infiniteLifetime: true },
  });
  const [infiniteId] = spawnSummons(s.world, s.defs, s.pipe, { x: 2, y: 0 }, s.boss.id, [
    { defId: 'legacy_infinite_pool', count: 1, offsets: [{ x: 0, y: 0 }] },
  ]);
  const inst = s.world.summons!.byId.get(id)!;
  const infinite = s.world.summons!.byId.get(infiniteId)!;
  inst.expiresAtMs = null; // old save representation
  delete inst.infiniteLifetime; // old snapshots predate the per-instance marker
  infinite.expiresAtMs = null;
  delete infinite.infiniteLifetime;
  s.world.timeMs = inst.spawnedAtMs + 100 + DEFAULT_GROUND_EFFECT_LIFETIME_MS;
  tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  assert.equal(s.world.summons!.byId.has(id), false);
  assert.equal(s.world.summons!.byId.has(infiniteId), true, 'legacy explicit infinite opt-in remains infinite');
});

test('foundation: infinite lifetime is per spawn and survives save/load without making debug lava immortal', () => {
  const s = createField();
  const origin = { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y };
  const [ringId] = spawnSummons(s.world, s.defs, s.pipe, origin, s.boss.id, [
    { defId: 'lava_pool', count: 1, offsets: [{ x: 0, y: 0 }], infiniteLifetime: true },
  ]);
  const [ordinaryId] = spawnSummons(s.world, s.defs, s.pipe, origin, s.boss.id, [
    { defId: 'lava_pool', count: 1, offsets: [{ x: 4, y: 0 }] },
  ]);
  const ring = s.world.summons!.byId.get(ringId)!;
  const ordinary = s.world.summons!.byId.get(ordinaryId)!;
  assert.equal(ring.expiresAtMs, null);
  assert.equal(ring.infiniteLifetime, true);
  assert.equal(ordinary.infiniteLifetime, false);
  assert.equal(ordinary.expiresAtMs, s.world.timeMs + 600 + DEFAULT_GROUND_EFFECT_LIFETIME_MS);

  const restored = deserializeWorldState(serializeWorldState(s.world));
  assert.equal(restored.summons!.byId.get(ringId)!.infiniteLifetime, true);
  assert.equal(restored.summons!.byId.get(ordinaryId)!.infiniteLifetime, false);
  restored.timeMs = ordinary.expiresAtMs!;
  tickSummons(restored, s.defs, s.pipe, FIXED_STEP_MS);
  assert.equal(restored.summons!.byId.has(ringId), true, 'the explicitly infinite ring survives its fight timer');
  assert.equal(restored.summons!.byId.has(ordinaryId), false, 'ordinary/debug lava expires with the default lifetime');
});

test('foundation: debug lava uses the finite default rather than the ring exception', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'manual');
  const result = summonDebugActor(session, 'lava_pool');
  assert.equal(result.ok, true, result.reason);
  const instance = session.world.summons!.byId.get(result.id!)!;
  assert.equal(instance.infiniteLifetime, false);
  assert.notEqual(instance.expiresAtMs, null);
  session.world.timeMs = instance.expiresAtMs!;
  tickSummons(session.world, session.defs, session.pipe, FIXED_STEP_MS);
  assert.equal(session.world.summons!.byId.has(result.id!), false);
});

test('foundation: stationary, in-range, and rooted enemies still face the hero', () => {
  const world = createWorld({ seed: 4, bounds: { minX: -20, minY: -20, maxX: 20, maxY: 20 } });
  const enemy = body('enemy', 'enemy', 'enemy', { x: 0, y: 0 }, 0);
  const player = body('player', 'player', 'player', { x: 3, y: 0 }, 0);
  addActor(world, enemy);
  addActor(world, player);
  tickEnemyMovement(world, FIXED_STEP_MS);
  assert.deepEqual(enemy.facing, { x: 1, y: 0 }, 'zero speed does not suppress facing');

  player.pos = { x: 0.6, y: 0 };
  enemy.speed = 2;
  tickEnemyMovement(world, FIXED_STEP_MS);
  assert.deepEqual(enemy.facing, { x: 1, y: 0 }, 'in-range contact still faces the target');

  player.pos = { x: -3, y: 0 };
  enemy.facing = { x: 0, y: -1 };
  tickEnemyMovement(world, FIXED_STEP_MS, { canMove: () => false });
  assert.deepEqual(enemy.facing, { x: -1, y: 0 }, 'controller rooting does not freeze facing');
});

test('foundation: boss and hero auto-cast face their selected targets', () => {
  const s = createField();
  s.player.pos = { x: s.boss.pos.x + 4, y: s.boss.pos.y };
  s.boss.facing = { x: 0, y: -1 };
  tickBoss(s.world, s.ctl, FIXED_STEP_MS, s.pipe);
  assert.ok(Math.abs(s.boss.facing.x - 1) < 1e-9 && Math.abs(s.boss.facing.y) < 1e-9);

  const dummy = s.targets.find((target) => target !== s.boss)!;
  s.player.pos = { x: 0, y: 0 };
  dummy.pos = { x: 2, y: 0 };
  dummy.alive = true;
  dummy.hp = dummy.maxHp;
  s.player.facing = { x: 0, y: -1 };
  const accepted = autoCastSlash({
    world: s.world,
    defs: s.defs,
    pipe: s.pipe,
    player: s.player,
    attackCooldownMs: 0,
  }, dummy.id);
  assert.equal(accepted, true);
  assert.deepEqual(s.player.facing, { x: 1, y: 0 });
});

test('foundation: ground-zone deployables remain valid auto-attack targets', () => {
  const s = createField({ includeTestSites: false });
  const center = BOSS_COURT.center;
  s.player.pos = { ...center };
  s.boss.pos = { x: center.x + 12, y: center.y + 10 };
  s.fight.armed = true;
  const [id] = spawnSummons(s.world, s.defs, s.pipe, center, s.boss.id, [
    { defId: 'frost_totem', count: 1, offsets: [{ x: 1, y: 0 }] },
  ]);
  const totem = s.world.actors.get(id)!;
  const hp = totem.hp;
  stepField(s, []);
  assert.ok(totem.hp < hp, 'floor presentation must not remove the deployable from combat targeting');
});

test('foundation: repeated lethal events do not accumulate dead miniatures or resurrect actors', () => {
  const s = createField();
  const target = s.targets.find((actor) => actor !== s.boss)!;
  const actorCount = s.world.actors.size;
  const targetCount = s.targets.length;
  const startingHp = target.hp;
  const resolved = s.pipe.resolveEvent(s.world, damageEvent({
    sourceId: s.player.id,
    targetId: target.id,
    amount: target.maxHp * 2,
    damageType: 'pure',
  }));
  assert.ok(resolved.kind === 'damage' && resolved.dealt >= startingHp);
  assert.equal(target.alive, false);
  for (let i = 0; i < 3; i++) {
    const repeated = s.pipe.resolveEvent(s.world, damageEvent({
      sourceId: s.player.id,
      targetId: target.id,
      amount: target.maxHp * 2,
      damageType: 'pure',
    }));
    assert.equal(repeated.kind, 'noop', 'a dead target cannot be hit or revived again');
  }
  assert.equal(s.world.actors.size, actorCount);
  assert.equal(s.targets.length, targetCount);
  assert.equal(target.alive, false);
  assert.equal(fieldView(s).actors.some((actor) => actor.id === target.id && actor.alive), false);
});

test('foundation: assembly view rotates the model toward Actor.facing without mutating content', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'trial');
  const actor = createActor({ id: 'quad_preview', def: session.defs.actors.get('trial_quadruped')! });
  const neutral = assemblyViewParts(actor, session.defs, 0)!;
  assert.ok(Math.abs(neutral.find((part) => part.id === 'head')!.offset.y + 0.65) < 1e-9);
  actor.facing = { x: 1, y: 0 };
  const turned = assemblyViewParts(actor, session.defs, 0)!;
  const head = turned.find((part) => part.id === 'head')!;
  assert.ok(Math.abs(head.offset.x - 0.65) < 1e-9);
  assert.ok(Math.abs(head.offset.y) < 1e-9);
  assert.equal(session.defs.actors.get('trial_quadruped')!.assembly!.parts.find((part) => part.id === 'head')!.socketId, 'head_socket');
});
