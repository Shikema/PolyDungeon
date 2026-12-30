// tests/unit/combat.test.ts
// Step 3 — pure combat pipeline tests:
// preview (no mutation) / apply (mutation only through the result) / resolveEvent,
// unified event path, attribution for the future DPS adapter, pure damage
// bonus-vs-immune without map clearing, execution as a separate effect with
// context checks (boss AoE only, danger zone only, matching explicit phase only).
// Pure Node — no DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  damageEvent,
  dotTickEvent,
  counterattackEvent,
  statusApplyEvent,
  executeEvent,
  minionSpawnEvent,
  bossAttackEvent,
} from '../../engine/core/events.js';
import {
  createCombatPipeline,
  preview as previewFn,
  apply as applyFn,
  resolveEvent as resolveEventFn,
  collectDotTicks,
  commitStatusTimers,
} from '../../engine/core/combat.js';
import {
  createDefinitionSet,
  type DefinitionSet,
  type ActorDef,
} from '../../engine/core/definitions.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import { createWorld, addActor, getActor, serializeWorld } from '../../engine/sim/world.js';
import { INACTIVE_PROPOSAL } from '../../engine/core/config.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeDefs(): DefinitionSet {
  const defs = createDefinitionSet();
  defs.statuses.register({
    id: 'poison',
    kind: 'poison',
    durationMs: 5000,
    tick: { everyMs: 1000, amount: 3, damageType: 'magical' },
  });
  defs.statuses.register({ id: 'shield', kind: 'shield', durationMs: 4000 });
  defs.statuses.register({
    id: 'stacking_bleed',
    kind: 'bleed',
    durationMs: 5000,
    maxStacks: 3,
  });
  defs.abilities.register({ id: 'slash', damageType: 'physical', baseAmount: 10 });
  defs.actors.register({ id: 'imp', kind: 'minion', team: 'enemy', maxHp: 8, radius: 5, speed: 90 });
  defs.actors.register({ id: 'totem', kind: 'deployable', team: 'player', maxHp: 15, radius: 6, speed: 0 });
  defs.actors.register({
    id: 'warden',
    kind: 'boss',
    team: 'enemy',
    maxHp: 500,
    radius: 24,
    speed: 40,
    phase: 'phase_2',
  });
  defs.bossPatterns.register({
    id: 'warden_nova',
    phases: ['phase_2'],
    telegraphMs: 2500,
    activeMs: 150,
    recoveryMs: 1200,
    dangerArea: { shape: 'circle', radius: 200 },
    execution: true,
  });
  defs.bossPatterns.register({
    id: 'warden_slam',
    phases: ['phase_1', 'phase_2'],
    telegraphMs: 900,
    activeMs: 150,
    recoveryMs: 1200,
    dangerArea: { shape: 'circle', radius: 120 },
  });
  return defs;
}

interface Fixture {
  defs: DefinitionSet;
  world: ReturnType<typeof createWorld>;
  player: Actor;
  brute: Actor;
  boss: Actor;
}

function makeWorld(): Fixture {
  const defs = makeDefs();
  const world = createWorld({ seed: 1 });
  const player = createActor({
    id: 'player',
    def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 10, speed: 80 },
    pos: { x: 0, y: 0 },
  });
  const brute = createActor({
    id: 'brute',
    def: { id: 'brute', kind: 'enemy', team: 'enemy', maxHp: 40, radius: 12, speed: 50, immuneTo: ['magical'] },
  });
  const boss = createActor({ id: 'boss', def: defs.actors.get('warden'), pos: { x: 100, y: 0 } });
  addActor(world, player);
  addActor(world, brute);
  addActor(world, boss);
  return { defs, world, player, brute, boss };
}

const snap = (f: Fixture) => JSON.stringify(serializeWorld(f.world));

// ---------------------------------------------------------------------------
// preview / apply separation
// ---------------------------------------------------------------------------

test('preview: computes damage WITHOUT mutating the world', () => {
  const f = makeWorld();
  const before = snap(f);

  const res = previewFn(
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'physical', amount: 12, abilityId: 'slash' }),
    f.world,
    { definitions: f.defs },
  );

  assert.equal(res.kind, 'damage');
  assert.equal((res as { dealt: number }).dealt, 12);
  assert.equal(snap(f), before, 'preview must not mutate the world');
  assert.equal((res as { lethal: boolean }).lethal, false);
});

test('apply: mutates ONLY through the result path (hand-built result is honored)', () => {
  const f = makeWorld();
  // A result constructed without the event path: apply must trust its numbers, not
  // re-derive them from world state.
  const result = {
    kind: 'damage' as const,
    source: 'damage' as const,
    targetId: 'brute',
    requested: 7,
    blocked: 0,
    dealt: 7,
    lethal: false,
    attribution: { sourceId: 'someone', damageType: 'physical' as const, isExecution: false },
  };
  applyFn(result, f.world);
  assert.equal(getActor(f.world, 'brute').hp, 33);
});

test('resolveEvent: equals preview then apply; result round-trips', () => {
  const f1 = makeWorld();
  const f2 = makeWorld();
  const ev = damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'physical', amount: 10 });

  const [res] = [resolveEventFn(f1.world, ev, { definitions: f1.defs })];
  const pv = previewFn(ev, f2.world, { definitions: f2.defs });
  applyFn(pv, f2.world);

  assert.deepEqual(res, pv);
  assert.equal(getActor(f1.world, 'brute').hp, getActor(f2.world, 'brute').hp);
});

test('pipeline factory wires the same three functions', () => {
  const f = makeWorld();
  const pipe = createCombatPipeline({ definitions: f.defs });
  const ev = damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'physical', amount: 5 });
  const r = pipe.resolveEvent(f.world, ev);
  assert.equal(r.kind, 'damage');
  assert.equal(getActor(f.world, 'brute').hp, 35);
});

// ---------------------------------------------------------------------------
// Unified damage path + attribution
// ---------------------------------------------------------------------------

test('attribution: direct hit carries source/ability/type', () => {
  const f = makeWorld();
  const res = previewFn(
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'physical', amount: 12, abilityId: 'slash' }),
    f.world,
    { definitions: f.defs },
  ) as { attribution: Record<string, unknown> };
  assert.deepEqual(res.attribution, {
    sourceId: 'player',
    damageType: 'physical',
    element: undefined,
    isExecution: false,
    abilityId: 'slash',
  });
});

test('attribution: dotTick and counterattack flow through the SAME damage path with attribution', () => {
  const f = makeWorld();
  const tick = previewFn(
    dotTickEvent({ sourceId: 'player', targetId: 'brute', statusId: 'poison', damageType: 'magical', amount: 3, tick: 2, abilityId: 'venom' }),
    f.world,
    { definitions: f.defs },
  ) as unknown as { kind: string; source: string; attribution: Record<string, unknown>; dealt: number };
  assert.equal(tick.kind, 'damage');
  assert.equal(tick.source, 'dotTick');
  assert.equal(tick.attribution.tick, 2);
  assert.equal(tick.attribution.abilityId, 'venom');
  assert.equal(tick.attribution.isExecution, false);

  const counter = previewFn(
    counterattackEvent({ sourceId: 'brute', targetId: 'player', damageType: 'physical', amount: 4 }),
    f.world,
    { definitions: f.defs },
  ) as unknown as { source: string; dealt: number; attribution: Record<string, unknown> };
  assert.equal(counter.source, 'counterattack');
  assert.equal(counter.dealt, 4);
  assert.equal(counter.attribution.sourceId, 'brute');
});

test('damage: dead target and missing target produce noop without mutation', () => {
  const f = makeWorld();
  const b = getActor(f.world, 'brute');
  b.hp = 0;
  b.alive = false;
  const before = snap(f);
  const r1 = previewFn(damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'physical', amount: 5 }), f.world, { definitions: f.defs });
  assert.equal(r1.kind, 'noop');
  const r2 = previewFn(damageEvent({ sourceId: 'player', targetId: 'ghost', damageType: 'physical', amount: 5 }), f.world, { definitions: f.defs });
  assert.equal(r2.kind, 'noop');
  assert.equal(snap(f), before);
});

test('damage: lethal hit clamps hp at 0, sets lethal, and kills via apply', () => {
  const f = makeWorld();
  const r = resolveEventFn(
    f.world,
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'physical', amount: 999 }),
    { definitions: f.defs },
  ) as { dealt: number; lethal: boolean };
  assert.equal(r.lethal, true);
  assert.equal(r.dealt, 40); // clamped to remaining hp
  const b = getActor(f.world, 'brute');
  assert.equal(b.hp, 0);
  assert.equal(b.alive, false);
});

// ---------------------------------------------------------------------------
// Immunity + pure damage (bonus-vs-immune, no map clearing)
// ---------------------------------------------------------------------------

test('immunity: ordinary damage type against an immune target is fully blocked', () => {
  const f = makeWorld(); // brute is immune to 'magical'
  const r = previewFn(
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'magical', amount: 20 }),
    f.world,
    { definitions: f.defs },
  ) as { dealt: number; blocked: number };
  assert.equal(r.dealt, 0);
  assert.equal(r.blocked, 20);
});

test('pure damage: bonus-vs-immune applies instead of being blocked (no map clearing)', () => {
  const f = makeWorld();
  const bonus = INACTIVE_PROPOSAL.pureDamage.bonusVsImmune; // proposal mechanism value
  // brute is immune to 'magical' — that is the immune-target matchup for a pure hit
  // whose underlying ability would deal magical damage.
  const r = previewFn(
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'pure', baseType: 'magical', amount: 20 }),
    f.world,
    { definitions: f.defs },
  ) as { dealt: number; blocked: number };
  assert.equal(r.blocked, 0);
  assert.equal(r.dealt, 20 * bonus);
  // pure against a NON-immune matchup (no hidden immunity to exploit) stays 1.0x
  const plain = previewFn(
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'pure', baseType: 'physical', amount: 20 }),
    f.world,
    { definitions: f.defs },
  ) as { dealt: number };
  assert.equal(plain.dealt, 20);
  // still single-target: only the target loses hp
  const resolved = resolveEventFn(
    f.world,
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'pure', baseType: 'magical', amount: 20 }),
    { definitions: f.defs },
  );
  void resolved;
  assert.equal(getActor(f.world, 'player').hp, 100);
  assert.equal(getActor(f.world, 'boss').hp, 500);
});

test('pure damage against a NON-immune target behaves like ordinary damage', () => {
  const f = makeWorld();
  const r = previewFn(
    damageEvent({ sourceId: 'player', targetId: 'player', damageType: 'pure', amount: 10 }),
    f.world,
    { definitions: f.defs },
  ) as { dealt: number };
  assert.equal(r.dealt, 10);
});

test('mitigation hook: optional defense reduction is pure and result-driven', () => {
  const f = makeWorld();
  const deps = {
    definitions: f.defs,
    mitigation: (requested: number, target: Actor) => Math.max(0, requested - (target.stats.defense ?? 0)),
  };
  getActor(f.world, 'brute').stats.defense = 5;
  const before = snap(f);
  const r = previewFn(
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'physical', amount: 12 }),
    f.world,
    deps,
  ) as { dealt: number; blocked: number };
  assert.equal(r.dealt, 7);
  assert.equal(r.blocked, 5);
  assert.equal(snap(f), before);
});

// ---------------------------------------------------------------------------
// Execution: separate effect, boss-AoE only, context-gated
// ---------------------------------------------------------------------------

const execEv = (over: Partial<Parameters<typeof executeEvent>[0]> = {}) =>
  executeEvent({
    sourceId: 'boss',
    targetId: 'player',
    patternId: 'warden_nova',
    phase: 'phase_2',
    inDangerZone: true,
    abilityId: 'annihilation',
    ...over,
  });

test('execution: valid boss-AoE context executes — hp set to 0, separate from damage', () => {
  const f = makeWorld();
  const r = resolveEventFn(f.world, execEv(), { definitions: f.defs }) as unknown as {
    kind: string;
    executed: boolean;
    attribution: Record<string, unknown>;
  };
  assert.equal(r.kind, 'execute');
  assert.equal(r.executed, true);
  assert.equal(r.attribution.isExecution, true);
  assert.equal(r.attribution.damageType, 'pure');
  assert.equal(r.attribution.abilityId, 'annihilation');

  const p = getActor(f.world, 'player');
  assert.equal(p.hp, 0);
  assert.equal(p.alive, false);
});

test('execution: escaped-zone context does NOT trigger execution', () => {
  const f = makeWorld();
  const before = snap(f);
  const r = resolveEventFn(f.world, execEv({ inDangerZone: false }), { definitions: f.defs }) as {
    executed: boolean;
    reason: string;
  };
  assert.equal(r.executed, false);
  assert.match(r.reason, /escaped|danger zone/i);
  assert.equal(snap(f), before, 'rejected execution must not mutate the world');
  assert.equal(getActor(f.world, 'player').hp, 100);
});

test('execution: wrong-phase context does NOT trigger execution', () => {
  const f = makeWorld(); // boss is in phase_2
  const r = resolveEventFn(f.world, execEv({ phase: 'phase_1' }), { definitions: f.defs }) as {
    executed: boolean;
    reason: string;
  };
  assert.equal(r.executed, false);
  assert.match(r.reason, /wrong phase/i);
  assert.equal(getActor(f.world, 'player').hp, 100);
});

test('execution: non-boss source is rejected (player instant-kill is not expressible)', () => {
  const f = makeWorld();
  const r = previewFn(execEv({ sourceId: 'player', targetId: 'brute' }), f.world, { definitions: f.defs }) as {
    executed: boolean;
    reason: string;
  };
  assert.equal(r.executed, false);
  assert.match(r.reason, /boss/i);
});

test('execution: pattern without the explicit execution flag is rejected', () => {
  const f = makeWorld();
  const r = previewFn(execEv({ patternId: 'warden_slam' }), f.world, { definitions: f.defs }) as {
    executed: boolean;
    reason: string;
  };
  assert.equal(r.executed, false);
  assert.match(r.reason, /not an execution pattern/i);
});

test('execution: pattern not available in the given phase is rejected', () => {
  const defs = makeDefs();
  defs.bossPatterns.register({
    id: 'phase1_nova',
    phases: ['phase_1'],
    telegraphMs: 2000,
    activeMs: 150,
    recoveryMs: 800,
    dangerArea: { shape: 'circle', radius: 150 },
    execution: true,
  });
  const f = makeWorld();
  const world = f.world;
  const boss = getActor(world, 'boss'); // phase_2
  void boss;
  const r = previewFn(execEv({ patternId: 'phase1_nova' }), world, { definitions: defs }) as {
    executed: boolean;
    reason: string;
  };
  assert.equal(r.executed, false);
  assert.match(r.reason, /not available in phase/i);
});

test('execution: dead target is rejected', () => {
  const f = makeWorld();
  const p = getActor(f.world, 'player');
  p.hp = 0;
  p.alive = false;
  const r = previewFn(execEv(), f.world, { definitions: f.defs }) as { executed: boolean; reason: string };
  assert.equal(r.executed, false);
  assert.match(r.reason, /dead/i);
});

test('execution is not an automatic property of a damage event', () => {
  const f = makeWorld();
  // The strongest ordinary hit possible still flows through the damage path and is
  // never marked as execution; attribution.isExecution stays false.
  const r = previewFn(
    damageEvent({ sourceId: 'boss', targetId: 'player', damageType: 'pure', amount: 100 }),
    f.world,
    { definitions: f.defs },
  ) as { attribution: { isExecution: boolean }; dealt: number };
  assert.equal(r.attribution.isExecution, false);
  assert.equal(r.dealt, 100);
});

// ---------------------------------------------------------------------------
// Status application — explicit only; element never silently applies a status
// ---------------------------------------------------------------------------

test('status: explicit statusApply is applied via result; timers/tick data folded in', () => {
  const f = makeWorld();
  const r = resolveEventFn(
    f.world,
    statusApplyEvent({ sourceId: 'player', targetId: 'brute', statusId: 'poison', abilityId: 'venom' }),
    { definitions: f.defs },
  ) as { applied: boolean; durationMs: number };
  assert.equal(r.applied, true);
  assert.equal(r.durationMs, 5000);

  const statuses = getActor(f.world, 'brute').components.statuses!;
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].statusId, 'poison');
  assert.equal(statuses[0].tickEveryMs, 1000);
  assert.equal(statuses[0].tickAmount, 3);
  assert.equal(statuses[0].tickDamageType, 'magical');
});

test('status: element metadata on damage does NOT silently apply any status', () => {
  const f = makeWorld();
  resolveEventFn(
    f.world,
    damageEvent({ sourceId: 'player', targetId: 'brute', damageType: 'magical', element: 'fire', amount: 5 }),
    { definitions: f.defs },
  );
  const statuses = getActor(f.world, 'brute').components.statuses;
  assert.equal(statuses, undefined);
});

test('status: explicit stack cap on the definition is honored; no implicit live caps', () => {
  const f = makeWorld();
  const ev = statusApplyEvent({ sourceId: 'player', targetId: 'brute', statusId: 'stacking_bleed' });
  assert.equal((resolveEventFn(f.world, ev, { definitions: f.defs }) as { applied: boolean }).applied, true);
  assert.equal((resolveEventFn(f.world, ev, { definitions: f.defs }) as { applied: boolean }).applied, true);
  assert.equal((resolveEventFn(f.world, ev, { definitions: f.defs }) as { applied: boolean }).applied, true);
  const fourth = resolveEventFn(f.world, ev, { definitions: f.defs }) as { applied: boolean; reason: string };
  assert.equal(fourth.applied, false);
  assert.match(fourth.reason, /cap/i);
  assert.equal(getActor(f.world, 'brute').components.statuses![0].stacks, 3);

  // 'shield' has no maxStacks in its def → unlimited at the engine level (cap strategy
  // is a later, separately-approved decision; INACTIVE_PROPOSAL is NOT applied).
  for (let i = 0; i < 8; i++) {
    const s = resolveEventFn(
      f.world,
      statusApplyEvent({ sourceId: 'player', targetId: 'brute', statusId: 'shield' }),
      { definitions: f.defs },
    ) as { applied: boolean };
    assert.equal(s.applied, true);
  }
  const shield = getActor(f.world, 'brute').components.statuses!.find((s) => s.statusId === 'shield')!;
  assert.equal(shield.stacks, 8);
});

test('status: unknown status id is rejected with noop-like result', () => {
  const f = makeWorld();
  const r = previewFn(
    statusApplyEvent({ sourceId: 'player', targetId: 'brute', statusId: 'nope' }),
    f.world,
    { definitions: f.defs },
  ) as { applied: boolean; reason: string };
  assert.equal(r.applied, false);
  assert.match(r.reason, /unknown status/i);
});

// ---------------------------------------------------------------------------
// DoT ticks: generated deterministically and resolved through the SAME event path
// ---------------------------------------------------------------------------

test('dotTick: collect → resolve through pipeline → attribution.tick increments', () => {
  const f = makeWorld();
  // player is not immune to magical, so poison ticks deal damage (brute would block them)
  resolveEventFn(
    f.world,
    statusApplyEvent({ sourceId: 'brute', targetId: 'player', statusId: 'poison', abilityId: 'venom' }),
    { definitions: f.defs },
  );
  const victim = getActor(f.world, 'player');

  // 2.5s of simulated time → ticks at 1s and 2s
  const ticks = collectDotTicks(victim, 2500);
  assert.equal(ticks.length, 2);
  assert.deepEqual(ticks.map((t) => t.tick), [1, 2]);
  assert.equal(ticks[0].sourceId, 'brute');
  assert.equal(ticks[0].amount, 3);
  assert.equal(ticks[0].damageType, 'magical');

  const hpBefore = victim.hp;
  for (const t of ticks) {
    const r = resolveEventFn(f.world, t, { definitions: f.defs }) as { source: string; dealt: number; attribution: { tick: number; isExecution: boolean } };
    assert.equal(r.source, 'dotTick');
    assert.equal(r.attribution.tick, t.tick);
    assert.equal(r.attribution.isExecution, false);
    assert.equal(r.dealt, 3);
  }
  assert.equal(victim.hp, hpBefore - 6);
});

test('dotTick: DoT damage respects ordinary immunity like any other damage', () => {
  const f = makeWorld(); // brute immune to magical, poison ticks are magical
  resolveEventFn(
    f.world,
    statusApplyEvent({ sourceId: 'player', targetId: 'brute', statusId: 'poison', abilityId: 'venom' }),
    { definitions: f.defs },
  );
  const brute = getActor(f.world, 'brute');
  const hpBefore = brute.hp;
  const ticks = collectDotTicks(brute, 2100);
  for (const t of ticks) {
    const r = resolveEventFn(f.world, t, { definitions: f.defs }) as { dealt: number; blocked: number };
    assert.equal(r.dealt, 0);
    assert.equal(r.blocked, 3);
  }
  assert.equal(brute.hp, hpBefore);
});

test('dotTick: timers advance and expire; no ticks after expiry', () => {
  const f = makeWorld();
  resolveEventFn(
    f.world,
    statusApplyEvent({ sourceId: 'player', targetId: 'player', statusId: 'poison', abilityId: 'venom' }),
    { definitions: f.defs },
  );
  const p = getActor(f.world, 'player');
  let totalTicks = 0;
  for (let step = 0; step < 8; step++) {
    const ticks = collectDotTicks(p, 1000);
    totalTicks += ticks.length;
    for (const t of ticks) resolveEventFn(f.world, t, { definitions: f.defs });
    commitStatusTimers(p, 1000);
  }
  // duration 5000ms, tick every 1000ms → exactly 5 ticks, then nothing
  assert.equal(totalTicks, 5);
  assert.equal(p.components.statuses![0].remainingMs, 0);
  assert.equal(p.components.statuses![0].tickIndex, 5);
});

// ---------------------------------------------------------------------------
// Spawn events: deterministic ids, preview purity, apply advances the index
// ---------------------------------------------------------------------------

test('spawn: preview is pure; apply advances the deterministic spawn index', () => {
  const f = makeWorld();
  const ev = minionSpawnEvent({ sourceId: 'boss', minionDefId: 'imp', pos: { x: 5, y: 5 } });
  const before = snap(f);
  const r = previewFn(ev, f.world, { definitions: f.defs }) as { kind: string; spawnedId: string; spawnIndex: number };
  assert.equal(r.kind, 'spawn');
  assert.equal(r.spawnedId, 'imp_0');
  assert.equal(r.spawnIndex, 0);
  assert.equal(snap(f), before);

  applyFn(r as never, f.world);
  assert.equal(f.world.nextSpawnIndex, 1);

  const r2 = resolveEventFn(f.world, ev, { definitions: f.defs }) as { spawnedId: string };
  assert.equal(r2.spawnedId, 'imp_1');
});

test('spawn: unknown definition produces noop', () => {
  const f = makeWorld();
  const r = previewFn(
    minionSpawnEvent({ sourceId: 'boss', minionDefId: 'no_such_imp', pos: { x: 0, y: 0 } }),
    f.world,
    { definitions: f.defs },
  );
  assert.equal(r.kind, 'noop');
});

// ---------------------------------------------------------------------------
// BossAttack events: phase-gated acceptance (full state machine is Step 6)
// ---------------------------------------------------------------------------

test('bossAttack: accepted only when the boss explicit phase matches and includes the pattern', () => {
  const f = makeWorld(); // boss phase_2
  const ok = previewFn(
    bossAttackEvent({ sourceId: 'boss', patternId: 'warden_nova', phase: 'phase_2' }),
    f.world,
    { definitions: f.defs },
  ) as { accepted: boolean };
  assert.equal(ok.accepted, true);

  const wrongPhase = previewFn(
    bossAttackEvent({ sourceId: 'boss', patternId: 'warden_nova', phase: 'phase_1' }),
    f.world,
    { definitions: f.defs },
  ) as { accepted: boolean; reason: string };
  assert.equal(wrongPhase.accepted, false);
  assert.match(wrongPhase.reason, /phase mismatch/i);

  const unknown = previewFn(
    bossAttackEvent({ sourceId: 'boss', patternId: 'nope', phase: 'phase_2' }),
    f.world,
    { definitions: f.defs },
  ) as { accepted: boolean; reason: string };
  assert.equal(unknown.accepted, false);
  assert.match(unknown.reason, /unknown pattern/i);
});
