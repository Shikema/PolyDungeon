import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor, type Actor } from '../../engine/sim/actor.js';
import { addCanonicalMapActor, createMapSession, registerMapTarget, stepMapSession, type MapSession } from '../../game/map-session.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { syncHeroProgression } from '../../engine/sim/hero-progression.js';
import { requestAutoCast } from '../../engine/sim/abilities.js';
import { changeHeroSubclass, tickHeroAbilities } from '../../engine/sim/hero-scheduler.js';
import { autoCastHeroBasic } from '../../game/auto-cast.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { tickProjectiles, spawnProjectile } from '../../engine/sim/projectiles.js';
import { resolveHeroAbilityDef } from '../../engine/sim/hero-elements.js';
import { damageEvent, statusApplyEvent } from '../../engine/core/events.js';
import type { HeroClassId } from '../../engine/core/hero_abilities.js';
import {
  HERO_BASE_CLASS_ABILITY_BINDINGS,
  HERO_BASE_KITS,
} from '../../game/content/hero-base-kits.js';
import { HERO_ABILITY_DEFINITIONS, HERO_BASE_ABILITIES } from '../../game/content/hero-kits.js';

function hero(classId: HeroClassId, level = 20): MapSession {
  const session = createMapSession();
  applyHeroClassToSession(session, classId);
  const progression = session.player.components.heroProgression!;
  progression.level = level;
  progression.kitStartLevel = 1;
  syncHeroProgression(session.player, session.defs);
  session.player.pos = { x: 0, y: 0 };
  session.player.facing = { x: 1, y: 0 };
  session.player.components.abilities = { cooldowns: {} };
  session.attackCooldownMs = 0;
  return session;
}

function enemy(session: MapSession, id: string, x: number, y = 0, hp = 1000): Actor {
  const def = { id: `${id}_def`, kind: 'enemy' as const, team: 'enemy' as const, maxHp: hp, radius: 0.2, speed: 0 };
  session.defs.actors.register(def);
  const actor = createActor({ id, def, pos: { x, y } });
  addCanonicalMapActor(session.main.world, session.main.map, actor);
  registerMapTarget(session, actor);
  return actor;
}

function basic(session: MapSession, target: Actor, abilityId: string): void {
  const result = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId, targetId: target.id, targetPool: [target.id],
  });
  assert.equal(result.accepted, true, result.reason);
}

function readyBasic(session: MapSession, abilityId: string): void {
  session.player.components.abilities!.cooldowns[abilityId] = 0;
  session.attackCooldownMs = 0;
}

function casting(actor: Actor, completesAtMs = 1000): void {
  actor.components.abilities = {
    cooldowns: { test_cast: 1200 },
    cast: {
      abilityId: 'test_cast', startedAtMs: 0, completesAtMs,
      targetPos: { x: 0, y: 0 },
    },
  };
}

function status(actor: Actor, id: string) {
  return actor.components.statuses?.find((candidate) => candidate.statusId === id && candidate.remainingMs > 0);
}

test('base roster is four separate 1+2+1 kits and does not alter the 64 subclass bindings', () => {
  assert.equal(HERO_BASE_KITS.length, 4);
  assert.equal(HERO_BASE_CLASS_ABILITY_BINDINGS.length, 16);
  assert.equal(new Set(HERO_BASE_CLASS_ABILITY_BINDINGS.map((binding) => binding.abilityId)).size, 16);
  assert.equal(HERO_ABILITY_DEFINITIONS.length, 64);
  assert.equal(HERO_BASE_ABILITIES.length, 4);
  for (const kit of HERO_BASE_KITS) {
    const bindings = HERO_BASE_CLASS_ABILITY_BINDINGS.filter((binding) => binding.baseKitId === kit.id);
    assert.equal(bindings.length, 4);
    assert.deepEqual(bindings.map((binding) => binding.slot).sort(), ['passive', 'short', 'short', 'ultimate']);
    assert.ok(bindings.every((binding) => binding.combat === true));
    assert.ok(bindings.every((binding) => !HERO_ABILITY_DEFINITIONS.some((other) => other.abilityId === binding.abilityId)));
  }
});

test('Warrior turns behind enemies and extends one cleave without teleport', () => {
  const turn = hero('warrior');
  const behind = enemy(turn, 'behind', -1.5);
  turn.player.facing = { x: 1, y: 0 };
  stepMapSession(turn, []);
  assert.equal(behind.hp, 970);
  assert.deepEqual(turn.player.pos, { x: 0, y: 0, z: 0 });
  assert.deepEqual(turn.player.facing, { x: -1, y: 0 });
  assert.equal(status(behind, 'war_stun'), undefined);

  const reach = hero('warrior');
  const far = enemy(reach, 'far', 2.8);
  stepMapSession(reach, []);
  assert.equal(far.hp, 970, 'the one-hit range/area extension lands the cleave');
  assert.equal(reach.player.components.heroAbilities?.baseKit?.reachReady, false);
});

test('Warrior Iron Front adds exactly one front-arc hit and a faster basic cooldown', () => {
  const session = hero('warrior');
  const first = enemy(session, 'first', 1.4);
  const second = enemy(session, 'second', 1.8);
  const extra = enemy(session, 'extra', 0.5, -1.8);
  const outside = enemy(session, 'outside', -0.2, -1.8);
  session.player.components.abilities!.cooldowns.war_base_turn = 10000;
  session.player.components.abilities!.cooldowns.war_base_reach = 10000;
  stepMapSession(session, []);
  assert.deepEqual(
    [first, second, extra, outside].map((target) => target.maxHp - target.hp),
    [30, 30, 30, 0],
    'normal cleave plus one additional target, never a second hit on a normal target',
  );
  assert.ok(status(session.player, 'war_base_iron_front'));
  assert.ok((session.player.components.abilities?.cooldowns?.war_basic_cleave ?? 0) - session.world.timeMs <= 420 * 0.85 + 1);
});

test('base-kit proc state and cooldowns survive v2 save/load deterministically', () => {
  const session = hero('rogue');
  session.player.pos = { ...session.player.pos, z: 0 } as typeof session.player.pos;
  const target = enemy(session, 'save-target', 1.4);
  basic(session, target, 'rog_basic_dual_slash');
  const before = structuredClone(session.player.components.heroAbilities?.baseKit);
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(restored.player.components.heroAbilities?.baseKit, before);
  assert.equal(restored.world.actors.get(target.id)?.hp, target.hp);
  for (let i = 0; i < 20; i += 1) {
    stepMapSession(session, []);
    stepMapSession(restored, []);
  }
  assert.equal(restored.world.actors.get(target.id)?.hp, target.hp);
  assert.deepEqual(restored.player.components.heroAbilities?.baseKit, session.player.components.heroAbilities?.baseKit);
});

test('Warrior Iron Front does not add a hit when the whole cleave is dodged', () => {
  const session = hero('warrior');
  const first = enemy(session, 'dodge-first', 1.4);
  const second = enemy(session, 'dodge-second', 1.8);
  for (const target of [first, second]) {
    target.components.dodge = {
      cooldownUntilMs: 0, activeUntilMs: 10000,
      direction: { x: 1, y: 0 }, speed: 0,
    };
  }
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: session.player.id, targetId: session.player.id,
    statusId: 'war_base_iron_front', abilityId: 'war_base_iron_front',
  }));
  const result = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'war_basic_cleave', targetId: first.id, targetPool: [first.id, second.id],
  });
  assert.equal(result.accepted, true, result.reason);
  assert.equal(first.hp, 1000);
  assert.equal(second.hp, 1000);
});

test('subclass basic attacks do not inherit base-only Iron Front state', () => {
  const session = hero('warrior');
  const first = enemy(session, 'subclass-first', 1.4);
  const extra = enemy(session, 'subclass-extra', 0.5, -1.8);
  const cast = () => requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'war_basic_cleave', targetId: first.id, targetPool: [first.id, extra.id],
  });
  assert.equal(cast().accepted, true);
  assert.deepEqual([first.hp, extra.hp], [970, 1000]);
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: session.player.id, targetId: session.player.id,
    statusId: 'war_base_iron_front', abilityId: 'war_base_iron_front',
  }));
  assert.equal(changeHeroSubclass(session.player, session.defs, 'war_berserk').ok, true);
  readyBasic(session, 'war_basic_cleave');
  assert.equal(cast().accepted, true);
  assert.deepEqual([first.hp, extra.hp], [940, 1000],
    'the subclass cleave keeps its normal damage and does not proc the old base buff');
});

test('Warrior Motion refunds basic cooldown only while moving', () => {
  const moving = hero('warrior', 1);
  moving.player.vel = { x: 1, y: 0 };
  moving.player.components.abilities!.cooldowns.war_basic_cleave = 1000;
  moving.attackCooldownMs = 1000;
  tickHeroAbilities(moving.world, moving.defs, moving.pipe, undefined, 1000);
  assert.equal(moving.player.components.abilities?.cooldowns?.war_basic_cleave, 900);
  const autoCast = {
    world: moving.world, defs: moving.defs, pipe: moving.pipe,
    player: moving.player, attackCooldownMs: moving.attackCooldownMs,
  };
  autoCastHeroBasic(autoCast, 'unused-target', []);
  assert.equal(autoCast.attackCooldownMs, 900, 'the legacy mirror keeps the runtime refund');

  const stationary = hero('warrior', 1);
  stationary.player.vel = { x: 0, y: 0 };
  stationary.player.components.abilities!.cooldowns.war_basic_cleave = 1000;
  tickHeroAbilities(stationary.world, stationary.defs, stationary.pipe, undefined, 1000);
  assert.equal(stationary.player.components.abilities?.cooldowns?.war_basic_cleave, 1000);
});

test('Rogue combo caps, grants one finisher hit, then resets', () => {
  const session = hero('rogue', 2);
  const target = enemy(session, 'combo', 1.5);
  for (let cast = 0; cast < 3; cast += 1) {
    readyBasic(session, 'rog_basic_dual_slash');
    basic(session, target, 'rog_basic_dual_slash');
  }
  assert.equal(target.hp, 902, 'two + two + three hits of 14 damage');
  assert.equal(session.player.components.heroAbilities?.baseKit?.comboHits, 0);
});

test('Rogue killchain and cast interrupt are automatic reactions', () => {
  const chain = hero('rogue', 3);
  const first = enemy(chain, 'first', 1.2, 0, 14);
  const second = enemy(chain, 'second', 1.8);
  stepMapSession(chain, []);
  assert.equal(first.alive, false);
  stepMapSession(chain, []);
  assert.equal(second.hp, 972, 'one automatic dual slash follows the kill');

  const interrupt = hero('rogue', 2);
  const caster = enemy(interrupt, 'caster', 1.5);
  casting(caster);
  interrupt.player.components.abilities!.cooldowns.rog_basic_dual_slash = 10000;
  interrupt.attackCooldownMs = 10000;
  stepMapSession(interrupt, []);
  assert.equal(caster.components.abilities?.cast, undefined);
  assert.equal(caster.hp, 992);
  assert.ok((caster.components.castControl?.interruptUntilMs ?? 0) > interrupt.world.timeMs);
});

test('Rogue Flurry adds one hit to the same-target dual slash', () => {
  const session = hero('rogue', 5);
  const target = enemy(session, 'flurry', 1.5);
  stepMapSession(session, []);
  assert.equal(target.hp, 958, 'three hits of 14 damage');
  assert.ok(status(session.player, 'rog_base_flurry'));
});

test('Mage charges cap and the next bolt gets bonus damage plus a cooldown refund', () => {
  const session = hero('mage', 1);
  const target = enemy(session, 'charge', 5);
  for (let hit = 0; hit < 4; hit += 1) {
    readyBasic(session, 'mag_basic_arcane_bolt');
    basic(session, target, 'mag_basic_arcane_bolt');
    tickProjectiles(session.world, session.pipe, 1000);
  }
  assert.equal(target.hp, 928, 'four normal bolts plus one 8-damage charged bonus');
  assert.equal(session.player.components.heroAbilities?.baseKit?.arcaneCharges, 0);
  assert.equal(session.player.components.heroAbilities?.baseKit?.chargeReady, false);
  assert.ok((session.player.components.abilities?.cooldowns?.mag_basic_arcane_bolt ?? 0) <= 250);
});

test('Mage barrier consumes an incoming projectile without shield or damage', () => {
  const session = hero('mage', 2);
  const source = enemy(session, 'source', 5);
  const projectileDef = session.defs.projectiles.get('hero_arc_bolt');
  const ability = session.defs.abilities.get('mag_basic_arcane_bolt');
  spawnProjectile(session.world, projectileDef, ability, source, { x: 0, y: 0 }, [session.player.id], session.player.id);
  tickProjectiles(session.world, session.pipe, 500);
  assert.equal(session.player.hp, session.player.maxHp);
  assert.equal(session.world.projectiles?.length ?? 0, 0);
  assert.ok(status(session.player, 'mag_base_barrier'));
  assert.equal(session.player.components.statuses?.some((entry) => entry.modifiers?.damageTakenMult !== undefined), false);
});

test('Mage reserve preserves charge and shortens the next bolt recharge', () => {
  const session = hero('mage', 3);
  const target = enemy(session, 'reserve', 5);
  readyBasic(session, 'mag_basic_arcane_bolt');
  basic(session, target, 'mag_basic_arcane_bolt');
  tickProjectiles(session.world, session.pipe, 1000);
  assert.equal(session.player.components.heroAbilities?.baseKit?.arcaneCharges, 1);
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId: target.id, targetId: session.player.id, damageType: 'physical', amount: 5,
  }));
  assert.equal(session.player.components.heroAbilities?.baseKit?.arcaneCharges, 1);
  assert.equal(session.player.components.heroAbilities?.baseKit?.reserveReady, true);
  assert.ok(status(session.player, 'mag_base_reserve'));
  assert.equal(resolveHeroAbilityDef(session.defs, session.player, 'mag_basic_arcane_bolt')?.cooldownMs, 400);
});

test('Mage Timelock pauses current casts and delays cooldown readiness', () => {
  const session = hero('mage', 5);
  const first = enemy(session, 'pause-a', 1.5);
  const second = enemy(session, 'pause-b', 2.0);
  casting(first);
  casting(second);
  const firstCompletes = first.components.abilities!.cast!.completesAtMs;
  const firstReady = first.components.abilities!.cooldowns.test_cast;
  stepMapSession(session, []);
  assert.ok(first.components.abilities?.cast);
  assert.equal(first.components.abilities.cast.completesAtMs, firstCompletes + 1200);
  assert.equal(first.components.abilities.cooldowns.test_cast, firstReady + 1200);
  assert.ok((second.components.castControl?.pauseUntilMs ?? 0) > session.world.timeMs);
});

test('Demonologist Dread refunds basic cooldown while a casting enemy is near', () => {
  const session = hero('demonologist', 1);
  const caster = enemy(session, 'dread', 2);
  casting(caster);
  session.player.components.abilities!.cooldowns.dem_basic_demon_claw = 1000;
  session.attackCooldownMs = 1000;
  tickHeroAbilities(session.world, session.defs, session.pipe, undefined, 1000);
  assert.equal(session.player.components.abilities?.cooldowns?.dem_basic_demon_claw, 900);
  const autoCast = {
    world: session.world, defs: session.defs, pipe: session.pipe,
    player: session.player, attackCooldownMs: session.attackCooldownMs,
  };
  autoCastHeroBasic(autoCast, caster.id, [caster.id]);
  assert.equal(autoCast.attackCooldownMs, 900, 'the legacy mirror keeps the runtime refund');
});

test('Demonologist Dread ignores casting enemies outside the scene target pool', () => {
  const session = hero('demonologist', 1);
  const caster = enemy(session, 'dread-outside-pool', 2);
  casting(caster);
  session.player.components.abilities!.cooldowns.dem_basic_demon_claw = 1000;
  tickHeroAbilities(session.world, session.defs, session.pipe, [], 1000);
  assert.equal(session.player.components.abilities?.cooldowns?.dem_basic_demon_claw, 1000);
});

test('Demonologist Roar interrupts and fears without damage, stun, or root', () => {
  const session = hero('demonologist', 2);
  const first = enemy(session, 'roar-a', 1.5);
  const second = enemy(session, 'roar-b', 2.0);
  casting(first);
  const hp = [first.hp, second.hp];
  tickHeroAbilities(session.world, session.defs, session.pipe);
  assert.equal(first.components.abilities?.cast, undefined);
  assert.ok(status(first, 'dem_base_fear'));
  assert.ok(status(second, 'dem_base_fear'));
  assert.deepEqual([first.hp, second.hp], hp);
  assert.equal(first.components.statuses?.some((entry) => entry.modifiers?.speedMult === 0), false);
});

test('Demonologist Counter punishes a miss and applies fear', () => {
  const session = hero('demonologist', 3);
  const target = enemy(session, 'counter', 1.5);
  session.pipe.onEnemyMiss?.(session.world, session.pipe, target, session.player);
  tickHeroAbilities(session.world, session.defs, session.pipe);
  assert.equal(target.hp, 982);
  assert.ok(status(target, 'dem_base_fear'));
  assert.equal(session.player.hp, session.player.maxHp);
});

test('Demonologist Chaos hits a small front arc and applies fear only there', () => {
  const session = hero('demonologist', 5);
  const first = enemy(session, 'chaos-a', 1.5);
  const second = enemy(session, 'chaos-b', 2.0);
  const behind = enemy(session, 'chaos-behind', -1.5);
  session.player.components.abilities!.cooldowns.dem_base_roar = 10000;
  stepMapSession(session, []);
  assert.equal(first.hp, 976);
  assert.equal(second.hp, 976);
  assert.equal(behind.hp, 1000);
  assert.ok(status(first, 'dem_base_fear'));
  assert.ok(status(second, 'dem_base_fear'));
  assert.equal(status(behind, 'dem_base_fear'), undefined);
});
