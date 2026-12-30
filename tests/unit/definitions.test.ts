// tests/unit/definitions.test.ts
// Step 2 validation tests: definition shapes, cross-references, actor/world models,
// serialization round-trip. Pure Node.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createDefinitionSet,
  validateStatusDef,
  validateAbilityDef,
  validateActorDef,
  validateBossPatternDef,
  type ActorDef,
  type AbilityDef,
  type AiFollowUp,
  type BossPatternDef,
  type StatusDef,
} from '../../engine/core/definitions.js';
import { createActor, attach, detach, hasComponent, isAlive } from '../../engine/sim/actor.js';
import {
  createWorld,
  addActor,
  getActor,
  removeActor,
  actorCount,
  allocateSpawnId,
  serializeWorld,
  deserializeWorld,
} from '../../engine/sim/world.js';

// ---------------------------------------------------------------------------
// Individual validators
// ---------------------------------------------------------------------------

test('validateStatusDef: valid dot status passes; bad shapes fail clearly', () => {
  const ok: StatusDef = {
    id: 'poison',
    kind: 'poison',
    durationMs: 6000,
    tick: { everyMs: 1000, amount: 3, damageType: 'magical' },
  };
  assert.deepEqual(validateStatusDef(ok), []);

  assert.ok(validateStatusDef(null).length > 0);
  assert.ok(validateStatusDef({ id: '', kind: 'poison', durationMs: 1000 }).length > 0);
  assert.ok(validateStatusDef({ id: 'x', kind: 'poison', durationMs: 0 }).length > 0);
  assert.ok(validateStatusDef({ id: 'x', kind: 'poison', durationMs: 100 }).length === 0);
  const badTick = validateStatusDef({
    id: 'x',
    kind: 'burn',
    durationMs: 1000,
    tick: { everyMs: 0, amount: 1, damageType: 'fire' },
  });
  assert.ok(badTick.some((e) => e.includes('tick.damageType')) || badTick.some((e) => e.includes('tick.everyMs')));
  assert.ok(
    validateStatusDef({ id: 'x', kind: 'burn', durationMs: 1000, maxStacks: 0 }).some((e) => e.includes('maxStacks')),
  );
});

test('validateAbilityDef: execution is explicit; element must be a valid Element; status refs are ids', () => {
  const ok: AbilityDef = {
    id: 'slash',
    damageType: 'physical',
    baseAmount: 10,
    isExecution: false,
    appliesStatusIds: [],
  };
  assert.deepEqual(validateAbilityDef(ok), []);

  assert.ok(validateAbilityDef({ id: 'a', damageType: 'fire', baseAmount: 1 }).some((e) => e.includes('damageType')));
  assert.ok(validateAbilityDef({ id: 'a', damageType: 'physical', baseAmount: -1 }).length > 0);
  assert.ok(
    validateAbilityDef({ id: 'a', damageType: 'physical', baseAmount: 1, isExecution: 'yes' }).some((e) =>
      e.includes('isExecution'),
    ),
  );
  assert.ok(
    validateAbilityDef({ id: 'a', damageType: 'physical', baseAmount: 1, appliesStatusIds: [1] }).some((e) =>
      e.includes('appliesStatusIds'),
    ),
  );
  assert.ok(
    validateAbilityDef({ id: 'a', damageType: 'physical', baseAmount: 1, element: 'physical' }).some((e) =>
      e.includes('element'),
    ),
  );
});

test('validateActorDef: boss must declare an explicit PhaseId', () => {
  const bossOk: ActorDef = {
    id: 'ash_warden',
    kind: 'boss',
    team: 'enemy',
    maxHp: 500,
    radius: 24,
    speed: 40,
    phase: 'phase_1',
  };
  assert.deepEqual(validateActorDef(bossOk), []);

  const bossNoPhase: ActorDef = { ...bossOk, phase: undefined };
  assert.ok(validateActorDef(bossNoPhase).some((e) => e.includes('phase')));

  const badPhase = validateActorDef({ ...bossOk, phase: 'phase_9' });
  assert.ok(badPhase.some((e) => e.includes('phase')));

  const enemyOk = validateActorDef({
    id: 'raider',
    kind: 'enemy',
    team: 'enemy',
    maxHp: 30,
    radius: 10,
    speed: 60,
  });
  assert.deepEqual(enemyOk, []);

  // immunity list must be damage types, not elements
  const base = { id: 'x', kind: 'enemy', team: 'enemy', maxHp: 1, radius: 1, speed: 0 };
  const badImmune = validateActorDef({ ...base, immuneTo: ['fire'] });
  assert.ok(badImmune.some((e) => e.includes('immuneTo')));
  assert.deepEqual(validateActorDef({ ...base, immuneTo: ['magical'] }), []);
  assert.ok(validateActorDef({ id: 'x', kind: 'enemy', team: 'enemy', maxHp: 0, radius: 1, speed: 0 }).some((e) => e.includes('maxHp')));
});

test('validateBossPatternDef: phases explicit & non-empty; timings positive; zones shaped', () => {
  const ok: BossPatternDef = {
    id: 'warden_slam',
    phases: ['phase_1'],
    telegraphMs: 900,
    activeMs: 150,
    recoveryMs: 1200,
    dangerArea: { shape: 'circle', radius: 180 },
    safeSegments: [{ shape: 'aabb', w: 60, h: 200 }],
    execution: false,
  };
  assert.deepEqual(validateBossPatternDef(ok), []);

  assert.ok(validateBossPatternDef({ ...ok, phases: [] }).some((e) => e.includes('phases')));
  assert.ok(validateBossPatternDef({ ...ok, phases: ['phase_99'] }).some((e) => e.includes('phases')));
  assert.ok(validateBossPatternDef({ ...ok, telegraphMs: 0 }).some((e) => e.includes('telegraphMs')));
  assert.ok(validateBossPatternDef({ ...ok, activeMs: -1 }).some((e) => e.includes('activeMs')));
  assert.ok(validateBossPatternDef({ ...ok, recoveryMs: 0 }).some((e) => e.includes('recoveryMs')));
  assert.ok(validateBossPatternDef({ ...ok, dangerArea: { shape: 'nope' } }).some((e) => e.includes('dangerArea')));
  assert.ok(validateBossPatternDef({ ...ok, dangerArea: { shape: 'circle', radius: 0 } }).some((e) => e.includes('radius')));
  assert.ok(validateBossPatternDef({ ...ok, safeSegments: [{ shape: 'circle', radius: -2 }] }).some((e) => e.includes('safeSegments')));
  assert.ok(validateBossPatternDef({ ...ok, execution: 'maybe' }).some((e) => e.includes('execution')));
});

// ---------------------------------------------------------------------------
// Definition set + cross-references
// ---------------------------------------------------------------------------

test('definition set: cross-references resolve; missing refs are reported', () => {
  const defs = createDefinitionSet();

  defs.statuses.register({ id: 'poison', kind: 'poison', durationMs: 5000, tick: { everyMs: 1000, amount: 2, damageType: 'magical' } });
  defs.abilities.register({ id: 'venom_bite', damageType: 'physical', baseAmount: 6, appliesStatusIds: ['poison'] });
  defs.actors.register({
    id: 'spider',
    kind: 'enemy',
    team: 'enemy',
    maxHp: 20,
    radius: 8,
    speed: 70,
    abilityIds: ['venom_bite'],
  });
  defs.bossPatterns.register({
    id: 'spider_lunge',
    phases: ['phase_1'],
    telegraphMs: 800,
    activeMs: 120,
    recoveryMs: 900,
    dangerArea: { shape: 'circle', radius: 120 },
    abilityId: 'venom_bite',
  });

  assert.deepEqual(defs.validateReferences(), []);

  // A dangling reference must be reported, not silently accepted.
  defs.abilities.register({ id: 'bad_ability', damageType: 'magical', baseAmount: 1, appliesStatusIds: ['no_such_status'] });
  const errs = defs.validateReferences();
  assert.equal(errs.length, 1);
  assert.ok(errs[0].includes('bad_ability'));
  assert.ok(errs[0].includes('no_such_status'));
});

test('definition set: nested follow-up chains validate shapes and resolve every reference', () => {
  const pattern = (id: string, followUp?: AiFollowUp): BossPatternDef => ({
    id,
    phases: ['phase_1'],
    telegraphMs: 100,
    activeMs: 50,
    recoveryMs: 100,
    dangerArea: { shape: 'circle', radius: 10 },
    ...(followUp !== undefined ? { ai: { followUp } } : {}),
  });
  const defs = createDefinitionSet();
  defs.bossPatterns.register(pattern('first', {
    patternId: 'second',
    next: { patternId: 'third', onlyIfFrozen: true, ttlMs: 100 },
  }));
  defs.bossPatterns.register(pattern('second'));
  defs.bossPatterns.register(pattern('third'));
  assert.deepEqual(defs.validateReferences(), []);

  const invalid = validateBossPatternDef(pattern('invalid', {
    patternId: 'second',
    next: { patternId: 'third', ttlMs: 0 },
  }));
  assert.ok(invalid.some((error) => error.includes('next.ttlMs')));

  defs.bossPatterns.register(pattern('dangling', {
    patternId: 'second',
    next: { patternId: 'missing' },
  }));
  const errors = defs.validateReferences();
  assert.equal(errors.length, 1);
  assert.ok(errors[0].includes('dangling'));
  assert.ok(errors[0].includes('missing'));
});

// ---------------------------------------------------------------------------
// Actor model
// ---------------------------------------------------------------------------

test('createActor: state only, defaults, copy semantics', () => {
  const def: ActorDef = { id: 'raider', kind: 'enemy', team: 'enemy', maxHp: 30, radius: 10, speed: 60 };
  const a = createActor({ id: 'e1', def, pos: { x: 5, y: 6 } });
  assert.equal(a.id, 'e1');
  assert.equal(a.defId, 'raider');
  assert.equal(a.hp, 30);
  assert.equal(a.maxHp, 30);
  assert.equal(a.alive, true);
  assert.deepEqual(a.pos, { x: 5, y: 6 });
  assert.equal(a.phase, undefined);
  assert.deepEqual(a.components, {});
  assert.equal(isAlive(a), true);

  a.hp = 0;
  a.alive = false;
  assert.equal(isAlive(a), false);

  // default pos must not alias
  const b = createActor({ id: 'e2', def });
  assert.deepEqual(b.pos, { x: 0, y: 0 });
});

test('components: attach/detach/hasComponent, double-attach throws', () => {
  const def: ActorDef = { id: 'raider', kind: 'enemy', team: 'enemy', maxHp: 30, radius: 10, speed: 60 };
  const a = createActor({ id: 'e1', def });

  attach(a, 'statuses', []);
  assert.equal(hasComponent(a, 'statuses'), true);
  assert.throws(() => attach(a, 'statuses', []), /already present/);

  attach(a, 'minion', { ownerId: 'boss', defId: 'imp' });
  assert.deepEqual(a.components.minion, { ownerId: 'boss', defId: 'imp' });

  detach(a, 'statuses');
  assert.equal(hasComponent(a, 'statuses'), false);
  assert.equal(hasComponent(a, 'minion'), true);
});

test('boss actor carries explicit phase; non-boss does not require one', () => {
  const bossDef: ActorDef = {
    id: 'warden',
    kind: 'boss',
    team: 'enemy',
    maxHp: 400,
    radius: 24,
    speed: 40,
    phase: 'phase_2',
  };
  const boss = createActor({ id: 'boss1', def: bossDef });
  assert.equal(boss.phase, 'phase_2');
});

// ---------------------------------------------------------------------------
// World model
// ---------------------------------------------------------------------------

test('world: add/get/remove/count, duplicate id throws', () => {
  const world = createWorld({ seed: 42 });
  assert.equal(world.tick, 0);
  assert.equal(world.timeMs, 0);
  assert.equal(actorCount(world), 0);

  const def: ActorDef = { id: 'raider', kind: 'enemy', team: 'enemy', maxHp: 30, radius: 10, speed: 60 };
  const a = createActor({ id: 'e1', def });
  addActor(world, a);
  assert.equal(actorCount(world), 1);
  assert.equal(getActor(world, 'e1'), a);
  assert.throws(() => addActor(world, a), /duplicate actor id/);
  assert.throws(() => getActor(world, 'nope'), /missing/);

  removeActor(world, 'e1');
  assert.equal(actorCount(world), 0);
});

test('world: spawn ids are deterministic and monotonic', () => {
  const w1 = createWorld({ seed: 1 });
  assert.equal(allocateSpawnId(w1, 'minion'), 'minion_0');
  assert.equal(allocateSpawnId(w1, 'minion'), 'minion_1');
  assert.equal(allocateSpawnId(w1, 'hazard'), 'hazard_2');

  const w2 = createWorld({ seed: 1 });
  assert.equal(allocateSpawnId(w2, 'minion'), 'minion_0');
});

test('world serialization: round-trip preserves actors, rng progress, and tick', () => {
  const world = createWorld({ seed: 7 });
  const def: ActorDef = { id: 'raider', kind: 'enemy', team: 'enemy', maxHp: 30, radius: 10, speed: 60 };
  const a = createActor({ id: 'e1', def, pos: { x: 1, y: 2 } });
  a.hp = 17;
  addActor(world, a);
  world.tick = 12;
  world.timeMs = 200;
  world.rng.next();
  world.rng.next();
  world.nextSpawnIndex = 3;

  const snap = serializeWorld(world);
  const restored = deserializeWorld(snap);

  assert.equal(restored.tick, 12);
  assert.equal(restored.timeMs, 200);
  assert.equal(restored.nextSpawnIndex, 3);
  const ra = getActor(restored, 'e1');
  assert.equal(ra.hp, 17);
  assert.deepEqual(ra.pos, { x: 1, y: 2 });

  // RNG continues the same sequence on both sides
  assert.equal(world.rng.next(), restored.rng.next());
  assert.equal(world.rng.next(), restored.rng.next());

  // Restored world is independent of the serialized snapshot (no aliasing)
  ra.pos.x = 999;
  assert.notEqual((snap.actors[0] as { pos: { x: number } }).pos.x, 999);
});
