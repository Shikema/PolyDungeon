import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  addCanonicalMapActor,
  createMapSession,
  registerMapTarget,
} from '../../game/map-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { createActor } from '../../engine/sim/actor.js';
import { addActor, createWorld, deserializeWorld, serializeWorld } from '../../engine/sim/world.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { statusApplyEvent } from '../../engine/core/events.js';
import {
  requestAutoCast,
  setAbilityCooldown,
  tickAbilityCasts,
} from '../../engine/sim/abilities.js';
import { tickEnemyAbilityAI } from '../../engine/sim/enemy-abilities.js';
import { resetBossFight } from '../../engine/sim/boss.js';
import { tickEnemyEncounterAI } from '../../engine/sim/encounter.js';
import { scorePattern, type AiSituation } from '../../engine/sim/ai.js';
import { FIELD_PATTERNS } from '../../game/content/field.js';
import {
  SUBCLASS_UNLOCK_REQUIREMENTS,
} from '../../game/content/subclass-unlocks.js';
import { SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS } from '../../game/content/subclass-enemy-content.js';

function requirementFor(subclassId: string) {
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS.find((candidate) => candidate.subclassId === subclassId);
  assert.ok(requirement, `missing ${subclassId}`);
  return requirement;
}

function addEnemy(session: ReturnType<typeof createMapSession>, id: string, defId: string, x = 0) {
  const actor = createActor({ id, def: session.defs.actors.get(defId), pos: { x, y: 0 } });
  addActor(session.world, actor);
  return actor;
}

function castAndFinish(
  session: ReturnType<typeof createMapSession>,
  actor: ReturnType<typeof createActor>,
  abilityId: string,
  targetPos?: { x: number; y: number },
) {
  const ability = session.defs.abilities.get(abilityId);
  const input = ability.targeting === 'self'
    ? abilityId
    : ability.targeting === 'point'
      ? { abilityId, targetPos: targetPos ?? { ...session.player.pos } }
      : { abilityId, targetId: session.player.id };
  const result = requestAutoCast(session.world, session.defs, session.pipe, actor.id, input);
  assert.equal(result.accepted, true, `${abilityId}: ${result.reason ?? 'rejected'}`);
  session.world.timeMs += (ability.castTimeMs ?? 0) + 100;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  return result;
}

test('boss threshold waves draw two distinct subclass mobs and can include the elite', () => {
  const session = createMapSession(undefined, 10);
  const requirement = requirementFor('war_berserk');
  const defs = session.defs;
  let sawElite = false;

  for (let seed = 1; seed <= 16; seed += 1) {
    const world = createWorld({ seed });
    const pipe = createCombatPipeline({ definitions: defs });
    const boss = createActor({
      id: `boss_${seed}`,
      def: defs.actors.get(requirement.bossDefId),
      pos: { x: 0, y: 0 },
    });
    addActor(world, boss);
    boss.hp = boss.maxHp * 0.8;
    const spawned = tickEnemyEncounterAI(world, defs, pipe);
    assert.equal(spawned.length, 2);
    assert.equal(new Set(spawned.map((actor) => actor.defId)).size, 2);
    for (const actor of spawned) {
      assert.ok(requirement.mobDefIds.includes(actor.defId));
      assert.equal(actor.components.enemyAI?.ownerId, boss.id);
      if (actor.kind === 'elite') {
        sawElite = true;
        const eliteDef = defs.actors.get(actor.defId);
        assert.deepEqual(eliteDef.abilityIds, [SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS[requirement.subclassId][2]]);
      }
    }
    assert.equal(boss.components.enemyAI?.summonWavesTriggered, 1);
  }
  assert.equal(sawElite, true, 'the deterministic random pool must be capable of drawing the elite');
});

test('threshold wave progress and pending spawns survive world serialization', () => {
  const session = createMapSession(undefined, 11);
  const requirement = requirementFor('mag_elements');
  const world = createWorld({ seed: 11 });
  const pipe = createCombatPipeline({ definitions: session.defs });
  const boss = createActor({
    id: 'persistent_boss',
    def: session.defs.actors.get(requirement.bossDefId),
    pos: { x: 0, y: 0 },
  });
  addActor(world, boss);
  boss.hp = boss.maxHp * 0.35;
  const first = tickEnemyEncounterAI(world, session.defs, pipe);
  assert.equal(first.length, 6, 'crossing three 20% thresholds starts three waves');
  assert.equal(boss.components.enemyAI?.summonWavesTriggered, 3);

  const restored = deserializeWorld(serializeWorld(world));
  const restoredBoss = restored.actors.get(boss.id);
  assert.ok(restoredBoss);
  assert.equal(restoredBoss.components.enemyAI?.summonWavesTriggered, 3);
  restoredBoss.hp = restoredBoss.maxHp * 0.15;
  const second = tickEnemyEncounterAI(restored, session.defs, pipe);
  assert.equal(second.length, 2);
  assert.equal(restoredBoss.components.enemyAI?.summonWavesTriggered, 4);
  assert.equal(new Set(second.map((actor) => actor.defId)).size, 2);
});

test('same-subclass abilities produce a real root/hunted to vulnerable combo', () => {
  const session = createMapSession(undefined, 12);
  const requirement = requirementFor('rog_ranger');
  const first = addEnemy(session, 'ranger_root', requirement.mobs[0].defId, 0);
  const second = addEnemy(session, 'ranger_web', requirement.mobs[1].defId, 1);
  session.player.pos = { x: 3, y: 0 };
  session.player.maxHp = 1000;
  session.player.hp = 1000;

  castAndFinish(session, first, requirement.mobs[0].abilityIds[0]);
  assert.ok(session.player.components.statuses?.some((status) => status.statusId === 'rooted'));
  assert.ok(session.player.components.statuses?.some((status) => status.statusId === 'rog_hunted'));
  castAndFinish(session, second, requirement.mobs[1].abilityIds[0]);
  assert.ok(session.player.components.statuses?.some((status) => status.statusId === 'vulnerable'));
  assert.equal(
    session.player.components.statuses?.some((status) => status.statusId === 'webbed'),
    false,
    'the combo consumes the authored web status',
  );
});

test('support abilities heal and buff mobs from other subclasses', () => {
  const session = createMapSession(undefined, 13);
  const light = requirementFor('mag_light');
  const berserk = requirementFor('war_berserk');
  const healer = addEnemy(session, 'cross_healer', light.mobs[1].defId, 0);
  const ally = addEnemy(session, 'cross_ally', berserk.mobs[0].defId, 1);
  session.player.pos = { x: 50, y: 50 };
  ally.hp = 10;
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: session.player.id,
    targetId: ally.id,
    statusId: 'cursed',
  }));

  const result = castAndFinish(session, healer, light.mobs[1].abilityIds[0]);
  assert.equal(result.cast?.supportTargetId, ally.id);
  assert.ok(ally.hp > 10);
  assert.equal(ally.components.statuses?.some((status) => status.statusId === 'cursed'), false);
  assert.ok(ally.components.statuses?.some((status) => status.statusId === 'blessed'));
  assert.equal(healer.hp, healer.maxHp, 'the independent support payload went to the ally');
});

test('support targeting prefers a real same-subclass reaction combo', () => {
  const session = createMapSession(undefined, 18);
  const light = requirementFor('mag_light');
  const berserk = requirementFor('war_berserk');
  const healer = addEnemy(session, 'combo_healer', light.mobs[1].defId, 0);
  const source = addEnemy(session, 'combo_source', light.mobs[0].defId, 2);
  const compatible = addEnemy(session, 'combo_ally', berserk.mobs[0].defId, 1);
  const unrelated = addEnemy(session, 'combo_unrelated', berserk.mobs[1].defId, -1);
  session.player.pos = { x: 3.5, y: 0 };
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: source.id,
    targetId: compatible.id,
    statusId: 'smoke_veil',
  }));
  assert.ok(compatible.components.statuses?.some((status) => status.statusId === 'smoke_veil'));

  const result = castAndFinish(session, healer, light.mobs[1].abilityIds[0]);
  assert.equal(result.cast?.supportTargetId, compatible.id);
  assert.ok(compatible.components.statuses?.some((status) => status.statusId === 'haste'));
  assert.equal(compatible.components.statuses?.some((status) => status.statusId === 'smoke_veil') ?? false, false);
  assert.equal(healer.components.statuses?.some((status) => status.statusId === 'blessed') ?? false, false);
  assert.equal(unrelated.components.statuses?.some((status) => status.statusId === 'blessed') ?? false, false);
});

test('automatic pure support targets a cross-subclass ally without a hero primary target', () => {
  const session = createMapSession(undefined, 17);
  const tamer = requirementFor('rog_tamer');
  const berserk = requirementFor('war_berserk');
  const healer = addEnemy(session, 'automatic_support', tamer.mobs[0].defId, 0);
  const ally = addEnemy(session, 'automatic_support_ally', berserk.mobs[0].defId, 1);
  session.player.pos = { x: 50, y: 50 };

  const accepted = tickEnemyAbilityAI(session.world, session.defs, session.pipe);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].abilityId, tamer.mobs[0].abilityIds[0]);
  assert.equal(healer.components.abilities?.cast?.supportTargetId, ally.id);
  session.world.timeMs += 1000;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  assert.ok(ally.components.statuses?.some((status) => status.statusId === 'smoke_veil'));
  assert.equal(healer.components.statuses?.some((status) => status.statusId === 'smoke_veil') ?? false, false);
});

test('ability AI gates the ultimate until the hero situation needs it', () => {
  const session = createMapSession(undefined, 14);
  const requirement = requirementFor('war_berserk');
  const boss = addEnemy(session, 'situational_boss', requirement.bossDefId, 0);
  session.player.pos = { x: 2, y: 0 };
  session.player.hp = session.player.maxHp;
  const [shortA, shortB, ultimate] = requirement.boss.abilityIds;
  setAbilityCooldown(boss, shortA, 100_000);
  setAbilityCooldown(boss, shortB, 100_000);

  tickEnemyAbilityAI(session.world, session.defs, session.pipe);
  assert.equal(boss.components.abilities?.cast === undefined, true);
  session.player.hp = 1;
  tickEnemyAbilityAI(session.world, session.defs, session.pipe);
  assert.equal(boss.components.abilities?.cast?.abilityId, ultimate);
});

test('boss reset removes owned encounter adds and rewinds encounter ability state', () => {
  const session = createMapSession(undefined, 16);
  const requirement = requirementFor('war_berserk');
  const boss = createActor({
    id: 'reset_boss',
    def: session.defs.actors.get(requirement.bossDefId),
    pos: { x: 0, y: 0 },
  });
  addCanonicalMapActor(session.world, session.map, boss);
  registerMapTarget(session, boss);
  const controller = session.aiControllers.get(boss.id);
  assert.ok(controller);
  boss.hp = boss.maxHp * 0.8;
  const adds = tickEnemyEncounterAI(session.world, session.defs, session.pipe);
  assert.equal(adds.length, 2);
  const abilityId = requirement.boss.abilityIds[0];
  boss.components.abilities = {
    cooldowns: { [abilityId]: 5000 },
    cast: { abilityId, startedAtMs: 0, completesAtMs: 1000 },
  };
  boss.components.enemyAI!.pendingSummonDefIds = [requirement.mobs[0].defId];

  resetBossFight(session.world, controller, session.pipe);
  for (const add of adds) assert.equal(session.world.actors.has(add.id), false);
  assert.equal(boss.components.enemyAI?.summonWavesTriggered, 0);
  assert.deepEqual(boss.components.enemyAI?.pendingSummonDefIds, []);
  assert.deepEqual(boss.components.abilities?.cooldowns, {});
  assert.equal(boss.components.abilities?.cast, undefined);
});

test('situational pattern scores respond to casting, movement, dodging and low HP', () => {
  const base: AiSituation = {
    playerDist: 5,
    losBlocked: false,
    playerDisabled: false,
    phase: 'phase_1',
    lastPatternId: null,
    recentPatternIds: [],
    adds: 0,
    timeMs: 10_000,
    lastCastAtMs: {},
    castsSince: {},
    pulledLastCast: false,
    frozenSinceLastCast: false,
    pendingFollowUp: null,
    castsTotal: 0,
    jitter: 0.42,
    situationalAI: true,
    playerCasting: false,
    playerMoving: false,
    playerDodging: false,
    playerHpFraction: 1,
    bossHpFraction: 1,
  };
  const score = (id: string, over: Partial<AiSituation>) => {
    const pattern = FIELD_PATTERNS.find((candidate) => candidate.id === id);
    assert.ok(pattern);
    return scorePattern(pattern, { ...base, ...over });
  };
  assert.ok(score('cleave', { playerCasting: true }) > score('cleave', {}));
  assert.ok(score('bolt', { playerCasting: true }) < score('bolt', { playerCasting: true, playerMoving: true }));
  assert.ok(score('charge', { playerDodging: true }) > score('charge', {}));
  assert.ok(score('nova', { playerHpFraction: 0.2 }) > score('nova', {}));
  assert.ok(score('slam', { playerDist: 2 }) > score('slam', { playerDist: 14 }));
});

test('hybrid boss pattern pools stay phase-legal for their fixed authored phase', () => {
  for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
    for (let seed = 1; seed <= 3; seed += 1) {
      const session = createMapSession(undefined, seed);
      const boss = createActor({
        id: `pool_${requirement.subclassId}_${seed}`,
        def: session.defs.actors.get(requirement.bossDefId),
        pos: { x: 0, y: 0 },
      });
      addCanonicalMapActor(session.world, session.map, boss);
      registerMapTarget(session, boss);
      const controller = session.aiControllers.get(boss.id);
      assert.ok(controller);
      assert.equal(controller.current, 'phase_1');
      assert.equal(controller.phaseTriggers.length, 0);
      assert.equal(controller.patternIds?.length, 4);
      assert.equal(new Set(controller.patternIds).size, 4);
      for (const id of controller.patternIds ?? []) {
        const pattern = session.defs.bossPatterns.get(id);
        assert.ok(pattern.phases.includes('phase_1'), `${requirement.subclassId}: ${id} is not phase-legal`);
      }
    }
  }
});

test('hybrid boss rolls and persists a random FIELD_PATTERNS subset', () => {
  const session = createMapSession(undefined, 15);
  const requirement = requirementFor('war_berserk');
  const boss = createActor({
    id: 'hybrid_boss',
    def: session.defs.actors.get(requirement.bossDefId),
    pos: { x: 0, y: 0 },
  });
  addCanonicalMapActor(session.world, session.map, boss);
  registerMapTarget(session, boss);
  const controller = session.aiControllers.get(boss.id);
  assert.ok(controller);
  assert.equal(controller.patternPool, 'boss');
  assert.equal(controller.patternIds?.length, 4);
  assert.equal(new Set(controller.patternIds).size, 4);
  for (const id of controller.patternIds ?? []) {
    assert.ok(FIELD_PATTERNS.some((pattern) => pattern.id === id));
  }
  const patterns = [...(controller.patternIds ?? [])];
  const rngState = session.world.rng.getState();
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredController = restored.aiControllers.get(boss.id);
  assert.ok(restoredController);
  assert.deepEqual(restoredController.patternIds, patterns);
  assert.equal(restored.world.rng.getState(), rngState);
  assert.equal(restoredController.phaseTriggers.length, 0);
});
