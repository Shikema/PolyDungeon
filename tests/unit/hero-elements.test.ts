import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDefinitionSet, type DefinitionSet } from '../../engine/core/definitions.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { requestAutoCast, tickAbilityCasts } from '../../engine/sim/abilities.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import { addActor, createWorld, deserializeWorld, serializeWorld, type World } from '../../engine/sim/world.js';
import { tickHeroAbilities } from '../../engine/sim/hero-scheduler.js';
import { changeHeroSubclass } from '../../engine/sim/hero-scheduler.js';
import { ensureHeroProgression } from '../../engine/sim/hero-progression.js';
import { heroPassiveIds } from '../../engine/core/hero_abilities.js';
import {
  HERO_ACTOR_DEFS,
  HERO_ALL_ABILITY_DEFINITIONS,
  HERO_KITS,
} from '../../game/content/hero-kits.js';
import { HERO_BASIC_ABILITIES, HERO_BASIC_PROJECTILES } from '../../game/content/hero-basic-abilities.js';
import {
  HERO_ELEMENT_ABILITIES,
  HERO_ELEMENT_PROJECTILES,
  HERO_ELEMENT_STATUSES,
} from '../../game/content/hero-elements.js';
import {
  HERO_WARRIOR_ABILITIES,
  HERO_WARRIOR_PROJECTILES,
  HERO_WARRIOR_STATUSES,
} from '../../game/content/hero-warriors.js';
import {
  HERO_LIGHT_ABILITIES,
  HERO_LIGHT_PROJECTILES,
  HERO_LIGHT_STATUSES,
} from '../../game/content/hero-mage-light.js';
import { MAP_COMBAT_STATUSES } from '../../game/content/map.js';
import { SUBCLASS_ENEMY_STATUSES } from '../../game/content/subclass-enemy-content.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import { addCanonicalMapActor, createMapSession } from '../../game/map-session.js';
import { applyHeroClassToSession, ensureSessionHeroProgression } from '../../game/hero-session.js';

interface Runtime {
  defs: DefinitionSet;
  world: World;
  player: Actor;
  enemies: Actor[];
  pipeline: ReturnType<typeof createCombatPipeline>;
}

function makeRuntime(activeIds: readonly string[] = ['mag_elements_bolt']): Runtime {
  const defs = createDefinitionSet();
  for (const status of [...MAP_COMBAT_STATUSES, ...SUBCLASS_ENEMY_STATUSES, ...HERO_ELEMENT_STATUSES, ...HERO_WARRIOR_STATUSES, ...HERO_LIGHT_STATUSES]) {
    defs.statuses.register(status);
  }
  for (const ability of HERO_BASIC_ABILITIES) defs.abilities.register(ability);
  for (const ability of [...HERO_ELEMENT_ABILITIES, ...HERO_WARRIOR_ABILITIES, ...HERO_LIGHT_ABILITIES]) defs.heroCombatAbilities.register(ability);
  for (const projectile of [...HERO_BASIC_PROJECTILES, ...HERO_ELEMENT_PROJECTILES, ...HERO_WARRIOR_PROJECTILES, ...HERO_LIGHT_PROJECTILES]) defs.projectiles.register(projectile);
  defs.heroKits = HERO_KITS;
  defs.heroAbilities = HERO_ALL_ABILITY_DEFINITIONS;
  for (const actor of HERO_ACTOR_DEFS) defs.actors.register(actor);
  defs.actors.register({ id: 'enemy', kind: 'enemy', team: 'enemy', maxHp: 1000, radius: 1, speed: 0 });
  assert.deepEqual(defs.validateReferences(), []);

  const world = createWorld({ seed: 77, bounds: { minX: -30, minY: -30, maxX: 30, maxY: 30 } });
  const player = createActor({ id: 'mage', def: defs.actors.get('mage_hero'), pos: { x: 0, y: 0 } });
  addActor(world, player);
  ensureHeroProgression(player, defs, 'mage', 'mag_elements');
  const progression = player.components.heroProgression!;
  progression.abilityLevels = { mag_elements_rotation: 1 };
  for (const id of activeIds) progression.abilityLevels[id] = 1;
  const enemies = [
    createActor({ id: 'enemy-a', def: defs.actors.get('enemy'), pos: { x: 3, y: 0 } }),
    createActor({ id: 'enemy-b', def: defs.actors.get('enemy'), pos: { x: 3.5, y: 0.5 } }),
  ];
  for (const enemy of enemies) addActor(world, enemy);
  return { defs, world, player, enemies, pipeline: createCombatPipeline({ definitions: defs }) };
}

function castBolt(runtime: Runtime): void {
  const entries = tickHeroAbilities(runtime.world, runtime.defs, runtime.pipeline);
  assert.equal(entries.find((entry) => entry.abilityId === 'mag_elements_bolt')?.status, 'cast');
}

test('Mage rotation is deterministic, data-driven and does not consume World RNG', () => {
  const runtime = makeRuntime();
  const rngState = runtime.world.rng.getState();
  const elements: string[] = [];
  const statuses: string[][] = [];
  for (let index = 0; index < 4; index += 1) {
    castBolt(runtime);
    const projectile = runtime.world.projectiles?.at(-1);
    assert.ok(projectile);
    elements.push(projectile.element!);
    statuses.push(projectile.appliesStatusIds);
    runtime.world.timeMs += 900;
  }
  assert.deepEqual(elements, ['fire', 'ice', 'lightning', 'void']);
  assert.deepEqual(statuses, [['burning'], ['chilled'], ['mag_elements_lightning'], ['cursed']]);
  assert.equal(runtime.player.components.heroAbilities?.proc?.elementRotationIndex, 0);
  assert.equal(runtime.world.rng.getState(), rngState);
});

test('Mage nova rotates through every element and applies the current area status', () => {
  const runtime = makeRuntime(['mag_elements_nova']);
  const damageElements: string[] = [];
  const resolveEvent = runtime.pipeline.resolveEvent;
  runtime.pipeline.resolveEvent = (world, event) => {
    if (event.kind === 'damage' && event.abilityId === 'mag_elements_nova') {
      damageElements.push(event.element ?? 'none');
    }
    return resolveEvent(world, event);
  };
  const expected = [
    { element: 'fire', status: 'burning' },
    { element: 'ice', status: 'chilled' },
    { element: 'lightning', status: 'mag_elements_lightning' },
    { element: 'void', status: 'cursed' },
  ] as const;
  for (const { element, status } of expected) {
    runtime.world.timeMs += 1500;
    const entries = tickHeroAbilities(runtime.world, runtime.defs, runtime.pipeline);
    const nova = entries.find((entry) => entry.abilityId === 'mag_elements_nova');
    assert.equal(nova?.status, 'cast');
    assert.deepEqual(damageElements.splice(0), [element, element]);
    for (const enemy of runtime.enemies) {
      assert.ok(enemy.hp < enemy.maxHp);
      assert.ok(enemy.components.statuses?.some((candidate) => candidate.statusId === status));
    }
  }
  assert.equal(runtime.player.components.heroAbilities?.proc?.elementRotationIndex, 0);
});

test('Mage ultimate resolves four ordered elemental waves through combat events', () => {
  const runtime = makeRuntime(['mag_elements_convergence']);
  const damageElements: string[] = [];
  const resolveEvent = runtime.pipeline.resolveEvent;
  runtime.pipeline.resolveEvent = (world, event) => {
    if (event.kind === 'damage') damageElements.push(event.element ?? 'none');
    return resolveEvent(world, event);
  };
  const entries = tickHeroAbilities(runtime.world, runtime.defs, runtime.pipeline);
  const ultimate = entries.find((entry) => entry.abilityId === 'mag_elements_convergence');
  assert.equal(ultimate?.status, 'cast');
  const damage = ultimate?.result?.results.filter((result) => result.kind === 'damage') ?? [];
  assert.equal(damage.length, 8);
  assert.deepEqual(damageElements, [
    'fire', 'fire', 'ice', 'ice', 'lightning', 'lightning', 'void', 'void',
  ]);
  assert.equal(runtime.player.components.heroAbilities?.proc?.elementRotationIndex, 1);

  // Convergence advances the same persistent rotation used by the next bolt.
  runtime.player.components.heroProgression!.abilityLevels.mag_elements_bolt = 1;
  const nextBolt = requestAutoCast(runtime.world, runtime.defs, runtime.pipeline, runtime.player.id, {
    abilityId: 'mag_elements_bolt',
    targetId: runtime.enemies[0].id,
  });
  assert.equal(nextBolt.accepted, true, nextBolt.reason);
  assert.equal(nextBolt.projectile?.element, 'ice');
});

test('Mage passive and rotation survive subclass changes and JSON world restore', () => {
  const runtime = makeRuntime();
  castBolt(runtime);
  castBoltAfterCooldown(runtime);
  assert.equal(runtime.player.components.heroAbilities?.proc?.elementRotationIndex, 2);
  assert.ok(heroPassiveIds(runtime.player, runtime.defs).includes('mag_elements_rotation'));
  assert.equal(changeHeroSubclass(runtime.player, runtime.defs, 'mag_light').ok, true);
  assert.ok(heroPassiveIds(runtime.player, runtime.defs).includes('mag_elements_rotation'));
  assert.equal(runtime.player.components.heroAbilities?.proc?.elementRotationIndex, 2);

  const restored = deserializeWorld(serializeWorld(runtime.world));
  const restoredPlayer = restored.actors.get(runtime.player.id)!;
  assert.equal(restoredPlayer.components.heroAbilities?.proc?.elementRotationIndex, 2);
  assert.ok(heroPassiveIds(restoredPlayer, runtime.defs).includes('mag_elements_rotation'));
});

function castBoltAfterCooldown(runtime: Runtime): void {
  runtime.world.timeMs += 900;
  castBolt(runtime);
}

test('matching player and enemy Mage ids resolve through separate registries', () => {
  const session = createMapSession(undefined, 101);
  applyHeroClassToSession(session, 'mage', 'mag_elements');
  session.player.components.heroProgression!.abilityLevels = {
    mag_elements_rotation: 1,
    mag_elements_bolt: 1,
  };
  session.player.pos = { ...session.player.pos, x: 0, y: 0 };
  session.world.obstacles = [];
  const enemy = createActor({
    id: 'registry-enemy',
    def: { id: 'registry-enemy', kind: 'enemy', team: 'enemy', maxHp: 1000, radius: 1, speed: 0 },
    pos: { x: 3, y: 0 },
  });
  addActor(session.world, enemy);

  const playerCast = requestAutoCast(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'mag_elements_bolt',
    targetId: enemy.id,
  });
  assert.equal(playerCast.accepted, true, playerCast.reason);
  assert.equal(playerCast.projectile?.element, 'fire');
  assert.equal(playerCast.projectile?.defId, 'hero_element_fire_bolt');
  session.world.projectiles = [];

  // The enemy adaptation intentionally has a different point/AoE definition with
  // the same authored id. A point request must not resolve to the player projectile.
  const enemyCast = requestAutoCast(session.world, session.defs, session.pipe, enemy.id, {
    abilityId: 'mag_elements_bolt',
    targetPos: { x: 0, y: 0 },
  });
  assert.equal(enemyCast.accepted, true, enemyCast.reason);
  assert.equal(enemyCast.projectile, undefined);
  session.world.timeMs += 500;
  tickAbilityCasts(session.world, session.defs, session.pipe);
  assert.ok(session.player.hp < session.player.maxHp);
});

test('Mage rotation and passive survive the map-session save/load boundary', () => {
  const session = createMapSession();
  applyHeroClassToSession(session, 'mage', 'mag_elements');
  const progression = session.player.components.heroProgression!;
  progression.level = 2;
  progression.kitStartLevel = 1;
  progression.xp = 1;
  progression.abilityLevels = { mag_elements_rotation: 1, mag_elements_bolt: 1 };
  session.player.pos = { ...session.player.pos, x: 0, y: 0 };
  session.world.obstacles = [];
  const enemy = createActor({
    id: 'save-load-enemy',
    def: { id: 'save-load-enemy', kind: 'enemy', team: 'enemy', maxHp: 1000, radius: 1, speed: 0 },
    pos: { x: 2, y: 0 },
  });
  addCanonicalMapActor(session.world, session.map, enemy);
  const entries = tickHeroAbilities(session.world, session.defs, session.pipe);
  assert.equal(entries.find((entry) => entry.abilityId === 'mag_elements_bolt')?.status, 'cast');
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  ensureSessionHeroProgression(restored);
  assert.equal(restored.player.components.heroAbilities?.proc?.elementRotationIndex, 1);
  assert.ok(heroPassiveIds(restored.player, restored.defs).includes('mag_elements_rotation'));
  assert.equal(restored.player.components.heroAbilities?.subclassId, 'mag_elements');
  assert.equal(restored.player.components.heroProgression?.abilityLevels.mag_elements_bolt, 1);
});
