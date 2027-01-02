// Deterministic generation of PolyDungeon's own ability roster.
// Generated definitions are content data; explicit acquisition is tested separately.
// Ordinary release room offers consume this roster through the room-reward integration;
// the generator itself still creates no drops, currencies, or reward entity.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  generateAbilityRoster,
  validateAbilityBlueprint,
  validateAbilityRosterDiversity,
  type AbilityBlueprint,
} from '../../engine/core/ability-generator.js';
import { resolveSkillAbilityDef, validateSkillProgressionDef } from '../../engine/core/skillset.js';
import { createRNG } from '../../engine/core/rng.js';
import { damageTakenMultiplier, speedMultiplier } from '../../engine/core/status.js';
import { requestAbility, setAbilityCooldown } from '../../engine/sim/abilities.js';
import {
  ABILITY_BLUEPRINTS,
  GENERATED_ABILITY_ROSTER,
  GENERATED_ABILITY_SEED,
} from '../../game/content/ability-blueprints.js';
import { createField } from '../../game/field.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';
import {
  createMapSession,
  stepMapSession,
  teleportMapSession,
} from '../../game/map-session.js';
import { generateAbilityOffers } from '../../engine/core/ability-pool.js';
import { acquireSkill } from '../../engine/sim/skillset.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function generatedSkill(id: string) {
  const skill = GENERATED_ABILITY_ROSTER.skills.find((candidate) => candidate.id === id);
  assert.ok(skill, `missing generated skill ${id}`);
  return skill;
}

function summonTarget(session: ReturnType<typeof createMapSession>, x: number, y: number) {
  const summoned = summonMapDebugActor(session, 'training_dummy');
  assert.equal(summoned.ok, true);
  const dummy = session.world.actors.get(summoned.id!)!;
  dummy.pos = { x, y, z: 0 } as typeof dummy.pos;
  dummy.speed = 0;
  dummy.hp = 1000;
  dummy.maxHp = 1000;
  return dummy;
}

function silenceOrdinaryAttacks(session: ReturnType<typeof createMapSession>): void {
  session.player.hp = 100_000;
  session.player.maxHp = 100_000;
  session.attackCooldownMs = 1_000_000_000;
  setAbilityCooldown(session.player, 'arc_bolt', Number.MAX_SAFE_INTEGER);
  setAbilityCooldown(session.player, 'slash', Number.MAX_SAFE_INTEGER);
}

test('ability generator: fixed seed reproduces the complete roster independent of blueprint order', () => {
  const reversed = generateAbilityRoster([...ABILITY_BLUEPRINTS].reverse(), GENERATED_ABILITY_SEED);
  assert.deepEqual(reversed, GENERATED_ABILITY_ROSTER);
  assert.deepEqual(
    generateAbilityRoster(ABILITY_BLUEPRINTS, GENERATED_ABILITY_SEED),
    GENERATED_ABILITY_ROSTER,
  );
  assert.notDeepEqual(generateAbilityRoster(ABILITY_BLUEPRINTS, 1), GENERATED_ABILITY_ROSTER,
    'bounded rolls produce a different proposal for a different seed');
});

test('ability generator: legacy roster has distinct attack types, effects and gated abilities', () => {
  const roster = GENERATED_ABILITY_ROSTER;
  assert.deepEqual(roster.skills.map((skill) => skill.id), [
    'anchor_chains',
    'gravity_well',
    'hook',
    'iron_bastion',
    'void_pact',
    'windstep',
  ]);
  assert.equal(roster.abilities.length, 3);
  assert.equal(roster.projectiles.length, 1, 'only the projectile archetype owns a projectile definition');
  assert.deepEqual(roster.abilities.map((ability) => ability.attackType ?? 'instant').sort(),
    ['instant', 'melee', 'projectile']);
  assert.deepEqual(validateAbilityRosterDiversity(roster), []);
  assert.equal(roster.catalog.length, 6);
  const hook = roster.abilities.find((ability) => ability.id === 'hook');
  const gravity = roster.abilities.find((ability) => ability.id === 'gravity_well');
  const anchor = roster.abilities.find((ability) => ability.id === 'anchor_chains');
  assert.ok(hook?.pull, 'legacy hook carries a real pull payload');
  assert.equal(gravity?.areaOrigin, 'caster', 'vortex area is centred on the caster');
  assert.ok(gravity?.pull, 'vortex has a real pull payload');
  assert.deepEqual(anchor?.appliesStatusIds, ['frozen'], 'anchor uses the existing explicit immobilize status');
  for (const skill of roster.skills) {
    assert.deepEqual(validateSkillProgressionDef(skill), []);
    const catalog = roster.catalog.find((entry) => entry.skillId === skill.id);
    assert.ok(catalog);
    assert.equal(catalog.maxLevel, skill.maxLevel);
  }
  assert.deepEqual(roster.catalog.find((entry) => entry.id === 'anchor_chains')?.prerequisites,
    [{ skillId: 'hook', minLevel: 1 }]);
  assert.equal(generatedSkill('iron_bastion').abilityId, undefined);
  assert.equal(generatedSkill('hook').abilityId, 'hook');
  const passiveEffects = ['iron_bastion', 'windstep', 'void_pact'].map((id) =>
    Object.keys(generatedSkill(id).levels[0].passive ?? {}).sort().join(','));
  assert.deepEqual([...new Set(passiveEffects)].sort(), ['damageDealtMult', 'damageTakenMult', 'speedMult'],
    'passive names do not hide copies of the same modifier');
});

test('ability generator: generated level effects stay aligned with their base ability', () => {
  for (const blueprint of ABILITY_BLUEPRINTS) {
    const skill = generatedSkill(blueprint.id);
    const ability = GENERATED_ABILITY_ROSTER.abilities.find((candidate) => candidate.id === blueprint.id);
    if (!blueprint.ability) {
      assert.equal(ability, undefined);
      assert.equal(skill.levels.length, blueprint.maxLevel);
      continue;
    }
    assert.ok(ability);
    assert.equal(ability.baseAmount, skill.levels[0].ability?.baseAmount);
    assert.equal(ability.cooldownMs, skill.levels[0].ability?.cooldownMs);
    for (let index = 1; index < skill.levels.length; index++) {
      const previous = skill.levels[index - 1].ability!;
      const current = skill.levels[index].ability!;
      assert.equal(current.baseAmount, previous.baseAmount! + (blueprint.growth?.amount ?? 0));
      assert.ok(current.cooldownMs! <= previous.cooldownMs!);
      assert.ok(current.cooldownMs! >= (blueprint.minCooldownMs ?? 0));
    }
  }
});

test('ability generator: map and field register every generated reference without changing existing recipes', () => {
  for (const session of [createMapSession(), createField({ includeTestSites: false })]) {
    assert.deepEqual(session.defs.validateReferences(), []);
    for (const ability of GENERATED_ABILITY_ROSTER.abilities) {
      assert.ok(session.defs.abilities.has(ability.id));
    }
    for (const projectile of GENERATED_ABILITY_ROSTER.projectiles) {
      assert.ok(session.defs.projectiles.has(projectile.id));
    }
    for (const skill of GENERATED_ABILITY_ROSTER.skills) {
      assert.ok(session.defs.skills.has(skill.id));
    }
  }
  const session = createMapSession();
  const offers = generateAbilityOffers(session.defs, session.player, createRNG(42));
  assert.equal(offers.length, 2, 'only the two approved skills supply player offers');
  assert.equal(new Set(offers.map((offer) => offer.skillId)).size, 2);
  assert.ok(offers.every((offer) => !['hook', 'gravity_well', 'anchor_chains', 'iron_bastion', 'windstep', 'void_pact'].includes(offer.skillId)));
});

test('ability generator: explicit acquisition, passive effects and JSON restore use generated definitions', () => {
  const session = createMapSession();
  const player = session.player;
  assert.equal(acquireSkill(player, session.defs, 'ember_ward').ok, true);
  assert.equal(acquireSkill(player, session.defs, 'iron_bastion').ok, true);
  assert.ok(damageTakenMultiplier(player) < 1, 'generated passive levels use the existing modifier pipeline');
  assert.equal(acquireSkill(player, session.defs, 'hook').ok, true);
  const expected = generatedSkill('hook').levels[0].ability;
  assert.equal(resolveSkillAbilityDef(session.defs, player, 'hook')?.baseAmount, expected?.baseAmount);

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.equal(restored.player.components.skillset?.skills.hook.level, 1);
  assert.equal(restored.player.components.skillset?.skills.iron_bastion.level, 1);
  assert.ok(damageTakenMultiplier(restored.player) < 1);
});

test('ability generator: acquired hook uses the normal projectile path and pulls its target', () => {
  const session = createMapSession();
  teleportMapSession(session, { x: -5, y: 5 });
  silenceOrdinaryAttacks(session);
  const dummy = summonTarget(session, 5, 5);
  assert.equal(acquireSkill(session.player, session.defs, 'hook').ok, true);
  const before = dummy.hp;
  const seen = new Set<string>();
  let pullSeen = false;
  for (let index = 0; index < 60; index++) {
    stepMapSession(session, idle);
    for (const projectile of session.world.projectiles ?? []) seen.add(projectile.abilityId);
    if (session.world.pulls?.some((pull) => pull.targetId === dummy.id)) pullSeen = true;
  }
  assert.ok(seen.has('hook'));
  assert.ok(dummy.hp < before);
  assert.ok(pullSeen, 'projectile impact starts the existing collision-safe pull runtime');
});

test('ability generator: gravity well is a caster-centred vortex with pull and chill', () => {
  const session = createMapSession();
  teleportMapSession(session, { x: -5, y: 5 });
  silenceOrdinaryAttacks(session);
  const dummy = summonTarget(session, -1, 5);
  assert.equal(acquireSkill(session.player, session.defs, 'gravity_well').ok, true);
  const result = requestAbility(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'gravity_well',
    targetId: dummy.id,
  });
  assert.equal(result.accepted, true);
  assert.ok(dummy.components.statuses?.some((status) => status.statusId === 'chilled'));
  assert.ok(session.world.pulls?.some((pull) => pull.targetId === dummy.id && pull.sourceId === session.player.id),
    'the vortex pulls toward its caster through the shared pull system');
});

test('ability generator: anchor chains applies the existing immobilizing status through melee', () => {
  const session = createMapSession();
  teleportMapSession(session, { x: -5, y: 5 });
  silenceOrdinaryAttacks(session);
  const dummy = summonTarget(session, -3, 5);
  assert.equal(acquireSkill(session.player, session.defs, 'anchor_chains').ok, true);
  const result = requestAbility(session.world, session.defs, session.pipe, session.player.id, {
    abilityId: 'anchor_chains',
    targetId: dummy.id,
  });
  assert.equal(result.accepted, true);
  assert.ok(dummy.components.statuses?.some((status) => status.statusId === 'frozen'));
  assert.equal(speedMultiplier(dummy), 0, 'the existing status makes the target immobile');
});

test('ability generator: duplicate attack types are rejected instead of renamed copies', () => {
  const projectile = ABILITY_BLUEPRINTS.find((blueprint) => blueprint.id === 'hook')!;
  const renamedCopy = { ...projectile, id: 'hook_copy' } as AbilityBlueprint;
  assert.throws(
    () => generateAbilityRoster([projectile, renamedCopy], 1),
    /duplicate attack type 'projectile'/,
  );
  assert.deepEqual(validateAbilityRosterDiversity(GENERATED_ABILITY_ROSTER), []);
});

test('ability generator: malformed blueprints and duplicate ids are rejected', () => {
  const base = ABILITY_BLUEPRINTS[0];
  assert.ok(validateAbilityBlueprint({
    ...base,
    rolls: { amount: { min: 4, max: 2 } },
  }).some((error) => error.includes('min <= max')));
  assert.throws(() => generateAbilityRoster([base, base], 1), /duplicate ability blueprint id/);
  const missingProjectile = {
    ...base,
    ability: { ...base.ability!, projectile: undefined },
  } as AbilityBlueprint;
  assert.throws(() => generateAbilityRoster([missingProjectile], 1), /projectile/);
  const badPull = {
    ...base,
    ability: {
      ...base.ability!,
      pull: { ...base.ability!.pull!, pullMs: 0 },
    },
  } as AbilityBlueprint;
  assert.throws(() => generateAbilityRoster([badPull], 1), /pull.pullMs/);
  const badPassive = {
    ...ABILITY_BLUEPRINTS.find((blueprint) => blueprint.id === 'iron_bastion')!,
    passiveLevels: [{}],
  } as AbilityBlueprint;
  assert.throws(() => generateAbilityRoster([badPassive], 1), /passiveLevels/);
});
