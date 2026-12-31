// tests/unit/manual-deformation.test.ts
// The manual-only, opt-in temporary-wall deformation prototype.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import { resolveMove, segmentBlocked } from '../../engine/sim/collision.js';
import { ensureFlowField, flowDirectionAt } from '../../engine/sim/flowfield.js';
import { createWorldSession, goToWorldScene, stepWorldSession } from '../../game/world.js';
import { worldSessionFromJSON, worldSessionToJSON } from '../../game/persistence.js';
import { worldSessionView } from '../../game/world-view.js';
import {
  clearManualDeformation,
  MANUAL_DEFORMATION_ID_PREFIX,
  MANUAL_DEFORMATION_TTL_MS,
  raiseManualDeformation,
} from '../../game/manual-deformation.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];
const prototypeWalls = (session: ReturnType<typeof createWorldSession>) =>
  (session.world.obstacles ?? []).filter((obstacle) => obstacle.id.startsWith(`${MANUAL_DEFORMATION_ID_PREFIX}_`));

test('manual deformation: opt-in temporary walls are scoped to the manual range and visible', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'training');
  const trainingObstacles = session.world.obstacles?.map((obstacle) => obstacle.id) ?? [];
  const rejected = raiseManualDeformation(session);
  assert.equal(rejected.ok, false);
  assert.deepEqual(session.world.obstacles?.map((obstacle) => obstacle.id) ?? [], trainingObstacles);

  goToWorldScene(session, 'manual');
  const staticIds = (session.world.obstacles ?? []).map((obstacle) => obstacle.id);
  const raised = raiseManualDeformation(session);
  assert.equal(raised.ok, true);
  assert.ok((raised.ids?.length ?? 0) > 0);
  const walls = prototypeWalls(session);
  assert.equal(walls.length, raised.ids?.length);
  assert.ok(walls.every((wall) => wall.expiresAtMs !== undefined && wall.expiresAtMs > session.world.timeMs));
  for (const id of staticIds) assert.ok((session.world.obstacles ?? []).some((obstacle) => obstacle.id === id));
  const viewWalls = worldSessionView(session).walls;
  assert.equal(viewWalls.length, session.world.obstacles?.length);
  assert.ok(viewWalls.some((wall) => wall.minX >= -24 && wall.maxX <= -16));

  const cleared = clearManualDeformation(session);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.removed, walls.length);
  assert.equal(prototypeWalls(session).length, 0);
  assert.deepEqual((session.world.obstacles ?? []).map((obstacle) => obstacle.id), staticIds);
});

test('manual deformation: temporary geometry blocks movement, then TTL reopens the floor', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'manual');
  assert.equal(raiseManualDeformation(session).ok, true);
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
    stepWorldSession(session, idle);
  }
  assert.equal(prototypeWalls(session).length, 0);
  assert.equal(segmentBlocked(session.world.obstacles, from, through), false);
});

test('manual deformation: TTL expiry invalidates cached navigation', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'manual');
  session.player.pos = { x: -25, y: 15 };
  assert.equal(raiseManualDeformation(session).ok, true);

  const target = { x: -20, y: 5 };
  const from = { x: -20, y: 1 };
  const blockedField = ensureFlowField(session.world, target, { budgetCells: 100000, refreshMs: 60000 });
  assert.equal(blockedField.building, false);
  assert.equal(flowDirectionAt(blockedField, from), null, 'the raised wall blocks the cached route');

  const steps = Math.ceil((MANUAL_DEFORMATION_TTL_MS + 100) / FIXED_STEP_MS);
  for (let i = 0; i < steps; i++) {
    session.player.hp = session.player.maxHp;
    stepWorldSession(session, idle);
  }
  assert.equal(prototypeWalls(session).length, 0);
  assert.equal(session.world.flowField, undefined, 'expiry invalidates the old blocked route');

  const reopened = ensureFlowField(session.world, target, { budgetCells: 100000, refreshMs: 60000 });
  assert.equal(reopened.building, false);
  assert.notEqual(reopened, blockedField);
  assert.ok(flowDirectionAt(reopened, from) !== null, 'navigation reopens after the TTL');
});

test('manual deformation: inactive TTL survives save/restore and expires on portal return', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'manual');
  session.player.pos = { x: -25, y: 15 };
  assert.equal(raiseManualDeformation(session).ok, true);

  // Leave through the real manual portal, then spend longer than the TTL in the hub.
  session.player.pos = { x: -25, y: 19 };
  session.runtime.state.portalConsumed = false;
  stepWorldSession(session, idle);
  assert.equal(session.currentSceneId, 'hub');
  session.player.pos = { x: 0, y: 8 };
  const steps = Math.ceil((MANUAL_DEFORMATION_TTL_MS + 100) / FIXED_STEP_MS);
  for (let i = 0; i < steps; i++) {
    session.player.hp = session.player.maxHp;
    stepWorldSession(session, idle);
  }

  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  assert.equal(restored.currentSceneId, 'hub');
  restored.player.pos = { x: 0, y: -8 };
  restored.runtime.state.portalConsumed = false;
  stepWorldSession(restored, idle);
  assert.equal(restored.currentSceneId, 'manual');
  assert.equal(prototypeWalls(restored).length, 0, 'the inactive scene is expired before it is shown');
});

test('manual deformation: clear leaves unrelated temporary and static obstacles untouched', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'manual');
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
  assert.equal(raiseManualDeformation(session).ok, true);
  assert.equal(clearManualDeformation(session).ok, true);
  assert.ok((session.world.obstacles ?? []).some((obstacle) => obstacle.id === unrelated.id));
  for (const id of staticIds) assert.ok((session.world.obstacles ?? []).some((obstacle) => obstacle.id === id));
  assert.equal(prototypeWalls(session).length, 0);
});

test('manual deformation: temporary walls and expiry survive a JSON round-trip', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'manual');
  assert.equal(raiseManualDeformation(session).ok, true);
  const restored = worldSessionFromJSON(worldSessionToJSON(session));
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
    stepWorldSession(session, idle);
    stepWorldSession(restored, idle);
  }
  assert.equal(prototypeWalls(session).length, 0);
  assert.equal(prototypeWalls(restored).length, 0);
});
