import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  addCanonicalMapActor,
  createMapSession,
  enterMapArena,
  registerMapTarget,
  stepMapSession,
  teleportMapSession,
} from '../../game/map-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { applyHeroClassToSession } from '../../game/hero-session.js';
import { createActor } from '../../engine/sim/actor.js';
import { addActor, removeActor } from '../../engine/sim/world.js';
import { requestAbility, requestAutoCast, tickAbilityCasts } from '../../engine/sim/abilities.js';
import { acquireSkill } from '../../engine/sim/skillset.js';
import { createBossArena } from '../../game/field.js';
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

test('a transferred arena player cannot activate boss-pool abilities', () => {
  const session = createMapSession(undefined, 46);
  const arena = createBossArena(session.player);
  // The map player's defId must retain its explicit player allow-list after the
  // transfer; a missing definition used to expose the shared boss registry.
  const result = requestAbility(arena.world, arena.defs, arena.pipe, arena.player.id, {
    abilityId: 'slam_hit', targetId: arena.boss.id,
  });
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /cannot use/);
  assert.equal(arena.player.components.abilities?.cooldowns?.slam_hit, undefined);

  // A restored pending cast is not an authorization bypass either.
  const bossHp = arena.boss.hp;
  arena.player.components.abilities = {
    cooldowns: {},
    cast: {
      abilityId: 'slam_hit', startedAtMs: 0, completesAtMs: 0,
      targetId: arena.boss.id, targetPos: { ...arena.boss.pos },
    },
  };
  const resolutions = tickAbilityCasts(arena.world, arena.defs, arena.pipe);
  assert.equal(resolutions.some((resolution) => resolution.abilityId === 'slam_hit'), false);
  assert.equal(arena.boss.hp, bossHp);
  assert.equal(arena.player.components.abilities?.cast, undefined);
});

test('a restored player cannot inherit an enemy definition allow-list', () => {
  const session = createMapSession(undefined, 78);
  const requirement = SUBCLASS_UNLOCK_REQUIREMENTS.find((item) => item.subclassId === 'war_berserk')!;
  const snapshot = JSON.parse(mapSessionToJSON(session)) as ReturnType<typeof JSON.parse>;
  snapshot.player.defId = requirement.boss.defId;
  const restored = mapSessionFromJSON(JSON.stringify(snapshot));
  restored.world.obstacles = [];
  restored.player.pos = { x: 0, y: 0 };
  const def = { id: 'restored_enemy_backed_target', kind: 'enemy' as const, team: 'enemy' as const,
    maxHp: 1000, radius: 0.5, speed: 0 };
  restored.defs.actors.register(def);
  const target = createActor({ id: def.id, def, pos: { x: 1, y: 0 } });
  addCanonicalMapActor(restored.world, restored.map, target);
  const abilityId = requirement.boss.abilityIds[0];
  const result = requestAbility(restored.world, restored.defs, restored.pipe, restored.player.id, {
    abilityId, targetId: target.id, targetPool: [target.id],
  });
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /cannot use/);
  assert.equal(target.hp, 1000);
});

test('boss and elite transitions and v2 restore preserve player-only ability access', () => {
  for (const arenaId of ['boss', 'elite'] as const) {
    const session = createMapSession(undefined, 77);
    applyHeroClassToSession(session, 'warrior', 'war_berserk');
    // Level two unlocks the first authored Warrior cast through the normal
    // progression contract; it is not a free grant of enemy adaptations.
    session.player.components.heroProgression!.level = 2;
    session.player.components.heroProgression!.abilityLevels.war_berserk_rend = 1;
    assert.equal(acquireSkill(session.player, session.defs, 'frost_bolt').ok, true);
    for (const abilityId of ['slam_hit', 'war_berserk_rend', 'mag_elements_lava_puddle']) {
      const acquired = acquireSkill(session.player, session.defs, abilityId);
      assert.equal(acquired.ok, false, `${abilityId} is not an acquirable player skill`);
      assert.match(acquired.reason ?? '', /unknown skill/);
    }
    enterMapArena(session, arenaId);
    const field = session.arenas.get(arenaId)!;
    field.world.obstacles = [];
    session.player.pos = { x: field.boss.pos.x - 1, y: field.boss.pos.y };
    field.boss.hp = field.boss.maxHp = 10000;
    const request = (abilityId: string) => requestAbility(
      session.world, session.defs, session.pipe, session.player.id,
      { abilityId, targetId: field.boss.id, targetPool: [field.boss.id] },
    );

    const blocked = request('slam_hit');
    assert.equal(blocked.accepted, false, `${arenaId}: boss ability must not become player-owned`);
    assert.match(blocked.reason ?? '', /cannot use/);
    for (const abilityId of ['war_basic_cleave', 'frost_bolt', 'war_berserk_rend']) {
      session.player.components.abilities = { cooldowns: {} };
      session.world.projectiles = [];
      const result = request(abilityId);
      assert.equal(result.accepted, true, `${arenaId}/${abilityId}: ${result.reason ?? 'rejected'}`);
    }

    session.player.components.abilities = { cooldowns: {} };
    session.world.projectiles = [];
    const restored = mapSessionFromJSON(mapSessionToJSON(session));
    const restoredField = restored.arenas.get(arenaId)!;
    restoredField.world.obstacles = [];
    restored.player.pos = { x: restoredField.boss.pos.x - 1, y: restoredField.boss.pos.y };
    const restoredRequest = (abilityId: string) => requestAbility(
      restored.world, restored.defs, restored.pipe, restored.player.id,
      { abilityId, targetId: restoredField.boss.id, targetPool: [restoredField.boss.id] },
    );
    const restoredBlocked = restoredRequest('slam_hit');
    assert.equal(restoredBlocked.accepted, false, `${arenaId} restore: boss ability must stay blocked`);
    assert.match(restoredBlocked.reason ?? '', /cannot use/);
    for (const abilityId of ['war_basic_cleave', 'frost_bolt', 'war_berserk_rend']) {
      restored.player.components.abilities = { cooldowns: {} };
      restored.world.projectiles = [];
      const result = restoredRequest(abilityId);
      assert.equal(result.accepted, true, `${arenaId} restore/${abilityId}: ${result.reason ?? 'rejected'}`);
    }
  }
});
