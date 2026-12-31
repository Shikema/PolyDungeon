// tests/unit/persistence.test.ts
// Full session snapshots include inactive scenes and suspended chunk actors.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createWorldSession, goToWorldScene, stepWorldSession, updateWorldChunks } from '../../game/world.js';
import { worldSessionFromJSON, worldSessionToJSON } from '../../game/persistence.js';
import { worldSessionView } from '../../game/world-view.js';
import { BOSS_COURT } from '../../game/content/field.js';
import { enqueueCommands, FIXED_STEP_MS, stepFixed } from '../../engine/sim/simulation.js';
import { placedEnemyCatalog } from './placed-enemy-catalog.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

test('persistence: JSON round-trip restores active and suspended scene state', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunkSize: 12, chunkRadius: 0 });
  goToWorldScene(session, 'training');
  const training = session.scenes.get('training')!;
  const dummy = training.targets.find((target) => target.id === 'training_dummy_0')!;
  updateWorldChunks(session);
  assert.equal(training.world.actors.has(dummy.id), false);
  dummy.hp = 17;
  session.player.hp = 73;
  session.player.pos = { x: -17, y: 10 };
  training.zoneTimers[0] = 123;

  goToWorldScene(session, 'hub');
  goToWorldScene(session, 'trial');
  session.player.pos = { x: 10, y: 0 };
  updateWorldChunks(session);
  const json = worldSessionToJSON(session);
  const restored = worldSessionFromJSON(json, placedEnemyCatalog());

  assert.equal(restored.currentSceneId, 'trial');
  assert.equal(restored.player.hp, 73);
  assert.deepEqual(restored.player.pos, { x: 10, y: 0 });
  assert.equal(restored.scenes.get('training')!.zoneTimers[0], 123);
  assert.equal(restored.scenes.get('training')!.suspendedActors.get(dummy.id)!.hp, 17);
  assert.deepEqual(restored.scenes.get('training')!.actorOrder, training.actorOrder);
  assert.equal(restored.world.actors.get('player'), restored.player, 'one shared player object');

  goToWorldScene(restored, 'training');
  assert.equal(restored.targets.find((target) => target.id === dummy.id)!.hp, 17);
  restored.player.pos = { x: -6, y: 7 };
  updateWorldChunks(restored);
  assert.equal(restored.world.actors.get(dummy.id)!.hp, 17, 'suspended actor reloads after restore');
  const expectedOrder = training.actorOrder.filter((id) => restored.world.actors.has(id));
  assert.deepEqual([...restored.world.actors.keys()], expectedOrder, 'canonical actor iteration order survives reload');
});

test('persistence: legacy boss fight state and deterministic continuation survive JSON', () => {
  const session = createWorldSession();
  goToWorldScene(session, 'boss');
  const field = session.scenes.get('boss')!.field!;
  session.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  for (let i = 0; i < 80; i++) stepWorldSession(session, idle);
  assert.ok(field.fight.armed);
  assert.ok(field.ctl.attack);

  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  const restoredField = restored.scenes.get('boss')!.field!;
  assert.equal(restored.currentSceneId, 'boss');
  assert.equal(restoredField.fight.armed, true);
  assert.equal(restoredField.ctl.current, field.ctl.current);
  assert.equal(restoredField.ctl.attack?.patternId, field.ctl.attack?.patternId);
  assert.equal(restoredField.ctl.attack?.stageElapsedMs, field.ctl.attack?.stageElapsedMs);
  assert.equal(restoredField.world.rng.getState(), field.world.rng.getState());
  assert.equal(restoredField.world.actors.get('boss'), restoredField.boss);
  assert.equal(restoredField.world.actors.get('player'), restored.player);

  for (let i = 0; i < 20; i++) {
    stepWorldSession(session, idle);
    stepWorldSession(restored, idle);
  }
  assert.equal(restoredField.world.timeMs, field.world.timeMs);
  assert.equal(restoredField.boss.hp, field.boss.hp);
  assert.equal(restoredField.ctl.attack?.patternId, field.ctl.attack?.patternId);
  assert.ok(Math.abs(restored.world.timeMs - 100 * FIXED_STEP_MS) < 1e-6);
});

test('persistence: ability action queue and cooldown state survive a full session round-trip', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'training');
  const dummy = session.targets.find((target) => target.id === 'training_dummy_0')!;
  session.player.pos = { x: dummy.pos.x - 1.5, y: dummy.pos.y };
  enqueueCommands(session.sim, [
    {
      actorId: 'player',
      moveX: 0,
      moveY: 0,
      actions: [{ abilityId: 'slash', targetId: dummy.id }],
    },
  ]);

  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  assert.deepEqual(restored.sim.pendingActions[0]?.action, { abilityId: 'slash', targetId: dummy.id });
  stepFixed(session.sim);
  stepFixed(restored.sim);
  assert.equal(restored.targets.find((target) => target.id === dummy.id)?.hp, dummy.hp);
  assert.equal(
    restored.player.components.abilities?.cooldowns.slash,
    session.player.components.abilities?.cooldowns.slash,
  );

  const restoredAgain = worldSessionFromJSON(worldSessionToJSON(restored));
  assert.equal(
    restoredAgain.player.components.abilities?.cooldowns.slash,
    session.player.components.abilities?.cooldowns.slash,
  );
});

test('persistence: assembly stays definition-owned and resolves after a session restore', () => {
  const session = createWorldSession(placedEnemyCatalog(), { chunks: false });
  goToWorldScene(session, 'trial');
  const guard = session.world.actors.get('trial_guard_0')!;
  guard.hp = 17;

  const json = worldSessionToJSON(session);
  const snapshot = JSON.parse(json) as {
    scenes: { trial: { world: { actors: Array<Record<string, unknown>> } } };
  };
  const savedGuard = snapshot.scenes.trial.world.actors.find((actor) => actor.id === guard.id);
  assert.ok(savedGuard);
  assert.equal('assembly' in savedGuard, false, 'visual content is not duplicated into Actor gameplay state');

  const restored = worldSessionFromJSON(json, placedEnemyCatalog());
  const restoredGuard = restored.world.actors.get(guard.id)!;
  assert.equal(restoredGuard.hp, 17, 'the existing session snapshot remains lossless');
  assert.equal('assembly' in restoredGuard, false);
  const viewGuard = worldSessionView(restored).actors.find((actor) => actor.id === guard.id);
  assert.equal(viewGuard?.parts?.length, 6, 'fresh definitions restore the primitive assembly view');
  assert.notEqual(viewGuard?.parts, restored.defs.actors.get(restoredGuard.defId)?.assembly?.parts);
});

test('persistence: snapshots reject unknown scenes instead of silently losing state', () => {
  const session = createWorldSession();
  const snapshot = JSON.parse(worldSessionToJSON(session)) as { scenes: Record<string, unknown> };
  snapshot.scenes.unknown = snapshot.scenes.hub;
  assert.throws(() => worldSessionFromJSON(JSON.stringify(snapshot)), /unknown scene/);
});
