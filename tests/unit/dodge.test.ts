// tests/unit/dodge.test.ts
// Active dodge is movement-driven, not an AbilityDef. These tests cover its deterministic
// engine contract, damage immunity window, cooldown, and existing Q8 perfect-dodge hook.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor } from '../../engine/sim/actor.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { createDefinitionSet } from '../../engine/core/definitions.js';
import { damageEvent } from '../../engine/core/events.js';
import { idleCommand } from '../../engine/sim/input.js';
import {
  DODGE_COOLDOWN_MS,
  DODGE_DURATION_MS,
  dodgeCooldownRemaining,
  isDodgeActive,
  isDodgeInvulnerable,
  requestDodge,
} from '../../engine/sim/dodge.js';
import {
  createSimulation,
  enqueueCommands,
  stepFixed,
  type Simulation,
} from '../../engine/sim/simulation.js';
import { addActor, createWorld, type World } from '../../engine/sim/world.js';
import { KeyboardInputAdapter } from '../../engine/adapters/input-keyboard.js';
import { createField, stepField } from '../../game/field.js';
import { createWorldSession, goToWorldScene, stepWorldSession } from '../../game/world.js';
import { FIELD_PERFECT_DODGE_WINDOW_MS } from '../../game/content/field.js';
import {
  serializeSimulationState,
  restoreSimulationState,
  worldSessionFromJSON,
  worldSessionToJSON,
} from '../../game/persistence.js';

function makeDodgeSim(): { sim: Simulation; world: World } {
  const world = createWorld({ seed: 7, bounds: { minX: -100, minY: -100, maxX: 100, maxY: 100 } });
  const player = createActor({
    id: 'player',
    def: { id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 6 },
    pos: { x: 0, y: 0 },
  });
  // Deliberately opposite to the movement input: facing must not select the dodge.
  player.facing = { x: 1, y: 0 };
  addActor(world, player);
  const sim = createSimulation(world, createCombatPipeline({ definitions: createDefinitionSet() }));
  return { sim, world };
}

function request(sim: Simulation, moveX: number, moveY: number): void {
  enqueueCommands(sim, [{ actorId: 'player', moveX, moveY, dodge: true }]);
}

test('dodge: uses current movement input rather than actor facing', () => {
  const { sim, world } = makeDodgeSim();
  const player = world.actors.get('player')!;
  request(sim, 0, 1);
  stepFixed(sim);

  assert.ok(player.pos.y > 0, 'moves along the current movement input');
  assert.equal(player.pos.x, 0, 'does not move toward the enemy-facing direction');
  assert.deepEqual(player.facing, { x: 1, y: 0 }, 'dodge does not steal auto-attack facing');
  assert.equal(isDodgeActive(player, world.timeMs), true);
  assert.equal(isDodgeInvulnerable(player, world.timeMs), true);
  assert.equal((player.components.statuses ?? []).some((s) => s.statusId === 'adrenaline'), false);
});

test('dodge: ordinary invulnerability blocks damage and expires without speed buff', () => {
  const { sim, world } = makeDodgeSim();
  const player = world.actors.get('player')!;
  request(sim, 1, 0);
  stepFixed(sim);
  const hp = player.hp;
  assert.ok(Math.abs(player.components.dodge!.activeUntilMs! - world.timeMs - DODGE_DURATION_MS) < 1e-9);

  sim.pipeline.resolveEvent(world, damageEvent({
    sourceId: 'enemy', targetId: 'player', damageType: 'pure', amount: 40,
  }));
  assert.equal(player.hp, hp, 'active dodge blocks pure damage too');
  assert.equal((player.components.statuses ?? []).some((s) => s.statusId === 'adrenaline'), false);

  for (let i = 0; i < 12; i += 1) {
    enqueueCommands(sim, [idleCommand('player')]);
    stepFixed(sim);
  }
  assert.equal(isDodgeActive(player, world.timeMs), false);
  assert.equal(isDodgeInvulnerable(player, world.timeMs), false);
  sim.pipeline.resolveEvent(world, damageEvent({
    sourceId: 'enemy', targetId: 'player', damageType: 'physical', amount: 10,
  }));
  assert.ok(player.hp < hp, 'damage resumes after the dodge window');
});

test('dodge: zero movement input is rejected and cooldown prevents retriggering', () => {
  const { sim, world } = makeDodgeSim();
  const player = world.actors.get('player')!;
  const zero = requestDodge(world, 'player', { x: 0, y: 0 });
  assert.equal(zero.accepted, false);
  assert.equal(player.components.dodge, undefined);

  request(sim, 1, 0);
  stepFixed(sim);
  const readyAt = player.components.dodge!.cooldownUntilMs;
  assert.ok(Math.abs(readyAt - world.timeMs - DODGE_COOLDOWN_MS) < 1e-9);

  // A second request during the active window/cooldown cannot extend invulnerability.
  const firstUntil = player.components.dodge!.activeUntilMs;
  request(sim, 0, 1);
  stepFixed(sim);
  assert.equal(player.components.dodge!.activeUntilMs, firstUntil);
  assert.equal(dodgeCooldownRemaining(player, world.timeMs) > 0, true);

  while (dodgeCooldownRemaining(player, world.timeMs) > 0) {
    enqueueCommands(sim, [idleCommand('player')]);
    stepFixed(sim);
  }
  request(sim, 0, 1);
  stepFixed(sim);
  assert.ok(player.components.dodge!.activeUntilMs! > firstUntil!);
});

test('dodge: keyboard Space is a one-shot request, not an ability hotkey', () => {
  const keyboard = new KeyboardInputAdapter({ actorId: 'player', dodgeKey: ' ' });
  keyboard.onKeyDown(' ');
  assert.deepEqual(keyboard.onKeyDown(' '), [], 'key repeat does not queue another dodge');
  assert.equal(keyboard.currentCommand().dodge, true);
  keyboard.consumeDodge();
  assert.equal(keyboard.currentCommand().dodge, undefined);
  assert.equal(keyboard.currentCommand().actions, undefined);
  keyboard.onKeyUp(' ');
  keyboard.onKeyDown(' ');
  assert.equal(keyboard.currentCommand().dodge, true, 'a fresh press can request after cooldown');
  keyboard.clear();
  keyboard.onKeyDown('Spacebar');
  assert.equal(keyboard.currentCommand().dodge, true, 'legacy Spacebar key value is accepted');
});

test('dodge: pending request and actor component survive JSON round-trip', () => {
  const { sim, world } = makeDodgeSim();
  request(sim, 0, -1);
  const saved = serializeSimulationState(sim);
  const restored = createSimulation(
    world,
    createCombatPipeline({ definitions: createDefinitionSet() }),
  );
  restoreSimulationState(restored, JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(restored.pendingDodges, sim.pendingDodges);
  stepFixed(restored);
  const player = world.actors.get('player')!;
  assert.ok(player.components.dodge?.direction && player.components.dodge.direction.y < 0);
});

test('dodge: active window and cooldown survive full session JSON serialization', () => {
  const session = createWorldSession(undefined, { chunks: false });
  stepWorldSession(session, [{ actorId: 'player', moveX: 0, moveY: -1, dodge: true }]);
  const before = session.player.components.dodge!;
  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  const player = restored.player;
  assert.ok(player.components.dodge);
  assert.equal(player.components.dodge.activeUntilMs, before.activeUntilMs);
  assert.equal(player.components.dodge.cooldownUntilMs, before.cooldownUntilMs);
  assert.deepEqual(player.components.dodge.direction, { x: 0, y: -1 });
  assert.equal(isDodgeInvulnerable(player, restored.world.timeMs), true);
});

test('dodge: scene transition cancels the active window without resetting cooldown', () => {
  const session = createWorldSession(undefined, { chunks: false });
  stepWorldSession(session, [{ actorId: 'player', moveX: 1, moveY: 0, dodge: true }]);
  const cooldownUntilMs = session.player.components.dodge!.cooldownUntilMs;
  goToWorldScene(session, 'training');
  assert.equal(session.player.components.dodge?.activeUntilMs, undefined);
  assert.equal(session.player.components.dodge?.cooldownUntilMs, cooldownUntilMs);
  assert.equal(isDodgeActive(session.player, session.world.timeMs), false);
});

test('dodge: perfect dodge adds adrenaline to invulnerability', () => {
  const s = createField({ includeTestSites: false });
  // Isolate the stationary cleave geometry from boss pursuit.
  s.boss.speed = 0;
  // Isolate the cleave from the parallel bolt so this test measures one danger zone.
  s.ctl.parallelThreats = false;
  s.ctl.forceNextPattern = 'cleave';
  s.player.pos = { x: s.boss.pos.x - 2, y: s.boss.pos.y };
  stepField(s, [idleCommand('player')]);
  let guard = 0;
  // Start early enough for the 0.2 s dash to cross the cone; the reward is still
  // awarded only when the exit occurs in the existing 150 ms perfect window.
  const startElapsed = 1300 - FIELD_PERFECT_DODGE_WINDOW_MS * 2;
  while (guard++ < 200) {
    stepField(s, [idleCommand('player')]);
    const atk = s.ctl.attack;
    if (atk?.stage === 'telegraph' && atk.stageElapsedMs >= startElapsed) break;
  }
  assert.equal(s.dodge.wasInDanger, true);

  for (let i = 0; i < 12; i += 1) {
    stepField(s, [{ actorId: 'player', moveX: 0, moveY: 1, dodge: i === 0 }]);
    const player = s.player;
    const adrenaline = (player.components.statuses ?? []).find((x) => x.statusId === 'adrenaline');
    if (adrenaline) {
      assert.equal(adrenaline.modifiers?.speedMult, 1.3);
      assert.equal(isDodgeActive(player, s.world.timeMs), true);
      assert.equal(isDodgeInvulnerable(player, s.world.timeMs), true);
      return;
    }
  }
  assert.fail('perfect dodge did not grant adrenaline during the invulnerability window');
});
