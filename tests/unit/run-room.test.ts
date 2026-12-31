import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRNG } from '../../engine/core/rng.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import {
  createRunSession,
  chooseRunDoor,
  isRunDoorLocked,
  stepRunSession,
  tickRunSession,
} from '../../game/run-session.js';
import { ROOM_PRESETS, roomActorSpecs, roomPresetById } from '../../game/content/rooms.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { mapSessionView } from '../../game/map-view.js';
import { teleportMapSession, type MapSession } from '../../game/map-session.js';
import { isTargetViewActor } from '../../game/view-state.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function step(session: MapSession, count = 1): void {
  for (let i = 0; i < count; i += 1) stepRunSession(session, idle);
}

function plainRun(session: MapSession) {
  return JSON.parse(JSON.stringify(session.run));
}

test('run tutorial: seeded 1–3 stationary dummy actors, four doors, canonical registration', () => {
  for (const seed of [1, 42, 20261230, 99]) {
    const session = createRunSession(seed);
    assert.ok(session.run);
    assert.equal(session.run.currentPresetId, 'tutorial');
    assert.equal(session.run.doors.length, 4);
    assert.deepEqual(session.run.doors.map((door) => door.direction).sort(), ['left', 'north', 'right', 'south']);
    assert.ok(session.targets.length >= 1 && session.targets.length <= 3);
    assert.equal(session.world.actors.size, session.targets.length + 1);
    for (const actor of session.targets) {
      assert.ok(actor.defId === 'tutorial_dummy' || actor.defId === 'tutorial_dummy_alt');
      assert.equal(actor.speed, 0, 'tutorial dummies do not wander');
      assert.equal(actor.components.ai, undefined, 'tutorial dummies need no AI controller');
      assert.equal(session.aiControllers.has(actor.id), false);
      assert.equal(session.map.actors.get(actor.id), actor);
    }
    assert.equal(session.map.actors.get(session.player.id), session.player);
  }
});

test('run layout: same seed and door route reproduce rooms, actors and layout RNG', () => {
  const make = () => {
    const session = createRunSession(7331);
    chooseRunDoor(session, 'north');
    chooseRunDoor(session, 'right');
    return session;
  };
  const a = make();
  const b = make();
  assert.deepEqual(plainRun(a), plainRun(b));
  assert.deepEqual(a.targets.map((actor) => ({ id: actor.id, defId: actor.defId, pos: actor.pos })),
    b.targets.map((actor) => ({ id: actor.id, defId: actor.defId, pos: actor.pos })));
  assert.equal(a.world.rng.getState(), b.world.rng.getState());
  assert.equal(a.run!.rngState, b.run!.rngState);
  assert.equal(a.run!.doorDirections.length, a.run!.path.length - 1);
});

test('run presets: every authored preset has valid deterministic actor specs', () => {
  for (const preset of ROOM_PRESETS) {
    const a = roomActorSpecs(preset, createRNG(123));
    const b = roomActorSpecs(preset, createRNG(123));
    assert.deepEqual(a, b, preset.id);
    assert.ok(a.length > 0, preset.id);
    for (const spec of a) assert.ok(Number.isFinite(spec.pos.x) && Number.isFinite(spec.pos.y));
    if (preset.kind === 'tutorial') assert.ok(a.length >= 1 && a.length <= 3);
    if (preset.kind === 'merchant') assert.equal(a[0].target, false);
    if (preset.kind === 'boss') assert.equal(a[0].defId, 'warden');
  }
  assert.equal(roomPresetById('tutorial').kind, 'tutorial');
});

test('run transition: old room is unloaded, player is retained, and all old doors lock permanently', () => {
  const session = createRunSession(42);
  const player = session.player;
  const oldWorld = session.world;
  const oldMap = session.map;
  const oldRoomId = session.run!.currentRoomId;
  const oldActorIds = [...session.world.actors.keys()];
  session.player.components.dodge = { cooldownUntilMs: 1234 };
  const oldMapPlayer = session.map.actors.get(player.id);
  if (oldMapPlayer) oldMapPlayer.dodgeCooldownUntilMs = 1234;

  const result = chooseRunDoor(session, 'right');
  assert.equal(result.ok, true);
  assert.notEqual(session.run!.currentRoomId, oldRoomId);
  assert.equal(session.player, player);
  assert.equal(oldWorld.actors.size, 0);
  assert.equal(oldMap.actors.size, 0);
  for (const id of oldActorIds) {
    if (id === player.id) assert.equal(session.world.actors.get(id), player);
    else assert.equal(session.world.actors.has(id), false);
  }
  assert.equal(session.map.actors.get(player.id), player);
  assert.equal(session.map.actors.get(player.id)?.dodgeCooldownUntilMs, 1234);
  assert.equal(player.components.dodge?.cooldownUntilMs, 1234);
  assert.deepEqual(session.run!.lockedDoors[oldRoomId], ['north_door', 'right_door', 'south_door', 'left_door']);
  assert.equal(session.run!.visitedIds.filter((id) => id === oldRoomId).length, 1);
  assert.equal(session.run!.doorDirections.at(-1), 'right');
  assert.equal(isRunDoorLocked({ ...session.run!, currentRoomId: oldRoomId }, 'right_door'), true);
});

test('run transition: locked doors reject without changing the current room', () => {
  const session = createRunSession(42);
  const before = plainRun(session);
  session.run!.lockedDoors[session.run!.currentRoomId] = ['right_door'];
  const result = chooseRunDoor(session, 'right');
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /locked/);
  assert.equal(session.run!.currentRoomId, before.currentRoomId);
  assert.equal(session.run!.path.length, before.path.length);
});

test('run doors: physical entry is edge-latched and cannot retrigger after loading', () => {
  const session = createRunSession(42);
  const door = session.run!.doors.find((candidate) => candidate.direction === 'right')!;
  session.run!.lockedDoors[session.run!.currentRoomId] = [door.id];
  const center = { x: (door.rect.minX + door.rect.maxX) / 2, y: (door.rect.minY + door.rect.maxY) / 2 };
  teleportMapSession(session, center);
  const room = session.run!.currentRoomId;
  assert.equal(tickRunSession(session), undefined);
  assert.equal(session.run!.doorOccupancy[door.id], true);

  // Unlocking while the player remains in the doorway must not create a new edge.
  session.run!.lockedDoors[session.run!.currentRoomId] = [];
  assert.equal(tickRunSession(session), undefined);
  assert.equal(session.run!.currentRoomId, room);
  teleportMapSession(session, { x: 0, y: 0 });
  tickRunSession(session);
  teleportMapSession(session, center);
  const result = tickRunSession(session);
  assert.equal(result?.ok, true);
  assert.notEqual(session.run!.currentRoomId, room);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(plainRun(restored), plainRun(session));
  assert.equal(tickRunSession(restored), undefined, 'spawn is not a door entry edge');
});

test('run transition: save/load restores route, locks, doors, world RNG and future layout', () => {
  const session = createRunSession(9182);
  chooseRunDoor(session, 'left');
  step(session, 3);
  chooseRunDoor(session, 'south');
  const before = plainRun(session);
  const worldRng = session.world.rng.getState();
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(plainRun(restored), before);
  assert.equal(restored.world.rng.getState(), worldRng);
  assert.equal(restored.map.actors.get(restored.player.id), restored.player);
  assert.deepEqual(restored.targets.map((actor) => actor.defId), session.targets.map((actor) => actor.defId));

  const earlySnapshot = JSON.parse(mapSessionToJSON(session));
  delete earlySnapshot.content.actorDefs;
  const earlyRestored = mapSessionFromJSON(JSON.stringify(earlySnapshot));
  assert.equal(earlyRestored.defs.actors.has('room_merchant'), true);
  assert.equal(earlyRestored.defs.actors.has('room_elite'), true);

  const a = chooseRunDoor(session, 'north');
  const b = chooseRunDoor(restored, 'north');
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(plainRun(restored), plainRun(session));
  assert.deepEqual(restored.targets.map((actor) => ({ id: actor.id, defId: actor.defId, pos: actor.pos })),
    session.targets.map((actor) => ({ id: actor.id, defId: actor.defId, pos: actor.pos })));
});

test('run view: doors are visible and neutral merchants are not targetable view actors', () => {
  const session = createRunSession(42);
  const view = mapSessionView(session);
  assert.equal(view.zones.filter((zone) => zone.color === 'portal' || zone.color === 'danger')
    .filter((zone) => zone.label?.includes('DOOR')).length, 4);
  const merchant = {
    id: 'merchant', kind: 'merchant' as const, alive: true, x: 0, y: 0, half: 1, color: 0,
  };
  assert.equal(isTargetViewActor(merchant), false);
});

test('run fixed step: door transition occurs on the canonical fixed-step path', () => {
  const session = createRunSession(42);
  const door = session.run!.doors.find((candidate) => candidate.direction === 'north')!;
  teleportMapSession(session, { x: (door.rect.minX + door.rect.maxX) / 2, y: door.rect.minY + 1 });
  step(session);
  assert.notEqual(session.run!.currentRoomId, `room_42_0_tutorial`);
  assert.ok(session.world.timeMs >= FIXED_STEP_MS);
});
