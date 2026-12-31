// tests/unit/persistence.test.ts
// Version-2 snapshots for the replacement map and retained boss/elite arenas.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createMapSession,
  enterMapArena,
  leaveMapArena,
  stepMapSession,
  teleportMapSession,
} from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import {
  loadMapSessionJSON,
  mapSessionFromJSON,
  mapSessionToJSON,
} from '../../game/map-persistence.js';
import { mapSessionView } from '../../game/map-view.js';
import { BOSS_COURT } from '../../game/content/field.js';
import { MAP_CONTENT } from '../../game/content/map.js';
import { enqueueCommands } from '../../engine/sim/simulation.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

test('persistence: v2 restores terrain, canonical actors, player state and zone timers', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'training_dummy');
  assert.equal(summoned.ok, true);
  const dummy = session.world.actors.get(summoned.id!)!;
  dummy.hp = 17;
  session.player.hp = 73;
  teleportMapSession(session, { x: -12, y: 14 });
  session.zoneRuntime[0].timerMs = 123;

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.activeArenaId, undefined);
  assert.equal(restored.player.hp, 73);
  assert.deepEqual(restored.player.pos, session.player.pos);
  assert.equal(restored.zoneRuntime[0].timerMs, 123);
  const restoredDummy = restored.world.actors.get(dummy.id)!;
  assert.equal(restoredDummy.hp, 17);
  assert.equal(restored.map.actors.get(dummy.id), restoredDummy, 'map and combat share one actor');
  assert.deepEqual(restored.map.segments.get('test_water_pit')?.liquid, session.map.segments.get('test_water_pit')?.liquid);
});

test('persistence: boss fight state and deterministic continuation survive v2 JSON', () => {
  const session = createMapSession();
  enterMapArena(session, 'boss');
  const field = session.arenas.get('boss')!;
  session.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  for (let i = 0; i < 80; i++) stepMapSession(session, idle);
  assert.ok(field.fight.armed);
  assert.ok(field.ctl.attack);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.activeArenaId, 'boss');
  const restoredField = restored.arenas.get('boss')!;
  assert.equal(restoredField.fight.armed, true);
  assert.equal(restoredField.ctl.current, field.ctl.current);
  assert.equal(restoredField.ctl.attack?.patternId, field.ctl.attack?.patternId);
  assert.equal(restoredField.ctl.attack?.stageElapsedMs, field.ctl.attack?.stageElapsedMs);
  assert.equal(restoredField.world.rng.getState(), field.world.rng.getState());
  assert.equal(restoredField.world.actors.get('boss'), restoredField.boss);
  assert.equal(restoredField.world.actors.get('player'), restored.player);

  for (let i = 0; i < 20; i++) {
    stepMapSession(session, idle);
    stepMapSession(restored, idle);
  }
  assert.equal(restoredField.world.timeMs, field.world.timeMs);
  assert.equal(restoredField.boss.hp, field.boss.hp);
  assert.equal(restoredField.ctl.attack?.patternId, field.ctl.attack?.patternId);
});

test('persistence: queued ability actions and cooldowns survive a map round-trip', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'training_dummy');
  assert.equal(summoned.ok, true);
  const dummy = session.world.actors.get(summoned.id!)!;
  dummy.pos = { x: -23.5, y: 19, z: 0 } as typeof dummy.pos;
  dummy.speed = 0;
  teleportMapSession(session, { x: -24.5, y: 19 });
  enqueueCommands(session.sim, [{
    actorId: 'player', moveX: 0, moveY: 0,
    actions: [{ abilityId: 'slash', targetId: dummy.id }],
  }]);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(restored.sim.pendingActions[0]?.action, { abilityId: 'slash', targetId: dummy.id });
  stepMapSession(session, idle);
  stepMapSession(restored, idle);
  assert.equal(restored.world.actors.get(dummy.id)?.hp, dummy.hp);
  assert.equal(
    restored.player.components.abilities?.cooldowns.slash,
    session.player.components.abilities?.cooldowns.slash,
  );

  const restoredAgain = mapSessionFromJSON(mapSessionToJSON(restored));
  assert.equal(
    restoredAgain.player.components.abilities?.cooldowns.slash,
    session.player.components.abilities?.cooldowns.slash,
  );
});

test('persistence: assembly stays definition-owned after a map restore', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'trial_guard');
  assert.equal(summoned.ok, true);
  const guard = session.world.actors.get(summoned.id!)!;
  guard.hp = 17;
  const json = mapSessionToJSON(session);
  const snapshot = JSON.parse(json) as { main: { world: { actors: Array<Record<string, unknown>> } } };
  const savedGuard = snapshot.main.world.actors.find((actor) => actor.id === guard.id);
  assert.ok(savedGuard);
  assert.equal('assembly' in savedGuard, false);

  const restored = mapSessionFromJSON(json);
  const restoredGuard = restored.world.actors.get(guard.id)!;
  assert.equal(restoredGuard.hp, 17);
  assert.equal('assembly' in restoredGuard, false);
  const viewGuard = mapSessionView(restored).actors.find((actor) => actor.id === guard.id);
  assert.equal(viewGuard?.parts?.length, 6);
  assert.notEqual(viewGuard?.parts, restored.defs.actors.get(restoredGuard.defId)?.assembly?.parts);
});

test('persistence: returning from an arena restores the main-map player body', () => {
  const session = createMapSession();
  session.player.hp = 77;
  teleportMapSession(session, { x: -12, y: 14 });
  const mainPosition = { ...session.player.pos };
  enterMapArena(session, 'boss');
  leaveMapArena(session);
  assert.deepEqual(session.player.pos, mainPosition);
  assert.equal(session.player.hp, 77);
  assert.equal(session.map.actors.get('player'), session.player);
  assert.equal(session.world.actors.get('player'), session.player);
});

test('persistence: v2 retains authored map content and gameplay flags', () => {
  const session = createMapSession({
    ...MAP_CONTENT,
    zones: [],
    labels: [{ id: 'custom', text: 'CUSTOM MAP', pos: { x: 1, y: 2 } }],
    rangedAutoAttack: false,
    debugSummons: false,
  });
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.content.zones.length, 0);
  assert.equal(restored.content.labels[0]?.text, 'CUSTOM MAP');
  assert.equal(restored.content.rangedAutoAttack, false);
  assert.equal(restored.content.debugSummons, false);
  assert.equal((mapSessionView(restored).labels ?? []).some((label) => label.text === 'CUSTOM MAP'), true);
});

test('persistence: v1 is reset explicitly and malformed v2 cannot silently lose the map', () => {
  const result = loadMapSessionJSON(JSON.stringify({ version: 1, scenes: {} }));
  assert.equal(result.action, 'reset');
  assert.equal(result.version, 1);
  assert.equal(result.session.activeArenaId, undefined);
  assert.throws(() => mapSessionFromJSON(JSON.stringify({ version: 1, scenes: {} })), /unsupported snapshot version/);
  assert.throws(() => loadMapSessionJSON('null'), /malformed snapshot/);
  assert.throws(() => mapSessionFromJSON('null'), /malformed snapshot/);

  const snapshot = JSON.parse(mapSessionToJSON(createMapSession())) as { main: { map?: unknown } };
  delete snapshot.main.map;
  assert.throws(() => mapSessionFromJSON(JSON.stringify(snapshot)), /malformed snapshot/);
});
