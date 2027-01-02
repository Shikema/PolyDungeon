import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRNG } from '../../engine/core/rng.js';
import { damageEvent } from '../../engine/core/events.js';
import { heroXpCost, heroXpThreshold, HERO_STAT_CHOICE_LEVELS } from '../../engine/core/hero_progression.js';
import {
  chooseHeroStat,
  ensureHeroProgression,
  gainHeroXp,
  heroEffectiveAbilityLevel,
  isHeroAscended,
  syncHeroProgression,
} from '../../engine/sim/hero-progression.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import type { ActorKind } from '../../engine/core/types.js';
import { addActor } from '../../engine/sim/world.js';
import { spawnSummons } from '../../engine/sim/summons.js';
import { heroPassiveIds } from '../../engine/core/hero_abilities.js';
import { createMapSession, ensureCanonicalMapActors } from '../../game/map-session.js';
import {
  applyHeroClassToSession,
  changeSessionSubclass,
  ensureSessionHeroProgression,
  heroProgressionView,
} from '../../game/hero-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { mapSessionView } from '../../game/map-view.js';
import { heroAscensionVisualParts } from '../../game/content/hero-classes.js';
import {
  RELEASE_MAX_ENEMIES,
  releaseRoomActorSpecs,
  releaseRoomDifficulty,
  roomPresetById,
} from '../../game/content/rooms.js';
import { chooseRoomReward, createReleaseRunSession, chooseRunDoor, syncRoomReward } from '../../game/run-session.js';
import type { HeroClassId } from '../../engine/core/hero_abilities.js';
import { HERO_BASE_KITS } from '../../game/content/hero-base-kits.js';

function heroSession(classId: HeroClassId = 'warrior', subclassId?: string) {
  const session = createMapSession();
  applyHeroClassToSession(session, classId, subclassId);
  return session;
}

function addEnemy(session: ReturnType<typeof createMapSession>, id: string, kind: ActorKind): Actor {
  const def = { id, kind, team: 'enemy' as const, maxHp: 10, radius: 0.5, speed: 0,
    ...(kind === 'boss' ? { phase: 'phase_1' as const } : {}) };
  session.defs.actors.register(def);
  const actor = createActor({ id, def, pos: { x: 2, y: 2 } });
  addActor(session.world, actor);
  return actor;
}

function kill(session: ReturnType<typeof createMapSession>, target: Actor, sourceId = 'player'): void {
  session.pipe.resolveEvent(session.world, damageEvent({
    sourceId, targetId: target.id, damageType: 'pure', amount: target.hp + 1,
  }));
}

function claimReleaseReward(session: ReturnType<typeof createReleaseRunSession>): void {
  const reward = syncRoomReward(session);
  if (reward?.status !== 'pending') return;
  const offer = reward.offers[0];
  assert.ok(offer);
  assert.equal(chooseRoomReward(session, offer.catalogId).ok, true);
}

test('release XP curve uses triangular costs and exact cumulative thresholds', () => {
  assert.equal(heroXpCost(1), 1);
  assert.equal(heroXpCost(2), 3);
  assert.equal(heroXpCost(29), 435);
  assert.equal(heroXpThreshold(2), 1);
  assert.equal(heroXpThreshold(3), 4);
  assert.equal(heroXpThreshold(10), 165);
  assert.equal(heroXpThreshold(20), 1330);
  assert.equal(heroXpThreshold(30), 4495);
  const session = heroSession('warrior', 'war_berserk');
  gainHeroXp(session.player, session.defs, 4495);
  assert.equal(session.player.components.heroProgression?.level, 30);
  assert.deepEqual(session.player.components.heroProgression?.pendingStatChoices, [...HERO_STAT_CHOICE_LEVELS]);
});

test('all four classes start base-only and keep progression free of subclass abilities', () => {
  const classes = [
    ['warrior', 'war_berserk'],
    ['rogue', 'rog_assassin'],
    ['mage', 'mag_elements'],
    ['demonologist', 'dem_gate'],
  ] as const;
  for (const [classId, formerDefaultKit] of classes) {
    const session = createMapSession();
    const component = applyHeroClassToSession(session, classId);
    const hero = session.player.components.heroAbilities;
    assert.equal(hero?.subclassId, undefined, classId);
    assert.deepEqual(hero?.activeAbilityIds, [], classId);
    assert.deepEqual(hero?.ownedSubclassIds, [], classId);
    assert.equal(component.subclassId, undefined, classId);
    const baseKit = HERO_BASE_KITS.find((kit) => kit.hero === classId)!;
    assert.deepEqual(component.abilityLevels, { [baseKit.passiveId]: 1 }, classId);
    assert.deepEqual(heroPassiveIds(session.player, session.defs), [], classId);
    const initialView = heroProgressionView(session);
    assert.equal(initialView?.subclassId, undefined, classId);
    assert.equal(initialView?.kitLevel, undefined, classId);
    assert.deepEqual(initialView?.abilities.map((ability) => ability.id), [
      baseKit.passiveId, ...baseKit.shortIds, baseKit.ultimateId,
    ], classId);

    gainHeroXp(session.player, session.defs, heroXpThreshold(16));
    assert.equal(component.level, 16, classId);
    assert.deepEqual(component.pendingStatChoices, [16], classId);
    assert.equal(Object.keys(component.abilityLevels).some((id) => id.startsWith(formerDefaultKit)), false, classId);
    assert.equal(chooseHeroStat(session.player, 'attack'), true, classId);

    const restored = mapSessionFromJSON(mapSessionToJSON(session));
    ensureSessionHeroProgression(restored);
    assert.equal(restored.player.components.heroAbilities?.subclassId, undefined, classId);
    assert.equal(restored.player.components.heroProgression?.subclassId, undefined, classId);
    assert.deepEqual(restored.player.components.heroProgression?.abilityLevels, component.abilityLevels, classId);
    assert.deepEqual(heroProgressionView(restored)?.abilities.map((ability) => ability.id), initialView?.abilities.map((ability) => ability.id), classId);
  }
});

test('a base-only save can reattach progression without selecting a subclass', () => {
  const session = createMapSession();
  applyHeroClassToSession(session, 'mage');
  delete session.player.components.heroProgression;
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroProgression, undefined);
  const component = ensureSessionHeroProgression(restored);
  assert.equal(component?.heroClass, 'mage');
  assert.equal(component?.subclassId, undefined);
  assert.deepEqual(component?.abilityLevels, { mag_base_charge: 1 });
  assert.equal(restored.player.components.heroAbilities?.subclassId, undefined);
});

test('an explicit subclass selection from base-only starts that kit at the current hero level', () => {
  const session = createMapSession();
  applyHeroClassToSession(session, 'warrior');
  gainHeroXp(session.player, session.defs, heroXpThreshold(5));
  assert.equal(changeSessionSubclass(session, 'war_guard').ok, true);
  const component = session.player.components.heroProgression!;
  assert.equal(component.subclassId, 'war_guard');
  assert.equal(component.kitStartLevel, 5);
  assert.equal(component.abilityLevels.war_guard_stance, 1);
  assert.equal(component.abilityLevels.war_berserk_fury, undefined);
  assert.equal(component.abilityLevels.war_berserk_rend, undefined);
});

test('automatic ability tiers follow the authored schedule', () => {
  const session = heroSession('warrior', 'war_berserk');
  const component = session.player.components.heroProgression!;
  const expected: Array<[number, number, number, number, number]> = [
    [1, 1, 0, 0, 0],
    [2, 1, 1, 0, 0],
    [3, 1, 1, 1, 0],
    [4, 2, 1, 1, 0],
    [5, 2, 1, 1, 1],
    [8, 3, 2, 2, 1],
    [12, 4, 3, 3, 2],
    [20, 4, 4, 4, 4],
  ];
  for (const [level, passive, first, second, ultimate] of expected) {
    const amount = heroXpThreshold(level) - component.xp;
    gainHeroXp(session.player, session.defs, amount);
    assert.equal(component.level, level);
    assert.equal(component.abilityLevels.war_berserk_fury ?? 0, passive, `passive at ${level}`);
    assert.equal(component.abilityLevels.war_berserk_rend ?? 0, first, `first at ${level}`);
    assert.equal(component.abilityLevels.war_berserk_ground_pound ?? 0, second, `second at ${level}`);
    assert.equal(component.abilityLevels.war_berserk_red_storm ?? 0, ultimate, `ultimate at ${level}`);
  }
});

test('manual stat choices are one per listed level and use the class table', () => {
  const session = heroSession('rogue', 'rog_assassin');
  const component = session.player.components.heroProgression!;
  gainHeroXp(session.player, session.defs, heroXpThreshold(16));
  assert.deepEqual(component.pendingStatChoices, [16]);
  assert.equal(chooseHeroStat(session.player, 'attack'), true);
  assert.equal(session.player.stats.attack, 2);
  assert.equal(session.player.stats.defense, 0);
  assert.equal(chooseHeroStat(session.player, 'defense'), false);
  gainHeroXp(session.player, session.defs, heroXpThreshold(17) - component.xp);
  assert.equal(chooseHeroStat(session.player, 'defense'), true);
  assert.equal(session.player.stats.defense, 0.5);
  assert.deepEqual(component.statChoices, [{ level: 16, stat: 'attack' }, { level: 17, stat: 'defense' }]);
  gainHeroXp(session.player, session.defs, heroXpThreshold(18) - component.xp);
  assert.equal(chooseHeroStat(session.player, 'speed'), true);
  assert.ok(Math.abs(session.player.speed - 6.25) < 1e-9);
});

test('normalization keeps one stat choice per level and explicit subclass selection is honored', () => {
  const session = heroSession('warrior', 'war_berserk');
  const component = session.player.components.heroProgression!;
  component.level = 16;
  component.statChoices = [
    { level: 16, stat: 'attack' },
    { level: 16, stat: 'defense' },
  ];
  component.pendingStatChoices = [16];
  ensureHeroProgression(session.player, session.defs, 'warrior', 'war_guard');
  assert.equal(session.player.components.heroAbilities?.subclassId, 'war_guard');
  assert.equal(component.subclassId, 'war_guard');
  assert.equal(component.statChoices.length, 1);
  assert.equal(component.statChoices[0].stat, 'attack');
  assert.deepEqual(component.pendingStatChoices, []);
});

test('subclass change resets active tiers, starts the new kit at base, and keeps passives owned', () => {
  const session = heroSession('warrior', 'war_berserk');
  const component = session.player.components.heroProgression!;
  gainHeroXp(session.player, session.defs, heroXpThreshold(10));
  assert.equal(component.abilityLevels.war_berserk_fury, 3);
  assert.equal(changeSessionSubclass(session, 'war_guard').ok, true);
  assert.equal(component.abilityLevels.war_berserk_fury, 3, 'old passive remains owned');
  assert.equal(component.abilityLevels.war_guard_stance, 1);
  assert.equal(component.abilityLevels.war_guard_shield_bash ?? 0, 0);
  assert.equal(component.abilityLevels.war_guard_taunt ?? 0, 0);
  assert.equal(component.abilityLevels.war_guard_last_stand ?? 0, 0);
  assert.deepEqual(heroPassiveIds(session.player, session.defs), ['war_berserk_fury', 'war_guard_stance']);
  gainHeroXp(session.player, session.defs, heroXpThreshold(11) - component.xp);
  assert.equal(component.abilityLevels.war_guard_shield_bash, 1, 'new kit advances from its next hero level');
  assert.equal(component.abilityLevels.war_guard_taunt ?? 0, 0);
});

test('switching back to an owned kit starts at base and repeated sync is idempotent', () => {
  const session = heroSession('warrior', 'war_berserk');
  const component = session.player.components.heroProgression!;
  gainHeroXp(session.player, session.defs, heroXpThreshold(10));
  assert.equal(component.abilityLevels.war_berserk_fury, 3);
  assert.equal(changeSessionSubclass(session, 'war_guard').ok, true);
  gainHeroXp(session.player, session.defs, heroXpThreshold(13) - component.xp);
  assert.equal(component.abilityLevels.war_guard_stance, 2);

  assert.equal(changeSessionSubclass(session, 'war_berserk').ok, true);
  assert.equal(component.kitStartLevel, 13);
  assert.equal(component.abilityLevels.war_berserk_fury, 1, 'an owned kit does not restore its old passive tier');
  assert.equal(component.abilityLevels.war_berserk_rend ?? 0, 0);
  syncHeroProgression(session.player, session.defs);
  syncHeroProgression(session.player, session.defs);
  assert.equal(component.abilityLevels.war_berserk_fury, 1);
  assert.equal(component.kitStartLevel, 13);

  gainHeroXp(session.player, session.defs, heroXpThreshold(14) - component.xp);
  assert.equal(component.abilityLevels.war_berserk_rend, 1, 'the next hero level advances the new kit');

  // Same-kit selection must synchronize without resetting the start point.
  delete component.abilityLevels.war_berserk_rend;
  assert.equal(changeSessionSubclass(session, 'war_berserk').ok, true);
  assert.equal(component.abilityLevels.war_berserk_fury, 1);
  assert.equal(component.abilityLevels.war_berserk_rend, 1);
  assert.equal(component.kitStartLevel, 13);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroProgression?.kitStartLevel, 13);
  assert.equal(restored.player.components.heroProgression?.abilityLevels.war_berserk_fury, 1);
  assert.equal(restored.player.components.heroProgression?.abilityLevels.war_berserk_rend, 1);
  syncHeroProgression(restored.player, restored.defs);
  assert.equal(restored.player.components.heroProgression?.abilityLevels.war_berserk_fury, 1);
});

test('player-side kills award fixed release XP exactly once', () => {
  for (const [kind, expected] of [['enemy', 1], ['minion', 1], ['elite', 5], ['boss', 20]] as const) {
    const session = heroSession('warrior', 'war_berserk');
    const target = addEnemy(session, `${kind}-target`, kind);
    kill(session, target);
    assert.equal(session.player.components.heroProgression?.xp, expected, kind);
    kill(session, target);
    assert.equal(session.player.components.heroProgression?.xp, expected, `${kind} is not rewarded twice`);
  }
  const session = heroSession('warrior', 'war_berserk');
  const target = addEnemy(session, 'environment-target', 'enemy');
  kill(session, target, 'environment');
  assert.equal(session.player.components.heroProgression?.xp, 0);
});

test('level 30 ascension adds one effective tier and a subclass-themed mesh', () => {
  const session = heroSession('warrior', 'war_berserk');
  gainHeroXp(session.player, session.defs, heroXpThreshold(30));
  const component = session.player.components.heroProgression!;
  while (component.pendingStatChoices.length) chooseHeroStat(session.player, 'attack');
  assert.equal(isHeroAscended(session.player), true);
  assert.equal(heroEffectiveAbilityLevel(session.player, 'war_berserk_fury'), 5);
  const parts = heroAscensionVisualParts(session.player);
  assert.equal(parts?.length, 2);
  assert.ok(parts?.some((part) => part.id === 'ascension_subclass_crest'));
  const playerView = mapSessionView(session).actors.find((actor) => actor.id === 'player');
  assert.ok(playerView?.parts?.some((part) => part.id === 'ascension_ground_aura'));
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.heroProgression?.level, 30);
  assert.equal(restored.player.components.heroProgression?.xp, component.xp);
  assert.equal(restored.player.components.heroProgression?.kitStartLevel, component.kitStartLevel);
  assert.deepEqual(restored.player.components.heroProgression?.abilityLevels, component.abilityLevels);
  assert.deepEqual(restored.player.components.heroProgression?.statChoices, component.statChoices);
  assert.equal(restored.player.stats.attack, session.player.stats.attack);
  assert.equal(isHeroAscended(restored.player), true);
});

test('ascension effective tiers do not leak to an older owned kit', () => {
  const session = heroSession('warrior', 'war_berserk');
  gainHeroXp(session.player, session.defs, heroXpThreshold(30));
  const component = session.player.components.heroProgression!;
  component.abilityLevels.war_guard_stance = 3;
  assert.equal(isHeroAscended(session.player), true);
  assert.equal(heroEffectiveAbilityLevel(session.player, 'war_guard_stance', session.defs), 3);
  assert.equal(heroEffectiveAbilityLevel(session.player, 'war_berserk_fury', session.defs), 5);
});

test('release rooms stay within 1–100 enemies and cannot rush level 30 in 2–3 rooms', () => {
  const preset = roomPresetById('mob');
  for (const roomNumber of [1, 2, 20, 100]) {
    const specs = releaseRoomActorSpecs(preset, createRNG(roomNumber), roomNumber);
    const enemies = specs.filter((spec) => spec.target !== false);
    assert.ok(enemies.length >= 1 && enemies.length <= RELEASE_MAX_ENEMIES);
    assert.equal(specs[0].hpMultiplier, releaseRoomDifficulty(roomNumber));
    assert.ok(specs.every((spec) => Number.isFinite(spec.pos.x) && Number.isFinite(spec.pos.y)));
  }
  const special = releaseRoomActorSpecs(roomPresetById('combined'), createRNG(4), 4)
    .filter((spec) => spec.defId === 'warden' || spec.defId === 'room_elite');
  assert.ok(special.length <= 1);
  // Worst authored special room: 99 ordinary + one boss = 119 XP.
  assert.ok(3 * (99 + 20) < heroXpThreshold(30));
});

test('release ordinary mobs use hero abilities while boss and elite patterns remain special', () => {
  const session = createReleaseRunSession(42);
  for (const seed of [4, 5, 6, 10, 42]) {
    const specs = releaseRoomActorSpecs(roomPresetById('mob'), createRNG(seed), 2);
    for (const spec of specs) {
      const def = session.defs.actors.get(spec.defId);
      assert.equal(def?.ai?.profile, 'abilities', spec.defId);
      assert.ok(def?.abilityIds?.length, spec.defId);
      assert.equal(def?.ai?.patternIds, undefined, spec.defId);
      assert.equal(def?.ai?.patternPool, undefined, spec.defId);
    }
  }

  const boss = releaseRoomActorSpecs(roomPresetById('boss'), createRNG(2), 2)[0];
  assert.equal(session.defs.actors.get(boss.defId)?.ai?.patternPool, 'boss');
  const elite = releaseRoomActorSpecs(roomPresetById('elite'), createRNG(2), 2)[0];
  assert.ok(session.defs.actors.get(elite.defId)?.ai?.patternIds?.length);
});

test('release summon budget includes later spawns and survives session restore', () => {
  const session = createReleaseRunSession(42);
  const initialEnemies = [...session.world.actors.values()].filter((actor) => actor.team === 'enemy').length;
  session.world.enemySpawnLimit = initialEnemies + 1;
  session.world.enemySpawned = initialEnemies;
  const spawned = spawnSummons(session.world, session.defs, session.pipe, { x: 0, y: 0 }, 'player', [
    { defId: 'adjutant', count: 4, radius: 2 },
  ]);
  ensureCanonicalMapActors(session.world, session.map);
  assert.equal(spawned.length, 1, 'only the remaining release budget can be spent');
  assert.equal(session.world.enemySpawned, initialEnemies + 1);
  const hazard = spawnSummons(session.world, session.defs, session.pipe, { x: 0, y: 0 }, 'player', [
    { defId: 'spike_trap', count: 1, radius: 2 },
  ]);
  ensureCanonicalMapActors(session.world, session.map);
  assert.equal(hazard.length, 1, 'non-enemy ground effects do not consume the enemy budget');
  assert.equal(session.world.enemySpawned, initialEnemies + 1);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  const afterRestore = spawnSummons(restored.world, restored.defs, restored.pipe, { x: 0, y: 0 }, 'player', [
    { defId: 'adjutant', count: 1, radius: 2 },
  ]);
  ensureCanonicalMapActors(restored.world, restored.map);
  assert.equal(afterRestore.length, 0, 'a restored room cannot bypass the spawn budget');
  assert.equal(restored.world.enemySpawned, initialEnemies + 1);
});

test('release runs have no room cap and retain release content across transitions', () => {
  const session = createReleaseRunSession(42);
  applyHeroClassToSession(session, 'warrior', 'war_berserk');
  assert.equal(session.run?.mode, 'release');
  assert.equal(session.content.zones.length, 0);
  for (let room = 0; room < 5; room += 1) {
    for (const actor of [...session.world.actors.values()]) {
      if (actor.team === 'enemy' && actor.alive) kill(session, actor, 'test');
    }
    claimReleaseReward(session);
    assert.equal(chooseRunDoor(session, 'right').ok, true);
  }
  assert.equal(session.run?.roomCounter, 5);
  assert.equal(session.run?.mode, 'release');
});
