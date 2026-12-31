// P1 balance/abuse review: authored bounds, recipe costs and arena engagement.
// These tests use the same content and session adapters as live gameplay.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDefinitionSet } from '../../engine/core/definitions.js';
import { collectDotTicks } from '../../engine/core/combat.js';
import { statusApplyEvent } from '../../engine/core/events.js';
import type { StatusResult } from '../../engine/core/results.js';
import { validateSkillSynergyDef } from '../../engine/core/skillset.js';
import { createActor } from '../../engine/sim/actor.js';
import { acquireSkill } from '../../engine/sim/skillset.js';
import { createField } from '../../game/field.js';
import {
  FIELD_ELITE_CONTROLLER_SETTINGS,
  FIELD_PHASE_TRIGGERS,
  FIELD_RECOVERY_SCALE,
  FIELD_STATUSES,
  FIELD_BOSS_CONTROLLER_SETTINGS,
  FIELD_PHASE_TRANSITION_MS,
} from '../../game/content/field.js';
import { MAP_STATUSES } from '../../game/content/map.js';
import { roomContent, roomPresetById } from '../../game/content/rooms.js';
import { SKILL_SYNERGIES } from '../../game/content/skills.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import {
  addCanonicalMapActor,
  createMapSession,
  registerMapTarget,
} from '../../game/map-session.js';

test('P1 balance: burning has the same explicit five-stack cap in map and field content', () => {
  const mapBurn = MAP_STATUSES.find((status) => status.id === 'burning');
  const fieldBurn = FIELD_STATUSES.find((status) => status.id === 'burning');
  assert.deepEqual(mapBurn, fieldBurn, 'the two session adapters must not drift on live balance');
  assert.equal(mapBurn?.maxStacks, 5);

  for (const session of [createMapSession(), createField()]) {
    const results = Array.from({ length: 6 }, () => session.pipe.resolveEvent(
      session.world,
      statusApplyEvent({ sourceId: 'balance-test', targetId: 'player', statusId: 'burning' }),
    ) as StatusResult);
    assert.deepEqual(results.slice(0, 5).map((result) => result.applied), [true, true, true, true, true]);
    assert.equal(results[5].applied, false, 'the sixth application cannot exceed the authored cap');
    const burning = session.player.components.statuses?.find((status) => status.statusId === 'burning');
    assert.equal(burning?.stacks, 5);
    const ticks = collectDotTicks(session.player, 1000);
    assert.equal(ticks.length, 1);
    assert.equal(ticks[0].amount, 10, '2 damage per tick × the bounded five stacks');
  }
});

test('P1 balance: old snapshots cannot restore burning above the current cap', () => {
  const session = createMapSession();
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: 'balance-test', targetId: 'player', statusId: 'burning',
  }));
  const snapshot = JSON.parse(mapSessionToJSON(session)) as {
    player: { components: { statuses: Array<{ statusId: string; stacks: number }> } };
  };
  const burning = snapshot.player.components.statuses.find((status) => status.statusId === 'burning');
  assert.ok(burning);
  burning.stacks = 9;

  const restored = mapSessionFromJSON(JSON.stringify(snapshot));
  assert.equal(restored.player.components.statuses?.find((status) => status.statusId === 'burning')?.stacks, 5);
  assert.equal(collectDotTicks(restored.player, 1000)[0]?.amount, 10);
});

test('P1 balance: recipe level costs are validated and a partial craft survives JSON restore', () => {
  assert.deepEqual(SKILL_SYNERGIES.find((recipe) => recipe.id === 'arc_surge')?.requiredLevels,
    { ember_ward: 2, frost_bolt: 1 });
  assert.deepEqual(SKILL_SYNERGIES.find((recipe) => recipe.id === 'tempest_surge')?.requiredLevels,
    { ember_ward: 2, frost_bolt: 2 });
  assert.ok(validateSkillSynergyDef({
    id: 'bad', inputs: ['a', 'b'], resultAbilityId: 'hit', requiredLevels: { a: 0 },
  }).some((error) => error.includes('positive integer')));

  const defs = createDefinitionSet();
  defs.abilities.register({ id: 'hit', damageType: 'physical', baseAmount: 1 });
  defs.skills.register({ id: 'a', maxLevel: 2, levels: [{ level: 1 }, { level: 2 }] });
  defs.skills.register({ id: 'b', maxLevel: 1, levels: [{ level: 1 }] });
  defs.skills.register({ id: 'result', abilityId: 'hit', maxLevel: 1, synergyOnly: true, levels: [{ level: 1 }] });
  defs.skills.register({ id: 'too_expensive', abilityId: 'hit', maxLevel: 1, synergyOnly: true, levels: [{ level: 1 }] });
  defs.synergies.register({ id: 'result', inputs: ['a', 'b'], resultAbilityId: 'hit', requiredLevels: { a: 2, b: 1 } });
  assert.deepEqual(defs.validateReferences(), []);
  defs.synergies.register({ id: 'too_expensive', inputs: ['a', 'b'], resultAbilityId: 'hit', requiredLevels: { a: 3 } });
  assert.ok(defs.validateReferences().some((error) => error.includes('above its cap')));

  const session = createMapSession();
  acquireSkill(session.player, session.defs, 'ember_ward');
  acquireSkill(session.player, session.defs, 'frost_bolt');
  acquireSkill(session.player, session.defs, 'ember_ward');
  assert.equal(session.player.components.skillset?.skills.arc_surge?.origin, 'synergy');
  assert.equal(session.player.components.skillset?.skills.tempest_surge, undefined);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.skillset?.skills.arc_surge?.origin, 'synergy');
  assert.equal(restored.player.components.skillset?.skills.tempest_surge, undefined);
  acquireSkill(restored.player, restored.defs, 'frost_bolt');
  const restoredSkills = restored.player.components.skillset!.skills;
  assert.equal(restoredSkills.tempest_surge?.origin, 'synergy');
  assert.equal(restored.player.components.skillset?.skills.ember_ward.level, 2, 'inputs are not consumed');
  assert.equal(restored.player.components.skillset?.skills.frost_bolt.level, 2);
});

function roomController(presetId: 'boss' | 'elite', defId: 'warden' | 'room_elite') {
  const session = createMapSession(roomContent(roomPresetById(presetId), `balance_${presetId}`));
  const def = session.defs.actors.get(defId);
  assert.ok(def, `missing room actor definition ${defId}`);
  const actor = createActor({ id: `${presetId}_balance_test`, def, pos: { x: 8, y: 8 } });
  addCanonicalMapActor(session.world, session.map, actor);
  registerMapTarget(session, actor);
  const controller = session.aiControllers.get(actor.id);
  assert.ok(controller, `missing ${presetId} controller`);
  return { session, actor, controller };
}

test('P1 balance: map and room boss/elite controllers use the retained-arena profiles', () => {
  const boss = roomController('boss', 'warden');
  assert.deepEqual(boss.controller.phaseTriggers, FIELD_PHASE_TRIGGERS);
  assert.equal(boss.controller.phaseTransitionMs, FIELD_PHASE_TRANSITION_MS);
  assert.deepEqual(boss.controller.recoveryScaleByPhase, FIELD_RECOVERY_SCALE);
  assert.equal(boss.controller.parallelThreats, true);
  assert.deepEqual(boss.controller.phaseTriggers, FIELD_BOSS_CONTROLLER_SETTINGS.phaseTriggers);

  const elite = roomController('elite', 'room_elite');
  assert.equal(elite.controller.phaseLess, true);
  assert.deepEqual(elite.controller.phaseTriggers, []);
  assert.equal(elite.controller.phaseTransitionMs, 0);
  assert.deepEqual(elite.controller.recoveryScaleByPhase, {});
  assert.equal(elite.controller.parallelThreats, true);
  assert.deepEqual(elite.controller.phaseTriggers, FIELD_ELITE_CONTROLLER_SETTINGS.phaseTriggers);

  const retainedElite = createField({ elite: true });
  assert.equal(retainedElite.ctl.parallelThreats, elite.controller.parallelThreats);
  assert.deepEqual(retainedElite.ctl.recoveryScaleByPhase, elite.controller.recoveryScaleByPhase);
});

test('P1 balance: JSON restore cannot reintroduce stale controller balance settings', () => {
  const session = createMapSession();
  const summoned = summonMapDebugActor(session, 'warden');
  assert.equal(summoned.ok, true, summoned.reason);
  const actorId = summoned.id!;
  const snapshot = JSON.parse(mapSessionToJSON(session)) as {
    main: { aiControllers: Array<{ actorId: string; controller: Record<string, unknown> }> };
  };
  const saved = snapshot.main.aiControllers.find((entry) => entry.actorId === actorId);
  assert.ok(saved, 'the summoned warden controller is serialized');
  saved.controller.phaseTriggers = [];
  saved.controller.phaseTransitionMs = 0;
  saved.controller.recoveryScaleByPhase = {};
  saved.controller.parallelThreats = false;

  const restored = mapSessionFromJSON(JSON.stringify(snapshot));
  const controller = restored.aiControllers.get(actorId);
  assert.ok(controller);
  assert.deepEqual(controller.phaseTriggers, FIELD_PHASE_TRIGGERS);
  assert.equal(controller.phaseTransitionMs, FIELD_PHASE_TRANSITION_MS);
  assert.deepEqual(controller.recoveryScaleByPhase, FIELD_RECOVERY_SCALE);
  assert.equal(controller.parallelThreats, true);
});
