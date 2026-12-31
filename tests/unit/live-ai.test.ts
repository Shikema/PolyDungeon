// Live scene integration for opt-in pattern AI. These tests deliberately use the
// production catalog and the debug summon entry point: ordinary enemies are not
// placed in map scenes, so the manual range is the AI-test route.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { statusApplyEvent } from '../../engine/core/events.js';
import { setAbilityCooldown } from '../../engine/sim/abilities.js';
import type { BossAttackState } from '../../engine/sim/boss.js';
import type { StatusResult } from '../../engine/core/results.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { MANUAL_DEBUG_ACTOR_BUTTONS } from '../../game/content/manual.js';
import { MAP_ACTOR_DEFS } from '../../game/content/map.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import {
  createMapSession,
  stepMapSession,
  type MapSession,
} from '../../game/map-session.js';
import { mapSessionView } from '../../game/map-view.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function manualSession(): MapSession {
  const session = createMapSession();
  session.player.pos = { x: 0, y: 10, z: 0 } as typeof session.player.pos;
  // Keep scripted pattern tests focused on AI rather than auto-attack or death.
  session.attackCooldownMs = 1_000_000_000;
  setAbilityCooldown(session.player, 'arc_bolt', Number.MAX_SAFE_INTEGER);
  return session;
}

function summonedController(session: MapSession, defId: string) {
  const result = summonMapDebugActor(session, defId);
  assert.equal(result.ok, true, result.reason ?? `${defId} could not be summoned`);
  const actor = session.world.actors.get(result.id!);
  assert.ok(actor, `${defId} was not added to the live world`);
  const controller = session.aiControllers.get(actor.id);
  assert.ok(controller, `${defId} did not receive a scene-owned controller`);
  return { actor, controller };
}

test('live AI: map placements are empty and every AI debug definition gets the right controller', () => {
  const session = manualSession();
  assert.equal(session.targets.length, 0, 'the manual range starts without placed enemies');

  const buttons = new Set(MANUAL_DEBUG_ACTOR_BUTTONS.map((button) => button.defId));
  const aiDefs = MAP_ACTOR_DEFS.filter((def) => def.team === 'enemy' && def.ai);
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
  actor.pos = { x: 4, y: 10, z: 0 } as typeof actor.pos;
  actor.speed = 0;
  assert.equal(controller.aiProfile, 'basic');
  controller.forceNextPattern = 'cleave';

  stepMapSession(session, idle);
  assert.equal(controller.attack?.patternId, 'cleave');
  assert.equal(controller.attack?.stage, 'telegraph');
  const view = mapSessionView(session);
  assert.ok(view.zones.some((zone) => zone.color === 'danger'), 'scene view renders the cast telegraph');
  assert.ok(
    view.hud.lines.some(([key, value]) => key === 'AI' && value.includes('basic') && value.includes('cleave')),
    'scene HUD exposes the live basic-AI cast',
  );

  const hpBefore = session.player.hp;
  let damaged = false;
  for (let i = 0; i < 180 && !damaged; i++) {
    stepMapSession(session, idle);
    damaged = session.player.hp < hpBefore;
  }
  assert.equal(damaged, true, 'the basic pattern reaches the ordinary damage pipeline');
  assert.equal(controller.aiMemory.pendingFollowUp, null, 'basic profile does not run full-profile chains');
});

test('live AI: ordinary-enemy allow-list cannot be bypassed by a direct forced-pattern hook', () => {
  const session = manualSession();
  const { controller } = summonedController(session, 'training_dummy');
  controller.forceNextPattern = 'hook';
  stepMapSession(session, idle);
  assert.notEqual(controller.attack?.patternId, 'hook', 'boss-only hook is outside the basic content pool');
  assert.equal(controller.forceNextPattern, null, 'an invalid forced request is consumed, not retried forever');
});

test('live AI: full warden executes the authored hook → cleave → quake recursive chain', () => {
  const session = manualSession();
  session.player.hp = 100_000;
  session.player.maxHp = 100_000;
  const { actor, controller } = summonedController(session, 'warden');
  actor.pos = { x: 8, y: 10, z: 0 } as typeof actor.pos;
  actor.speed = 0;
  assert.equal(controller.aiProfile, 'full');
  controller.forceNextPattern = 'hook';

  const started: string[] = [];
  let previousAttack: BossAttackState | null = null;
  let frozen = false;
  let sawQuakeActive = false;
  let quakeWasChain = false;
  for (let i = 0; i < 700 && !sawQuakeActive; i++) {
    stepMapSession(session, idle);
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

test('live AI: controller state survives a map-session JSON restore', () => {
  const session = manualSession();
  const { actor, controller } = summonedController(session, 'training_dummy');
  actor.pos = { x: 4, y: 10, z: 0 } as typeof actor.pos;
  controller.forceNextPattern = 'cleave';
  stepMapSession(session, idle);
  assert.equal(controller.attack?.patternId, 'cleave');

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredActor = restored.world.actors.get(actor.id);
  const restoredController = restored.aiControllers.get(actor.id);
  assert.ok(restoredActor);
  assert.ok(restoredController);
  assert.equal(restoredController.aiProfile, 'basic');
  assert.equal(restoredController.attack?.patternId, 'cleave');
  assert.equal(restoredController.attack?.stage, controller.attack?.stage);
  assert.deepEqual(restoredController.patternIds, controller.patternIds);
});
