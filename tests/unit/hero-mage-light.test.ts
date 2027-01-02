import { test } from 'node:test';
import assert from 'node:assert/strict';

import { statusApplyEvent } from '../../engine/core/events.js';
import { requestAbility, requestAutoCast } from '../../engine/sim/abilities.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import {
  heroEncounterKey,
  heroEncounterLimitReached,
  heroHealingSpent,
  resetHeroEncounterState,
} from '../../engine/sim/hero-passives.js';
import { planHeroAbilities, tickHeroAbilities } from '../../engine/sim/hero-scheduler.js';
import { syncHeroProgression } from '../../engine/sim/hero-progression.js';
import { tickProjectiles } from '../../engine/sim/projectiles.js';
import {
  addCanonicalMapActor,
  createMapSession,
  enterMapArena,
  leaveMapArena,
  registerMapTarget,
  type MapSession,
} from '../../game/map-session.js';
import { createField } from '../../game/field.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { HERO_ABILITY_DEFINITIONS } from '../../game/content/hero-kits.js';

function lightRuntime(targetX = 3): { session: MapSession; target: Actor } {
  const session = createMapSession();
  session.player.pos = { x: 0, y: 0, z: 0 } as typeof session.player.pos;
  applyHeroClassToSession(session, 'mage', 'mag_light');
  const progression = session.player.components.heroProgression!;
  progression.level = 20;
  progression.kitStartLevel = 1;
  syncHeroProgression(session.player, session.defs);
  const def = {
    id: 'light_target_def',
    kind: 'enemy' as const,
    team: 'enemy' as const,
    maxHp: 1000,
    radius: 0.5,
    speed: 0,
  };
  session.defs.actors.register(def);
  const target = createActor({ id: 'light_target', def, pos: { x: targetX, y: 0 } });
  addCanonicalMapActor(session.main.world, session.main.map, target);
  registerMapTarget(session, target);
  return { session, target };
}

function ready(session: MapSession, abilityId: string): void {
  if (session.player.components.abilities) {
    session.player.components.abilities.cooldowns[abilityId] = 0;
  }
}

function status(actor: Actor, id: string) {
  return actor.components.statuses?.find((candidate) => candidate.statusId === id);
}

function applyDebuff(session: MapSession, source: Actor, target: Actor): void {
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: source.id,
    targetId: target.id,
    statusId: 'cursed',
    abilityId: 'light_test_debuff',
  }));
}

function cast(session: MapSession, abilityId: string, input: Record<string, unknown> = {}) {
  const result = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId,
    ...input,
  } as never);
  assert.equal(result.accepted, true, result.reason);
  return result;
}

test('Light active casts are registered in map and field while resonance remains metadata-only', () => {
  const { session } = lightRuntime();
  for (const abilityId of ['mag_light_ray', 'mag_light_heal', 'mag_light_last_light']) {
    assert.equal(session.defs.heroCombatAbilities.get(abilityId).id, abilityId);
  }
  assert.equal(session.defs.heroCombatAbilities.tryGet('mag_light_resonance'), undefined);
  assert.equal(
    HERO_ABILITY_DEFINITIONS.find((binding) => binding.abilityId === 'mag_light_resonance')?.combat,
    false,
  );
  const field = createField({ includeTestSites: false });
  for (const abilityId of ['mag_light_ray', 'mag_light_heal', 'mag_light_last_light']) {
    assert.equal(field.defs.heroCombatAbilities.get(abilityId).id, abilityId);
  }
  assert.ok(field.defs.projectiles.has('hero_light_ray'));
  assert.ok(field.defs.statuses.has('blessed'));
  assert.ok(field.defs.statuses.has('mag_light_shield'));
});

test('the normal hero scheduler casts the holy ray through the combat pipeline', () => {
  const { session, target } = lightRuntime();
  const entries = tickHeroAbilities(session.world, session.defs, session.pipe, [target.id]);
  const ray = entries.find((entry) => entry.abilityId === 'mag_light_ray');
  assert.equal(ray?.status, 'cast', ray?.reason);
  assert.ok(session.world.projectiles?.some((projectile) => projectile.abilityId === 'mag_light_ray'));
  assert.equal(entries.some((entry) => entry.abilityId === 'mag_light_resonance'), false);
  for (let step = 0; step < 20 && session.world.projectiles; step += 1) {
    tickProjectiles(session.world, session.pipe, 100);
  }
  assert.equal(target.hp, 978.4, 'cast-time canonical blessed amplifies the 18-damage ray by 1.2');
  assert.equal(status(session.player, 'blessed')?.remainingMs, 10000);
});

test('the scheduler dispatches Light cleanse healing and Last Light through the normal pipeline', () => {
  const healing = lightRuntime(20);
  healing.session.player.hp = 40;
  const healingEntries = tickHeroAbilities(healing.session.world, healing.session.defs, healing.session.pipe);
  assert.equal(
    healingEntries.find((entry) => entry.abilityId === 'mag_light_heal')?.status,
    'cast',
  );
  assert.equal(healing.session.player.hp, 56);
  assert.equal(
    healingEntries.find((entry) => entry.abilityId === 'mag_light_last_light')?.status,
    'trigger-not-met',
  );

  const ultimate = lightRuntime(20);
  ultimate.session.player.hp = 20;
  // Isolate the ultimate from the short heal's already-ready plan. The scheduler
  // intentionally plans a batch before executing it; this test does not change that
  // shared behavior for other kits.
  ultimate.session.player.components.abilities = { cooldowns: { mag_light_heal: 3200 } };
  const ultimateEntries = tickHeroAbilities(ultimate.session.world, ultimate.session.defs, ultimate.session.pipe);
  assert.equal(
    ultimateEntries.find((entry) => entry.abilityId === 'mag_light_last_light')?.status,
    'cast',
  );
  assert.equal(ultimate.session.player.hp, 50);
  assert.equal(status(ultimate.session.player, 'mag_light_shield')?.remainingMs, 1800);
});

test('the ray blesses the hero without healing or lifesteal', () => {
  const { session, target } = lightRuntime();
  session.player.hp = 50;
  cast(session, 'mag_light_ray', { targetId: target.id, targetPool: [target.id] });
  assert.equal(status(session.player, 'blessed')?.remainingMs, 10000);
  for (let step = 0; step < 20 && session.world.projectiles; step += 1) {
    tickProjectiles(session.world, session.pipe, 100);
  }
  assert.equal(target.hp, 978.4, 'the same cast-time canonical blessed modifier applies to the ray');
  assert.equal(session.player.hp, 50, 'holy damage never creates lifesteal');
});

test('Light cleanse healing has an actual-HP encounter cap and survives v2 save/load', () => {
  const { session, target } = lightRuntime();
  session.player.hp = 50;
  const healed: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    applyDebuff(session, target, session.player);
    ready(session, 'mag_light_heal');
    const before = session.player.hp;
    cast(session, 'mag_light_heal');
    healed.push(session.player.hp - before);
    assert.equal(status(session.player, 'cursed'), undefined, 'cleanse removes active debuffs');
  }
  assert.deepEqual(healed, [16, 16, 8, 0, 0]);
  assert.equal(session.player.hp, 90);
  assert.equal(heroHealingSpent(session.player, 'mag_light_heal'), 40);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(heroHealingSpent(restored.player, 'mag_light_heal'), 40, 'v2 keeps actual healing spend');
  resetHeroEncounterState(restored.player);
  assert.equal(heroHealingSpent(restored.player, 'mag_light_heal'), 0);
  restored.player.hp = 90;
  const restoredTarget = restored.world.actors.get(target.id)!;
  applyDebuff(restored, restoredTarget, restored.player);
  ready(restored, 'mag_light_heal');
  cast(restored, 'mag_light_heal');
  assert.equal(restored.player.hp, 100, 'a fresh budget still cannot exceed missing HP');
  assert.equal(heroHealingSpent(restored.player, 'mag_light_heal'), 10);
});

test('Last Light is once per encounter through direct activation, save/load and scheduler', () => {
  const { session, target } = lightRuntime();
  session.player.hp = 20;
  applyDebuff(session, target, session.player);
  cast(session, 'mag_light_last_light');
  assert.equal(session.player.hp, 50, 'bounded heal is not a full heal');
  assert.equal(status(session.player, 'cursed'), undefined);
  assert.equal(status(session.player, 'mag_light_shield')?.remainingMs, 1800);
  assert.notEqual(session.player.invulnerable, true, 'no invulnerability or untargetable phase');
  assert.equal(heroEncounterLimitReached(session.player, 'mag_light_last_light'), true);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroAbilities?.proc?.[heroEncounterKey('mag_light_last_light')], 1);
  assert.equal(heroEncounterLimitReached(restored.player, 'mag_light_last_light'), true);
  ready(restored, 'mag_light_last_light');
  restored.player.hp = 20;
  const restoredTarget = restored.world.actors.get(target.id)!;
  applyDebuff(restored, restoredTarget, restored.player);
  const rejected = requestAbility(restored.world, restored.defs, restored.pipe, restored.player.id, {
    abilityId: 'mag_light_last_light',
  });
  assert.equal(rejected.accepted, false);
  assert.match(rejected.reason ?? '', /once-per-encounter/);
  assert.equal(restored.player.hp, 20, 'a rejected repeat cannot heal');
  assert.ok(status(restored.player, 'cursed'), 'a rejected repeat cannot cleanse');
  const ultimatePlan = planHeroAbilities(restored.world, restored.defs, restored.player)
    .find((entry) => entry.abilityId === 'mag_light_last_light');
  assert.equal(ultimatePlan?.status, 'encounter-limit-reached');

  const cooldown = restored.player.components.abilities?.cooldowns.mag_light_last_light;
  resetHeroEncounterState(restored.player);
  assert.equal(heroEncounterLimitReached(restored.player, 'mag_light_last_light'), false);
  assert.equal(restored.player.components.abilities?.cooldowns.mag_light_last_light, cooldown,
    'encounter reset is not a cooldown reset');
  ready(restored, 'mag_light_last_light');
  cast(restored, 'mag_light_last_light');
  assert.equal(restored.player.hp, 50, 'an encounter reset permits one new bounded activation');
  assert.equal(status(restored.player, 'cursed'), undefined);
});

test('Last Light resets at the canonical arena boundary without clearing its cooldown', () => {
  const { session } = lightRuntime();
  session.player.hp = 20;
  cast(session, 'mag_light_last_light');
  const cooldown = session.player.components.abilities?.cooldowns.mag_light_last_light;
  assert.equal(heroEncounterLimitReached(session.player, 'mag_light_last_light'), true);
  enterMapArena(session, 'boss');
  assert.equal(session.activeArenaId, 'boss');
  assert.equal(heroEncounterLimitReached(session.player, 'mag_light_last_light'), false);
  assert.equal(session.player.components.abilities?.cooldowns.mag_light_last_light, cooldown);
  leaveMapArena(session);
  assert.equal(heroEncounterLimitReached(session.player, 'mag_light_last_light'), false);
});
