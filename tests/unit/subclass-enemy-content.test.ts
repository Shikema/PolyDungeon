import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  addCanonicalMapActor,
  createMapSession,
  registerMapTarget,
  stepMapSession,
  teleportMapSession,
} from '../../game/map-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { createActor } from '../../engine/sim/actor.js';
import { addActor, removeActor } from '../../engine/sim/world.js';
import { requestAutoCast, tickAbilityCasts } from '../../engine/sim/abilities.js';
import { tickEnemyAbilityAI } from '../../engine/sim/enemy-abilities.js';
import { tickProjectiles } from '../../engine/sim/projectiles.js';
import { spawnSummons, tickSummons } from '../../engine/sim/summons.js';
import { statusApplyEvent } from '../../engine/core/events.js';
import { heroAbilityAccess } from '../../engine/core/hero_abilities.js';
import {
  HERO_ABILITY_DEFINITIONS,
  HERO_KITS,
} from '../../game/content/hero-kits.js';
import {
  SUBCLASS_UNLOCK_ACTOR_DEFS,
  SUBCLASS_UNLOCK_REQUIREMENTS,
} from '../../game/content/subclass-unlocks.js';
import {
  SUBCLASS_ENEMY_ABILITIES,
  SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS,
} from '../../game/content/subclass-enemy-content.js';

test('enemy roster uses every active kit ability once with player combat scoped to the live slices', () => {
  const activeIds = HERO_KITS.flatMap((kit) => [kit.shortIds[0], kit.shortIds[1], kit.ultimateId]);
  assert.equal(SUBCLASS_ENEMY_ABILITIES.length, 48);
  assert.equal(new Set(SUBCLASS_ENEMY_ABILITIES.map((ability) => ability.id)).size, 48);
  assert.deepEqual(
    SUBCLASS_ENEMY_ABILITIES.map((ability) => ability.id).sort(),
    [...activeIds].sort(),
  );
  const livePlayerIds = new Set([
    'mag_elements_bolt', 'mag_elements_nova', 'mag_elements_convergence',
    'mag_light_ray', 'mag_light_heal', 'mag_light_last_light',
    'war_berserk_rend', 'war_berserk_ground_pound', 'war_berserk_red_storm',
    'war_guard_shield_bash', 'war_guard_taunt', 'war_guard_last_stand',
    'war_paladin_light_strike', 'war_paladin_cleanse', 'war_paladin_judgment',
    'war_axe_return', 'war_axe_spin', 'war_axe_rain',
  ]);
  for (const binding of HERO_ABILITY_DEFINITIONS) {
    assert.equal(binding.combat, livePlayerIds.has(binding.abilityId), binding.abilityId);
  }
  for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
    const expected = SUBCLASS_ENEMY_ACTIVE_ABILITY_IDS[requirement.subclassId];
    assert.deepEqual(requirement.mobs.map((mob) => mob.abilityIds[0]), [...expected]);
    assert.deepEqual(requirement.boss.abilityIds, [...expected]);
  }
  for (const actor of SUBCLASS_UNLOCK_ACTOR_DEFS) {
    assert.equal(actor.ai?.profile, 'abilities');
    assert.equal(actor.ai?.patternIds, undefined, 'unlock enemies use a rolled pool, not a fixed pattern allow-list');
    if (actor.kind === 'boss') assert.equal(actor.ai?.patternPool, 'boss');
    else assert.equal(actor.ai?.patternPool, undefined);
  }
});

test('all mob and boss ability entries cast through the shared ability runtime', () => {
  const session = createMapSession(undefined, 42);
  let castCount = 0;
  const cleanup = () => {
    for (const actor of [...session.world.actors.values()]) {
      if (actor.id !== session.player.id) removeActor(session.world, actor.id);
    }
    session.world.summons?.byId.clear();
    session.world.projectiles = [];
    session.player.hp = session.player.maxHp;
    session.player.alive = true;
    session.player.pos = { x: 2, y: 0 };
    session.player.components.statuses = [];
  };

  const cast = (defId: string, abilityId: string) => {
    cleanup();
    const def = session.defs.actors.get(defId);
    const actor = createActor({ id: `cast_${defId}_${abilityId}`, def, pos: { x: 0, y: 0 } });
    addActor(session.world, actor);
    const ability = session.defs.abilities.get(abilityId);
    const input = ability.targeting === 'point'
      ? { abilityId, targetPos: { x: 2, y: 0 } }
      : ability.targeting === 'self'
        ? abilityId
        : { abilityId, targetId: session.player.id };
    const result = requestAutoCast(session.world, session.defs, session.pipe, actor.id, input);
    assert.equal(result.accepted, true, `${defId}/${abilityId}: ${result.reason ?? 'rejected'}`);
    session.world.timeMs += 500;
    const resolutions = tickAbilityCasts(session.world, session.defs, session.pipe);
    assert.ok(resolutions.some((resolution) => resolution.abilityId === abilityId), `${defId}/${abilityId} did not resolve`);
    castCount += 1;
  };

  for (const requirement of SUBCLASS_UNLOCK_REQUIREMENTS) {
    for (const mob of requirement.mobs) cast(mob.defId, mob.abilityIds[0]);
    for (const abilityId of requirement.boss.abilityIds) cast(requirement.boss.defId, abilityId);
  }
  assert.equal(castCount, 96);
  cleanup();
});

test('enemy ability AI produces a real subclass hit and status', () => {
  const session = createMapSession(undefined, 43);
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS[0];
  const mob = requirement.mobs[0];
  const actor = createActor({
    id: 'ai_unlock_mob',
    def: session.defs.actors.get(mob.defId),
    pos: { x: 0, y: 0 },
  });
  addActor(session.world, actor);
  session.player.pos = { x: 2, y: 0 };
  const accepted = tickEnemyAbilityAI(session.world, session.defs, session.pipe);
  assert.deepEqual(accepted.map((result) => result.abilityId), [mob.abilityIds[0]]);
  session.world.timeMs += 500;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  assert.ok(session.player.hp < session.player.maxHp);
  assert.ok(session.player.components.statuses?.some((status) => status.statusId === 'bleeding'));
});

test('projectile adaptations carry their authored status to the hit target', () => {
  const session = createMapSession(undefined, 48);
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS.find((item) => item.subclassId === 'mag_dark')!;
  const actor = createActor({
    id: 'projectile_unlock_boss',
    def: session.defs.actors.get(requirement.boss.defId),
    pos: { x: 0, y: 0 },
  });
  addActor(session.world, actor);
  session.player.pos = { ...session.player.pos, x: 2, y: 0 };
  const abilityId = requirement.boss.abilityIds[0];
  const result = requestAutoCast(session.world, session.defs, session.pipe, actor.id, {
    abilityId,
    targetId: session.player.id,
  });
  assert.equal(result.accepted, true);
  session.world.timeMs += 500;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  assert.ok(session.world.projectiles?.length);
  for (let i = 0; i < 20 && (session.world.projectiles?.length ?? 0); i += 1) {
    session.world.timeMs += 50;
    tickProjectiles(session.world, session.pipe, 50);
  }
  assert.ok(session.player.hp < session.player.maxHp);
  assert.ok(session.player.components.statuses?.some((status) => status.statusId === 'cursed' && status.remainingMs > 0));
});

test('summon minions apply their authored status on a real pulse', () => {
  const session = createMapSession(undefined, 49);
  const owner = createActor({
    id: 'summon_pulse_owner',
    def: session.defs.actors.get('unlock_dem_gate_boss'),
    pos: { x: 0, y: 0 },
  });
  addActor(session.world, owner);
  session.player.pos = { ...session.player.pos, x: 1, y: 0 };
  const ids = spawnSummons(session.world, session.defs, session.pipe, owner.pos, owner.id, [
    { defId: 'unlock_dem_gate_succubus', count: 1, radius: 0, jitter: 0 },
  ]);
  assert.equal(ids.length, 1);
  session.world.timeMs = 1000;
  tickSummons(session.world, session.defs, session.pipe, 16);
  assert.ok(session.player.hp < session.player.maxHp);
  assert.ok(session.player.components.statuses?.some((status) => status.statusId === 'cursed' && status.remainingMs > 0));
});

test('self-targeted caster-centred attacks hit opponents without self-damaging the caster', () => {
  const session = createMapSession(undefined, 47);
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS.find((item) => item.subclassId === 'war_berserk')!;
  const actor = createActor({
    id: 'self_aoe_unlock_boss',
    def: session.defs.actors.get(requirement.boss.defId),
    pos: { x: 0, y: 0 },
  });
  addActor(session.world, actor);
  session.player.pos = { ...session.player.pos, x: 2, y: 0 };
  const abilityId = requirement.boss.abilityIds[2];
  const result = requestAutoCast(session.world, session.defs, session.pipe, actor.id, abilityId);
  assert.equal(result.accepted, true);
  session.world.timeMs += 500;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  assert.ok(session.player.hp < session.player.maxHp);
  assert.equal(actor.hp, actor.maxHp);
  assert.ok(session.player.components.statuses?.some((status) => status.statusId === 'bleeding'));
});

test('map fixed steps tick ability AI and preserve cast state across a save round-trip', () => {
  const session = createMapSession(undefined, 46);
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS[0];
  const mob = requirement.mobs[0];
  const actor = createActor({
    id: 'map_unlock_ai',
    def: session.defs.actors.get(mob.defId),
    pos: { x: 0, y: 0 },
  });
  actor.speed = 0;
  addCanonicalMapActor(session.world, session.map, actor);
  registerMapTarget(session, actor);
  teleportMapSession(session, { x: 2, y: 0 });
  stepMapSession(session, [{ actorId: 'player', moveX: 0, moveY: 0 }]);
  assert.equal(actor.components.abilities?.cast?.abilityId, mob.abilityIds[0]);
  assert.equal(session.aiControllers.has(actor.id), false);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const restoredActor = restored.world.actors.get(actor.id)!;
  assert.equal(restoredActor.components.abilities?.cast?.abilityId, mob.abilityIds[0]);
  assert.equal(restored.aiControllers.has(actor.id), false);
  const hp = restored.player.hp;
  // The authored cast is 350 ms; advance past its completion in the normal fixed loop.
  for (let i = 0; i < 24; i += 1) {
    stepMapSession(restored, [{ actorId: 'player', moveX: 0, moveY: 0 }]);
  }
  assert.ok(restored.player.hp < hp, 'the restored cast resolves through the normal map loop');
});

test('summon and heal/cleanse adaptations use real world effects', () => {
  const session = createMapSession(undefined, 44);
  const tamer = SUBCLASS_UNLOCK_REQUIREMENTS.find((requirement) => requirement.subclassId === 'rog_tamer')!;
  const summonMob = tamer.mobs[0];
  const summoner = createActor({
    id: 'summon_unlock_mob',
    def: session.defs.actors.get(summonMob.defId),
    pos: { x: 0, y: 0 },
  });
  addActor(session.world, summoner);
  session.player.pos = { x: 2, y: 0 };
  const summonResult = requestAutoCast(session.world, session.defs, session.pipe, summoner.id, {
    abilityId: summonMob.abilityIds[0],
    targetId: session.player.id,
  });
  assert.equal(summonResult.accepted, true);
  session.world.timeMs += 500;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  assert.equal(session.world.summons?.byId.size, 1);
  assert.equal([...session.world.summons!.byId.values()][0].defId, 'unlock_rog_tamer_beast');

  const light = SUBCLASS_UNLOCK_REQUIREMENTS.find((requirement) => requirement.subclassId === 'mag_light')!;
  const healMob = light.mobs[1];
  const healer = createActor({
    id: 'heal_unlock_mob',
    def: session.defs.actors.get(healMob.defId),
    pos: { x: 0, y: 0 },
  });
  addActor(session.world, healer);
  healer.hp = 20;
  // Self-targeted support must not require an enemy to be nearby.
  session.player.pos = { ...session.player.pos, x: 50, y: 50 };
  session.pipe.resolveEvent(session.world, statusApplyEvent({
    sourceId: session.player.id,
    targetId: healer.id,
    statusId: 'cursed',
  }));
  const healAbility = session.defs.abilities.get(healMob.abilityIds[0]);
  const healResult = requestAutoCast(
    session.world,
    session.defs,
    session.pipe,
    healer.id,
    healAbility.targeting === 'self' ? healAbility.id : { abilityId: healAbility.id, targetId: session.player.id },
  );
  assert.equal(healResult.accepted, true);
  session.world.timeMs += 500;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  assert.ok(healer.hp > 20);
  assert.equal(healer.components.statuses?.some((status) => status.statusId === 'cursed' && status.remainingMs > 0), false);
});

test('registering enemy abilities does not activate a selected player subclass', () => {
  const session = createMapSession(undefined, 45);
  applyHeroClassToSession(session, 'rogue', 'rog_assassin');
  const hp = session.player.hp;
  // Remove progression as an additional gate so this assertion specifically proves
  // the metadata-only combat boundary, rather than the progression lock or allow-list.
  delete session.player.components.heroProgression;
  const access = heroAbilityAccess(session.defs, session.player, 'rog_assassin_shadow_strike');
  assert.equal(access?.allowed, false);
  assert.match(access?.reason ?? '', /combat mechanics/);
  const passiveAccess = heroAbilityAccess(session.defs, session.player, 'rog_assassin_shadow');
  assert.equal(passiveAccess?.allowed, false);
  assert.match(passiveAccess?.reason ?? '', /passive/);
  const result = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, 'rog_assassin_shadow_strike');
  assert.equal(result.accepted, false);
  assert.equal(session.player.hp, hp);
  assert.equal(session.player.components.abilities?.cooldowns?.rog_assassin_shadow_strike, undefined);
});
