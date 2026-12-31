// tests/unit/perception.test.ts
// Shared perception + flow field (mass-AI pathfinding):
//  - one AI's sighting is shared: blind allies path to the last known position;
//  - no sighting = no omniscience (minions hold instead of tracking through walls);
//  - ONE incremental flow-field build serves every enemy (O(1) steering lookup),
//    instead of a private A* per enemy per tick.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createField, type FieldSession } from '../../game/field.js';
import { FIXED_STEP_MS, stepFixed } from '../../engine/sim/simulation.js';
import { createWorld } from '../../engine/sim/world.js';
import { dist } from '../../engine/core/math.js';
import { spawnSummons, tickSummons } from '../../engine/sim/summons.js';
import {
  recordSighting,
  lastKnownPlayerPosition,
  clearPerception,
  DEFAULT_PERCEPTION_MEMORY_MS,
} from '../../engine/sim/perception.js';
import { addTemporaryObstacles, resolveMove } from '../../engine/sim/collision.js';
import {
  createFlowField,
  ensureFlowField,
  flowDirectionAt,
  flowDistanceAt,
  FLOW_FIELD_BUDGET_CELLS,
} from '../../engine/sim/flowfield.js';
import { BOSS_COURT } from '../../game/content/field.js';

test('perception: sightings are shared, expire after the memory window, and clear on reset', () => {
  const s = createField();
  assert.equal(lastKnownPlayerPosition(s.world), null, 'nobody saw anything yet');
  recordSighting(s.world, 'boss', { x: 10, y: 20 });
  assert.deepEqual(lastKnownPlayerPosition(s.world), { x: 10, y: 20 }, 'any AI can read the shared sighting');
  assert.equal(s.world.perception?.lastObserverId, 'boss');
  s.world.timeMs += DEFAULT_PERCEPTION_MEMORY_MS + 1;
  assert.equal(lastKnownPlayerPosition(s.world), null, 'stale sighting forgotten');
  assert.deepEqual(
    lastKnownPlayerPosition(s.world, DEFAULT_PERCEPTION_MEMORY_MS * 4),
    { x: 10, y: 20 },
    'a longer memory window still honours it',
  );
  clearPerception(s.world);
  assert.equal(lastKnownPlayerPosition(s.world, Infinity), null, 'cleared memory stays cleared');
});

test('flow field: direction descends around an obstacle toward the target', () => {
  const world = createWorld({
    seed: 7,
    bounds: { minX: -20, minY: -20, maxX: 20, maxY: 20 },
    obstacles: [{ id: 'wall', minX: -1, minY: -10, maxX: 1, maxY: 10 }], // vertical wall at x≈0
  });
  const ff = ensureFlowField(world, { x: 15, y: 0 }, { budgetCells: 100000 });
  assert.equal(ff.building, false, 'build completed within budget');
  assert.equal(ff.buildCount, 1);
  // West of the wall: distance is finite (path rounds the wall end) and the
  // direction does NOT point straight through the wall.
  const from = { x: -12, y: 0 };
  const dHere = flowDistanceAt(ff, from);
  assert.ok(Number.isFinite(dHere) && dHere > 20, `detour distance (${dHere.toFixed(1)})`);
  const dir = flowDirectionAt(ff, from)!;
  assert.ok(dir !== null, 'direction available');
  // From west-mid the shortest way goes around a wall end (north or south):
  // the eastward component must be small / sideways-dominated.
  assert.ok(Math.abs(dir.y) > Math.abs(dir.x) * 0.5, `direction rounds an end (${dir.x.toFixed(2)},${dir.y.toFixed(2)})`);
  // East of the wall the direction points at the target.
  const dirE = flowDirectionAt(ff, { x: 10, y: 0 })!;
  assert.ok(dirE.x > 0.9, 'east side heads straight to the target');
  assert.equal(flowDistanceAt(ff, { x: 15, y: 0 }), 0, 'target cell distance is zero');
});

test('flow field: adding temporary geometry invalidates a completed route immediately', () => {
  const world = createWorld({ seed: 11, bounds: { minX: 0, minY: 0, maxX: 5, maxY: 1 } });
  const target = { x: 4.5, y: 0.5 };
  const options = { budgetCells: 100, refreshMs: 60_000, cellSize: 1, navRadius: 0 };
  const open = ensureFlowField(world, target, options);
  assert.deepEqual(flowDirectionAt(open, { x: 0.5, y: 0.5 }), { x: 1, y: 0 });

  addTemporaryObstacles(world, [{ minX: 2, maxX: 3, minY: 0, maxY: 1 }], 1000);
  const blocked = ensureFlowField(world, target, options);
  assert.equal(flowDirectionAt(blocked, { x: 0.5, y: 0.5 }), null, 'the old route must not survive a new wall');
});

test('flow field: incremental build — queries read the last complete field, never block', () => {
  const world = createWorld({ seed: 11, bounds: { minX: -200, minY: -200, maxX: 200, maxY: 200 } });
  const ff = createFlowField(world.bounds, 2, 0.6);
  world.flowField = ff;
  // Tiny budget: the build cannot finish in one tick.
  ensureFlowField(world, { x: 150, y: 150 }, { budgetCells: 50, refreshMs: 60_000 });
  assert.equal(ff.building, true, 'build still running');
  assert.equal(flowDirectionAt(ff, { x: 0, y: 0 }), null, 'no completed field yet — callers fall back');
  // Drive the build to completion over many ticks (world time frozen: refresh
  // window is huge, target cell unchanged, so no restarts).
  let guard = 0;
  while (ff.building && guard++ < 100000) {
    ensureFlowField(world, { x: 150, y: 150 }, { budgetCells: 50, refreshMs: 60_000 });
  }
  assert.equal(ff.building, false, 'build finished');
  assert.equal(ff.buildCount, 1, 'exactly one completed build');
  const dir = flowDirectionAt(ff, { x: 0, y: 0 })!;
  assert.ok(dir !== null && dir.x > 0.5 && dir.y > 0.5, 'direction toward the far target');
  // Same target again: no rebuild (shared field is reused).
  ensureFlowField(world, { x: 150, y: 150 }, { budgetCells: FLOW_FIELD_BUDGET_CELLS, refreshMs: 60_000 });
  assert.equal(ff.buildCount, 1, 'unchanged target reuses the completed field');
});

test('perception AI: a blind minion holds position until it (or an ally) sees the player', () => {
  const s = createField();
  // Player north of pillar_n; minion spawns south of it — no line of sight.
  s.player.pos = { x: 27.5, y: 9.5 };
  const [id] = spawnSummons(s.world, s.defs, s.pipe, { x: s.boss.pos.x, y: s.boss.pos.y }, 'boss', [
    { defId: 'adjutant', count: 1, radius: 4.5, jitter: 0 },
  ]);
  const m = s.world.actors.get(id)!;
  const start = { ...m.pos };
  for (let i = 0; i < 180; i++) {
    stepFixed(s.sim, FIXED_STEP_MS);
    tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  }
  assert.deepEqual(m.pos, start, 'no sighting anywhere: the minion does not magically know where to go');
  // An ally sighting is shared: now the blind minion paths to the last known spot.
  recordSighting(s.world, 'boss', s.player.pos);
  for (let i = 0; i < 360 && dist(m.pos, s.player.pos) > 1.7; i++) {
    s.player.hp = 100;
    stepFixed(s.sim, FIXED_STEP_MS);
    tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  }
  assert.ok(dist(m.pos, s.player.pos) <= 1.7, `blind minion reached the shared position (d=${dist(m.pos, s.player.pos).toFixed(2)})`);
});

test('large scene: spatial-hash separation still resolves overlaps (≥96 actors)', () => {
  const s = createField();
  // Over the grid threshold: separation must come from the cached spatial
  // hash and still guarantee no overlap after a move into the crowd.
  const ids = spawnSummons(s.world, s.defs, s.pipe, { x: 0, y: 0 }, 'boss', [
    { defId: 'adjutant', count: 120, radius: 12, jitter: 1 },
  ]);
  const probe = s.world.actors.get(ids[0])!;
  const target = s.world.actors.get(ids[40])!;
  const resolved = resolveMove(s.world, probe, { x: target.pos.x, y: target.pos.y });
  for (const a of s.world.actors.values()) {
    if (a === probe || !a.alive) continue;
    const d = dist(resolved, a.pos);
    assert.ok(d >= probe.radius + a.radius - 0.05, `no overlap with ${a.id} (d=${d.toFixed(2)})`);
  }
});

test('mass AI smoke: 48 minions converge on a hidden player from ONE shared sighting, few shared builds', () => {
  const s: FieldSession = createField();
  // Player in the open west court; the ring of minions spawns around the boss
  // east of the pillars — most have no line of sight to the player.
  s.player.pos = { x: 21.5, y: -7 };
  const ids = spawnSummons(s.world, s.defs, s.pipe, { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y }, 'boss', [
    { defId: 'adjutant', count: 48, radius: 10, jitter: 3 },
  ]);
  assert.equal(ids.length, 48);
  // Exactly ONE observer ever sees the player; everyone else acts on the share.
  recordSighting(s.world, 'boss', s.player.pos);
  for (let i = 0; i < 600; i++) { // 10 s of sim time
    s.player.hp = 100000; // survive the crowd while measuring arrival
    stepFixed(s.sim, FIXED_STEP_MS);
    tickSummons(s.world, s.defs, s.pipe, FIXED_STEP_MS);
  }
  // Solid bodies pack into a disc of radius ~4 around the player; "arrived"
  // therefore means inside the packed disc's neighbourhood (≤6).
  let arrived = 0;
  for (const id of ids) {
    const a = s.world.actors.get(id);
    if (a && dist(a.pos, s.player.pos) <= 6.0) arrived += 1;
  }
  assert.ok(arrived >= 36, `most minions converged on the hidden player via shared knowledge (${arrived}/48)`);
  const builds = s.world.flowField?.buildCount ?? 0;
  assert.ok(builds >= 1 && builds <= 25, `pathfinding stayed shared: ${builds} builds for 48 minions × 600 ticks (not per-enemy)`);
});
