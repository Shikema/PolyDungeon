// tests/unit/manual-deformation.test.ts
// The manual-only, opt-in temporary-wall deformation prototype.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import { resolveMove, segmentBlocked } from '../../engine/sim/collision.js';
import { ensureFlowField, flowDirectionAt } from '../../engine/sim/flowfield.js';
import { createMapSession, enterMapArena, leaveMapArena, stepMapSession } from '../../game/map-session.js';
import { createRunSession } from '../../game/run-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { mapSessionView } from '../../game/map-view.js';
import {
  clearMapDeformation,
  MANUAL_DEFORMATION_ID_PREFIX,
  MANUAL_DEFORMATION_TTL_MS,
  raiseMapDeformation,
} from '../../game/map-manual-deformation.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];
const prototypeWalls = (session: ReturnType<typeof createMapSession>) =>
  (session.world.obstacles ?? []).filter((obstacle) => obstacle.id.startsWith(`${MANUAL_DEFORMATION_ID_PREFIX}_`));

test('manual deformation: temporary walls are opt-in, visible, and excluded from arenas', () => {
  const session = createMapSession();
  enterMapArena(session, 'boss');
  const rejected = raiseMapDeformation(session);
  assert.equal(rejected.ok, false);
  leaveMapArena(session);
  const staticIds = (session.world.obstacles ?? []).map((obstacle) => obstacle.id);
  const raised = raiseMapDeformation(session);
  assert.equal(raised.ok, true);
  assert.ok((raised.ids?.length ?? 0) > 0);
  const walls = prototypeWalls(session);
  assert.equal(walls.length, raised.ids?.length);
  assert.ok(walls.every((wall) => wall.expiresAtMs !== undefined && wall.expiresAtMs > session.world.timeMs));
  for (const id of staticIds) assert.ok((session.world.obstacles ?? []).some((obstacle) => obstacle.id === id));
  const viewWalls = mapSessionView(session).walls;
  assert.equal(viewWalls.length, session.world.obstacles?.length);
  assert.ok(viewWalls.some((wall) => wall.minX >= -24 && wall.maxX <= -16));

  const cleared = clearMapDeformation(session);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.removed, walls.length);
  assert.equal(prototypeWalls(session).length, 0);
  assert.deepEqual((session.world.obstacles ?? []).map((obstacle) => obstacle.id), staticIds);
});

test('manual deformation: temporary geometry blocks movement, then TTL reopens the floor', () => {
  const session = createMapSession();
  assert.equal(raiseMapDeformation(session).ok, true);
  const from = { x: -24, y: 1 };
  const through = { x: -15, y: 1 };
  assert.equal(segmentBlocked(session.world.obstacles, from, through), true);

  session.player.pos = { ...from };
  const resolved = resolveMove(session.world, session.player, { x: -23.2, y: 1 });
  assert.ok(resolved.x < -23.8, `the temporary wall must stop the player, got ${resolved.x}`);

  // Keep the player away from the portal and top up HP so this test measures only
  // obstacle lifecycle, not combat or a scene transition.
  session.player.pos = { x: -25, y: 15 };
  const steps = Math.ceil((MANUAL_DEFORMATION_TTL_MS + 100) / FIXED_STEP_MS);
  for (let i = 0; i < steps; i++) {
    session.player.hp = session.player.maxHp;
    stepMapSession(session, idle);
  }
  assert.equal(prototypeWalls(session).length, 0);
  assert.equal(segmentBlocked(session.world.obstacles, from, through), false);
});

test('manual deformation: TTL expiry invalidates cached navigation', () => {
  const session = createMapSession();
  session.player.pos = { x: -25, y: 15 };
  assert.equal(raiseMapDeformation(session).ok, true);

  const target = { x: -20, y: 5 };
  const from = { x: -20, y: 1 };
  const blockedField = ensureFlowField(session.world, target, { budgetCells: 100000, refreshMs: 60000 });
  assert.equal(blockedField.building, false);
  assert.equal(flowDirectionAt(blockedField, from), null, 'the raised wall blocks the cached route');

  const steps = Math.ceil((MANUAL_DEFORMATION_TTL_MS + 100) / FIXED_STEP_MS);
  for (let i = 0; i < steps; i++) {
    session.player.hp = session.player.maxHp;
    stepMapSession(session, idle);
  }
  assert.equal(prototypeWalls(session).length, 0);
  assert.equal(session.world.flowField, undefined, 'expiry invalidates the old blocked route');

  const reopened = ensureFlowField(session.world, target, { budgetCells: 100000, refreshMs: 60000 });
  assert.equal(reopened.building, false);
  assert.notEqual(reopened, blockedField);
  assert.ok(flowDirectionAt(reopened, from) !== null, 'navigation reopens after the TTL');
});

test('manual deformation: clear leaves unrelated temporary and static obstacles untouched', () => {
  const session = createMapSession();
  const unrelated = {
    id: 'temp_wall_unrelated',
    minX: 8,
    minY: 8,
    maxX: 9,
    maxY: 9,
    expiresAtMs: session.world.timeMs + 10000,
  };
  session.world.obstacles!.push(unrelated);
  const staticIds = (session.world.obstacles ?? []).filter((obstacle) => obstacle.id !== unrelated.id).map((obstacle) => obstacle.id);
  assert.equal(raiseMapDeformation(session).ok, true);
  assert.equal(clearMapDeformation(session).ok, true);
  assert.ok((session.world.obstacles ?? []).some((obstacle) => obstacle.id === unrelated.id));
  for (const id of staticIds) assert.ok((session.world.obstacles ?? []).some((obstacle) => obstacle.id === id));
  assert.equal(prototypeWalls(session).length, 0);
});

test('manual deformation: run-room walls stay inside the resized world', () => {
  const session = createRunSession(42);
  const raised = raiseMapDeformation(session);
  assert.equal(raised.ok, true);
  const walls = prototypeWalls(session);
  assert.ok(walls.length > 0);
  for (const wall of walls) {
    assert.ok(wall.minX >= -18 && wall.maxX <= 18 && wall.minY >= -18 && wall.maxY <= 18);
    assert.ok(wall.minX >= -12 && wall.maxX <= -8);
  }
});

test('manual deformation: temporary walls and expiry survive a JSON round-trip', () => {
  const session = createMapSession();
  assert.equal(raiseMapDeformation(session).ok, true);
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(
    prototypeWalls(restored).map((wall) => ({ id: wall.id, expiresAtMs: wall.expiresAtMs })),
    prototypeWalls(session).map((wall) => ({ id: wall.id, expiresAtMs: wall.expiresAtMs })),
  );

  restored.player.pos = { x: -25, y: 15 };
  session.player.pos = { x: -25, y: 15 };
  const steps = Math.ceil((MANUAL_DEFORMATION_TTL_MS + 100) / FIXED_STEP_MS);
  for (let i = 0; i < steps; i++) {
    session.player.hp = session.player.maxHp;
    restored.player.hp = restored.player.maxHp;
    stepMapSession(session, idle);
    stepMapSession(restored, idle);
  }
  assert.equal(prototypeWalls(session).length, 0);
  assert.equal(prototypeWalls(restored).length, 0);
});
