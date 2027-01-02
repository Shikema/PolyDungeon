import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor, type Actor } from '../../engine/sim/actor.js';
import { addActor } from '../../engine/sim/world.js';
import { requestAutoCast } from '../../engine/sim/abilities.js';
import {
  addCanonicalMapActor,
  createMapSession,
  registerMapTarget,
  stepMapSession,
  type MapSession,
} from '../../game/map-session.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { createField, stepField } from '../../game/field.js';
import { heroBasicAbilityId } from '../../game/auto-cast.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { HERO_BASIC_ABILITIES } from '../../game/content/hero-basic-abilities.js';
import type { HeroClassId } from '../../engine/core/hero_abilities.js';

function heroWithTarget(classId: HeroClassId, targetX = 1.5): { session: MapSession; target: Actor } {
  const session = createMapSession();
  applyHeroClassToSession(session, classId);
  session.player.pos = { x: 0, y: 0 };
  const def = {
    id: `${classId}_test_target`, kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.5, speed: 0,
  };
  session.defs.actors.register(def);
  const target = createActor({ id: `${classId}_target`, def, pos: { x: targetX, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, target);
  registerMapTarget(session, target);
  return { session, target };
}

test('all four broad classes use their own live automatic basic ability', () => {
  const expected: Array<[HeroClassId, string, number]> = [
    ['warrior', 'war_basic_cleave', 30],
    ['rogue', 'rog_basic_dual_slash', 28],
    ['demonologist', 'dem_basic_demon_claw', 24],
  ];
  for (const [classId, abilityId, damage] of expected) {
    const { session, target } = heroWithTarget(classId);
    stepMapSession(session, []);
    assert.equal(target.hp, 200 - damage, classId);
    assert.equal(session.player.components.heroAbilities?.lastActivation?.abilityId, abilityId, classId);
    assert.ok((session.player.components.abilities?.cooldowns?.[abilityId] ?? 0) > 0, classId);
  }

  const { session, target } = heroWithTarget('mage', 5);
  stepMapSession(session, []);
  assert.equal(target.hp, 200, 'the mage attack travels as a projectile instead of hitting instantly');
  assert.equal(session.world.projectiles?.length, 1);
  assert.equal(session.player.components.heroAbilities?.lastActivation?.abilityId, 'mag_basic_arcane_bolt');
});

test('warrior cleave hits the front arc and knocks back, while rogue resolves two hits', () => {
  const { session, target } = heroWithTarget('warrior');
  const behindDef = { id: 'behind_test_target', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.5, speed: 0 };
  session.defs.actors.register(behindDef);
  const behind = createActor({ id: 'behind-target', def: behindDef, pos: { x: -1.5, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, behind);
  registerMapTarget(session, behind);
  requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'war_basic_cleave', targetId: target.id,
  });
  assert.equal(target.hp, 170);
  assert.equal(behind.hp, 200, 'an enemy behind the hero is outside the front arc');
  assert.ok((session.world.knockbacks?.length ?? 0) > 0);

  const rogue = heroWithTarget('rogue');
  stepMapSession(rogue.session, []);
  assert.equal(rogue.target.hp, 172, 'two 14-damage direct hits resolve through the combat pipeline');
});

test('Warrior cleave hits every valid front target, knocks back, does not heal, and restores cooldown/class on load', () => {
  const { session, target: nearest } = heroWithTarget('warrior', 1.4);
  nearest.maxHp = 200;
  nearest.hp = 200;
  const player = session.player;
  player.hp = player.maxHp - 10;

  const addTarget = (id: string, x: number): Actor => {
    const def = {
      id: `${id}_def`, kind: 'enemy' as const, team: 'enemy' as const,
      maxHp: 200, radius: 0.2, speed: 0,
    };
    session.defs.actors.register(def);
    const actor = createActor({ id, def, pos: { x, y: 0 } });
    addCanonicalMapActor(session.main.world, session.main.map, actor);
    registerMapTarget(session, actor);
    return actor;
  };
  const second = addTarget('war-front-second', 2.0);
  const rear = addTarget('war-rear', -1.8);

  stepMapSession(session, []);
  assert.deepEqual(
    (session.world.knockbacks ?? []).map((knockback) => knockback.targetId).sort(),
    [nearest.id, second.id].sort(),
  );
  assert.equal(nearest.hp, 170);
  assert.equal(second.hp, 170);
  assert.equal(rear.hp, 200, 'an enemy behind the hero is outside the front arc');
  assert.equal(player.hp, player.maxHp - 10, 'basic cleave has no lifesteal');
  assert.ok(session.attackCooldownMs > 0);
  const hpAfterCleave = nearest.hp;
  stepMapSession(session, []);
  assert.equal(nearest.hp, hpAfterCleave, 'the basic-attack cooldown prevents an immediate second hit');

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroAbilities?.heroClass, 'warrior');
  assert.equal(restored.attackCooldownMs, session.attackCooldownMs);
  assert.equal(heroBasicAbilityId(restored.player), 'war_basic_cleave');
});

test('Warrior automatic cleave does not damage actors outside the map target pool', () => {
  const { session, target } = heroWithTarget('warrior');
  const def = {
    id: 'unregistered_enemy_def', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.2, speed: 0,
  };
  session.defs.actors.register(def);
  const outsidePool = createActor({ id: 'unregistered_enemy', def, pos: { x: 1.8, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, outsidePool);

  stepMapSession(session, []);
  assert.equal(target.hp, 170);
  assert.equal(outsidePool.hp, 200, 'AoE resolution uses the same scene pool as target selection');
});

test('target pool filters automatic primary selection and rejects explicit outside targets', () => {
  const { session, target } = heroWithTarget('warrior', 2);
  const def = {
    id: 'closer_outside_pool_def', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.2, speed: 0,
  };
  session.defs.actors.register(def);
  const outsidePool = createActor({ id: 'closer_outside_pool', def, pos: { x: 1, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, outsidePool);

  const selected = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'war_basic_cleave', targetPool: [target.id],
  });
  assert.equal(selected.accepted, true);
  assert.equal(target.hp, 170);
  assert.equal(outsidePool.hp, 200, 'the closer out-of-pool actor is not selected');

  session.player.components.abilities!.cooldowns = {};
  const rejected = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'war_basic_cleave', targetId: outsidePool.id, targetPool: [target.id],
  });
  assert.equal(rejected.accepted, false);
  assert.match(rejected.reason ?? '', /target pool/);
});

test('Warrior cleave leaves a dormant field boss untouched while hitting the eligible dummy', () => {
  const field = createField();
  applyHeroClassToSession(field as unknown as MapSession, 'warrior');
  const dummy = field.targets.find((actor) => actor !== field.boss)!;
  field.player.pos = { x: 0, y: 0 };
  dummy.pos = { x: 1.5, y: 0 };
  dummy.speed = 0;
  field.boss.pos = { x: 1.8, y: 0.4 };

  stepField(field, []);
  assert.equal(field.fight.armed, false);
  assert.equal(dummy.hp, 30);
  assert.equal(field.boss.hp, field.boss.maxHp);
});

test('all four broad classes use their basic attack in the retained field', () => {
  const cases: Array<[HeroClassId, string, number, boolean]> = [
    ['warrior', 'war_basic_cleave', 30, false],
    ['rogue', 'rog_basic_dual_slash', 28, false],
    ['mage', 'mag_basic_arcane_bolt', 16, true],
    ['demonologist', 'dem_basic_demon_claw', 24, false],
  ];
  for (const [classId, abilityId, damage, ranged] of cases) {
    const field = createField();
    applyHeroClassToSession(field as unknown as MapSession, classId);
    const dummy = field.targets.find((actor) => actor !== field.boss)!;
    field.player.pos = { x: 0, y: 0 };
    field.player.hp = field.player.maxHp = 100000;
    field.player.components.abilities = { cooldowns: {} };
    field.attackCooldownMs = 0;
    field.fight.armed = false;
    for (const target of field.targets) {
      target.speed = 0;
      target.pos = { x: 100, y: 100 };
      target.components.abilities = { cooldowns: {} };
      delete target.components.ai;
      delete target.components.enemyAI;
    }
    dummy.pos = { x: ranged ? 5 : 1.5, y: 0 };
    dummy.hp = dummy.maxHp = 200;

    stepField(field, []);
    if (ranged) {
      assert.equal(field.world.projectiles?.[0]?.defId, 'hero_arc_bolt', classId);
      assert.ok(field.world.projectiles?.[0]?.targetPool?.includes(dummy.id), classId);
      assert.equal(field.world.projectiles?.[0]?.targetPool?.includes(field.boss.id), false, classId);
      for (let step = 0; step < 40 && dummy.hp === 200; step += 1) stepField(field, []);
    }
    assert.equal(dummy.hp, 200 - damage, classId);
    assert.equal(field.player.components.heroAbilities?.lastActivation?.abilityId, abilityId, classId);
  }
});

test('Mage basic attack skips a closer target hidden by cover and selects a visible target', () => {
  const session = createMapSession();
  applyHeroClassToSession(session, 'mage');
  session.player.pos = { x: 0, y: 0 };
  const addTarget = (id: string, x: number, y: number): Actor => {
    const def = {
      id: `${id}_def`, kind: 'enemy' as const, team: 'enemy' as const,
      maxHp: 200, radius: 0.5, speed: 0,
    };
    session.defs.actors.register(def);
    const target = createActor({ id, def, pos: { x, y } });
    addCanonicalMapActor(session.main.world, session.main.map, target);
    registerMapTarget(session, target);
    return target;
  };
  const hidden = addTarget('hidden_by_cover', 2, 0);
  const visible = addTarget('visible_target', 5, 5);
  session.world.obstacles = [{ id: 'cover', minX: 1, minY: -0.5, maxX: 1.5, maxY: 0.5 }];

  stepMapSession(session, []);
  const projectile = session.world.projectiles?.[0];
  assert.ok(projectile, 'a visible target must not be blocked by another target behind cover');
  assert.ok(projectile.dir.x > 0 && projectile.dir.y > 0, 'the shot follows the visible target, not the hidden one');
  for (let step = 0; step < 30; step += 1) stepMapSession(session, []);
  assert.equal(hidden.hp, 200, 'the hidden target is not hit');
  assert.equal(visible.hp, 184, 'the visible target receives the basic bolt');
});

test('Mage basic targeting honors authored range when target radii differ', () => {
  const session = createMapSession();
  applyHeroClassToSession(session, 'mage');
  session.player.pos = { x: 0, y: 0 };
  const addTarget = (id: string, x: number, y: number, radius: number): Actor => {
    const def = {
      id: `${id}_def`, kind: 'enemy' as const, team: 'enemy' as const,
      maxHp: 200, radius, speed: 0,
    };
    session.defs.actors.register(def);
    const target = createActor({ id, def, pos: { x, y } });
    addCanonicalMapActor(session.main.world, session.main.map, target);
    registerMapTarget(session, target);
    return target;
  };
  // The small target is inside the legacy selector's broader range but outside
  // the ability's range. The larger target is valid and must be selected instead.
  const outOfRange = addTarget('small_out_of_range', 12.2, 0, 0.1);
  const valid = addTarget('large_valid_target', 0, 12.4, 2);

  stepMapSession(session, []);
  const projectile = session.world.projectiles?.[0];
  assert.ok(projectile, 'the valid target must not be masked by an out-of-range nearer target');
  assert.ok(projectile.dir.y > 0 && Math.abs(projectile.dir.x) < 1e-9);
  for (let step = 0; step < 40; step += 1) stepMapSession(session, []);
  assert.equal(outOfRange.hp, 200);
  assert.equal(valid.hp, 184);
});

test('retained field basic targeting also skips cover using the ability contract', () => {
  const field = createField();
  applyHeroClassToSession(field as unknown as MapSession, 'mage');
  field.player.pos = { x: 0, y: 0 };
  field.player.hp = field.player.maxHp = 100000;
  field.player.components.abilities = { cooldowns: {} };
  field.attackCooldownMs = 0;
  field.fight.armed = false;
  const hidden = field.targets.find((actor) => actor !== field.boss)!;
  for (const target of field.targets) {
    target.speed = 0;
    target.pos = { x: 100, y: 100 };
    target.components.abilities = { cooldowns: {} };
    delete target.components.ai;
    delete target.components.enemyAI;
  }
  hidden.pos = { x: 2, y: 0 };
  hidden.hp = hidden.maxHp = 200;
  field.boss.pos = { x: 100, y: 100 };
  const def = {
    id: 'field_visible_target_def', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.5, speed: 0,
  };
  field.defs.actors.register(def);
  const visible = createActor({ id: 'field_visible_target', def, pos: { x: 5, y: 5 } });
  addActor(field.world, visible);
  field.targets.push(visible);
  field.world.obstacles = [{ id: 'cover', minX: 1, minY: -0.5, maxX: 1.5, maxY: 0.5 }];

  stepField(field, []);
  const projectile = field.world.projectiles?.[0];
  assert.ok(projectile, 'field selects the visible target instead of the covered one');
  assert.ok(projectile.dir.x > 0 && projectile.dir.y > 0);
  for (let step = 0; step < 35; step += 1) stepField(field, []);
  assert.equal(hidden.hp, 200);
  assert.equal(visible.hp, 184);
});

test('Warrior cleave kills feed base-class progression and survive save/load', () => {
  const { session, target } = heroWithTarget('warrior');
  target.hp = 30;
  stepMapSession(session, []);
  assert.equal(target.hp, 0);
  assert.equal(target.alive, false);
  const progression = session.player.components.heroProgression;
  assert.equal(progression?.heroClass, 'warrior');
  assert.equal(progression?.level, 2);
  assert.equal(progression?.xp, 1);
  assert.deepEqual(progression?.pendingStatChoices, []);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroAbilities?.heroClass, 'warrior');
  assert.equal(restored.player.components.heroProgression?.level, 2);
  assert.equal(restored.player.components.heroProgression?.xp, 1);
  assert.equal(heroBasicAbilityId(restored.player), 'war_basic_cleave');
});

test('Rogue automatic dual slash preserves two-hit damage, cooldown and save/load', () => {
  const { session, target } = heroWithTarget('rogue');
  stepMapSession(session, []);
  assert.equal(target.hp, 172, 'two 14-damage hits resolve through the automatic attack');
  assert.equal(session.player.components.heroAbilities?.lastActivation?.abilityId, 'rog_basic_dual_slash');
  assert.ok(session.attackCooldownMs > 0);
  const hpAfterSlash = target.hp;
  stepMapSession(session, []);
  assert.equal(target.hp, hpAfterSlash, 'the rogue cooldown prevents an immediate second volley');

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredTarget = restored.targets.find((actor) => actor.id === target.id)!;
  assert.equal(restored.player.components.heroAbilities?.heroClass, 'rogue');
  assert.equal(restored.attackCooldownMs, session.attackCooldownMs);
  assert.equal(heroBasicAbilityId(restored.player), 'rog_basic_dual_slash');
  assert.equal(restoredTarget.hp, hpAfterSlash);
});

test('Rogue dual slash kills feed base-class progression and survive save/load', () => {
  const { session, target } = heroWithTarget('rogue');
  target.hp = 28;
  stepMapSession(session, []);
  assert.equal(target.hp, 0);
  assert.equal(target.alive, false);
  assert.equal(session.player.components.heroProgression?.level, 2);
  assert.equal(session.player.components.heroProgression?.xp, 1);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroAbilities?.heroClass, 'rogue');
  assert.equal(restored.player.components.heroProgression?.level, 2);
  assert.equal(restored.player.components.heroProgression?.xp, 1);
  assert.equal(heroBasicAbilityId(restored.player), 'rog_basic_dual_slash');
});

test('Demonologist automatic claw preserves cursed damage, no status/lifesteal, cooldown and save/load', () => {
  const { session, target } = heroWithTarget('demonologist');
  const playerHp = session.player.hp;
  stepMapSession(session, []);
  assert.equal(target.hp, 176);
  assert.equal(HERO_BASIC_ABILITIES.find((ability) => ability.id === 'dem_basic_demon_claw')?.damageType, 'cursed');
  assert.equal(target.components.statuses?.length ?? 0, 0, 'the base claw does not apply a status');
  assert.equal(session.player.hp, playerHp, 'the base claw has no lifesteal');
  assert.equal(session.player.components.heroAbilities?.lastActivation?.abilityId, 'dem_basic_demon_claw');
  assert.ok(session.attackCooldownMs > 0);
  const hpAfterClaw = target.hp;
  stepMapSession(session, []);
  assert.equal(target.hp, hpAfterClaw, 'the demonologist cooldown prevents an immediate second claw');

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredTarget = restored.targets.find((actor) => actor.id === target.id)!;
  assert.equal(restored.player.components.heroAbilities?.heroClass, 'demonologist');
  assert.equal(restored.attackCooldownMs, session.attackCooldownMs);
  assert.equal(heroBasicAbilityId(restored.player), 'dem_basic_demon_claw');
  assert.equal(restoredTarget.hp, hpAfterClaw);
});

test('Demonologist claw kills feed base-class progression and survive save/load', () => {
  const { session, target } = heroWithTarget('demonologist');
  target.hp = 24;
  stepMapSession(session, []);
  assert.equal(target.hp, 0);
  assert.equal(target.alive, false);
  assert.equal(session.player.components.heroProgression?.level, 2);
  assert.equal(session.player.components.heroProgression?.xp, 1);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroAbilities?.heroClass, 'demonologist');
  assert.equal(restored.player.components.heroProgression?.level, 2);
  assert.equal(restored.player.components.heroProgression?.xp, 1);
  assert.equal(heroBasicAbilityId(restored.player), 'dem_basic_demon_claw');
});

test('automatic projectiles retain the scene target pool while travelling', () => {
  const { session, target } = heroWithTarget('mage', 5);
  const def = {
    id: 'projectile_outside_pool_def', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 200, radius: 0.2, speed: 0,
  };
  session.defs.actors.register(def);
  const outsidePool = createActor({ id: 'projectile_outside_pool', def, pos: { x: 2, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, outsidePool);

  stepMapSession(session, []);
  assert.deepEqual(session.world.projectiles?.[0]?.targetPool, [target.id]);
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredTarget = restored.targets.find((actor) => actor.id === target.id)!;
  const restoredOutside = restored.world.actors.get(outsidePool.id)!;
  assert.deepEqual(restored.world.projectiles?.[0]?.targetPool, [target.id]);

  for (let step = 0; step < 23; step += 1) stepMapSession(restored, []);
  assert.equal(restoredTarget.hp, 184, 'the eligible target is eventually hit after restore');
  assert.equal(restoredOutside.hp, 200, 'an actor outside the pool cannot intercept the shot');
});

test('Mage basic bolt kills feed base-class progression and survive save/load', () => {
  const { session, target } = heroWithTarget('mage', 5);
  target.hp = 16;
  for (let step = 0; step < 30 && target.alive; step += 1) stepMapSession(session, []);
  assert.equal(target.hp, 0);
  assert.equal(target.alive, false);
  assert.equal(session.player.components.heroProgression?.level, 2);
  assert.equal(session.player.components.heroProgression?.xp, 1);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroAbilities?.heroClass, 'mage');
  assert.equal(restored.player.components.heroProgression?.level, 2);
  assert.equal(restored.player.components.heroProgression?.xp, 1);
  assert.equal(heroBasicAbilityId(restored.player), 'mag_basic_arcane_bolt');
});

test('a hero cannot use another class basic attack through the actor allow-list', () => {
  const { session, target } = heroWithTarget('warrior');
  const result = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'rog_basic_dual_slash', targetId: target.id,
  });
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /another hero class/);
  assert.equal(target.hp, 200);
  assert.ok(HERO_BASIC_ABILITIES.every((ability) => ability.autoCast === true));
});
