// Live scene integration for opt-in pattern AI. These tests deliberately use the
// production catalog and the debug summon entry point: ordinary enemies are not
// placed in map scenes, so the manual range is the AI-test route.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { statusApplyEvent } from '../../engine/core/events.js';
import { setAbilityCooldown } from '../../engine/sim/abilities.js';
import type { BossAttackState } from '../../engine/sim/boss.js';
import type { StatusResult } from '../../engine/core/results.js';
import { summonDebugActor } from '../../game/debug-content.js';
import { MANUAL_DEBUG_ACTOR_BUTTONS } from '../../game/content/manual.js';
import { WORLD_ACTOR_DEFS, WORLD_SCENE_CATALOG } from '../../game/content/scenes.js';
import { worldSessionFromJSON, worldSessionToJSON } from '../../game/persistence.js';
import {
  createWorldSession,
  goToWorldScene,
  stepWorldSession,
  updateWorldChunks,
  type WorldSession,
} from '../../game/world.js';
import { worldSessionView } from '../../game/world-view.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function manualSession(chunks = false): WorldSession {
  const session = createWorldSession(undefined, { chunks });
  goToWorldScene(session, 'manual');
  session.player.pos = { x: 0, y: 0 };
  // Keep scripted pattern tests focused on AI rather than auto-attack or death.
  // The opt-in ranged vertical slice has its own cooldown; disable that fallback
  // here just as the legacy slash mirror is disabled, without changing scene content.
  session.attackCooldownMs = 1_000_000_000;
  setAbilityCooldown(session.player, 'arc_bolt', Number.MAX_SAFE_INTEGER);
  return session;
}

function summonedController(session: WorldSession, defId: string) {
  const result = summonDebugActor(session, defId);
  assert.equal(result.ok, true, result.reason ?? `${defId} could not be summoned`);
  const actor = session.world.actors.get(result.id!);
  assert.ok(actor, `${defId} was not added to the live world`);
  const controller = session.scenes.get(session.currentSceneId)!.aiControllers.get(actor.id);
  assert.ok(controller, `${defId} did not receive a scene-owned controller`);
  return { actor, controller };
}

test('live AI: map placements are empty and every AI debug definition gets the right controller', () => {
  const session = manualSession();
  for (const scene of WORLD_SCENE_CATALOG.scenes) {
    assert.equal(scene.actors?.length ?? 0, 0, `${scene.id} must not place ordinary enemies`);
  }
  assert.equal(session.targets.length, 0, 'the manual range starts without placed enemies');

  const buttons = new Set(MANUAL_DEBUG_ACTOR_BUTTONS.map((button) => button.defId));
  const aiDefs = WORLD_ACTOR_DEFS.filter((def) => def.team === 'enemy' && def.ai);
  assert.ok(aiDefs.length >= 2);
  for (const def of aiDefs) {
    assert.ok(buttons.has(def.id), `${def.id} is missing from the debug roster`);
    const { actor, controller } = summonedController(session, def.id);
    assert.equal(actor.components.ai?.controllerId, actor.id);
    assert.equal(controller.aiProfile, def.ai!.profile ?? 'basic');
    assert.deepEqual(controller.patternIds, def.ai!.patternIds ?? null);
  }
});

test('live AI: a basic debug enemy casts through the scene loop and exposes telegraph/readout', () => {
  const session = manualSession();
  const { actor, controller } = summonedController(session, 'training_dummy');
  actor.pos = { x: 4, y: 0 };
  actor.speed = 0;
  assert.equal(controller.aiProfile, 'basic');
  controller.forceNextPattern = 'cleave';

  stepWorldSession(session, idle);
  assert.equal(controller.attack?.patternId, 'cleave');
  assert.equal(controller.attack?.stage, 'telegraph');
  const view = worldSessionView(session);
  assert.ok(view.zones.some((zone) => zone.color === 'danger'), 'scene view renders the cast telegraph');
  assert.ok(
    view.hud.lines.some(([key, value]) => key === 'AI' && value.includes('basic') && value.includes('cleave')),
    'scene HUD exposes the live basic-AI cast',
  );

  const hpBefore = session.player.hp;
  let damaged = false;
  for (let i = 0; i < 180 && !damaged; i++) {
    stepWorldSession(session, idle);
    damaged = session.player.hp < hpBefore;
  }
  assert.equal(damaged, true, 'the basic pattern reaches the ordinary damage pipeline');
  assert.equal(controller.aiMemory.pendingFollowUp, null, 'basic profile does not run full-profile chains');
});

test('live AI: ordinary-enemy allow-list cannot be bypassed by a direct forced-pattern hook', () => {
  const session = manualSession();
  const { controller } = summonedController(session, 'training_dummy');
  controller.forceNextPattern = 'hook';
  stepWorldSession(session, idle);
  assert.notEqual(controller.attack?.patternId, 'hook', 'boss-only hook is outside the basic content pool');
  assert.equal(controller.forceNextPattern, null, 'an invalid forced request is consumed, not retried forever');
});

test('live AI: full warden executes the authored hook → cleave → quake recursive chain', () => {
  const session = manualSession();
  session.player.hp = 100_000;
  session.player.maxHp = 100_000;
  const { actor, controller } = summonedController(session, 'warden');
  actor.pos = { x: 8, y: 0 };
  actor.speed = 0;
  assert.equal(controller.aiProfile, 'full');
  controller.forceNextPattern = 'hook';

  const started: string[] = [];
  let previousAttack: BossAttackState | null = null;
  let frozen = false;
  let sawQuakeActive = false;
  let quakeWasChain = false;
  for (let i = 0; i < 700 && !sawQuakeActive; i++) {
    stepWorldSession(session, idle);
    const attack = controller.attack;
    if (attack && attack !== previousAttack) started.push(attack.patternId);
    previousAttack = attack;
    if (!frozen && attack?.patternId === 'cleave' && attack.stage === 'telegraph') {
      const applied = session.pipe.resolveEvent(
        session.world,
        statusApplyEvent({ sourceId: 'debug', targetId: 'player', statusId: 'frozen' }),
      ) as StatusResult;
      assert.equal(applied.applied, true, 'the test freeze uses the real status pipeline');
      frozen = true;
    }
    if (attack?.patternId === 'quake' && attack.stage === 'telegraph') {
      quakeWasChain = controller.lastDecision?.viaChain === true;
    }
    if (attack?.patternId === 'quake' && attack.stage === 'active' && attack.detonated) {
      sawQuakeActive = true;
    }
  }

  assert.equal(frozen, true, 'the recursive condition was exercised during cleave');
  assert.deepEqual(started.slice(0, 3), ['hook', 'cleave', 'quake']);
  assert.equal(quakeWasChain, true, 'quake is consumed as the continuation of cleave');
  assert.equal(sawQuakeActive, true, 'the continuation reaches its active damage window');
});

test('live AI: inactive scene statuses and DoT age on the shared clock', () => {
  const session = manualSession();
  const { actor } = summonedController(session, 'training_dummy');
  const applied = session.pipe.resolveEvent(
    session.world,
    statusApplyEvent({ sourceId: 'debug', targetId: actor.id, statusId: 'burning' }),
  ) as StatusResult;
  assert.equal(applied.applied, true);
  const initialHp = actor.hp;

  const inactiveScene = session.scenes.get('manual')!;
  const statusStartedAt = inactiveScene.world.timeMs;
  goToWorldScene(session, 'hub');
  // Match the active simulation's fixed-step boundary: 120 steps have one tick,
  // and the next step emits the second tick. This guards floating-point drift.
  for (let i = 0; i < 120; i++) stepWorldSession(session, idle);
  assert.equal(actor.hp, initialHp - 2, 'the 120-step boundary matches active DoT cadence');
  stepWorldSession(session, idle);
  const burning = actor.components.statuses?.find((status) => status.statusId === 'burning');
  const inactiveElapsed = session.world.timeMs - statusStartedAt;
  assert.equal(actor.hp, initialHp - 4, 'two inactive one-second DoT ticks resolve while the scene is inactive');
  assert.ok(Math.abs((burning?.remainingMs ?? 0) - (3000 - inactiveElapsed)) < 1e-6, 'status duration ages while inactive');
  assert.equal(inactiveScene.world.timeMs, session.world.timeMs, 'inactive clock stays on the shared session clock');

  goToWorldScene(session, 'manual');
  assert.equal(actor.hp, initialHp - 4, 'returning to the scene does not duplicate inactive DoT ticks');
  goToWorldScene(session, 'hub');

  // Saving while inactive must preserve the reconciled state, not revive the old
  // duration or apply the same due ticks again after loading.
  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  const restoredScene = restored.scenes.get('manual')!;
  const restoredActor = restoredScene.world.actors.get(actor.id) ?? restoredScene.suspendedActors.get(actor.id);
  assert.ok(restoredActor);
  assert.equal(restoredActor.hp, initialHp - 4);
  const restoredBurning = restoredActor.components.statuses?.find((status) => status.statusId === 'burning');
  assert.ok(Math.abs((restoredBurning?.remainingMs ?? 0) - (burning?.remainingMs ?? 0)) < 1e-6);
  goToWorldScene(restored, 'manual');
  restored.player.pos = { x: 0, y: 0 };
  restored.player.hp = 100_000;
  restored.player.maxHp = 100_000;
  assert.equal(restoredActor.hp, initialHp - 4, 'JSON restore does not duplicate inactive DoT ticks');
  for (let i = 0; i < 61; i++) stepWorldSession(restored, idle);
  assert.equal(restoredActor.hp, initialHp - 6, 'the final active DoT tick is not duplicated');
  assert.equal(restoredBurning?.remainingMs, 0, 'the status expires on the shared lifecycle clock');
});

test('live AI: suspended actors receive inactive status/DoT reconciliation without being loaded', () => {
  const session = createWorldSession(undefined, { chunks: true, chunkRadius: 0 });
  goToWorldScene(session, 'manual');
  session.player.pos = { x: -25, y: 19 };
  session.attackCooldownMs = 1_000_000_000;
  const { actor } = summonedController(session, 'training_dummy');
  const applied = session.pipe.resolveEvent(
    session.world,
    statusApplyEvent({ sourceId: 'debug', targetId: actor.id, statusId: 'burning' }),
  ) as StatusResult;
  assert.equal(applied.applied, true);
  const initialHp = actor.hp;
  actor.pos = { x: 20, y: 20 };
  updateWorldChunks(session);
  const scene = session.scenes.get('manual')!;
  assert.equal(scene.world.actors.has(actor.id), false);
  assert.equal(scene.suspendedActors.get(actor.id), actor);

  const statusStartedAt = scene.world.timeMs;
  goToWorldScene(session, 'hub');
  for (let i = 0; i < 120; i++) stepWorldSession(session, idle);
  assert.equal(actor.hp, initialHp - 2, 'suspended actor matches the active 120-step boundary');
  stepWorldSession(session, idle);
  const burning = actor.components.statuses?.find((status) => status.statusId === 'burning');
  assert.equal(actor.hp, initialHp - 4, 'suspended actor receives both due DoT ticks while inactive');
  assert.ok(
    Math.abs((burning?.remainingMs ?? 0) - (3000 - (session.world.timeMs - statusStartedAt))) < 1e-6,
    'suspended status duration follows the shared clock',
  );
  assert.equal(scene.world.timeMs, session.world.timeMs);

  goToWorldScene(session, 'manual');
  assert.equal(scene.world.actors.has(actor.id), false, 'reconciliation does not load a distant actor');
  assert.equal(scene.suspendedActors.get(actor.id), actor);
  assert.equal(actor.hp, initialHp - 4, 'returning does not duplicate suspended DoT ticks');
});

test('live AI: controller state survives chunk suspend/reload and session JSON restore', () => {
  const session = manualSession(true);
  session.player.pos = { x: 0, y: 0 };
  const { actor, controller } = summonedController(session, 'training_dummy');
  actor.pos = { x: 0, y: 0 };
  controller.forceNextPattern = 'cleave';
  stepWorldSession(session, idle);
  assert.equal(controller.attack?.patternId, 'cleave');

  session.player.pos = { x: 20, y: 20 };
  updateWorldChunks(session);
  const scene = session.scenes.get('manual')!;
  assert.equal(scene.world.actors.has(actor.id), false, 'the distant debug actor is chunk-suspended');
  assert.equal(scene.aiControllers.get(actor.id), controller, 'suspension retains controller identity');

  session.player.pos = { x: 0, y: 0 };
  updateWorldChunks(session);
  assert.equal(scene.world.actors.get(actor.id), actor);
  assert.equal(scene.aiControllers.get(actor.id), controller);
  assert.equal(controller.attack?.patternId, 'cleave');

  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  const restoredScene = restored.scenes.get('manual')!;
  const restoredActor = restored.world.actors.get(actor.id) ?? restoredScene.suspendedActors.get(actor.id);
  assert.ok(restoredActor);
  const restoredController = restoredScene.aiControllers.get(actor.id);
  assert.ok(restoredController);
  assert.equal(restoredController.aiProfile, 'basic');
  assert.equal(restoredController.attack?.patternId, 'cleave');
  assert.equal(restoredController.attack?.stage, controller.attack?.stage);
  assert.deepEqual(restoredController.patternIds, controller.patternIds);
});
