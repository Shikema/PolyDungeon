// tests/unit/abilities.test.ts
// General data-driven ability runtime: activation, targeting, effects, cast lifecycle,
// cooldowns, cancellation, serialization and presentation cues. Pure Node — no DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createDefinitionSet,
  validateAbilityDef,
  type DefinitionSet,
} from '../../engine/core/definitions.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { damageEvent, statusApplyEvent, type CombatEvent } from '../../engine/core/events.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import {
  abilityCastView,
  abilityCooldownRemaining,
  requestAbility,
  requestAutoCast,
} from '../../engine/sim/abilities.js';
import {
  createSimulation,
  enqueueCommands,
  stepFixed,
  FIXED_STEP_MS,
  type Simulation,
} from '../../engine/sim/simulation.js';
import {
  addActor,
  createWorld,
  deserializeWorld,
  serializeWorld,
  type World,
} from '../../engine/sim/world.js';

function makeRuntime(): {
  defs: DefinitionSet;
  world: World;
  sim: Simulation;
  player: Actor;
  enemy: Actor;
  events: CombatEvent[];
} {
  const defs = createDefinitionSet();
  defs.statuses.register({ id: 'burning', kind: 'burn', durationMs: 1000 });
  defs.statuses.register({ id: 'stun', kind: 'stun', durationMs: 1000, modifiers: { speedMult: 0 } });
  defs.statuses.register({ id: 'haste', kind: 'buff', durationMs: 1000, modifiers: { speedMult: 1.3 } });
  defs.abilities.register({
    id: 'slash',
    damageType: 'physical',
    baseAmount: 10,
    cooldownMs: 1000,
    range: 5,
    targeting: 'nearestEnemy',
    animationId: 'slash',
    autoCast: true,
  });
  defs.abilities.register({
    id: 'heavy',
    damageType: 'magical',
    baseAmount: 7,
    castTimeMs: 100,
    cooldownMs: 500,
    range: 8,
    appliesStatusIds: ['burning'],
    animationId: 'heavy_cast',
  });
  defs.abilities.register({
    id: 'aoe',
    damageType: 'physical',
    baseAmount: 5,
    range: 10,
    areaRadius: 3,
    targeting: 'nearestEnemy',
  });
  defs.abilities.register({
    id: 'point_aoe',
    damageType: 'magical',
    baseAmount: 4,
    range: 10,
    areaRadius: 2,
    targeting: 'point',
  });
  defs.abilities.register({
    id: 'self_buff',
    damageType: 'pure',
    baseAmount: 0,
    targeting: 'self',
    appliesStatusIds: ['haste'],
  });
  defs.abilities.register({ id: 'execute', damageType: 'pure', baseAmount: 0, isExecution: true });
  defs.actors.register({
    id: 'hero',
    kind: 'player',
    team: 'player',
    maxHp: 100,
    radius: 1,
    speed: 5,
    abilityIds: ['slash', 'heavy', 'aoe', 'point_aoe', 'self_buff', 'execute'],
  });
  defs.actors.register({ id: 'enemy', kind: 'enemy', team: 'enemy', maxHp: 100, radius: 1, speed: 0 });
  defs.actors.register({ id: 'ally', kind: 'player', team: 'player', maxHp: 100, radius: 1, speed: 0 });

  const world = createWorld({ seed: 7, bounds: { minX: -100, minY: -100, maxX: 100, maxY: 100 } });
  const player = createActor({ id: 'player', def: defs.actors.get('hero'), pos: { x: 0, y: 0 } });
  const enemy = createActor({ id: 'enemy', def: defs.actors.get('enemy'), pos: { x: 2, y: 0 } });
  addActor(world, player);
  addActor(world, enemy);
  const pipeline = createCombatPipeline({ definitions: defs });
  const events: CombatEvent[] = [];
  const resolve = pipeline.resolveEvent;
  pipeline.resolveEvent = (w, event) => {
    events.push(event);
    return resolve(w, event);
  };
  const sim = createSimulation(world, pipeline);
  return { defs, world, sim, player, enemy, events };
}

function act(sim: Simulation, actions: Array<string | { abilityId: string; targetId?: string; targetPos?: { x: number; y: number } }>): void {
  enqueueCommands(sim, [{ actorId: 'player', moveX: 0, moveY: 0, actions }]);
  stepFixed(sim);
}

test('ability activation: queued action resolves damage, attribution and cooldown once', () => {
  const { sim, world, player, enemy, events } = makeRuntime();
  act(sim, ['slash']);
  assert.equal(enemy.hp, 90);
  assert.equal(sim.pendingActions.length, 0);
  assert.ok(events.some((e) => e.kind === 'damage' && e.abilityId === 'slash' && e.targetId === 'enemy'));
  assert.ok(abilityCooldownRemaining(player, 'slash', world.timeMs) > 0);

  act(sim, ['slash']);
  assert.equal(enemy.hp, 90, 'cooldown must reject a second immediate hit');
  for (let i = 0; i < 61; i++) stepFixed(sim);
  act(sim, ['slash']);
  assert.equal(enemy.hp, 80, 'ability becomes usable after its absolute-time cooldown');
});

test('a player without an actor definition cannot use an unbound shared ability', () => {
  const { defs, world, sim, player, enemy } = makeRuntime();
  defs.abilities.register({
    id: 'boss_only', damageType: 'physical', baseAmount: 50,
    range: 5, targeting: 'nearestEnemy', autoCast: true,
  });
  player.defId = 'missing_player_definition';
  const result = requestAbility(world, defs, sim.pipeline, player.id, {
    abilityId: 'boss_only', targetId: enemy.id, targetPool: [enemy.id],
  });
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /cannot use/);
  assert.equal(enemy.hp, 100);
  assert.equal(player.components.abilities, undefined);

  // A restored player must not inherit an enemy definition's allow-list when
  // its serialized defId points at that enemy definition.
  defs.actors.register({
    id: 'enemy_backed_player', kind: 'enemy', team: 'enemy', maxHp: 100,
    radius: 1, speed: 0, abilityIds: ['boss_only'],
  });
  player.defId = 'enemy_backed_player';
  const enemyBacked = requestAbility(world, defs, sim.pipeline, player.id, {
    abilityId: 'boss_only', targetId: enemy.id, targetPool: [enemy.id],
  });
  assert.equal(enemyBacked.accepted, false);
  assert.match(enemyBacked.reason ?? '', /cannot use/);
  assert.equal(enemy.hp, 100);
  assert.equal(player.components.abilities, undefined);
});

test('automatic casting requires an explicit passive autoCast definition', () => {
  const { defs, world, sim, player, enemy, events } = makeRuntime();
  const passive = requestAutoCast(world, defs, sim.pipeline, player.id, 'slash');
  assert.equal(passive.accepted, true);
  assert.equal(enemy.hp, 90);
  assert.ok(events.some((event) => event.kind === 'damage' && event.abilityId === 'slash'));

  const activeOnly = requestAutoCast(world, defs, sim.pipeline, player.id, 'heavy');
  assert.equal(activeOnly.accepted, false);
  assert.match(activeOnly.reason ?? '', /not configured for automatic casting/);
  assert.equal(player.components.abilities?.cast, undefined, 'rejected auto-cast does not start a cast');
});

test('queued explicit actions are snapshotted before the fixed step', () => {
  const { sim, enemy } = makeRuntime();
  const request = { abilityId: 'slash', targetId: 'enemy' };
  enqueueCommands(sim, [{ actorId: 'player', moveX: 0, moveY: 0, actions: [request] }]);
  request.targetId = 'missing';
  stepFixed(sim);
  assert.equal(enemy.hp, 90);
});

test('ability targeting: nearest, explicit range and invalid targets are validated', () => {
  const { defs, world, sim, player, enemy } = makeRuntime();
  const far = createActor({ id: 'far', def: defs.actors.get('enemy'), pos: { x: 30, y: 0 } });
  const ally = createActor({ id: 'ally', def: defs.actors.get('ally'), pos: { x: 1, y: 0 } });
  addActor(world, far);
  addActor(world, ally);

  const result = requestAbility(world, defs, sim.pipeline, player.id, { abilityId: 'slash', targetId: 'far' });
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /out of range/);
  assert.equal(far.hp, 100);
  assert.equal(player.components.abilities, undefined, 'rejected activation must not create cooldown state');

  const wrongTeam = requestAbility(world, defs, sim.pipeline, player.id, { abilityId: 'slash', targetId: 'ally' });
  assert.equal(wrongTeam.accepted, false);
  assert.equal(ally.hp, 100);
  assert.equal(enemy.hp, 100);

  const automatic = requestAbility(world, defs, sim.pipeline, player.id, 'slash');
  assert.equal(automatic.accepted, true);
  assert.equal(enemy.hp, 90, 'nearestEnemy ignores the ally and chooses the nearest enemy');
});

test('timed cast: roots movement, exposes animation progress, then applies damage and status', () => {
  const { sim, world, player, enemy } = makeRuntime();
  act(sim, ['heavy']);
  assert.equal(enemy.hp, 100);
  assert.ok(player.components.abilities?.cast);
  assert.equal(player.components.abilities.cast.animationId, 'heavy_cast');
  assert.equal(abilityCastView(player, world.timeMs)?.animationId, 'heavy_cast');
  assert.equal(abilityCastView(player, world.timeMs)?.progress, 0);

  const start = { ...player.pos };
  enqueueCommands(sim, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  for (let i = 0; i < 3; i++) stepFixed(sim);
  assert.deepEqual(player.pos, start, 'timed cast roots the caster');
  assert.equal(enemy.hp, 100);
  assert.ok((abilityCastView(player, world.timeMs)?.progress ?? 0) > 0);

  for (let i = 0; i < 4; i++) stepFixed(sim);
  assert.equal(enemy.hp, 93);
  assert.equal(player.components.abilities?.cast, undefined);
  assert.ok(enemy.components.statuses?.some((s) => s.statusId === 'burning'));
  assert.ok(abilityCooldownRemaining(player, 'heavy', world.timeMs) > 0);
});

test('ability state survives world JSON serialization and continues deterministically', () => {
  const a = makeRuntime();
  act(a.sim, ['heavy']);
  const snapshot = serializeWorld(a.world);
  const restoredWorld = deserializeWorld(snapshot);
  const restoredSim = createSimulation(restoredWorld, a.sim.pipeline);
  const restoredPlayer = restoredWorld.actors.get('player')!;
  assert.equal(restoredPlayer.components.abilities?.cast?.abilityId, 'heavy');
  assert.equal(
    restoredPlayer.components.abilities?.cooldowns.heavy,
    a.player.components.abilities?.cooldowns.heavy,
  );

  for (let i = 0; i < 8; i++) {
    stepFixed(a.sim);
    stepFixed(restoredSim);
  }
  assert.equal(JSON.stringify(serializeWorld(a.world)), JSON.stringify(serializeWorld(restoredWorld)));
  assert.equal(restoredWorld.actors.get('enemy')?.hp, 93);
});

test('AoE and ground targeting affect only valid targets in the area', () => {
  const { defs, world, sim, player, enemy } = makeRuntime();
  const second = createActor({ id: 'enemy_2', def: defs.actors.get('enemy'), pos: { x: 3, y: 0 } });
  const far = createActor({ id: 'far', def: defs.actors.get('enemy'), pos: { x: 20, y: 0 } });
  const ally = createActor({ id: 'ally', def: defs.actors.get('ally'), pos: { x: 2, y: 1 } });
  for (const actor of [second, far, ally]) addActor(world, actor);

  act(sim, ['aoe']);
  assert.equal(enemy.hp, 95);
  assert.equal(second.hp, 95);
  assert.equal(far.hp, 100);
  assert.equal(ally.hp, 100, 'nearestEnemy AoE must not hit allies');

  // Use a fresh runtime so the first ability's cooldown does not obscure point tests.
  const b = makeRuntime();
  const bSecond = createActor({ id: 'enemy_2', def: b.defs.actors.get('enemy'), pos: { x: 3, y: 0 } });
  addActor(b.world, bSecond);
  act(b.sim, [{ abilityId: 'point_aoe', targetPos: { x: 2, y: 0 } }]);
  assert.equal(b.enemy.hp, 96);
  assert.equal(bSecond.hp, 96);
  const missingPoint = requestAbility(b.world, b.defs, b.sim.pipeline, b.player.id, { abilityId: 'point_aoe' });
  assert.equal(missingPoint.accepted, false);
});

test('target pools constrain AoE and timed casts across JSON restore', () => {
  const a = makeRuntime();
  const second = createActor({ id: 'enemy_2', def: a.defs.actors.get('enemy'), pos: { x: 2.5, y: 0 } });
  addActor(a.world, second);
  const aoe = requestAbility(a.world, a.defs, a.sim.pipeline, a.player.id, {
    abilityId: 'aoe', targetPool: [a.enemy.id],
  });
  assert.equal(aoe.accepted, true);
  assert.equal(a.enemy.hp, 95);
  assert.equal(second.hp, 100, 'AoE victims outside the captured pool are excluded');

  const timed = requestAbility(a.world, a.defs, a.sim.pipeline, a.player.id, {
    abilityId: 'heavy', targetId: a.enemy.id, targetPool: [a.enemy.id],
  });
  assert.equal(timed.accepted, true);
  assert.deepEqual(timed.cast?.targetPool, [a.enemy.id]);
  const restoredWorld = deserializeWorld(serializeWorld(a.world));
  const restoredSim = createSimulation(restoredWorld, a.sim.pipeline);
  assert.deepEqual(
    restoredWorld.actors.get('player')?.components.abilities?.cast?.targetPool,
    [a.enemy.id],
  );
  for (let i = 0; i < 8; i += 1) {
    stepFixed(a.sim);
    stepFixed(restoredSim);
  }
  assert.equal(a.enemy.hp, 88);
  assert.equal(second.hp, 100);
  assert.equal(restoredWorld.actors.get('enemy')?.hp, 88);
  assert.equal(restoredWorld.actors.get('enemy_2')?.hp, 100);
  assert.equal(JSON.stringify(serializeWorld(a.world)), JSON.stringify(serializeWorld(restoredWorld)));

  const rejected = makeRuntime();
  assert.equal(requestAbility(rejected.world, rejected.defs, rejected.sim.pipeline, rejected.player.id, {
    abilityId: 'heavy', targetId: rejected.enemy.id, targetPool: [rejected.enemy.id],
  }).accepted, true);
  rejected.player.components.abilities!.cast!.targetPool = [];
  for (let i = 0; i < 8; i += 1) stepFixed(rejected.sim);
  assert.equal(rejected.enemy.hp, 100, 'a target leaving the captured pool cancels the timed hit');
});

test('self-centred AoE applies the scene pool to its victims', () => {
  const a = makeRuntime();
  a.defs.abilities.register({
    id: 'self_aoe', damageType: 'physical', baseAmount: 5,
    targeting: 'self', areaOrigin: 'caster', areaRadius: 3, autoCast: true,
  });
  a.defs.actors.get('hero').abilityIds!.push('self_aoe');
  const second = createActor({ id: 'enemy_2', def: a.defs.actors.get('enemy'), pos: { x: 1.5, y: 0 } });
  const outside = createActor({ id: 'enemy_outside', def: a.defs.actors.get('enemy'), pos: { x: 2.5, y: 0 } });
  addActor(a.world, second);
  addActor(a.world, outside);
  const result = requestAbility(a.world, a.defs, a.sim.pipeline, a.player.id, {
    abilityId: 'self_aoe', targetPool: [a.enemy.id],
  });
  assert.equal(result.accepted, true);
  assert.equal(a.enemy.hp, 95);
  assert.equal(second.hp, 100);
  assert.equal(outside.hp, 100);
});

test('self ability applies explicit status without inventing damage', () => {
  const { sim, player, events } = makeRuntime();
  act(sim, ['self_buff']);
  assert.ok(player.components.statuses?.some((s) => s.statusId === 'haste'));
  assert.equal(events.some((e) => e.kind === 'damage'), false);
});

test('stun cancels a timed cast without refunding its cooldown', () => {
  const { sim, world, player, enemy } = makeRuntime();
  act(sim, ['heavy']);
  sim.pipeline.resolveEvent(
    world,
    statusApplyEvent({ sourceId: 'debug', targetId: player.id, statusId: 'stun' }),
  );
  stepFixed(sim);
  assert.equal(player.components.abilities?.cast, undefined);
  assert.equal(enemy.hp, 100);
  assert.ok(abilityCooldownRemaining(player, 'heavy', world.timeMs) > 0);
  const retry = requestAbility(world, (sim.definitions)!, sim.pipeline, player.id, 'heavy');
  assert.equal(retry.accepted, false);
  assert.match(retry.reason ?? '', /stunned|cooldown/);
});

test('death cancels a timed cast before it can resolve', () => {
  const { sim, world, player, enemy } = makeRuntime();
  act(sim, ['heavy']);
  sim.pipeline.resolveEvent(
    world,
    damageEvent({ sourceId: 'debug', targetId: player.id, damageType: 'physical', amount: 1000 }),
  );
  stepFixed(sim);
  assert.equal(player.components.abilities?.cast, undefined);
  assert.equal(enemy.hp, 100);
});

test('execution abilities cannot bypass the explicit ExecuteEvent contract', () => {
  const { world, sim, player, enemy } = makeRuntime();
  const result = requestAbility(world, sim.definitions!, sim.pipeline, player.id, 'execute');
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /ExecuteEvent/);
  assert.equal(enemy.hp, 100);
  assert.equal(player.components.abilities, undefined);
});

test('ability definition validation covers timing, targeting and animation data', () => {
  const valid = {
    id: 'cast',
    damageType: 'physical',
    baseAmount: 1,
    castTimeMs: 100,
    cooldownMs: 500,
    range: 10,
    areaRadius: 2,
    targeting: 'point',
    requireLineOfSight: true,
    animationId: 'cast_animation',
    autoCast: true,
  } as const;
  assert.deepEqual(validateAbilityDef(valid), []);
  assert.ok(validateAbilityDef({ ...valid, autoCast: 'yes' }).some((e) => e.includes('autoCast')));
  assert.ok(validateAbilityDef({ ...valid, castTimeMs: -1 }).some((e) => e.includes('castTimeMs')));
  assert.ok(validateAbilityDef({ ...valid, range: Number.NaN }).some((e) => e.includes('range')));
  assert.ok(validateAbilityDef({ ...valid, areaRadius: -1 }).some((e) => e.includes('areaRadius')));
  assert.ok(validateAbilityDef({ ...valid, targeting: 'unknown' }).some((e) => e.includes('targeting')));
  assert.ok(validateAbilityDef({ ...valid, targeting: 'point', areaRadius: undefined }).some((e) => e.includes('areaRadius')));
  assert.ok(validateAbilityDef({ ...valid, animationId: '' }).some((e) => e.includes('animationId')));
});

test('fixed-step timing uses the same deterministic clock as other simulation systems', () => {
  const { sim, world } = makeRuntime();
  act(sim, ['heavy']);
  const cast = playerCast(sim);
  assert.ok(cast);
  const dueStep = Math.ceil((cast.completesAtMs - world.timeMs) / FIXED_STEP_MS) - 1;
  for (let i = 0; i < dueStep; i++) stepFixed(sim);
  assert.equal(world.actors.get('enemy')?.hp, 100);
  stepFixed(sim);
  assert.equal(world.actors.get('enemy')?.hp, 93);
});

function playerCast(sim: Simulation) {
  return sim.world.actors.get('player')?.components.abilities?.cast;
}
