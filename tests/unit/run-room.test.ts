import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRNG } from '../../engine/core/rng.js';
import { isEnemyCombatKind } from '../../engine/core/types.js';
import { damageEvent } from '../../engine/core/events.js';
import { FIXED_STEP_MS } from '../../engine/sim/simulation.js';
import {
  createRunSession,
  createReleaseRunSession,
  chooseRoomReward,
  chooseRunDoor,
  isRunDoorLocked,
  syncRoomReward,
  stepRunSession,
  tickRunSession,
} from '../../game/run-session.js';
import {
  ROOM_PRESETS,
  isRoomTransitionAllowed,
  type RoomPresetKind,
  releaseRoomActorSpecs,
  releaseRoomDifficulty,
  roomActorSpecs,
  roomPresetById,
} from '../../game/content/rooms.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { getRunRoomTeleports, MAP_DEFINITION } from '../../game/content/map.js';
import { mapSessionView } from '../../game/map-view.js';
import { setMapSessionChunkLoadRadius, teleportMapSession, type MapSession } from '../../game/map-session.js';
import { isTargetViewActor } from '../../game/view-state.js';
import type { RunDoorDirection } from '../../game/run-state.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];
const doorDirections: readonly RunDoorDirection[] = ['right', 'left', 'north', 'south'];

function step(session: MapSession, count = 1): void {
  for (let i = 0; i < count; i += 1) stepRunSession(session, idle);
}

function plainRun(session: MapSession) {
  return JSON.parse(JSON.stringify(session.run));
}

function defeatRunEnemies(session: MapSession): void {
  for (const actor of [...session.world.actors.values()]) {
    if (actor.team === 'enemy' && actor.alive && actor.hp > 0) {
      session.pipe.resolveEvent(session.world, damageEvent({
        sourceId: 'test', targetId: actor.id, damageType: 'pure', amount: actor.hp + 1,
      }));
    }
  }
}

function claimReleaseReward(session: MapSession): void {
  const reward = syncRoomReward(session);
  if (reward?.status !== 'pending') return;
  const offer = reward.offers[0];
  assert.ok(offer);
  assert.equal(chooseRoomReward(session, offer.catalogId).ok, true);
}

function assertOppositeArrival(
  session: MapSession,
  direction: RunDoorDirection,
  previousSpawn: { x: number; y: number },
): void {
  const pos = session.player.pos;
  assert.notDeepEqual({ x: pos.x, y: pos.y }, previousSpawn, 'a transition must not reuse the initial spawn');
  const bounds = session.map.definition.bounds;
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  if (direction === 'right') assert.ok(pos.x < centerX, 'right exit arrives on the left side');
  if (direction === 'left') assert.ok(pos.x > centerX, 'left exit arrives on the right side');
  if (direction === 'north') assert.ok(pos.y > centerY, 'north exit arrives on the south side');
  if (direction === 'south') assert.ok(pos.y < centerY, 'south exit arrives on the north side');

  const opposite = { right: 'left', left: 'right', north: 'south', south: 'north' } as const;
  const door = session.run!.doors.find((candidate) => candidate.direction === opposite[direction])!;
  const radius = session.player.radius;
  if (direction === 'right') assert.ok(pos.x > door.rect.maxX + radius);
  if (direction === 'left') assert.ok(pos.x < door.rect.minX - radius);
  if (direction === 'north') assert.ok(pos.y < door.rect.minY - radius);
  if (direction === 'south') assert.ok(pos.y > door.rect.maxY + radius);
  assert.ok(pos.x >= bounds.minX + radius && pos.x <= bounds.maxX - radius);
  assert.ok(pos.y >= bounds.minY + radius && pos.y <= bounds.maxY - radius);
  assert.equal(session.main.playerPos.x, pos.x);
  assert.equal(session.main.playerPos.y, pos.y);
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

test('release start reuses authored tutorial dummies and preserves later release counts', () => {
  for (const seed of [1, 42, 20261230, 99]) {
    const session = createReleaseRunSession(seed);
    const authored = roomActorSpecs(roomPresetById('tutorial'), createRNG(seed));
    assert.equal(session.run?.mode, 'release');
    assert.equal(session.run?.currentPresetId, 'tutorial');
    assert.ok(session.targets.length >= 1 && session.targets.length <= 3);
    assert.equal(session.world.actors.size, session.targets.length + 1);
    assert.equal(session.world.enemySpawned, session.targets.length);
    assert.deepEqual(
      session.targets.map((actor) => ({ defId: actor.defId, pos: { x: actor.pos.x, y: actor.pos.y } })),
      authored.map((spec) => ({ defId: spec.defId, pos: spec.pos })),
    );
    for (const actor of session.targets) {
      assert.ok(actor.defId === 'tutorial_dummy' || actor.defId === 'tutorial_dummy_alt');
      assert.equal(actor.speed, 0);
      assert.equal(actor.components.ai, undefined);
      assert.equal(session.aiControllers.has(actor.id), false);
    }

    defeatRunEnemies(session);
    claimReleaseReward(session);
    assert.equal(chooseRunDoor(session, 'right').ok, true);
    assert.equal(session.run?.roomCounter, 1);
    assert.notEqual(session.run?.currentPresetId, 'tutorial');
  }

  // The first transition still uses the existing release formula: room 2 has 10 mobs.
  assert.equal(releaseRoomActorSpecs(roomPresetById('mob'), createRNG(42), 2).length, 10);
});

test('run rooms: compact 9×9 chunk grid keeps doors close and actors in bounds', () => {
  const session = createRunSession(42);
  const definition = session.map.definition;
  const bounds = definition.bounds;
  assert.deepEqual(bounds, { minX: -18, minY: -18, maxX: 18, maxY: 18 });
  assert.equal((bounds.maxX - bounds.minX) / definition.chunkSize!, 9);
  assert.equal((bounds.maxY - bounds.minY) / definition.chunkSize!, 9);
  assert.equal(definition.chunkSize, 4);
  assert.equal(definition.cellSize, 1);
  assert.equal(session.chunkTerrain!.manager.chunks.size, 81);
  assert.equal(session.map.segments.size, 81 * 16);
  assert.deepEqual(session.map.segments.get('test_water_pit')?.rect,
    { minX: 0, minY: 0, maxX: 1, maxY: 1 });

  const spawn = session.content.spawn;
  assert.deepEqual(spawn, { x: 0.5, y: -2.5 });
  assert.deepEqual(session.run!.doors.find((door) => door.direction === 'north')?.rect,
    { minX: -3, maxX: 3, minY: -18, maxY: -16 });
  assert.deepEqual(session.run!.doors.find((door) => door.direction === 'right')?.rect,
    { minX: 16, maxX: 18, minY: -3, maxY: 3 });
  for (const door of session.run!.doors) {
    const nearestX = Math.max(door.rect.minX, Math.min(spawn.x, door.rect.maxX));
    const nearestY = Math.max(door.rect.minY, Math.min(spawn.y, door.rect.maxY));
    assert.ok(Math.hypot(nearestX - spawn.x, nearestY - spawn.y) <= 40,
      `${door.direction} door should be reachable without crossing the old map`);
  }
  for (const preset of ROOM_PRESETS) {
    for (const spec of roomActorSpecs(preset, createRNG(123))) {
      assert.ok(spec.pos.x >= bounds.minX && spec.pos.x <= bounds.maxX
        && spec.pos.y >= bounds.minY && spec.pos.y <= bounds.maxY,
      `${preset.id} actor spawn stays inside the compact room`);
    }
  }

  defeatRunEnemies(session);
  assert.equal(chooseRunDoor(session, 'right').ok, true);
  assert.equal((session.map.definition.bounds.maxX - session.map.definition.bounds.minX)
    / session.map.definition.chunkSize!, 9);
  assert.equal(session.map.segments.size, 81 * 16);
  assert.equal([...session.map.segments.values()].some((segment) => segment.kind === 'pit'), false);
});

test('run rooms: scaled authored content and the smaller layout survive v2 save/load', () => {
  const session = createRunSession(42);
  const chill = session.content.zones.find((zone) => zone.id === 'map_chill');
  assert.deepEqual(chill?.area, { shape: 'rect', x: -6, y: 7, w: 5, h: 4 });
  const damage = session.content.zones.find((zone) => zone.id === 'map_damage');
  assert.deepEqual(damage?.area, { shape: 'circle', x: 6, y: 1, radius: 2.5 });
  assert.deepEqual(session.content.obstacles[0], {
    id: 'map_cover_west', minX: -7, minY: -1, maxX: -5, maxY: 1,
  });
  assert.ok(session.content.labels.every((label) => label.pos.x >= -18 && label.pos.x <= 18
    && label.pos.y >= -18 && label.pos.y <= 18));
  assert.deepEqual(MAP_DEFINITION.bounds, { minX: -80, minY: -80, maxX: 80, maxY: 80 });
  assert.equal(MAP_DEFINITION.chunkSize, 8);
  assert.equal(MAP_DEFINITION.cellSize, 2);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(restored.map.definition.bounds, session.map.definition.bounds);
  assert.equal(restored.map.definition.chunkSize, 4);
  assert.equal(restored.map.definition.cellSize, 1);
  assert.deepEqual(restored.content.spawn, session.content.spawn);
  assert.deepEqual(restored.content.zones, session.content.zones);
  assert.deepEqual(restored.run?.doors, session.run?.doors);
  assert.equal(restored.chunkTerrain?.manager.size, 4);
  assert.equal(restored.chunkTerrain?.manager.chunks.size, 81);
  assert.deepEqual(restored.player.pos, session.player.pos);
  for (const target of getRunRoomTeleports()) {
    if (target.arenaId) continue;
    assert.ok(target.x >= -18 && target.x <= 18 && target.y >= -18 && target.y <= 18,
      `${target.label} stays inside the resized room`);
  }
});

test('release formations keep every actor body in bounds, clear of the pit, and separated', () => {
  const session = createRunSession(42);
  const bounds = session.map.definition.bounds;
  const pit = session.map.segments.get('test_water_pit')!.rect;
  for (const preset of ROOM_PRESETS) {
    const specs = releaseRoomActorSpecs(preset, createRNG(42), 100);
    const actors = specs.map((spec) => ({ ...spec, def: session.defs.actors.get(spec.defId) }));
    for (const actor of actors) {
      const radius = actor.def.radius;
      assert.ok(actor.pos.x - radius >= bounds.minX && actor.pos.x + radius <= bounds.maxX
        && actor.pos.y - radius >= bounds.minY && actor.pos.y + radius <= bounds.maxY,
      `${preset.id}/${actor.defId} body stays inside the room`);
      assert.equal(actor.pos.x + radius > pit.minX && actor.pos.x - radius < pit.maxX
        && actor.pos.y + radius > pit.minY && actor.pos.y - radius < pit.maxY, false,
      `${preset.id}/${actor.defId} body clears the water pit`);
    }
    for (let i = 0; i < actors.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        const a = actors[i];
        const b = actors[j];
        const distance = Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y);
        assert.ok(distance + 1e-9 >= a.def.radius + b.def.radius,
          `${preset.id} actors ${i}/${j} do not overlap`);
      }
    }
  }
});

test('run layout: same seed and door route reproduce rooms, actors and layout RNG', () => {
  const make = () => {
    const session = createRunSession(7331);
    defeatRunEnemies(session);
    chooseRunDoor(session, 'north');
    defeatRunEnemies(session);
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

test('release transition scales live room actors by the new room difficulty', () => {
  const session = createReleaseRunSession(42);
  defeatRunEnemies(session);
  claimReleaseReward(session);
  assert.equal(chooseRunDoor(session, 'right').ok, true);
  assert.equal(session.run?.roomCounter, 1);
  const difficulty = releaseRoomDifficulty(2);
  const enemies = session.targets.filter((actor) => {
    const def = session.defs.actors.tryGet(actor.defId);
    return def?.team === 'enemy' && isEnemyCombatKind(def.kind);
  });
  assert.ok(enemies.length > 0);
  for (const actor of enemies) {
    const def = session.defs.actors.get(actor.defId);
    assert.ok(Math.abs(actor.maxHp - def.maxHp * difficulty) < 1e-9, actor.defId);
    assert.equal(actor.hp, actor.maxHp);
    if (actor.components.enemyAI) assert.equal(actor.components.enemyAI.hpMultiplier, difficulty);
  }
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

test('room sequence allows the requested successors and treats combined as a special room', () => {
  const sequentialKinds = ['boss', 'merchant', 'mob', 'elite'] as const;
  const expected: Record<(typeof sequentialKinds)[number], readonly RoomPresetKind[]> = {
    boss: ['mob', 'elite', 'merchant', 'combined'],
    merchant: ['mob', 'elite', 'boss', 'combined'],
    mob: ['mob', 'elite', 'boss', 'merchant', 'combined'],
    elite: ['mob', 'elite', 'boss', 'merchant', 'combined'],
  };
  for (const current of sequentialKinds) {
    for (const next of ROOM_PRESETS.map((preset) => preset.kind)) {
      assert.equal(isRoomTransitionAllowed(current, next), expected[current].includes(next),
        `${current} -> ${next}`);
    }
  }
  for (const next of ['mob', 'merchant', 'boss', 'elite', 'combined'] as const) {
    assert.equal(isRoomTransitionAllowed('tutorial', next), true, `tutorial -> ${next}`);
  }
  assert.equal(isRoomTransitionAllowed('tutorial', 'tutorial'), false);
  for (const next of ROOM_PRESETS.map((preset) => preset.kind)) {
    assert.equal(isRoomTransitionAllowed('combined', next), next !== 'combined' && next !== 'tutorial',
      `combined -> ${next}`);
  }
});

test('door selection rerolls each forbidden consecutive role deterministically', () => {
  // These RNG states select boss, merchant and combined respectively from the
  // original five-choice pool, so each case exercises the forbidden first draw.
  const cases = [
    ['boss', 6],
    ['merchant', 12],
    ['combined', 4],
  ] as const;
  for (const [current, rngState] of cases) {
    const session = createRunSession(42);
    session.run!.currentPresetId = current;
    session.run!.rngState = rngState;
    defeatRunEnemies(session);
    const result = chooseRunDoor(session, 'right');
    assert.equal(result.ok, true, `${current}: ${result.reason ?? ''}`);
    const next = session.run!.currentPresetId as RoomPresetKind;
    assert.notEqual(next, current, `${current} repeated consecutively`);
    assert.equal(isRoomTransitionAllowed(current, next), true, `${current} -> ${next}`);
  }
});

test('seeded room sequences respect every consecutive-room restriction', () => {
  for (const mode of ['test', 'release'] as const) {
    for (const seed of [1, 5, 42, 7331, 9182, 20261230, 99]) {
      const session = mode === 'test' ? createRunSession(seed) : createReleaseRunSession(seed);
      let previous = session.run!.currentPresetId;
      for (let index = 0; index < 16; index += 1) {
        defeatRunEnemies(session);
        if (mode === 'release') claimReleaseReward(session);
        const result = chooseRunDoor(session, doorDirections[index % doorDirections.length]);
        assert.equal(result.ok, true, `${mode}/${seed}: ${result.reason ?? ''}`);
        const next = session.run!.currentPresetId;
        assert.equal(isRoomTransitionAllowed(previous as 'boss', next as 'boss'), true,
          `${mode}/${seed}: forbidden ${previous} -> ${next}`);
        previous = next;
      }
    }
  }
});

test('run transition: old room is unloaded, player is retained, and all old doors lock permanently', () => {
  const session = createRunSession(42);
  const player = session.player;
  const oldWorld = session.world;
  const oldMap = session.map;
  const oldRoomId = session.run!.currentRoomId;
  const oldActorIds = [...session.world.actors.keys()];
  defeatRunEnemies(session);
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

test('run transition: next room drops inherited test-range visuals and content', () => {
  const session = createRunSession(42);
  const oldLabels = mapSessionView(session).labels?.map((label) => label.text) ?? [];
  setMapSessionChunkLoadRadius(session, 7);
  defeatRunEnemies(session);
  assert.equal(chooseRunDoor(session, 'right').ok, true);

  const view = mapSessionView(session);
  assert.equal(session.chunkLoadRadius, 7);
  assert.equal(session.content.zones.length, 0);
  assert.deepEqual(session.content.obstacles, []);
  assert.equal(session.content.labels.length, 1);
  assert.equal(view.labels?.some((label) => oldLabels.includes(label.text)), false);
  assert.equal(view.walls.length, 0);
  assert.equal([...session.map.segments.values()].some((segment) => segment.kind === 'pit'), false);
  assert.equal(view.zones.some((zone) => zone.color === 'pit'), false);
});

test('run doors: direct transitions arrive on the opposite side in all four directions', () => {
  for (const direction of doorDirections) {
    const session = createRunSession(42);
    const previousSpawn = { ...session.content.spawn };
    defeatRunEnemies(session);
    assert.equal(chooseRunDoor(session, direction).ok, true, direction);
    assertOppositeArrival(session, direction, previousSpawn);

    const restored = mapSessionFromJSON(mapSessionToJSON(session));
    assert.deepEqual(restored.player.pos, session.player.pos, `${direction} save/load position`);
    assert.deepEqual(restored.main.playerPos, session.main.playerPos, `${direction} saved main position`);
    assert.equal(tickRunSession(restored), undefined, `${direction} arrival is not a new door edge`);
  }
});

test('run doors: physical entry uses the same opposite-side arrival', () => {
  for (const direction of doorDirections) {
    const session = createRunSession(42);
    const previousSpawn = { ...session.content.spawn };
    defeatRunEnemies(session);
    const door = session.run!.doors.find((candidate) => candidate.direction === direction)!;
    teleportMapSession(session, {
      x: (door.rect.minX + door.rect.maxX) / 2,
      y: (door.rect.minY + door.rect.maxY) / 2,
    });
    assert.equal(tickRunSession(session)?.ok, true, direction);
    assertOppositeArrival(session, direction, previousSpawn);
    assert.equal(tickRunSession(session), undefined, `${direction} arrival does not retrigger`);
  }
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

test('run doors: living enemies block direct and physical exits until defeated', () => {
  const session = createRunSession(42);
  const room = session.run!.currentRoomId;
  const before = plainRun(session);
  const direct = chooseRunDoor(session, 'right');
  assert.equal(direct.ok, false);
  assert.match(direct.reason ?? '', /enem/i);
  assert.deepEqual(plainRun(session), before);

  const view = mapSessionView(session);
  assert.equal(view.zones.filter((zone) => zone.label?.includes('ENEMIES REMAIN')).length, 4);

  const door = session.run!.doors.find((candidate) => candidate.direction === 'right')!;
  teleportMapSession(session, {
    x: (door.rect.minX + door.rect.maxX) / 2,
    y: (door.rect.minY + door.rect.maxY) / 2,
  });
  const physical = tickRunSession(session);
  assert.equal(physical?.ok, false);
  assert.equal(session.run!.currentRoomId, room);
  assert.equal(session.run!.path.length, before.path.length);

  defeatRunEnemies(session);
  assert.equal(chooseRunDoor(session, 'right').ok, true);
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
  defeatRunEnemies(session);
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
  defeatRunEnemies(session);
  chooseRunDoor(session, 'left');
  step(session, 3);
  defeatRunEnemies(session);
  chooseRunDoor(session, 'south');
  defeatRunEnemies(session);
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

  const earlyWithoutContent = JSON.parse(mapSessionToJSON(session));
  delete earlyWithoutContent.content;
  const cleanEarlyRestored = mapSessionFromJSON(JSON.stringify(earlyWithoutContent));
  assert.equal(cleanEarlyRestored.content.definition.id, session.content.definition.id);
  assert.equal(cleanEarlyRestored.content.zones.length, 0);
  assert.deepEqual(cleanEarlyRestored.content.obstacles, []);
  assert.equal([...cleanEarlyRestored.map.segments.values()].some((segment) => segment.kind === 'pit'), false);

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
  defeatRunEnemies(session);
  const door = session.run!.doors.find((candidate) => candidate.direction === 'north')!;
  teleportMapSession(session, { x: (door.rect.minX + door.rect.maxX) / 2, y: door.rect.minY + 1 });
  step(session);
  assert.notEqual(session.run!.currentRoomId, `room_42_0_tutorial`);
  assert.ok(session.world.timeMs >= FIXED_STEP_MS);
});

test('run room spawn: canonical targets replace the old scene pool without stale actors', () => {
  const session = createRunSession(42);
  const oldTargets = [...session.targets];
  step(session);
  assert.deepEqual(
    new Set(session.sim.heroTargetPool ?? []),
    new Set(oldTargets.map((actor) => actor.id)),
    'the initial room pool is exactly its registered canonical targets',
  );

  defeatRunEnemies(session);
  const transition = chooseRunDoor(session, 'right');
  assert.equal(transition.ok, true, transition.reason);
  const nextTargets = [...session.targets];
  assert.ok(nextTargets.length > 0, 'the next room materializes combat targets');
  assert.ok(nextTargets.every((actor) => session.world.actors.get(actor.id) === actor));
  assert.ok(nextTargets.every((actor) => session.map.actors.has(actor.id)));
  assert.equal(
    oldTargets.some((actor) => nextTargets.some((next) => next === actor)),
    false,
    'old room bodies are not reused',
  );

  step(session);
  assert.deepEqual(
    new Set(session.sim.heroTargetPool ?? []),
    new Set(nextTargets.map((actor) => actor.id)),
    'the next room pool contains new spawns and no stale canonical actor',
  );
});
