// Global ability catalog and deterministic offer-pool foundation.
// These tests use plain definitions and actor-owned runtime state only. The separate
// ordinary release room reward integration is covered by room-reward.test.ts; this
// suite does not introduce currencies, drops, or ability activation controls.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ABILITY_POOL_DEFAULT_OFFER_COUNT,
  eligibleAbilityCatalogEntries,
  generateAbilityOffers,
  validateAbilityCatalogDef,
  type AbilityCatalogDef,
} from '../../engine/core/ability-pool.js';
import { createDefinitionSet, type DefinitionSet } from '../../engine/core/definitions.js';
import { createRNG, type RNG } from '../../engine/core/rng.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import { acquireSkill, skillsetView } from '../../engine/sim/skillset.js';
import { createField } from '../../game/field.js';
import { createMapSession } from '../../game/map-session.js';
import { createRunSession } from '../../game/run-session.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';

function testActor(): Actor {
  return createActor({
    id: 'player',
    def: { id: 'pool_hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 0 },
    pos: { x: 0, y: 0 },
  });
}

function addSkill(defs: DefinitionSet, id: string, maxLevel = 2, synergyOnly = false): void {
  defs.skills.register({
    id,
    ...(synergyOnly ? { synergyOnly: true } : {}),
    maxLevel,
    levels: Array.from({ length: maxLevel }, (_, index) => ({
      level: index + 1,
      passive: { damageDealtMult: 1 + index / 10 },
    })),
  });
}

function addCatalog(
  defs: DefinitionSet,
  id: string,
  overrides: Partial<AbilityCatalogDef> = {},
): void {
  const skillId = overrides.skillId ?? id;
  const progression = defs.skills.get(skillId);
  defs.abilityCatalog.register({
    id,
    skillId,
    family: 'test',
    tags: ['test'],
    tier: 1,
    rarity: 'common',
    weight: 1,
    slots: ['passive'],
    maxLevel: progression.maxLevel,
    prerequisites: [],
    ...overrides,
  });
}

function fixture(
  ids: string[],
  overrides: Record<string, Partial<AbilityCatalogDef>> = {},
): { defs: DefinitionSet; actor: Actor } {
  const defs = createDefinitionSet();
  for (const id of ids) addSkill(defs, id);
  for (const id of ids) addCatalog(defs, id, overrides[id]);
  return { defs, actor: testActor() };
}

function fixedRng(value: number): RNG {
  const rng = createRNG(1);
  rng.next = () => value;
  return rng;
}

function ids(offers: Array<{ skillId: string }>): string[] {
  return offers.map((offer) => offer.skillId);
}

test('ability pool: default offers are three unique, deterministic choices independent of registration order', () => {
  const first = fixture(['delta', 'alpha', 'charlie', 'bravo']);
  const second = fixture(['bravo', 'charlie', 'alpha', 'delta']);
  const before = JSON.stringify(first.actor.components);

  const a = generateAbilityOffers(first.defs, first.actor, createRNG(123456));
  const b = generateAbilityOffers(second.defs, second.actor, createRNG(123456));
  assert.equal(ABILITY_POOL_DEFAULT_OFFER_COUNT, 3);
  assert.equal(a.length, 3);
  assert.equal(new Set(ids(a)).size, 3);
  assert.deepEqual(a, b, 'catalog insertion order cannot change a seeded offer');
  assert.equal(JSON.stringify(first.actor.components), before, 'offer generation is read-only');
  assert.equal(first.actor.components.skillset, undefined, 'offers do not implicitly acquire skills');

  const all = generateAbilityOffers(first.defs, first.actor, createRNG(123456), { count: 20 });
  assert.equal(all.length, 4, 'a small eligible pool returns all eligible choices, not fabricated content');
  assert.equal(new Set(ids(all)).size, 4);
});

test('ability pool: offer RNG is separate from combat and room-layout RNG', () => {
  const session = createRunSession(42);
  const combatState = session.world.rng.getState();
  const layoutState = session.run!.rngState;
  generateAbilityOffers(session.defs, session.player, createRNG(99));
  assert.equal(session.world.rng.getState(), combatState);
  assert.equal(session.run!.rngState, layoutState);
});

test('ability pool: weights and stable ordering control weighted sampling without replacement', () => {
  const weighted = fixture(['a', 'b'], {
    a: { weight: 1 },
    b: { weight: 3 },
  });
  assert.deepEqual(ids(generateAbilityOffers(weighted.defs, weighted.actor, fixedRng(0), { count: 1 })), ['a']);
  assert.deepEqual(ids(generateAbilityOffers(weighted.defs, weighted.actor, fixedRng(0.999), { count: 1 })), ['b']);

  const two = generateAbilityOffers(weighted.defs, weighted.actor, createRNG(9), { count: 2 });
  assert.equal(two.length, 2);
  assert.equal(new Set(ids(two)).size, 2, 'sampling removes the selected entry before the next roll');
});

test('ability pool: prerequisites, offer caps, offerable flags and synergy-only results filter eligibility', () => {
  const defs = createDefinitionSet();
  const actor = testActor();
  for (const id of ['base', 'locked', 'capped', 'hidden']) addSkill(defs, id);
  addSkill(defs, 'synergy', 1, true);
  addCatalog(defs, 'base');
  addCatalog(defs, 'locked', { prerequisites: [{ skillId: 'base', minLevel: 2 }] });
  addCatalog(defs, 'capped', { maxLevel: 1 });
  addCatalog(defs, 'hidden', { offerable: false });
  addCatalog(defs, 'synergy', { maxLevel: 1, offerable: false });

  assert.deepEqual(ids(eligibleAbilityCatalogEntries(defs, actor)), ['base', 'capped'],
    'locked, hidden and synergy-only entries are not ordinary offers');
  assert.equal(acquireSkill(actor, defs, 'base').ok, true);
  assert.deepEqual(ids(eligibleAbilityCatalogEntries(defs, actor)), ['base', 'capped']);
  assert.equal(acquireSkill(actor, defs, 'base').level, 2);
  assert.deepEqual(ids(eligibleAbilityCatalogEntries(defs, actor)), ['capped', 'locked'],
    'the base cap removes its upgrade and the authored prerequisite opens the locked offer');
  assert.equal(generateAbilityOffers(defs, actor, createRNG(4), { count: 10 }).length, 2);
  assert.equal(acquireSkill(actor, defs, 'locked').ok, true, 'acquisition remains an explicit caller action');
});

test('ability pool: tier and logical slot filters are data-driven and do not add controls', () => {
  const { defs, actor } = fixture(['a', 'b', 'c'], {
    a: { tier: 1, slots: ['passive'] },
    b: { tier: 2, slots: ['automatic'] },
    c: { tier: 3, slots: ['passive', 'automatic'] },
  });
  assert.deepEqual(ids(eligibleAbilityCatalogEntries(defs, actor, { slot: 'passive', maxTier: 2 })), ['a']);
  assert.deepEqual(ids(eligibleAbilityCatalogEntries(defs, actor, { slot: 'automatic', minTier: 2 })), ['b', 'c']);
  assert.throws(() => generateAbilityOffers(defs, actor, createRNG(1), { count: -1 }), RangeError);
  assert.throws(() => generateAbilityOffers(defs, actor, createRNG(1), { minTier: 3, maxTier: 2 }), RangeError);
});

test('ability pool: existing owned-skill cap filters new offers but preserves upgrades', () => {
  const ownedIds = Array.from({ length: 12 }, (_, index) => `owned_${index}`);
  const { defs, actor } = fixture(ownedIds);
  for (const id of ownedIds) assert.equal(acquireSkill(actor, defs, id).ok, true);
  addSkill(defs, 'new_skill', 1);
  addCatalog(defs, 'new_skill');

  assert.equal(eligibleAbilityCatalogEntries(defs, actor).some((entry) => entry.skillId === 'new_skill'), false);
  assert.ok(eligibleAbilityCatalogEntries(defs, actor).some((entry) => entry.skillId === ownedIds[0]),
    'an owned skill can still be upgraded at the global cap');
  assert.equal(acquireSkill(actor, defs, 'new_skill').ok, false);
});

test('ability pool: catalog validation checks shape, references and synergy-only safety', () => {
  assert.ok(validateAbilityCatalogDef({
    id: 'bad', skillId: 'a', family: 'test', tags: ['x', 'x'], tier: 0,
    rarity: 'mythic', weight: 0, slots: [], maxLevel: 0, prerequisites: [],
  }).length >= 6);

  const defs = createDefinitionSet();
  addSkill(defs, 'a', 1);
  addCatalog(defs, 'a', { maxLevel: 2 });
  assert.ok(defs.validateReferences().some((error) => error.includes('exceeds skill cap')));

  const unknown = createDefinitionSet();
  addSkill(unknown, 'a', 1);
  addCatalog(unknown, 'a', { prerequisites: [{ skillId: 'missing', minLevel: 1 }] });
  assert.ok(unknown.validateReferences().some((error) => error.includes('unknown skill')));

  const synergy = createDefinitionSet();
  addSkill(synergy, 'result', 1, true);
  addCatalog(synergy, 'result', { maxLevel: 1, offerable: true });
  assert.ok(synergy.validateReferences().some((error) => error.includes('offerable: false')));
});

test('ability pool: map and field share immutable catalog definitions and JSON restore preserves inventory', () => {
  const map = createMapSession();
  const field = createField({ includeTestSites: false });
  for (const session of [map, field]) {
    assert.deepEqual(session.defs.validateReferences(), []);
    // Only approved skills are player-acquirable. Generated design blueprints and
    // enemy/boss combat mechanics must not leak into the player offer pool.
    const expectedCatalogIds = ['ember_ward', 'frost_bolt'].sort();
    assert.deepEqual([...session.defs.abilityCatalog.ids()].sort(), expectedCatalogIds);
  }

  const offers = generateAbilityOffers(map.defs, map.player, createRNG(77), { count: 3 });
  const restored = mapSessionFromJSON(mapSessionToJSON(map));
  assert.deepEqual(generateAbilityOffers(restored.defs, restored.player, createRNG(77), { count: 3 }), offers,
    'catalog definitions are rebuilt while offer selection depends only on inventory and the supplied RNG');
  const offer = offers[0];
  assert.ok(offer);
  assert.equal(acquireSkill(restored.player, restored.defs, offer.skillId).level, offer.level);
  assert.deepEqual(skillsetView(restored.player).map((skill) => skill.id), [offer.skillId]);
});

test('ability pool: unapproved generated blueprints never enter player offers or restored inventory', () => {
  const defs = createField({ includeTestSites: false }).defs;
  const player = testActor();
  const restored = {
    ...player.components,
    skillset: {
      skills: {
        hook: { level: 1, origin: 'acquired' as const, depth: 0 },
        gravity_well: { level: 1, origin: 'acquired' as const, depth: 0 },
        ember_ward: { level: 1, origin: 'acquired' as const, depth: 0 },
        frost_bolt: { level: 1, origin: 'acquired' as const, depth: 0 },
      },
      triggerCooldowns: {},
      synergyCrafts: 0,
    },
  };
  const restoredPlayer = { ...player, components: restored };
  const offers = generateAbilityOffers(defs, restoredPlayer, createRNG(11), { count: 10 });
  assert.deepEqual(offers.map((offer) => offer.skillId).sort(), ['ember_ward', 'frost_bolt'],
    'only approved, still-eligible skills are offered; stale unapproved inventory is ignored');
});
