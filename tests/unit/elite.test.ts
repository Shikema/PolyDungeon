// tests/unit/elite.test.ts
// Q10: reuse the existing controller and pattern catalog without boss phases.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bossAttackEvent, executeEvent } from '../../engine/core/events.js';
import { isInDanger, requestPhaseTransition, resetBossFight } from '../../engine/sim/boss.js';
import { BOSS_ARENA_SPAWN, BOSS_COURT, FIELD_PATTERNS } from '../../game/content/field.js';
import { createEliteArena, stepField } from '../../game/field.js';
import { createWorldSession, goToWorldScene, stepWorldSession } from '../../game/world.js';
import { worldSessionFromJSON, worldSessionToJSON } from '../../game/persistence.js';
import { worldSessionView } from '../../game/world-view.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function armElite(patternId: string) {
  const field = createEliteArena();
  field.ctl.forceNextPattern = patternId;
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  stepField(field, idle);
  return field;
}

test('Q10: elite reuses the complete pattern catalog with no boss phase state', () => {
  const field = createEliteArena();
  assert.equal(field.boss.kind, 'elite');
  assert.equal(field.boss.phase, undefined);
  assert.equal(field.ctl.phaseLess, true);
  assert.equal(field.ctl.current, 'phase_1', 'fixed key is internal event compatibility only');
  assert.deepEqual(field.ctl.phaseTriggers, []);
  assert.equal(field.ctl.phaseTransitionMs, 0);
  assert.deepEqual(
    field.defs.bossPatterns.all().map((pattern) => pattern.id),
    FIELD_PATTERNS.map((pattern) => pattern.id),
  );

  // spin_bar_cw is phase-2-only in boss content, but is valid for the elite.
  const accepted = field.pipe.resolveEvent(
    field.world,
    bossAttackEvent({ sourceId: field.boss.id, patternId: 'spin_bar_cw', phase: 'phase_1' }),
  ) as { accepted: boolean };
  assert.equal(accepted.accepted, true);
  const transition = requestPhaseTransition(field.world, field.ctl, 'phase_2');
  assert.equal(transition.ok, false);
  assert.equal(field.boss.phase, undefined);
});

test('Q10: phase-less elite can use the execution pattern without a boss phase', () => {
  const field = createEliteArena();
  const result = field.pipe.resolveEvent(
    field.world,
    executeEvent({
      sourceId: field.boss.id,
      targetId: 'player',
      patternId: 'nova',
      phase: 'phase_1',
      inDangerZone: true,
      abilityId: 'annihilation',
    }),
  ) as { executed: boolean };
  assert.equal(result.executed, true);
  assert.equal(field.player.hp, 0);
});

test('Q10: elite execution nova excludes new casts and preserves its safe refuge', () => {
  const field = createEliteArena();
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  field.ctl.forceNextPattern = 'nova';
  field.ctl.forceNextParallelPattern = 'bolt';

  stepField(field, idle);
  const nova = field.ctl.attack;
  assert.equal(nova?.patternId, 'nova');
  assert.equal(field.ctl.backgroundAttack, null, 'a new parallel cast must wait for the execution nova');

  const safe = nova.spawnedSafe?.[0];
  assert.ok(safe, 'nova resolves its safe circle at beat entry');
  const safePos = {
    x: nova.origin.x + (safe.offset?.x ?? 0),
    y: nova.origin.y + (safe.offset?.y ?? 0),
  };
  field.player.pos = safePos;
  const pattern = field.defs.bossPatterns.get('nova');
  assert.equal(
    isInDanger(safePos, nova.origin, pattern, nova.aimDeg, nova.stageIndex, nova.stageElapsedMs, nova.spawnedSafe ?? []),
    false,
    'the spawned safe circle is a refuge from nova',
  );
  const hp = field.player.hp;

  // Advance through detonation into recovery. No other cast may contaminate the
  // refuge; the player outside the circle would still be executed by nova.
  for (let i = 0; i < 400 && field.ctl.attack?.patternId === 'nova' && field.ctl.attack.stage !== 'recovery'; i++) {
    assert.equal(field.ctl.backgroundAttack, null, 'background slot remains locked during nova');
    stepField(field, idle);
  }
  assert.equal(field.ctl.attack?.patternId, 'nova');
  assert.equal(field.ctl.attack?.stage, 'recovery');
  assert.equal(field.player.hp, hp, 'standing in the safe circle avoids nova damage');
  assert.equal(field.player.alive, true);
});

test('Q10: elite nova waits for an already-live parallel cast', () => {
  const field = createEliteArena();
  // A short main pattern makes the main slot idle while bolt is still telegraphing.
  // This is the ordering that a long main rotation would otherwise hide.
  const quick = {
    ...field.defs.bossPatterns.get('cleave'),
    id: 'elite_test_quick',
    telegraphMs: 100,
    activeMs: 100,
    recoveryMs: 100,
  };
  field.defs.bossPatterns.register(quick);
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  field.ctl.forceNextPattern = quick.id;
  field.ctl.forceNextParallelPattern = 'bolt';
  stepField(field, idle);
  assert.equal(field.ctl.attack?.patternId, quick.id);
  assert.equal(field.ctl.backgroundAttack?.patternId, 'bolt');

  let openSlot = false;
  for (let i = 0; i < 20; i++) {
    if (field.ctl.attack === null && field.ctl.backgroundAttack?.patternId === 'bolt') {
      openSlot = true;
      break;
    }
    stepField(field, idle);
  }
  assert.equal(openSlot, true);
  assert.equal(field.ctl.backgroundAttack?.stage, 'telegraph');

  field.ctl.forceNextPattern = 'nova';
  stepField(field, idle);
  assert.equal(field.ctl.attack === null, true, 'nova must not overlap the existing background cast');
  assert.equal(field.ctl.backgroundAttack?.patternId, 'bolt');
  assert.equal(field.ctl.forceNextPattern, 'nova', 'the deferred forced cast remains pending');

  let novaStarted = false;
  for (let i = 0; i < 300; i++) {
    field.player.hp = field.player.maxHp;
    stepField(field, idle);
    const main = field.ctl.attack;
    const background = field.ctl.backgroundAttack;
    if (main?.patternId === 'nova') {
      assert.equal(background, null, 'nova starts only after the other slot is empty');
      novaStarted = true;
      break;
    }
  }
  assert.equal(novaStarted, true, 'the deferred nova eventually starts');
});

test('Q10: elite nova still executes a player outside its safe refuge', () => {
  const field = createEliteArena();
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  field.ctl.forceNextPattern = 'nova';
  field.ctl.forceNextParallelPattern = 'bolt';

  stepField(field, idle);
  const nova = field.ctl.attack;
  assert.equal(nova?.patternId, 'nova');
  assert.equal(field.ctl.backgroundAttack, null);

  const safe = nova.spawnedSafe?.[0];
  assert.ok(safe);
  const pattern = field.defs.bossPatterns.get('nova');
  field.player.pos = {
    x: nova.origin.x + (safe.offset?.x ?? 0),
    y: nova.origin.y + (safe.offset?.y ?? 0),
  };
  assert.equal(
    isInDanger(field.player.pos, nova.origin, pattern, nova.aimDeg, nova.stageIndex, nova.stageElapsedMs, nova.spawnedSafe ?? []),
    false,
    'the player starts inside the refuge',
  );
  stepField(field, idle);

  // Leave the refuge before detonation. The centre is inside nova's danger circle
  // and cannot be the random refuge spawned beside the original player.
  field.player.pos = { ...nova.origin };
  assert.equal(
    isInDanger(field.player.pos, nova.origin, pattern, nova.aimDeg, nova.stageIndex, nova.stageElapsedMs, nova.spawnedSafe ?? []),
    true,
  );

  for (let i = 0; i < 400 && field.player.alive; i++) {
    assert.equal(field.ctl.backgroundAttack, null, 'no parallel hit can replace nova execution');
    stepField(field, idle);
  }
  assert.equal(field.player.alive, false, 'leaving the refuge is still an execution, not ordinary damage');
  assert.equal(field.player.hp, 0);
});

test('Q10: elite summon patterns keep the elite as their owner', () => {
  const field = armElite('adjutants');
  const summons = [...(field.world.summons?.byId.values() ?? [])];
  const adjutants = summons.filter((instance) => instance.defId === 'adjutant');
  assert.equal(adjutants.length, 2);
  assert.ok(summons.every((instance) => instance.ownerId === 'elite'));
});

test('Q10: elite leash reset restores health without inventing a phase', () => {
  const field = armElite('slam');
  assert.equal(field.fight.armed, true);
  assert.equal(field.ctl.attack?.patternId, 'slam');
  field.boss.hp = 123;
  field.player.pos = { ...BOSS_ARENA_SPAWN };
  stepField(field, idle);
  assert.equal(field.fight.armed, false);
  assert.equal(field.ctl.attack, null);
  assert.equal(field.boss.hp, field.boss.maxHp);
  assert.equal(field.boss.phase, undefined);
  assert.equal(field.ctl.phaseLess, true);

  // The public reset hook has the same phase-less behavior.
  field.ctl.forceNextPattern = 'nova';
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  stepField(field, idle);
  resetBossFight(field.world, field.ctl, field.pipe);
  assert.equal(field.boss.phase, undefined);
  assert.equal(field.ctl.attack, null);
});

test('Q10: elite world view and JSON round-trip preserve the controller and actor identity', () => {
  const session = createWorldSession(undefined, { chunks: false });
  goToWorldScene(session, 'elite');
  const field = session.scenes.get('elite')!.field!;
  field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
  field.ctl.forceNextPattern = 'spin_bar_cw';
  stepWorldSession(session, idle);
  assert.equal(field.ctl.attack?.patternId, 'spin_bar_cw');

  const view = worldSessionView(session);
  const eliteView = view.actors.find((actor) => actor.id === 'elite');
  assert.equal(eliteView?.kind, 'elite');
  assert.equal(eliteView?.name, 'ELITE');
  assert.equal(eliteView?.hp, field.boss.maxHp);
  assert.ok(view.hud.lines.some(([key, value]) => key === 'Elite' && value.includes('no boss phases')));

  const restored = worldSessionFromJSON(worldSessionToJSON(session));
  const restoredField = restored.scenes.get('elite')!.field!;
  assert.equal(restoredField.boss.id, 'elite');
  assert.equal(restoredField.boss.kind, 'elite');
  assert.equal(restoredField.boss.phase, undefined);
  assert.equal(restoredField.ctl.phaseLess, true);
  assert.equal(restoredField.ctl.attack?.patternId, 'spin_bar_cw');
});

test('Q10: version-1 snapshots without the elite scene receive a fresh additive arena', () => {
  const session = createWorldSession(undefined, { chunks: false });
  const snapshot = JSON.parse(worldSessionToJSON(session)) as { scenes: Record<string, unknown> };
  delete snapshot.scenes.elite;
  const restored = worldSessionFromJSON(JSON.stringify(snapshot));
  const field = restored.scenes.get('elite')!.field!;
  assert.equal(field.boss.kind, 'elite');
  assert.equal(field.boss.phase, undefined);
  assert.equal(field.world.actors.has('player'), false, 'inactive fresh arena has no placeholder player');

  goToWorldScene(restored, 'elite');
  assert.equal(field.world.actors.get('player'), restored.player);
  assert.equal(field.ctl.phaseLess, true);
});
