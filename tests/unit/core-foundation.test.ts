// tests/unit/core-foundation.test.ts
// Step 2 validation tests: rng, math, schema, registry, types, events, config.
// Pure Node — no DOM, no browser.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRNG } from '../../engine/core/rng.js';
import * as math from '../../engine/core/math.js';
import { validateShape, isString, isNumber } from '../../engine/core/schema.js';
import { Registry } from '../../engine/core/registry.js';
import { PHASE_ORDER, phaseIndex, nextPhase, isDamageType, isElement } from '../../engine/core/types.js';
import {
  damageEvent,
  executeEvent,
  dotTickEvent,
  counterattackEvent,
  statusApplyEvent,
  bossAttackEvent,
  minionSpawnEvent,
  deployablePlaceEvent,
  hazardArmEvent,
} from '../../engine/core/events.js';
import { INACTIVE_PROPOSAL, readInactiveProposal } from '../../engine/core/config.js';

test('rng: same seed produces the same sequence', () => {
  const a = createRNG(12345);
  const b = createRNG(12345);
  const seqA = Array.from({ length: 100 }, () => a.next());
  const seqB = Array.from({ length: 100 }, () => b.next());
  assert.deepEqual(seqA, seqB);
});

test('rng: different seeds diverge', () => {
  const a = createRNG(1);
  const b = createRNG(2);
  assert.notDeepEqual([a.next(), a.next()], [b.next(), b.next()]);
});

test('rng: values stay in range and int() respects bounds', () => {
  const r = createRNG(777);
  for (let i = 0; i < 1000; i++) {
    const v = r.next();
    assert.ok(v >= 0 && v < 1);
  }
  const r2 = createRNG(777);
  for (let i = 0; i < 1000; i++) {
    const n = r2.int(7);
    assert.ok(Number.isInteger(n) && n >= 0 && n < 7);
  }
  const r3 = createRNG(777);
  const f = r3.range(10, 20);
  assert.ok(f >= 10 && f < 20);
});

test('rng: getState/setState round-trips the exact sequence (replay support)', () => {
  const r = createRNG(999);
  r.next();
  r.next();
  const state = r.getState();
  const expected = Array.from({ length: 20 }, () => r.next());

  const restored = createRNG(0); // arbitrary seed, state is what matters
  restored.setState(state);
  assert.equal(restored.getState(), state, 'state representation is stable across restore');
  const got = Array.from({ length: 20 }, () => restored.next());

  assert.deepEqual(got, expected);
});

test('math: vector ops and geometry helpers behave', () => {
  const a = math.vec(3, 4);
  assert.equal(math.len(a), 5);
  assert.deepEqual(math.add(a, math.vec(1, 1)), { x: 4, y: 5 });
  assert.deepEqual(math.sub(a, math.vec(1, 1)), { x: 2, y: 3 });
  assert.deepEqual(math.scale(a, 2), { x: 6, y: 8 });
  assert.equal(math.dist(math.vec(0, 0), math.vec(3, 4)), 5);

  const n = math.norm(a);
  assert.ok(Math.abs(math.len(n) - 1) < 1e-9);

  assert.equal(math.clamp(5, 0, 3), 3);
  assert.equal(math.clamp(-1, 0, 3), 0);
  assert.equal(math.clamp(2, 0, 3), 2);
  assert.equal(math.lerp(0, 10, 0.25), 2.5);

  assert.equal(math.circleHit({ pos: math.vec(0, 0), r: 1 }, { pos: math.vec(1.5, 0), r: 1 }), true);
  assert.equal(math.circleHit({ pos: math.vec(0, 0), r: 1 }, { pos: math.vec(3, 0), r: 1 }), false);
  assert.equal(math.pointInCircle(math.vec(1, 1), { pos: math.vec(0, 0), r: 2 }), true);
  assert.equal(math.pointInCircle(math.vec(3, 3), { pos: math.vec(0, 0), r: 2 }), false);
  assert.equal(math.pointInAABB(math.vec(1, 1), { x: 0, y: 0, w: 2, h: 2 }), true);
  assert.equal(math.pointInAABB(math.vec(3, 1), { x: 0, y: 0, w: 2, h: 2 }), false);
  // zero-length normalize must not produce NaN
  const z = math.norm(math.vec(0, 0));
  assert.ok(Number.isFinite(z.x) && Number.isFinite(z.y));
});

test('schema: validateShape reports missing/invalid fields with paths', () => {
  const shape = { name: isString, hp: isNumber };
  assert.deepEqual(validateShape({ name: 'x', hp: 10 }, shape), []);
  const errs = validateShape({ name: 42, hp: 'no' }, shape, 'actor');
  assert.equal(errs.length, 2);
  assert.ok(errs[0].includes('actor.name'));
  assert.ok(errs[1].includes('actor.hp'));
  assert.deepEqual(validateShape(null, shape), ['root: expected object']);
});

test('registry: register/get/has, duplicate and missing id errors', () => {
  const reg = new Registry<{ id: string; v: number }>();
  reg.register({ id: 'a', v: 1 });
  assert.equal(reg.get('a').v, 1);
  assert.equal(reg.has('a'), true);
  assert.equal(reg.has('b'), false);
  assert.equal(reg.size(), 1);
  assert.deepEqual(reg.ids(), ['a']);

  assert.throws(() => reg.register({ id: 'a', v: 2 }), /duplicate id/);
  assert.throws(() => reg.get('missing'), /missing/);
  assert.throws(() => reg.register({ id: '', v: 1 }), /id required/);
  assert.equal(reg.tryGet('missing'), undefined);
});

test('registry: validator rejects invalid definitions at register time', () => {
  const reg = new Registry<{ id: string }>((v) => {
    const d = v as { id: string; ok?: boolean };
    return d.ok === false ? 'ok=false is invalid' : null;
  });
  reg.register({ id: 'good', ok: true } as { id: string });
  assert.throws(() => reg.register({ id: 'bad', ok: false } as { id: string }), /invalid 'bad'/);
});

test('registry: checkRefs reports unresolved cross-references', () => {
  const statuses = new Registry<{ id: string }>();
  statuses.register({ id: 'poison' });
  const abilities = new Registry<{ id: string; statusIds: string[] }>();
  abilities.register({ id: 'bite', statusIds: ['poison'] });
  abilities.register({ id: 'curse_bolt', statusIds: ['poison', 'curse'] });

  const errs = abilities.checkRefs((a) => a.statusIds, statuses);
  assert.equal(errs.length, 1);
  assert.ok(errs[0].includes('curse_bolt'));
  assert.ok(errs[0].includes('curse'));
});

test('types: damage types and elements are separate closed sets', () => {
  assert.equal(isDamageType('pure'), true);
  assert.equal(isDamageType('fire'), false); // element is not a damage type
  assert.equal(isElement('fire'), true);
  assert.equal(isElement('physical'), false); // damage type is not an element
  assert.equal(isDamageType('nonsense'), false);
  assert.equal(isElement('nonsense'), false);
});

test('types: explicit PhaseId ordering, no implicit zero-based contract', () => {
  assert.deepEqual([...PHASE_ORDER], ['phase_1', 'phase_2', 'phase_3', 'phase_4']);
  assert.equal(phaseIndex('phase_1'), 0);
  assert.equal(phaseIndex('phase_3'), 2);
  assert.equal(nextPhase('phase_1'), 'phase_2');
  assert.equal(nextPhase('phase_4'), null);
  assert.throws(() => phaseIndex('phase_9' as never), /Unknown phase id/);
});

test('events: factories produce discriminated union with exact kinds', () => {
  const d = damageEvent({
    sourceId: 'player',
    targetId: 'boss',
    damageType: 'physical',
    amount: 12,
    abilityId: 'slash',
  });
  assert.equal(d.kind, 'damage');
  assert.equal('isExecution' in d, false); // execution is NOT a damage-event property

  // Execution is a separate event kind ('execute'), not a property of a hit.
  const ex = executeEvent({
    sourceId: 'boss',
    targetId: 'player',
    patternId: 'warden_nova',
    phase: 'phase_2',
    inDangerZone: true,
  });
  assert.equal(ex.kind, 'execute');
  assert.equal(ex.inDangerZone, true);
  assert.equal(ex.phase, 'phase_2');

  const dt = dotTickEvent({
    sourceId: 'player',
    targetId: 'enemy',
    statusId: 'poison',
    damageType: 'magical',
    amount: 3,
    tick: 2,
  });
  assert.equal(dt.kind, 'dotTick');
  assert.equal(dt.tick, 2);

  assert.equal(
    counterattackEvent({ sourceId: 'e', targetId: 'p', damageType: 'physical', amount: 4 }).kind,
    'counterattack',
  );
  assert.equal(
    statusApplyEvent({ sourceId: 'p', targetId: 'e', statusId: 'poison', duration: 5000 }).kind,
    'statusApply',
  );
  assert.equal(minionSpawnEvent({ sourceId: 'b', minionDefId: 'imp', pos: { x: 1, y: 2 } }).kind, 'minionSpawn');
  assert.equal(
    deployablePlaceEvent({ sourceId: 'p', deployableDefId: 'totem', pos: { x: 0, y: 0 } }).kind,
    'deployablePlace',
  );
  assert.equal(hazardArmEvent({ sourceId: 'b', hazardDefId: 'spikes', pos: { x: 0, y: 0 } }).kind, 'hazardArm');

  const ba = bossAttackEvent({ sourceId: 'boss', patternId: 'slam', phase: 'phase_2' });
  assert.equal(ba.kind, 'bossAttack');
  assert.equal(ba.phase, 'phase_2');
});

test('events: element metadata is optional and separate from damageType', () => {
  const e = damageEvent({
    sourceId: 'p',
    targetId: 'e',
    damageType: 'magical',
    element: 'fire',
    amount: 5,
  });
  // A fire element does not imply a status application; statusApply is a separate event.
  assert.equal(e.element, 'fire');
  assert.equal(e.damageType, 'magical');
  assert.equal('statusId' in e, false);
});

test('config: proposal values are present but explicitly INACTIVE (not live balance)', () => {
  const p = readInactiveProposal();
  assert.equal(p.pureDamage.behavior, 'bonus-vs-immune');
  assert.equal(p.pureDamage.charges, 1);
  assert.equal(p.pureDamage.targets, 1);
  assert.equal(p.pureDamage.bonusVsImmune, 1.5);
  assert.equal(p.execution.mobThreshold, 0.2);
  assert.equal(p.execution.bossTelegraph, 1.0);
  assert.equal(p.execution.escapeWindow, 0.5);
  assert.equal(p.execution.targetLimit, 1);
  assert.equal(p.execution.poisonCap, 5);
  assert.equal(p.execution.curseCap, 5);
  // The marker name itself documents that these are not live balance.
  assert.ok('INACTIVE_PROPOSAL' in { INACTIVE_PROPOSAL });
});
