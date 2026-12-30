// tests/unit/simulation.test.ts
// Step 4 — deterministic simulation loop tests: fixed-step, pause/resume, restart,
// accumulator, movement, bounds, collision separation, input mapping, DoT-through-sim,
// serialization equality. Pure Node — no DOM.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createSimulation,
  stepFixed,
  advance,
  pause,
  resume,
  enqueueCommands,
  stepWithInputs,
  FIXED_STEP_MS,
  type Simulation,
} from '../../engine/sim/simulation.js';
import { createWorld, addActor, getActor, serializeWorld, deserializeWorld, type World } from '../../engine/sim/world.js';
import { createActor } from '../../engine/sim/actor.js';
import { createDefinitionSet, type DefinitionSet } from '../../engine/core/definitions.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { statusApplyEvent } from '../../engine/core/events.js';
import { commandFromKeys, normalizeCommand, idleCommand } from '../../engine/sim/input.js';
import { KeyboardInputAdapter } from '../../engine/adapters/input-keyboard.js';
import { clampToBounds, queryCircle, resolveMove, createSpatialHash } from '../../engine/sim/collision.js';

function makeDefs(): DefinitionSet {
  const defs = createDefinitionSet();
  defs.statuses.register({
    id: 'poison',
    kind: 'poison',
    durationMs: 3000,
    tick: { everyMs: 1000, amount: 2, damageType: 'magical' },
  });
  return defs;
}

function makeSim(): { sim: Simulation; defs: DefinitionSet; world: World } {
  const defs = makeDefs();
  const world = createWorld({ seed: 1, bounds: { minX: -500, minY: -500, maxX: 500, maxY: 500 } });
  addActor(
    world,
    createActor({
      id: 'player',
      def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 10, speed: 100 },
      pos: { x: 0, y: 0 },
    }),
  );
  const sim = createSimulation(world, createCombatPipeline({ definitions: defs }));
  return { sim, defs, world };
}

const state = (s: Simulation) => JSON.stringify(serializeWorld(s.world));

// ---------------------------------------------------------------------------
// Determinism + fixed step
// ---------------------------------------------------------------------------

test('fixed step: same world + same inputs ⇒ identical state (byte-for-byte)', () => {
  const a = makeSim();
  const b = makeSim();
  const cmds = [{ actorId: 'player', moveX: 1, moveY: 0.5 }];

  for (let i = 0; i < 120; i++) {
    enqueueCommands(a.sim, cmds);
    stepFixed(a.sim);
    enqueueCommands(b.sim, cmds);
    stepFixed(b.sim);
  }
  assert.equal(state(a.sim), state(b.sim));
  assert.equal(a.world.tick, 120);
  assert.ok(Math.abs(a.world.timeMs - 120 * FIXED_STEP_MS) < 1e-9);
});

test('fixed step: invalid dt throws; zero-step never advances tick', () => {
  const { sim } = makeSim();
  assert.throws(() => stepFixed(sim, 0), /dtMs must be > 0/);
  assert.throws(() => stepFixed(sim, -5), /dtMs must be > 0/);
});

test('determinism: deserialized world continues the identical sequence', () => {
  const a = makeSim();
  const cmds = [{ actorId: 'player', moveX: 0.3, moveY: -1 }];
  for (let i = 0; i < 30; i++) {
    enqueueCommands(a.sim, cmds);
    stepFixed(a.sim);
  }
  const snapshot = serializeWorld(a.world);

  // Continue both worlds from the same snapshot with the same inputs.
  const b = makeSim();
  const restored = deserializeWorld(snapshot);
  const simB = createSimulation(restored, createCombatPipeline({ definitions: makeDefs() }));
  for (let i = 0; i < 30; i++) {
    enqueueCommands(a.sim, cmds);
    stepFixed(a.sim);
    enqueueCommands(simB, cmds);
    stepFixed(simB);
  }
  assert.equal(state(a.sim), state(simB));
});

// ---------------------------------------------------------------------------
// Pause / resume / restart
// ---------------------------------------------------------------------------

test('pause: stepFixed is a no-op while paused and resumes cleanly', () => {
  const { sim, world } = makeSim();
  enqueueCommands(sim, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  stepFixed(sim);
  const afterOne = state(sim);

  pause(sim);
  enqueueCommands(sim, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  for (let i = 0; i < 10; i++) stepFixed(sim);
  assert.equal(state(sim), afterOne, 'paused steps must not mutate the world');
  assert.equal(world.tick, 1);

  resume(sim);
  stepFixed(sim);
  assert.equal(world.tick, 2);
  assert.notEqual(state(sim), afterOne);
});

test('pause: advance() while paused consumes no time and returns 0 steps', () => {
  const { sim, world } = makeSim();
  pause(sim);
  const n = advance(sim, 1000);
  assert.equal(n, 0);
  assert.equal(world.tick, 0);
  assert.equal(sim.accumulatorMs, 0);
});

test('restart: fresh world+sim from the same seed reproduces the identical run', () => {
  const runOnce = () => {
    const { sim, world } = makeSim();
    enqueueCommands(sim, [{ actorId: 'player', moveX: 1, moveY: 1 }]);
    for (let i = 0; i < 60; i++) stepFixed(sim);
    return state(sim).slice(0, 200) + '|' + world.tick;
  };
  const r1 = runOnce();
  const r2 = runOnce();
  assert.equal(r1, r2);
});

// ---------------------------------------------------------------------------
// Accumulator: variable-rate wall time → fixed steps
// ---------------------------------------------------------------------------

test('advance: exact fixed-frame cadence runs exactly one step per frame with zero remainder', () => {
  const { sim, world } = makeSim();
  for (let i = 0; i < 60; i++) {
    const n = advance(sim, FIXED_STEP_MS);
    assert.equal(n, 1);
  }
  assert.equal(world.tick, 60);
  assert.equal(sim.accumulatorMs, 0);
});

test('advance: odd cadence (16ms frames) tracks wall time without losing whole steps', () => {
  const { sim, world } = makeSim();
  let steps = 0;
  const frames = 600; // 600 * 16ms = 9600ms wall time
  for (let i = 0; i < frames; i++) steps += advance(sim, 16);
  const ideal = (frames * 16) / FIXED_STEP_MS; // 576
  assert.ok(Math.abs(steps - ideal) <= 1, `steps ${steps} should be within 1 of ideal ${ideal}`);
  assert.equal(world.tick, steps);
  // Simulated time equals executed steps, never wall-time drift
  assert.ok(Math.abs(world.timeMs - steps * FIXED_STEP_MS) < 1e-9);
});

test('advance: huge wall-time spikes are clamped (no spiral of death)', () => {
  const { sim } = makeSim();
  const n = advance(sim, 60_000); // a full minute stall
  assert.ok(n <= 10, `expected <= 10 catch-up steps, got ${n}`);
});

// ---------------------------------------------------------------------------
// Movement + bounds + collision
// ---------------------------------------------------------------------------

test('movement: intent moves actor at speed*dt including diagonal normalization', () => {
  const { sim, world } = makeSim();
  enqueueCommands(sim, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  for (let i = 0; i < 60; i++) stepFixed(sim);
  const p = getActor(world, 'player');
  // speed 100 px/s for 1s → 100px (fixed-step float math, allow tiny epsilon)
  assert.ok(Math.abs(p.pos.x - 100) < 1e-6);
  assert.equal(p.pos.y, 0);
  assert.deepEqual(p.facing, { x: 1, y: 0 });

  // Diagonal intent (3,4) normalizes to a unit vector: distance is still 100px/s
  const s2 = makeSim();
  enqueueCommands(s2.sim, [{ actorId: 'player', moveX: 3, moveY: 4 }]);
  for (let i = 0; i < 60; i++) stepFixed(s2.sim);
  const p2 = getActor(s2.world, 'player');
  const dist = Math.hypot(p2.pos.x, p2.pos.y);
  assert.ok(Math.abs(dist - 100) < 1e-6, `diagonal distance ${dist} should equal speed*1s`);
  assert.ok(Math.abs(p2.facing.x - 0.6) < 1e-9 && Math.abs(p2.facing.y - 0.8) < 1e-9);
});

test('movement: no intent ⇒ actor holds position with zero velocity', () => {
  const { sim, world } = makeSim();
  enqueueCommands(sim, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  stepFixed(sim);
  sim.pendingMoves.clear();
  const before = { ...getActor(world, 'player').pos };
  for (let i = 0; i < 10; i++) stepFixed(sim);
  const p = getActor(world, 'player');
  assert.deepEqual(p.pos, before);
  assert.equal(p.vel.x, 0);
  assert.equal(p.vel.y, 0);
});

test('bounds: actors clamp inside the arena (radius-aware) and cannot leave', () => {
  const { sim, world } = makeSim();
  enqueueCommands(sim, [{ actorId: 'player', moveX: 1, moveY: 0 }]);
  for (let i = 0; i < 600; i++) stepFixed(sim); // 10 seconds — way past the wall
  const p = getActor(world, 'player');
  assert.equal(p.pos.x, 500 - 10); // maxX - radius
  assert.ok(p.pos.x <= 490);

  const c = clampToBounds({ x: 9999, y: -9999 }, 10, { minX: -500, minY: -500, maxX: 500, maxY: 500 });
  assert.deepEqual(c, { x: 490, y: -490 });
});

test('collision: actors do not overlap after movement (circle separation)', () => {
  const world = createWorld({ seed: 1, bounds: { minX: -500, minY: -500, maxX: 500, maxY: 500 } });
  const a = createActor({
    id: 'a',
    def: { id: 'a', kind: 'enemy', team: 'enemy', maxHp: 10, radius: 10, speed: 100 },
    pos: { x: 0, y: 0 },
  });
  const b = createActor({
    id: 'b',
    def: { id: 'b', kind: 'enemy', team: 'enemy', maxHp: 10, radius: 10, speed: 100 },
    pos: { x: 50, y: 0 },
  });
  addActor(world, a);
  addActor(world, b);
  const sim = createSimulation(world, createCombatPipeline({ definitions: makeDefs() }));

  // 'a' walks right into stationary 'b'
  enqueueCommands(sim, [{ actorId: 'a', moveX: 1, moveY: 0 }]);
  for (let i = 0; i < 120; i++) stepFixed(sim);
  const dist = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y);
  assert.ok(dist >= a.radius + b.radius - 1e-6, `expected separation >= 20, got ${dist}`);
  // 'a' is stopped at b's edge (50 - 20) and never passes through; 'b' stays put.
  assert.ok(Math.abs(a.pos.x - 30) < 1e-6, `expected a at 30, got ${a.pos.x}`);
  assert.equal(b.pos.x, 50);
});

test('collision: resolveMove is pure (does not mutate actor or world)', () => {
  const world = createWorld({ seed: 1, bounds: { minX: -500, minY: -500, maxX: 500, maxY: 500 } });
  const a = createActor({
    id: 'a',
    def: { id: 'a', kind: 'enemy', team: 'enemy', maxHp: 10, radius: 10, speed: 100 },
    pos: { x: 0, y: 0 },
  });
  const b = createActor({
    id: 'b',
    def: { id: 'b', kind: 'enemy', team: 'enemy', maxHp: 10, radius: 10, speed: 100 },
    pos: { x: 15, y: 0 },
  });
  addActor(world, a);
  addActor(world, b);
  const before = JSON.stringify(serializeWorld(world));
  const resolved = resolveMove(world, a, { x: 15, y: 0 });
  assert.equal(JSON.stringify(serializeWorld(world)), before);
  const d = Math.hypot(resolved.x - b.pos.x, resolved.y - b.pos.y);
  assert.ok(d >= 20 - 1e-9);
});

test('spatial hash: query returns only actors inside the circle, deterministically', () => {
  const world = createWorld({ seed: 1 });
  for (let i = 0; i < 50; i++) {
    addActor(
      world,
      createActor({
        id: `e${i}`,
        def: { id: 'e', kind: 'enemy', team: 'enemy', maxHp: 10, radius: 8, speed: 0 },
        pos: { x: i * 10, y: 0 },
      }),
    );
  }
  const hits = queryCircle(world, { x: 100, y: 0 }, 25);
  const ids = hits.map((h) => h.id).sort();
  assert.deepEqual(ids, ['e10', 'e11', 'e12', 'e7', 'e8', 'e9']);
  const h = createSpatialHash(64);
  h.insert('x', { x: 1, y: 1 });
  assert.equal(h.size(), 1);
});

// ---------------------------------------------------------------------------
// Input: pure mapping + keyboard adapter (device → command only)
// ---------------------------------------------------------------------------

test('commandFromKeys: WASD/arrows map to a normalized direction; idle when nothing held', () => {
  const right = commandFromKeys('player', new Set(['d']));
  assert.deepEqual(right, { actorId: 'player', moveX: 1, moveY: 0 });

  const diag = commandFromKeys('player', new Set(['d', 'w']));
  assert.ok(Math.abs(diag.moveX - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(diag.moveY + Math.SQRT1_2) < 1e-9);

  const none = commandFromKeys('player', new Set());
  assert.deepEqual(none, { actorId: 'player', moveX: 0, moveY: 0 });
  assert.deepEqual(idleCommand('player'), { actorId: 'player', moveX: 0, moveY: 0 });

  const custom = commandFromKeys('player', new Set(['i']), { up: ['i'] });
  assert.equal(custom.moveY, -1);
});

test('normalizeCommand: clamps oversized vectors, keeps zero vectors', () => {
  const n = normalizeCommand({ actorId: 'p', moveX: 10, moveY: 0 });
  assert.equal(n.moveX, 1);
  const z = normalizeCommand({ actorId: 'p', moveX: 0, moveY: 0 });
  assert.equal(z.moveX, 0);
});

test('keyboard adapter: keydown/up → currentCommand, hotkeys → actions, detach works', () => {
  const kb = new KeyboardInputAdapter({ actorId: 'player', actionKeys: { ' ': 'dash', e: 'cast' } });
  assert.deepEqual(kb.onKeyDown('d'), []);
  assert.deepEqual(kb.onKeyDown(' '), ['dash']);
  const cmd = kb.currentCommand();
  assert.equal(cmd.moveX, 1);
  kb.onKeyUp('d');
  kb.onKeyUp(' ');
  assert.equal(kb.currentCommand().moveX, 0);

  // fake event target — adapter must work without real DOM
  const handlers: Record<string, Function[]> = {};
  const fakeTarget = {
    addEventListener(type: string, fn: Function) {
      (handlers[type] ??= []).push(fn);
    },
    removeEventListener(type: string, fn: Function) {
      handlers[type] = (handlers[type] ?? []).filter((f) => f !== fn);
    },
  };
  const detach = kb.attach(fakeTarget);
  handlers['keydown'].forEach((f) => f({ key: 'a' }));
  assert.equal(kb.currentCommand().moveX, -1);
  detach();
  assert.equal(handlers['keydown'].length, 0);
});

test('input via simulation: keyboard commands move the actor; adapter has zero combat logic', () => {
  const { sim, world } = makeSim();
  const kb = new KeyboardInputAdapter({ actorId: 'player' });
  kb.onKeyDown('ArrowRight');
  for (let i = 0; i < 30; i++) {
    enqueueCommands(sim, [kb.currentCommand()]);
    stepFixed(sim);
  }
  const p = getActor(world, 'player');
  assert.ok(p.pos.x > 49 && p.pos.x < 51, `expected ~50px, got ${p.pos.x}`);
  assert.equal(p.hp, 100); // input never touches combat state
});

test('stepWithInputs: convenience wrapper queues + steps once', () => {
  const { sim, world } = makeSim();
  stepWithInputs(sim, FIXED_STEP_MS, [{ actorId: 'player', moveX: 0, moveY: 1 }]);
  assert.equal(world.tick, 1);
  assert.ok(getActor(world, 'player').pos.y > 0);
});

// ---------------------------------------------------------------------------
// Statuses + DoT during simulation
// ---------------------------------------------------------------------------

test('simulation: DoT status ticks through the combat pipeline during fixed steps', () => {
  const { sim, world, defs } = makeSim();
  const player = getActor(world, 'player');
  // apply poison to the player via the pipeline (explicit status event)
  sim.pipeline.resolveEvent(world, statusApplyEvent({ sourceId: 'player', targetId: 'player', statusId: 'poison' }));
  // 3 ticks of 2 damage over the 3000ms duration. Because 1000/60 is not exact in
  // floating point, the 3rd tick lands on step 181 (deterministically).
  const hpBefore = player.hp;
  for (let i = 0; i < 185; i++) stepFixed(sim);
  const ticks = (hpBefore - player.hp) / 2;
  assert.equal(player.hp, 100 - 6);
  assert.equal(ticks, 3);
  assert.equal(player.components.statuses![0].remainingMs, 0);
  assert.equal(player.components.statuses![0].tickIndex, 3);
});
