// tests/unit/elite.test.ts
// Q10: reuse the existing controller and pattern catalog without boss phases.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bossAttackEvent, executeEvent } from '../../engine/core/events.js';
import { requestPhaseTransition, resetBossFight } from '../../engine/sim/boss.js';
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
