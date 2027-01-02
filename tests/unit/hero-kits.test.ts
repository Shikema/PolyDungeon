// Structural hero_abilities core: complete roster, class changes and deterministic
// scheduling. These tests intentionally do not assert unimplemented mechanics/balance.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDefinitionSet, type DefinitionSet } from '../../engine/core/definitions.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import { addActor, createWorld, deserializeWorld, serializeWorld, type World } from '../../engine/sim/world.js';
import { requestAbility } from '../../engine/sim/abilities.js';
import {
  changeHeroSubclass,
  planHeroAbilities,
  tickHeroAbilities,
} from '../../engine/sim/hero-scheduler.js';
import { heroActiveAbilityIds, heroPassiveIds } from '../../engine/core/hero_abilities.js';
import {
  HERO_ACTOR_DEFS,
  HERO_ALL_ABILITY_DEFINITIONS,
  HERO_ABILITY_DEFINITIONS,
  HERO_BASE_ABILITIES,
  HERO_KITS,
} from '../../game/content/hero-kits.js';
import { HERO_BASIC_ABILITIES, HERO_BASIC_PROJECTILES } from '../../game/content/hero-basic-abilities.js';
import {
  HERO_ELEMENT_ABILITIES,
  HERO_ELEMENT_PROJECTILES,
  HERO_ELEMENT_STATUSES,
} from '../../game/content/hero-elements.js';
import {
  HERO_LIGHT_ABILITIES,
  HERO_LIGHT_PROJECTILES,
  HERO_LIGHT_STATUSES,
} from '../../game/content/hero-mage-light.js';
import { MAP_COMBAT_STATUSES } from '../../game/content/map.js';
import { SUBCLASS_ENEMY_STATUSES } from '../../game/content/subclass-enemy-content.js';

function makeRuntime(): {
  defs: DefinitionSet;
  world: World;
  player: Actor;
  enemy: Actor;
  pipeline: ReturnType<typeof createCombatPipeline>;
} {
  const defs = createDefinitionSet();
  defs.heroKits = HERO_KITS;
  // Structural scheduler fixtures keep Warrior bindings metadata-only. Live Warrior
  // content is exercised through the real map/field definition factories instead.
  defs.heroAbilities = HERO_ALL_ABILITY_DEFINITIONS.map((binding) =>
    binding.heroClass === 'warrior' && binding.slot !== 'passive' ? { ...binding, combat: false } : binding);
  for (const status of [...MAP_COMBAT_STATUSES, ...SUBCLASS_ENEMY_STATUSES, ...HERO_ELEMENT_STATUSES, ...HERO_LIGHT_STATUSES]) {
    defs.statuses.register(status);
  }
  for (const ability of HERO_BASIC_ABILITIES) defs.abilities.register(ability);
  for (const ability of [...HERO_ELEMENT_ABILITIES, ...HERO_LIGHT_ABILITIES]) defs.heroCombatAbilities.register(ability);
  for (const projectile of [...HERO_BASIC_PROJECTILES, ...HERO_ELEMENT_PROJECTILES, ...HERO_LIGHT_PROJECTILES]) defs.projectiles.register(projectile);
  for (const actor of HERO_ACTOR_DEFS) defs.actors.register(actor);
  defs.actors.register({ id: 'enemy', kind: 'enemy', team: 'enemy', maxHp: 100, radius: 1, speed: 0 });
  assert.deepEqual(defs.validateReferences(), []);
  const world = createWorld({ seed: 11, bounds: { minX: -30, minY: -30, maxX: 30, maxY: 30 } });
  const player = createActor({ id: 'hero', def: defs.actors.get('warrior_hero'), pos: { x: 0, y: 0 } });
  // Actor definitions now start base-only. Scheduler fixtures that exercise a kit
  // select it explicitly instead of relying on a free default subclass.
  changeHeroSubclass(player, defs, 'war_berserk');
  const enemy = createActor({ id: 'enemy', def: defs.actors.get('enemy'), pos: { x: 2, y: 0 } });
  addActor(world, player);
  addActor(world, enemy);
  return { defs, world, player, enemy, pipeline: createCombatPipeline({ definitions: defs }) };
}

function enableRend(defs: DefinitionSet): void {
  defs.heroCombatAbilities.register({
    id: 'war_berserk_rend',
    attackType: 'melee',
    damageType: 'physical',
    baseAmount: 7,
    cooldownMs: 1000,
    range: 5,
    targeting: 'nearestEnemy',
    autoCast: true,
  });
  defs.heroAbilities = HERO_ALL_ABILITY_DEFINITIONS.map((binding) =>
    binding.abilityId === 'war_berserk_rend' ? { ...binding, combat: true } : binding);
}

test('hero roster contains exactly 16 kits and 64 unique subclass abilities', () => {
  assert.equal(HERO_KITS.length, 16);
  assert.equal(HERO_ABILITY_DEFINITIONS.length, 64);
  assert.equal(new Set(HERO_ABILITY_DEFINITIONS.map((ability) => ability.abilityId)).size, 64);
  assert.equal(HERO_BASE_ABILITIES.length, 4);
  assert.equal(HERO_ALL_ABILITY_DEFINITIONS.length, 68);
  for (const hero of ['warrior', 'rogue', 'mage', 'demonologist'] as const) {
    const kits = HERO_KITS.filter((kit) => kit.hero === hero);
    assert.equal(kits.length, 4);
    assert.equal(HERO_ABILITY_DEFINITIONS.filter((ability) => ability.heroClass === hero).length, 16);
    for (const kit of kits) {
      const bindings = HERO_ABILITY_DEFINITIONS.filter((ability) => ability.kitId === kit.id);
      assert.equal(bindings.length, 4);
      assert.equal(bindings.filter((ability) => ability.slot === 'passive').length, 1);
      assert.equal(bindings.filter((ability) => ability.slot === 'short').length, 2);
      assert.equal(bindings.filter((ability) => ability.slot === 'ultimate').length, 1);
    }
  }
  // Three Four Elements casts, three Light casts and twelve Warrior active casts
  // are live. Passives remain non-activatable metadata/data-only bindings.
  assert.deepEqual(
    HERO_ABILITY_DEFINITIONS.filter((ability) => ability.combat === true).map((ability) => ability.abilityId).sort(),
    [
      'mag_elements_bolt', 'mag_elements_convergence', 'mag_elements_nova',
      'mag_light_ray', 'mag_light_heal', 'mag_light_last_light',
      'war_berserk_rend', 'war_berserk_ground_pound', 'war_berserk_red_storm',
      'war_guard_shield_bash', 'war_guard_taunt', 'war_guard_last_stand',
      'war_paladin_light_strike', 'war_paladin_cleanse', 'war_paladin_judgment',
      'war_axe_return', 'war_axe_spin', 'war_axe_rain',
    ].sort(),
  );
  assert.ok(HERO_ABILITY_DEFINITIONS.every((ability) => !('baseAmount' in ability) && !('cooldownMs' in ability)));
});

test('user-corrected kit details remain explicit in the roster', () => {
  const byId = new Map(HERO_ABILITY_DEFINITIONS.map((ability) => [ability.abilityId, ability]));
  assert.deepEqual(byId.get('rog_ranger_web')?.details, {
    root: true, armorReduction: 0.1, armorDurationMatchesRoot: true,
  });
  assert.deepEqual(byId.get('dem_arch_devil_claws')?.details, {
    armorPierce: 0.25, additionalStatus: false,
  });
  assert.equal(byId.get('dem_blood_thirst')?.details?.heroLowHpAttackSpeed, false);
  assert.equal(byId.get('dem_arch_hell_step')?.details?.lowHpExplosion, false);
  assert.equal(byId.get('dem_arch_hellstorm')?.details?.hellishStepRadiusIncrease, false);
  assert.equal(byId.get('rog_assassin_smoke_bomb')?.details?.teleport, false);
  assert.equal(byId.get('rog_assassin_smoke_bomb')?.details?.untargetable, true);
  assert.ok(byId.has('mag_elements_rotation'));
  assert.ok(byId.has('mag_elements_bolt'));
  assert.ok(byId.has('mag_elements_nova'));
  assert.ok(byId.has('mag_elements_convergence'));
  assert.ok(!byId.has('mag_elements_ice_rain'));
  assert.ok(!byId.has('mag_elements_lava_puddle'));
  assert.ok(!byId.has('mag_elements_chain_lightning'));
  assert.ok(!byId.has('mag_elements_void_pull'));
  assert.ok(byId.has('mag_light_resonance'));
  assert.ok(!byId.has('mag_light_aegis'));
});

test('hero actor definitions start base-only without granting a subclass kit', () => {
  const { defs, world } = makeRuntime();
  for (const heroDef of HERO_ACTOR_DEFS) {
    const actor = createActor({ id: `${heroDef.id}-base-only`, def: heroDef, pos: { x: 0, y: 0 } });
    addActor(world, actor);
    assert.equal(actor.components.heroAbilities?.subclassId, undefined);
    assert.deepEqual(actor.components.heroAbilities?.ownedSubclassIds, []);
    assert.deepEqual(heroActiveAbilityIds(actor, defs), []);
    assert.deepEqual(heroPassiveIds(actor, defs), []);
    assert.deepEqual(planHeroAbilities(world, defs, actor), []);
  }
});

test('metadata-only scheduler never creates combat or cooldown state', () => {
  const { defs, world, player, enemy, pipeline } = makeRuntime();
  const entries = tickHeroAbilities(world, defs, pipeline);
  assert.ok(entries.length > 0);
  assert.ok(entries.every((entry) => entry.status !== 'cast' && entry.status !== 'ready'));
  assert.equal(enemy.hp, 100);
  assert.equal(player.components.abilities, undefined);
  assert.deepEqual(player.components.heroAbilities?.triggerCooldowns, {});
});

test('automatic scheduler uses the normal target tie-break and executes only combat-enabled plans', () => {
  const { defs, world, player, enemy, pipeline } = makeRuntime();
  enableRend(defs);
  const other = createActor({ id: 'enemy-a', def: defs.actors.get('enemy'), pos: { x: 0, y: 2 } });
  world.actors.delete(enemy.id);
  enemy.id = 'enemy-z';
  addActor(world, enemy);
  addActor(world, other);
  const first = planHeroAbilities(world, defs, player);
  const rend = first.find((entry) => entry.abilityId === 'war_berserk_rend');
  assert.equal(rend?.targetId, 'enemy-a', 'equal distances use actor id tie-breaking');
  assert.deepEqual(first, planHeroAbilities(world, defs, player), 'planning is repeatable');

  const entries = tickHeroAbilities(world, defs, pipeline);
  const cast = entries.find((entry) => entry.abilityId === 'war_berserk_rend');
  assert.equal(cast?.status, 'cast');
  assert.equal(other.hp, 93);
  assert.equal(enemy.hp, 100);
  assert.ok((player.components.abilities?.cooldowns?.war_berserk_rend ?? 0) > world.timeMs);
  const hp = other.hp;
  tickHeroAbilities(world, defs, pipeline);
  assert.equal(other.hp, hp, 'the normal ability cooldown prevents an immediate second hit');
});

test('death-triggered point abilities deterministically target a corpse', () => {
  const { defs, world } = makeRuntime();
  const necroHero = createActor({
    id: 'necro-hero', def: defs.actors.get('demonologist_hero'), pos: { x: 0, y: 0 },
  });
  addActor(world, necroHero);
  const corpse = createActor({ id: 'corpse', def: defs.actors.get('enemy'), pos: { x: 1, y: 0 } });
  corpse.alive = false;
  addActor(world, corpse);
  assert.equal(changeHeroSubclass(necroHero, defs, 'dem_necro').ok, true);

  const plan = planHeroAbilities(world, defs, necroHero)
    .find((entry) => entry.abilityId === 'dem_necro_raise');
  assert.deepEqual(plan?.targetPos, { x: 1, y: 0 }, 'the corpse wins over the nearby living target');
  assert.equal(plan?.targetId, undefined);
  assert.equal(plan?.status, 'metadata-only');
});

test('class change replaces class-bound abilities but preserves kit and global passives', () => {
  const { defs, world, player, pipeline } = makeRuntime();
  enableRend(defs);
  defs.skills.register({
    id: 'test_rend_skill', abilityId: 'war_berserk_rend', maxLevel: 1, levels: [{ level: 1 }],
  });
  player.components.skillset = {
    skills: {
      ember_ward: { level: 1, origin: 'acquired', depth: 0, passive: { damageDealtMult: 1.1 } },
      test_rend_skill: { level: 1, origin: 'acquired', depth: 0 },
    },
    triggerCooldowns: { ember_ward: 1234, test_rend_skill: 1234 },
    synergyCrafts: 0,
  };
  player.components.abilities = { cooldowns: { war_berserk_rend: 5000 } };
  player.components.heroAbilities!.triggerCooldowns = { war_berserk_rend: 5000 };

  const changed = changeHeroSubclass(player, defs, 'war_guard');
  assert.equal(changed.ok, true);
  assert.deepEqual(changed.replacedAbilityIds, [
    'war_berserk_rend', 'war_berserk_ground_pound', 'war_berserk_red_storm',
  ]);
  assert.deepEqual(heroActiveAbilityIds(player, defs), [
    'war_guard_shield_bash', 'war_guard_taunt', 'war_guard_last_stand',
  ]);
  assert.deepEqual(heroPassiveIds(player, defs), ['war_berserk_fury', 'war_guard_stance']);
  assert.ok(player.components.skillset.skills.ember_ward);
  assert.equal(player.components.skillset.skills.test_rend_skill, undefined);
  assert.equal(player.components.skillset.triggerCooldowns.ember_ward, 1234);
  assert.equal(player.components.abilities?.cooldowns?.war_berserk_rend, undefined);
  assert.equal(player.components.heroAbilities?.triggerCooldowns?.war_berserk_rend, undefined);

  const rejected = requestAbility(world, defs, pipeline, player.id, 'war_berserk_rend');
  assert.equal(rejected.accepted, false);
  assert.match(rejected.reason ?? '', /current hero subclass/);

  const restored = deserializeWorld(serializeWorld(world));
  const restoredPlayer = restored.actors.get(player.id)!;
  assert.equal(restoredPlayer.components.heroAbilities?.subclassId, 'war_guard');
  assert.deepEqual(heroPassiveIds(restoredPlayer, defs), ['war_berserk_fury', 'war_guard_stance']);
});

test('every kit can be selected and every active id appears in the scheduler plan', () => {
  const { defs, world } = makeRuntime();
  const active = new Set<string>();
  for (const heroDef of HERO_ACTOR_DEFS) {
    const actor = createActor({ id: `${heroDef.id}-test`, def: heroDef, pos: { x: 0, y: 0 } });
    addActor(world, actor);
    for (const kit of HERO_KITS.filter((candidate) => candidate.hero === heroDef.hero!.heroClass)) {
      assert.equal(changeHeroSubclass(actor, defs, kit.id).ok, true);
      const planned = planHeroAbilities(world, defs, actor).map((entry) => entry.abilityId);
      assert.deepEqual(new Set(planned), new Set([kit.shortIds[0], kit.shortIds[1], kit.ultimateId]));
      for (const id of planned) active.add(id);
    }
  }
  assert.equal(active.size, 48, '16 kits × two short abilities + one ultimate');
  const passives = new Set(HERO_KITS.map((kit) => kit.passiveId));
  assert.equal(passives.size, 16);
});

test('a missing player combat definition never falls back to an enemy adaptation', () => {
  const defs = createDefinitionSet();
  defs.abilities.register({
    id: 'war_berserk_rend', attackType: 'melee', damageType: 'physical', baseAmount: 99,
    cooldownMs: 1000, range: 5, targeting: 'nearestEnemy', autoCast: true,
  });
  const binding = HERO_ABILITY_DEFINITIONS.find((ability) => ability.abilityId === 'war_berserk_rend')!;
  defs.heroAbilities = [binding];
  defs.actors.register({ id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 0 });
  defs.actors.register({ id: 'enemy', kind: 'enemy', team: 'enemy', maxHp: 100, radius: 0.5, speed: 0 });
  const world = createWorld({ seed: 12 });
  const player = createActor({ id: 'player', def: defs.actors.get('hero'), pos: { x: 0, y: 0 } });
  player.components.heroAbilities = {
    heroClass: 'warrior', subclassId: 'war_berserk', ownedSubclassIds: ['war_berserk'],
    activeAbilityIds: ['war_berserk_rend'], triggerCooldowns: {},
  };
  const enemy = createActor({ id: 'enemy', def: defs.actors.get('enemy'), pos: { x: 2, y: 0 } });
  addActor(world, player);
  addActor(world, enemy);
  const pipeline = createCombatPipeline({ definitions: defs });
  const result = requestAbility(world, defs, pipeline, player.id, {
    abilityId: 'war_berserk_rend', targetId: enemy.id,
  });
  assert.equal(result.accepted, false);
  assert.match(result.reason ?? '', /unknown ability/);
  assert.equal(enemy.hp, 100);
  assert.ok(defs.validateReferences().some((error) => error.includes("missing ability 'war_berserk_rend'")));
});
