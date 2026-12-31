// tests/unit/status.test.ts
// Step 6.1 — status effects layer tests (pure Node, no DOM):
//  - explicit application (element never auto-applies), explicit removal (cleanse);
//  - stack caps from the definition only (no implicit live caps);
//  - DoT ticks flow through the same dotTick event path and scale with stacks;
//  - numeric modifiers: slow / stun (speed), vulnerability (damage taken),
//    weakness (damage dealt), multiplicatively combined, not multiplied by stacks;
//  - pure damage ignores modifiers; modifiers apply to ordinary damage paths;
//  - timers expire deterministically; expiry restores the modifier baseline;
//  - serialization replays statuses with modifiers unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDefinitionSet, type DefinitionSet } from '../../engine/core/definitions.js';
import { createCombatPipeline, collectDotTicks, commitStatusTimers } from '../../engine/core/combat.js';
import {
  statusApplyEvent,
  statusRemoveEvent,
  damageEvent,
  dotTickEvent,
  counterattackEvent,
} from '../../engine/core/events.js';
import { effectiveModifiers, speedMultiplier, damageTakenMultiplier, damageDealtMultiplier } from '../../engine/core/status.js';
import { createWorld, addActor, getActor, serializeWorld, deserializeWorld } from '../../engine/sim/world.js';
import { createActor } from '../../engine/sim/actor.js';
import { createSimulation, stepFixed, enqueueCommands, FIXED_STEP_MS } from '../../engine/sim/simulation.js';

function makeWorld(): {
  defs: DefinitionSet;
  world: ReturnType<typeof createWorld>;
  pipe: ReturnType<typeof createCombatPipeline>;
  player: ReturnType<typeof createActor>;
  dummy: ReturnType<typeof createActor>;
} {
  const defs = createDefinitionSet();
  defs.statuses.register({ id: 'slow', kind: 'slow', durationMs: 2000, modifiers: { speedMult: 0.5 } });
  defs.statuses.register({ id: 'stun', kind: 'stun', durationMs: 1000, modifiers: { speedMult: 0 } });
  defs.statuses.register({ id: 'vulnerable', kind: 'vulnerable', durationMs: 3000, modifiers: { damageTakenMult: 1.25 } });
  defs.statuses.register({ id: 'weakened', kind: 'weakened', durationMs: 3000, modifiers: { damageDealtMult: 0.8 } });
  defs.statuses.register({
    id: 'poison',
    kind: 'poison',
    durationMs: 4000,
    tick: { everyMs: 1000, amount: 2, damageType: 'magical' },
  });
  defs.statuses.register({ id: 'bleed', kind: 'bleed', durationMs: 5000, maxStacks: 3, tick: { everyMs: 500, amount: 1, damageType: 'physical' } });

  const world = createWorld({ seed: 5, bounds: { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 } });
  const player = createActor({
    id: 'player',
    def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 10, speed: 100 },
    pos: { x: 0, y: 0 },
  });
  const dummy = createActor({
    id: 'dummy',
    def: { id: 'dummy', kind: 'enemy', team: 'enemy', maxHp: 100, radius: 10, speed: 0 },
    pos: { x: 0, y: 300 }, // off the movement line (y axis), does not block the walk test
  });
  addActor(world, player);
  addActor(world, dummy);
  const pipe = createCombatPipeline({ definitions: defs });
  return { defs, world, pipe, player, dummy };
}

test('status: apply → explicit instance with duration and modifiers folded; remove cleanses', () => {
  const { world, pipe } = makeWorld();
  const apply = pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' })) as { applied: boolean };
  assert.equal(apply.applied, true);
  const dummy = getActor(world, 'dummy');
  assert.equal(dummy.components.statuses!.length, 1);
  assert.equal(dummy.components.statuses![0].modifiers!.speedMult, 0.5);
  assert.equal(speedMultiplier(dummy), 0.5);

  const rem = pipe.resolveEvent(world, statusRemoveEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' })) as { removed: boolean };
  assert.equal(rem.removed, true);
  assert.equal(dummy.components.statuses!.length, 0);
  assert.equal(speedMultiplier(dummy), 1);

  // removing a non-active status is a no-op result
  const again = pipe.resolveEvent(world, statusRemoveEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' })) as { removed: boolean };
  assert.equal(again.removed, false);
});

test('status: slow halves movement speed; stun (speedMult 0) stops movement entirely', () => {
  const { world, pipe } = makeWorld();
  const sim = createSimulation(world, pipe);

  // baseline: 100 px/s (moving -x, clear of the dummy)
  enqueueCommands(sim, [{ actorId: 'player', moveX: -1, moveY: 0 }]);
  for (let i = 0; i < 60; i++) stepFixed(sim);
  const p = getActor(world, 'player');
  const baseline = -p.pos.x;
  assert.ok(Math.abs(baseline - 100) < 1e-6, `baseline should be 100, got ${baseline}`);

  // slowed: +50 px over the next second
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'dummy', targetId: 'player', statusId: 'slow' }));
  for (let i = 0; i < 60; i++) stepFixed(sim);
  const afterSlow = -p.pos.x - baseline;
  assert.ok(Math.abs(afterSlow - 50) < 1e-6, `slow should halve speed, moved ${afterSlow}`);

  // stunned: no movement at all
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'dummy', targetId: 'player', statusId: 'stun' }));
  const beforeStun = p.pos.x;
  for (let i = 0; i < 30; i++) stepFixed(sim);
  assert.ok(Math.abs(p.pos.x - beforeStun) < 1e-9, 'stun must stop movement');
});

test('status: modifiers combine multiplicatively across statuses; stacks do not multiply modifiers', () => {
  const { world, pipe } = makeWorld();
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' }));
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'vulnerable' }));
  const dummy = getActor(world, 'dummy');
  assert.equal(speedMultiplier(dummy), 0.5);
  assert.equal(damageTakenMultiplier(dummy), 1.25);
  assert.equal(effectiveModifiers(dummy).damageDealtMult, 1);

  // Re-applying 'slow' adds a stack — modifier must NOT stack (still 0.5)
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' }));
  assert.equal(dummy.components.statuses!.find((s) => s.statusId === 'slow')!.stacks, 2);
  assert.equal(speedMultiplier(dummy), 0.5);
});

test('status: vulnerability raises incoming damage; weakness lowers outgoing damage', () => {
  const { world, pipe } = makeWorld();
  // baseline hit: dummy takes 10
  let r = pipe.resolveEvent(world, damageEvent({ sourceId: 'player', targetId: 'dummy', damageType: 'physical', amount: 10 })) as { dealt: number };
  assert.equal(r.dealt, 10);
  getActor(world, 'dummy').hp = 100;

  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'vulnerable' }));
  r = pipe.resolveEvent(world, damageEvent({ sourceId: 'player', targetId: 'dummy', damageType: 'physical', amount: 10 })) as { dealt: number };
  assert.equal(r.dealt, 12.5, 'vulnerable target takes 25% more');

  // weakened source deals 20% less
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'dummy', targetId: 'player', statusId: 'weakened' }));
  r = pipe.resolveEvent(world, damageEvent({ sourceId: 'player', targetId: 'dummy', damageType: 'physical', amount: 10 })) as { dealt: number };
  assert.equal(r.dealt, 10, '10 * 1.25 (taken) * 0.8 (dealt) = 10');
});

test('status: modifiers apply to dotTick and counterattack paths as well', () => {
  const { world, pipe } = makeWorld();
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'vulnerable' }));
  const t = pipe.resolveEvent(world, dotTickEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'poison', damageType: 'magical', amount: 4, tick: 1 })) as { dealt: number };
  assert.equal(t.dealt, 5, 'dot tick 4 * 1.25 = 5');
  const c = pipe.resolveEvent(world, counterattackEvent({ sourceId: 'player', targetId: 'dummy', damageType: 'physical', amount: 8 })) as { dealt: number };
  assert.equal(c.dealt, 10, 'counterattack 8 * 1.25 = 10');
});

test('status: pure damage ignores damage modifiers (exempt from mitigation effects)', () => {
  const { world, pipe } = makeWorld();
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'vulnerable' }));
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'dummy', targetId: 'player', statusId: 'weakened' }));
  const r = pipe.resolveEvent(world, damageEvent({ sourceId: 'player', targetId: 'dummy', damageType: 'pure', amount: 10 })) as { dealt: number };
  assert.equal(r.dealt, 10, 'pure is not modified by statuses');
});

test('status: DoT ticks scale with stacks; cap from the definition still holds', () => {
  const { world, pipe } = makeWorld();
  const ev = statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'bleed' });
  pipe.resolveEvent(world, ev);
  pipe.resolveEvent(world, ev); // 2 stacks
  pipe.resolveEvent(world, ev); // 3 stacks (maxStacks)
  const fourth = pipe.resolveEvent(world, ev) as { applied: boolean };
  assert.equal(fourth.applied, false, 'maxStacks=3 honored');

  const dummy = getActor(world, 'dummy');
  const ticks = collectDotTicks(dummy, 500);
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].amount, 3, '1 per stack × 3 stacks');
  assert.equal(ticks[0].damageType, 'physical');
});

test('status: expiry is deterministic and restores the modifier baseline', () => {
  const { world, pipe } = makeWorld();
  const sim = createSimulation(world, pipe);
  const dummy = getActor(world, 'dummy');
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' }));
  assert.equal(speedMultiplier(dummy), 0.5);

  // 'slow' lasts 2000ms → after that, modifier is gone.
  for (let i = 0; i < Math.ceil(2000 / FIXED_STEP_MS) + 2; i++) stepFixed(sim);
  assert.equal(dummy.components.statuses![0].remainingMs, 0);
  assert.equal(speedMultiplier(dummy), 1);
});

test('status: explicit stack counts are applied and checked against the cap', () => {
  const { world, pipe, dummy } = makeWorld();
  const event = statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'bleed', stacks: 2 });
  const first = pipe.resolveEvent(world, event) as { applied: boolean };
  assert.equal(first.applied, true);
  assert.equal(dummy.components.statuses![0].stacks, 2);

  const second = pipe.resolveEvent(world, event) as { applied: boolean };
  assert.equal(second.applied, false, 'a two-stack application cannot exceed maxStacks=3');
  assert.equal(dummy.components.statuses![0].stacks, 2, 'a rejected application is a no-op');
});

test('status: an expired instance starts a fresh stack buildup instead of inheriting it', () => {
  const { world, pipe, dummy } = makeWorld();
  const event = statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' });
  pipe.resolveEvent(world, event);
  commitStatusTimers(dummy, 2000);
  assert.equal(dummy.components.statuses![0].remainingMs, 0);

  pipe.resolveEvent(world, event);
  const status = dummy.components.statuses![0];
  assert.equal(status.remainingMs, 2000, 'the new application receives a full duration');
  assert.equal(status.stacks, 1, 'expired stacks are not carried into the new application');
  assert.equal(speedMultiplier(dummy), 0.5);
});

test('status: serialization round-trip preserves statuses with stacked fields and modifiers', () => {
  const { world, pipe } = makeWorld();
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'slow' }));
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'poison' }));
  const snap = serializeWorld(world);
  const restored = deserializeWorld(snap);
  const d2 = getActor(restored, 'dummy');
  assert.equal(d2.components.statuses!.length, 2);
  const slow = d2.components.statuses!.find((s) => s.statusId === 'slow')!;
  assert.equal(slow.modifiers!.speedMult, 0.5);
  const poison = d2.components.statuses!.find((s) => s.statusId === 'poison')!;
  assert.equal(poison.tickAmount, 2);
  assert.equal(speedMultiplier(d2), 0.5);

  // and the restored world behaves the same
  const pipe2 = createCombatPipeline({ definitions: { ...makeWorld().defs } as DefinitionSet });
  const hit = pipe2.resolveEvent(restored, damageEvent({ sourceId: 'player', targetId: 'dummy', damageType: 'physical', amount: 10 })) as { dealt: number };
  assert.equal(hit.dealt, 10);
});

test('status: collectDotTicks/commitStatusTimers stay pure-read vs timer-commit separated', () => {
  const { world, pipe } = makeWorld();
  const dummy = getActor(world, 'dummy');
  pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'dummy', statusId: 'poison' }));
  const before = JSON.stringify(dummy.components.statuses);
  const ticks = collectDotTicks(dummy, 1500);
  assert.equal(ticks.length, 1);
  assert.equal(JSON.stringify(dummy.components.statuses), before, 'collect is a pure read');
  commitStatusTimers(dummy, 1500);
  assert.equal(dummy.components.statuses![0].tickIndex, 1);
  assert.equal(dummy.components.statuses![0].remainingMs, 2500);
});

// ---------------------------------------------------------------------------
// Stack-proportional slow + freeze-into-stun.
// ---------------------------------------------------------------------------

test('status: perStack slow is PROPORTIONAL to stacks — 1 → 0.85, 2 → 0.70, 3 → 0.55; capped at 0', () => {
  const defs = createDefinitionSet();
  defs.statuses.register({ id: 'chill', kind: 'slow', durationMs: 5000, modifiers: { speedMult: 0.85 }, perStack: true });
  const world = createWorld({ seed: 7, bounds: { minX: -100, minY: -100, maxX: 100, maxY: 100 } });
  const p = createActor({ id: 'p', def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 1, speed: 10 }, pos: { x: 0, y: 0 } });
  addActor(world, p);
  const pipe = createCombatPipeline({ definitions: defs });

  const apply = () => pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'x', targetId: 'p', statusId: 'chill' }));
  apply();
  assert.ok(Math.abs(speedMultiplier(p) - 0.85) < 1e-9);
  apply();
  assert.ok(Math.abs(speedMultiplier(p) - 0.70) < 1e-9);
  apply();
  assert.ok(Math.abs(speedMultiplier(p) - 0.55) < 1e-9);
  // Deep stacks clamp at 0 (never negative).
  for (let i = 0; i < 30; i++) apply();
  assert.equal(speedMultiplier(p), 0);
});

test('status: reaching stunAtStacks consumes the buildup and applies the freeze status (full stun)', () => {
  const defs = createDefinitionSet();
  defs.statuses.register({
    id: 'chill', kind: 'slow', durationMs: 5000, modifiers: { speedMult: 0.85 }, perStack: true,
    stunAtStacks: 3, freezeStatusId: 'frozen',
  });
  defs.statuses.register({ id: 'frozen', kind: 'stun', durationMs: 1000, modifiers: { speedMult: 0 } });
  const world = createWorld({ seed: 7, bounds: { minX: -100, minY: -100, maxX: 100, maxY: 100 } });
  const p = createActor({ id: 'p', def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 1, speed: 10 }, pos: { x: 0, y: 0 } });
  addActor(world, p);
  const pipe = createCombatPipeline({ definitions: defs });
  const apply = () => pipe.resolveEvent(world, statusApplyEvent({ sourceId: 'x', targetId: 'p', statusId: 'chill' }));

  apply();
  apply();
  assert.equal(speedMultiplier(p) > 0, true, 'still only slowed');
  assert.equal(p.components.statuses!.some((s) => s.statusId === 'frozen'), false);

  const res = apply() as { freeze?: { statusId: string } };
  assert.equal(res.freeze?.statusId, 'frozen', 'the third stack freezes');
  assert.equal(speedMultiplier(p), 0, 'frozen = full stun');
  const chill = p.components.statuses!.find((s) => s.statusId === 'chill')!;
  assert.equal(chill.stacks, 0, 'buildup consumed');
  const frozen = p.components.statuses!.find((s) => s.statusId === 'frozen')!;
  assert.equal(frozen.remainingMs, 1000);

  // Re-applying while frozen must NOT re-trigger on the consumed buildup.
  const res2 = apply() as { freeze?: unknown };
  assert.equal(res2.freeze, undefined);
  assert.equal(speedMultiplier(p), 0, 'still stunned by the frozen status');
});

test('status: validation — stunAtStacks needs freezeStatusId; the freeze ref must exist', () => {
  const defs = createDefinitionSet();
  assert.throws(() => defs.statuses.register({ id: 'bad', kind: 'slow', durationMs: 1000, stunAtStacks: 3 }), /freezeStatusId/);
  assert.throws(() => defs.statuses.register({ id: 'bad2', kind: 'slow', durationMs: 1000, freezeStatusId: 'frozen' }), /stunAtStacks/);
  const d2 = createDefinitionSet();
  d2.statuses.register({ id: 'chill', kind: 'slow', durationMs: 1000, stunAtStacks: 3, freezeStatusId: 'missing' });
  assert.ok(d2.validateReferences().some((e) => e.includes('missing')));
});
