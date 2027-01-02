import { test } from 'node:test';
import assert from 'node:assert/strict';

import { collectDotTicks, commitStatusTimers } from '../../engine/core/combat.js';
import { damageEvent, statusApplyEvent } from '../../engine/core/events.js';
import { requestAutoCast } from '../../engine/sim/abilities.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import { changeHeroSubclass, planHeroAbilities } from '../../engine/sim/hero-scheduler.js';
import { heroHealingSpent, resetHeroEncounterState } from '../../engine/sim/hero-passives.js';
import { syncHeroProgression } from '../../engine/sim/hero-progression.js';
import { tickProjectiles } from '../../engine/sim/projectiles.js';
import { spawnSummons } from '../../engine/sim/summons.js';
import { tickEnemyAbilityAI } from '../../engine/sim/enemy-abilities.js';
import { addActor } from '../../engine/sim/world.js';
import {
  addCanonicalMapActor,
  createMapSession,
  enterMapArena,
  leaveMapArena,
  registerMapTarget,
  stepMapSession,
  type MapSession,
} from '../../game/map-session.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { createField, stepField } from '../../game/field.js';
import { BOSS_COURT } from '../../game/content/field.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';

function unlockWarrior(session: MapSession, kitId: string): void {
  applyHeroClassToSession(session, 'warrior', kitId);
  const progression = session.player.components.heroProgression!;
  // The normal schedule unlocks the first short at kit level 2, the second at 3
  // and the ultimate at 5. Level 20 gives every authored cast a real owned tier.
  progression.level = 20;
  progression.kitStartLevel = 1;
  syncHeroProgression(session.player, session.defs);
}

function addTarget(
  session: MapSession,
  id: string,
  x: number,
  kind: 'enemy' | 'boss' = 'enemy',
  hp = 1000,
): Actor {
  const def = {
    id: `${id}_def`,
    kind,
    team: 'enemy' as const,
    maxHp: hp,
    radius: 0.5,
    speed: 0,
    ...(kind === 'boss' ? { phase: 'phase_1' as const } : {}),
  };
  session.defs.actors.register(def);
  const actor = createActor({ id, def, pos: { x, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, actor);
  registerMapTarget(session, actor);
  return actor;
}

function warriorRuntime(kitId: string, targetX = 1.5): { session: MapSession; target: Actor } {
  const session = createMapSession();
  session.player.pos = { x: 0, y: 0, z: 0 } as typeof session.player.pos;
  unlockWarrior(session, kitId);
  const target = addTarget(session, 'warrior_target', targetX);
  return { session, target };
}

function cast(session: MapSession, abilityId: string, input: Record<string, unknown> = {}) {
  const result = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId,
    ...input,
  } as never);
  assert.equal(result.accepted, true, result.reason);
  return result;
}

function ready(session: MapSession, abilityId: string): void {
  if (session.player.components.abilities) {
    session.player.components.abilities.cooldowns[abilityId] = 0;
  }
}

function status(actor: Actor, id: string) {
  return actor.components.statuses?.find((candidate) => candidate.statusId === id);
}

function basicHit(session: MapSession, targetId: string): void {
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: session.player.id,
    targetId,
    damageType: 'physical',
    amount: 30,
    abilityId: 'war_basic_cleave',
  }));
}

test('Berserk rend applies a real three-tick bleed and area ultimates respect the scene pool', () => {
  const { session, target } = warriorRuntime('war_berserk');
  cast(session, 'war_berserk_rend', { targetId: target.id });
  assert.equal(target.hp, 978);
  assert.equal(status(target, 'war_bleeding')?.stacks, 1);
  for (let tick = 0; tick < 3; tick += 1) {
    const events = collectDotTicks(target, 1000);
    assert.equal(events.length, 1);
    for (const event of events) session.pipe.resolveEvent(session.world, event);
    commitStatusTimers(target, 1000);
  }
  assert.equal(target.hp, 969, '22 direct damage plus three 3-damage ticks');

  const area = warriorRuntime('war_berserk');
  const left = addTarget(area.session, 'left', -1);
  const outside = addTarget(area.session, 'outside', 20);
  const pool = [area.target.id, left.id];
  cast(area.session, 'war_berserk_ground_pound', { targetPool: pool });
  assert.equal(area.target.hp, 982);
  assert.equal(left.hp, 982);
  assert.equal(outside.hp, 1000, 'out-of-pool actors are not pulled into the AoE');
  ready(area.session, 'war_berserk_ground_pound');
  cast(area.session, 'war_berserk_red_storm', { targetPool: pool });
  assert.equal(area.target.hp, 946, 'three ordered 12-damage pulses');
  assert.equal(left.hp, 946);
  assert.equal(status(area.target, 'war_bleeding')?.stacks, 3);
  assert.equal(outside.hp, 1000);
  assert.deepEqual(area.session.player.pos, { x: 0, y: 0, z: 0 }, 'no teleport or forced player movement');
});

test('Shield Bash stuns ordinary enemies but bosses only receive the self shield', () => {
  const ordinary = warriorRuntime('war_guard');
  cast(ordinary.session, 'war_guard_shield_bash', { targetId: ordinary.target.id });
  assert.equal(ordinary.target.hp, 982);
  assert.equal(status(ordinary.target, 'war_stun')?.remainingMs, 700);
  assert.equal(status(ordinary.session.player, 'war_shield')?.remainingMs, 1800);

  const bossSession = createMapSession();
  bossSession.player.pos = { x: 0, y: 0, z: 0 } as typeof bossSession.player.pos;
  unlockWarrior(bossSession, 'war_guard');
  const boss = addTarget(bossSession, 'boss_target', 1.5, 'boss');
  cast(bossSession, 'war_guard_shield_bash', { targetId: boss.id });
  assert.equal(boss.hp, 982);
  assert.equal(status(boss, 'war_stun'), undefined, 'boss control immunity is status-specific');
  assert.equal(status(bossSession.player, 'war_shield')?.remainingMs, 1800);
});

test('Guard taunt planner chooses the casting enemy rather than a closer bystander', () => {
  const session = createMapSession();
  session.player.pos = { x: 0, y: 0, z: 0 } as typeof session.player.pos;
  unlockWarrior(session, 'war_guard');
  const near = addTarget(session, 'near', 1);
  const casting = addTarget(session, 'casting', 4);
  casting.components.abilities = {
    cooldowns: {},
    cast: { abilityId: 'test_cast', startedAtMs: 0, completesAtMs: 100 },
  };
  const plans = planHeroAbilities(session.world, session.defs, session.player, [near.id, casting.id]);
  const taunt = plans.find((plan) => plan.abilityId === 'war_guard_taunt');
  assert.equal(taunt?.status, 'ready');
  assert.equal(taunt?.targetId, casting.id);
  assert.equal(plans.find((plan) => plan.abilityId === 'war_guard_shield_bash')?.targetId, near.id);
});

test('Paladin third basic hit emits an unbuffed proc before refreshing blessed and survives v2 load', () => {
  const { session, target } = warriorRuntime('war_paladin');
  basicHit(session, target.id);
  basicHit(session, target.id);
  assert.equal(target.hp, 940);
  assert.equal(status(session.player, 'war_blessed'), undefined);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredTarget = restored.world.actors.get(target.id)!;
  assert.equal(restored.player.components.heroAbilities?.proc?.['heroPassive:war_paladin_blessing:hits'], 2);
  basicHit(restored, target.id);
  assert.equal(restoredTarget.hp, 902, '30 basic damage + 8 proc, not a retroactively buffed proc');
  assert.equal(restored.player.components.heroAbilities?.proc?.['heroPassive:war_paladin_blessing:procs'], 1);
  assert.equal(status(restored.player, 'war_blessed')?.remainingMs, 5000);
});

test('Paladin cleanse caps actual healing per encounter and reset starts a fresh budget', () => {
  const { session, target } = warriorRuntime('war_paladin');
  session.player.hp = 50;
  const healed: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    const before = session.player.hp;
    session.pipe.resolveEvent(session.world, statusApplyEvent({
      sourceId: target.id,
      targetId: session.player.id,
      statusId: 'war_cursed',
      abilityId: 'test_debuff',
    }));
    ready(session, 'war_paladin_cleanse');
    cast(session, 'war_paladin_cleanse');
    healed.push(session.player.hp - before);
    assert.equal(status(session.player, 'war_cursed'), undefined);
  }
  assert.deepEqual(healed, [12, 12, 12, 4, 0]);
  assert.equal(session.player.hp, 90);
  assert.equal(heroHealingSpent(session.player, 'war_paladin_cleanse'), 40);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(heroHealingSpent(restored.player, 'war_paladin_cleanse'), 40, 'v2 keeps the spent budget');
  resetHeroEncounterState(restored.player);
  assert.equal(heroHealingSpent(restored.player, 'war_paladin_cleanse'), 0);
  restored.player.hp = 90;
  const restoredTarget = restored.world.actors.get(target.id)!;
  restored.pipe.resolveEvent(restored.world, statusApplyEvent({
    sourceId: restoredTarget.id,
    targetId: restored.player.id,
    statusId: 'war_cursed',
    abilityId: 'test_debuff',
  }));
  ready(restored, 'war_paladin_cleanse');
  cast(restored, 'war_paladin_cleanse');
  assert.equal(restored.player.hp, 100, 'reset allows only the missing HP, not another free full heal');
  assert.equal(heroHealingSpent(restored.player, 'war_paladin_cleanse'), 10);
});

test('returning axe hits once outbound and once on return, with both hit sets persisted', () => {
  const { session, target } = warriorRuntime('war_axe', 2);
  cast(session, 'war_axe_return', { targetId: target.id, targetPool: [target.id] });
  const shot = session.world.projectiles?.[0];
  assert.equal(shot?.returnPhase, 'outbound');
  assert.equal(shot?.returnAtDistance, 2);
  for (let step = 0; step < 30 && session.world.projectiles; step += 1) {
    tickProjectiles(session.world, session.pipe, 100);
  }
  assert.equal(target.hp, 960, 'two independent 20-damage legs at the passive distance threshold');
  assert.deepEqual(shot?.hitIds, [target.id]);
  assert.deepEqual(shot?.returnHitIds, [target.id]);
  assert.equal(session.world.projectiles, undefined, 'the axe is removed after returning to its origin');
});

test('returning axe v2 save/load resumes the same outbound and return flight', () => {
  const { session, target } = warriorRuntime('war_axe', 4);
  cast(session, 'war_axe_return', { targetId: target.id, targetPool: [target.id] });
  tickProjectiles(session.world, session.pipe, 50);
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredTarget = restored.world.actors.get(target.id)!;
  assert.deepEqual(restored.world.projectiles, session.world.projectiles);
  for (let step = 0; step < 40; step += 1) {
    tickProjectiles(session.world, session.pipe, 50);
    tickProjectiles(restored.world, restored.pipe, 50);
    assert.equal(restoredTarget.hp, target.hp);
    assert.deepEqual(restored.world.projectiles, session.world.projectiles);
  }
  assert.equal(session.world.projectiles, undefined);
  assert.equal(restored.world.projectiles, undefined);
  assert.ok(target.hp < 1000);
});

test('v2 status normalization retains Warrior caps and subclass changes clear encounter proc budgets', () => {
  const { session, target } = warriorRuntime('war_berserk');
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: session.player.id,
    targetId: target.id,
    statusId: 'war_bleeding',
    abilityId: 'war_berserk_rend',
    stacks: 3,
  }));
  const snapshot = JSON.parse(mapSessionToJSON(session));
  const savedTarget = snapshot.main.world.actors.find((actor: { id: string }) => actor.id === target.id);
  savedTarget.components.statuses[0].stacks = 99;
  const restored = mapSessionFromJSON(JSON.stringify(snapshot));
  assert.equal(status(restored.world.actors.get(target.id)!, 'war_bleeding')?.stacks, 3);

  restored.player.components.heroAbilities!.proc = {
    'heroPassive:war_paladin_blessing:hits': 2,
    'heroHeal:war_paladin_cleanse': 40,
  };
  assert.equal(changeHeroSubclass(restored.player, restored.defs, 'war_guard').ok, true);
  assert.deepEqual(restored.player.components.heroAbilities?.proc, {});
});

test('Last Stand can cleanse a full movement block while retaining its push and shield', () => {
  const { session, target } = warriorRuntime('war_guard');
  session.player.hp = 20;
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: target.id,
    targetId: session.player.id,
    statusId: 'war_stun',
    abilityId: 'test_stun',
  }));
  const plans = planHeroAbilities(session.world, session.defs, session.player, [target.id]);
  assert.equal(plans.find((plan) => plan.abilityId === 'war_guard_last_stand')?.status, 'ready');
  cast(session, 'war_guard_last_stand', { targetPool: [target.id] });
  assert.equal(status(session.player, 'war_stun'), undefined);
  assert.equal(status(session.player, 'war_last_stand')?.remainingMs, 1400);
  assert.equal(target.hp, 992);
});

test('Paladin light strike and judgment use their authored holy/status payloads', () => {
  const strike = warriorRuntime('war_paladin');
  cast(strike.session, 'war_paladin_light_strike', { targetId: strike.target.id });
  assert.equal(strike.target.hp, 980);
  assert.equal(status(strike.session.player, 'war_blessed')?.remainingMs, 5000);

  const judgment = warriorRuntime('war_paladin', 2);
  const second = addTarget(judgment.session, 'judgment_second', 2.5);
  const outside = addTarget(judgment.session, 'judgment_outside', 20);
  const pool = [judgment.target.id, second.id];
  cast(judgment.session, 'war_paladin_judgment', {
    targetPos: { ...judgment.target.pos },
    targetPool: pool,
  });
  assert.equal(judgment.target.hp, 972);
  assert.equal(second.hp, 972);
  assert.equal(status(judgment.target, 'war_cursed')?.remainingMs, 5000);
  assert.equal(status(second, 'war_cursed')?.remainingMs, 5000);
  assert.equal(outside.hp, 1000);
});

test('Axe spin and rain hit the eligible group without adding lifesteal', () => {
  const { session, target } = warriorRuntime('war_axe');
  const second = addTarget(session, 'axe_second', -1);
  const outside = addTarget(session, 'axe_outside', 20);
  const pool = [target.id, second.id];
  const playerHp = session.player.hp;
  cast(session, 'war_axe_spin', { targetPool: pool });
  assert.equal(target.hp, 982);
  assert.equal(second.hp, 982);
  ready(session, 'war_axe_spin');
  cast(session, 'war_axe_rain', { targetPos: { ...target.pos }, targetPool: pool });
  assert.equal(target.hp, 958);
  assert.equal(second.hp, 958);
  assert.equal(outside.hp, 1000);
  assert.equal(session.player.hp, playerHp);
});

test('Warrior passives scale outgoing, incoming and projectile damage without healing', () => {
  const berserk = warriorRuntime('war_berserk');
  berserk.session.player.hp = 50;
  basicHit(berserk.session, berserk.target.id);
  assert.ok(Math.abs(berserk.target.hp - 964.75) < 1e-9, 'low HP adds 17.5% outgoing damage');
  assert.equal(berserk.session.player.hp, 50, 'fury has no lifesteal');

  const guard = warriorRuntime('war_guard');
  guard.session.pipe.resolveEvent(guard.session.world, damageEvent({
    sourceId: guard.target.id,
    targetId: guard.session.player.id,
    damageType: 'physical',
    amount: 30,
    abilityId: 'test_incoming',
  }));
  assert.equal(guard.session.player.hp, 77.5, 'stationary stance reduces incoming damage by 25%');
  guard.session.player.vel = { x: 1, y: 0 };
  guard.session.pipe.resolveEvent(guard.session.world, damageEvent({
    sourceId: guard.target.id,
    targetId: guard.session.player.id,
    damageType: 'physical',
    amount: 30,
    abilityId: 'test_incoming',
  }));
  assert.equal(guard.session.player.hp, 47.5, 'moving disables the stationary reduction');

  const axe = warriorRuntime('war_axe', 2);
  axe.session.pipe.resolveEvent(axe.session.world, damageEvent({
    sourceId: axe.session.player.id,
    targetId: axe.target.id,
    damageType: 'physical',
    amount: 20,
    abilityId: 'war_axe_return',
    projectileId: 'war_returning_axe',
    projectileDistance: 2,
  }));
  assert.equal(axe.target.hp, 980);
  axe.session.pipe.resolveEvent(axe.session.world, damageEvent({
    sourceId: axe.session.player.id,
    targetId: axe.target.id,
    damageType: 'physical',
    amount: 20,
    abilityId: 'war_axe_return',
    projectileId: 'war_returning_axe',
    projectileDistance: 10,
  }));
  assert.equal(axe.target.hp, 950, 'maximum distance bonus is 50%, with no healing attached');
  assert.equal(axe.session.player.hp, axe.session.player.maxHp);
});

test('map hero pool includes a newly spawned summon but not an unregistered actor', () => {
  const session = createMapSession();
  session.player.pos = { x: 0, y: 0, z: 0 } as typeof session.player.pos;
  unlockWarrior(session, 'war_berserk');
  const progression = session.player.components.heroProgression!;
  delete progression.abilityLevels.war_berserk_ground_pound;
  delete progression.abilityLevels.war_berserk_red_storm;
  const ordinary = addTarget(session, 'ordinary', 5);
  const ids = spawnSummons(
    session.world,
    session.defs,
    session.pipe,
    { x: 0, y: 0 },
    ordinary.id,
    [{ defId: 'unlock_rog_tamer_beast', count: 1, offsets: [{ x: 1, y: 0 }] }],
  );
  assert.equal(ids.length, 1);
  const summoned = session.world.actors.get(ids[0])!;
  summoned.speed = 0;
  session.attackCooldownMs = 10000;
  session.player.components.abilities = { cooldowns: { war_basic_cleave: 10000 } };

  stepMapSession(session, []);
  assert.ok(session.sim.heroTargetPool?.includes(summoned.id));
  assert.equal(summoned.hp, 23, 'the newly spawned minion is a valid rend target');
  assert.equal(ordinary.hp, 1000, 'the ordinary target remains outside rend range');

  const unregisteredDef = {
    id: 'unregistered_summon_test_def', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 100, radius: 0.5, speed: 0,
  };
  session.defs.actors.register(unregisteredDef);
  const unregistered = createActor({ id: 'unregistered_summon_test', def: unregisteredDef, pos: { x: 1, y: 0 } });
  addCanonicalMapActor(session.world, session.main.map, unregistered);
  ready(session, 'war_berserk_rend');
  session.player.components.abilities!.cooldowns.war_basic_cleave = 10000;
  stepMapSession(session, []);
  assert.equal(unregistered.hp, 100, 'canonical map membership alone does not widen the scene pool');
});

test('map scene pool keeps allied summons out of automatic basic targeting', () => {
  const session = createMapSession();
  session.player.pos = { x: 0, y: 0, z: 0 } as typeof session.player.pos;
  applyHeroClassToSession(session, 'warrior');
  const enemy = addTarget(session, 'faction_enemy', 2);
  const allyDef = {
    id: 'faction_ally_def', kind: 'minion' as const, team: 'player' as const,
    maxHp: 100, radius: 0.5, speed: 0,
  };
  session.defs.actors.register(allyDef);
  const ids = spawnSummons(
    session.world,
    session.defs,
    session.pipe,
    { x: 0, y: 0 },
    session.player.id,
    [{ defId: allyDef.id, count: 1, offsets: [{ x: 0.5, y: 0 }] }],
  );
  assert.equal(ids.length, 1);
  const ally = session.world.actors.get(ids[0])!;
  ally.speed = 0;
  session.attackCooldownMs = 0;
  session.player.components.abilities = { cooldowns: {} };

  stepMapSession(session, []);
  assert.equal(ally.hp, ally.maxHp, 'a closer allied summon is not a basic-attack target');
  assert.ok(enemy.hp < enemy.maxHp, 'the opposing canonical target is still attacked');
  assert.equal(session.sim.heroTargetPool?.includes(ally.id), false);
});

test('field scene pool shares faction filtering for hero and basic attacks', () => {
  const field = createField();
  applyHeroClassToSession(field as unknown as MapSession, 'warrior', 'war_guard');
  field.player.pos = { x: BOSS_COURT.center.x, y: BOSS_COURT.center.y };
  field.player.hp = field.player.maxHp = 100000;
  field.player.components.abilities = { cooldowns: {} };
  field.attackCooldownMs = 0;
  field.fight.armed = true;
  field.ctl.attack = null;
  field.ctl.backgroundAttack = null;

  const dummy = field.targets.find((actor) => actor !== field.boss)!;
  for (const target of field.targets) {
    target.speed = 0;
    target.pos = { x: field.player.pos.x + 100, y: field.player.pos.y };
    target.components.abilities = { cooldowns: {} };
    delete target.components.ai;
    delete target.components.enemyAI;
  }
  dummy.pos = { x: field.player.pos.x + 1.5, y: field.player.pos.y };
  dummy.hp = dummy.maxHp;

  const allyDef = {
    id: 'field_ally_def', kind: 'minion' as const, team: 'player' as const,
    maxHp: 100, radius: 0.5, speed: 0,
  };
  field.defs.actors.register(allyDef);
  const ids = spawnSummons(
    field.world,
    field.defs,
    field.pipe,
    field.player.pos,
    field.player.id,
    [{ defId: allyDef.id, count: 1, offsets: [{ x: 0.5, y: 0 }] }],
  );
  assert.equal(ids.length, 1);
  const ally = field.world.actors.get(ids[0])!;

  stepField(field, []);
  assert.equal(field.sim.heroTargetPool?.includes(ally.id), false, 'allied summon is not in the shared hero pool');
  assert.ok(field.sim.heroTargetPool?.includes(dummy.id), 'canonical opposing target remains eligible');
  assert.equal(ally.hp, ally.maxHp, 'the closer allied summon is not a basic-attack target');
  assert.ok(dummy.hp < dummy.maxHp, 'the automatic basic attack still hits the enemy');
});

test('map arena respawn restores the canonical player without dropping scene targets', () => {
  const { session, target } = warriorRuntime('war_berserk');
  const progression = session.player.components.heroProgression!;
  delete progression.abilityLevels.war_berserk_ground_pound;
  delete progression.abilityLevels.war_berserk_red_storm;
  session.attackCooldownMs = 10000;
  session.player.components.abilities = { cooldowns: { war_basic_cleave: 10000 } };

  enterMapArena(session, 'boss');
  assert.equal(session.activeArenaId, 'boss');
  leaveMapArena(session);
  assert.equal(session.activeArenaId, undefined);
  assert.equal(session.world.actors.get(session.player.id), session.player);
  assert.equal(session.map.actors.get(session.player.id), session.player);
  assert.ok(session.targets.includes(target));

  stepMapSession(session, []);
  assert.deepEqual(
    new Set(session.sim.heroTargetPool ?? []),
    new Set(session.targets.map((actor) => actor.id)),
  );
  assert.equal(target.hp, 978, 'the restored map player can still target the canonical scene actor');
});

test('enemy ability AI honors a valid taunt and falls back when pursuit is out of range', () => {
  const run = (farX: number) => {
    const session = createMapSession();
    session.player.pos = { x: 0, y: 0, z: 0 } as typeof session.player.pos;
    const near = session.player;
    const farDef = { id: 'far_player_def', kind: 'player' as const, team: 'player' as const, maxHp: 100, radius: 0.5, speed: 0 };
    session.defs.actors.register(farDef);
    const far = createActor({ id: 'far_player', def: farDef, pos: { x: farX, y: 0 } });
    addActor(session.world, far);
    const enemyDef = {
      id: 'taunt_enemy_def', kind: 'enemy' as const, team: 'enemy' as const,
      maxHp: 100, radius: 0.5, speed: 0,
      ai: { profile: 'abilities' as const }, abilityIds: ['test_taunt_bolt'],
    };
    session.defs.actors.register(enemyDef);
    session.defs.abilities.register({
      id: 'test_taunt_bolt', attackType: 'melee', damageType: 'physical', baseAmount: 7,
      range: 10, targeting: 'nearestEnemy', autoCast: true,
    });
    const enemy = createActor({ id: 'taunt_enemy', def: enemyDef, pos: { x: 0, y: 0 } });
    addActor(session.world, enemy);
    session.pipe.resolveEvent(session.world, statusApplyEvent({
      sourceId: far.id,
      targetId: enemy.id,
      statusId: 'war_taunted',
      abilityId: 'war_guard_taunt',
    }));
    const accepted = tickEnemyAbilityAI(session.world, session.defs, session.pipe);
    assert.equal(accepted.length, 1);
    return { near, far };
  };

  const valid = run(4);
  assert.equal(valid.far.hp, 94.75, 'the taunted player receives the cast (including the authored 25% outgoing reduction)');
  assert.equal(valid.near.hp, valid.near.maxHp);

  const outOfRange = run(20);
  assert.equal(outOfRange.near.hp, outOfRange.near.maxHp - 5.25, 'an out-of-range pursuit does not suppress a valid fallback');
  assert.equal(outOfRange.far.hp, outOfRange.far.maxHp);
});
