// Hero ability bindings are metadata only: they reuse ability activation and add
// bounded, serializable presentation feedback without changing combat results.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDefinitionSet, type DefinitionSet } from '../../engine/core/definitions.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { createActor, type Actor } from '../../engine/sim/actor.js';
import { requestAutoCast } from '../../engine/sim/abilities.js';
import { currentHeroAbilityFeedback } from '../../engine/sim/hero_abilities.js';
import { addActor, createWorld, deserializeWorld, serializeWorld, type World } from '../../engine/sim/world.js';
import { applyHeroAbilityFeedback } from '../../game/hero-ability-view.js';
import type { ViewActor } from '../../game/view-state.js';

function makeRuntime(): {
  defs: DefinitionSet;
  world: World;
  player: Actor;
  enemy: Actor;
  pipeline: ReturnType<typeof createCombatPipeline>;
} {
  const defs = createDefinitionSet();
  defs.abilities.register({
    id: 'slash',
    damageType: 'physical',
    baseAmount: 10,
    cooldownMs: 1000,
    range: 5,
    targeting: 'nearestEnemy',
    autoCast: true,
  });
  defs.actors.register({
    id: 'hero',
    kind: 'player',
    team: 'player',
    maxHp: 100,
    radius: 1,
    speed: 5,
    abilityIds: ['slash'],
  });
  defs.actors.register({
    id: 'enemy',
    kind: 'enemy',
    team: 'enemy',
    maxHp: 100,
    radius: 1,
    speed: 0,
    abilityIds: ['slash'],
  });
  defs.heroAbilities = [{
    heroId: 'hero',
    abilityId: 'slash',
    slot: 'basic',
    feedback: { color: 0x123456, durationMs: 200 },
  }];
  assert.deepEqual(defs.validateReferences(), []);

  const world = createWorld({ seed: 7, bounds: { minX: -20, minY: -20, maxX: 20, maxY: 20 } });
  const player = createActor({ id: 'player', def: defs.actors.get('hero'), pos: { x: 0, y: 0 } });
  const enemy = createActor({ id: 'enemy', def: defs.actors.get('enemy'), pos: { x: 2, y: 0 } });
  addActor(world, player);
  addActor(world, enemy);
  return { defs, world, player, enemy, pipeline: createCombatPipeline({ definitions: defs }) };
}

test('hero ability core validates bindings and cross-references', () => {
  const { defs } = makeRuntime();
  defs.heroAbilities = [
    { heroId: 'hero', abilityId: 'slash', slot: 'basic' },
    { heroId: 'hero', abilityId: 'slash', slot: 'basic' },
    { heroId: 'hero', abilityId: 'missing', slot: 'short' },
  ];
  const errors = defs.validateReferences();
  assert.ok(errors.some((error) => error.includes('duplicate hero/ability binding')));
  assert.ok(errors.some((error) => error.includes("missing ability 'missing'")));
});

test('accepted auto-cast keeps combat unchanged and records one bounded feedback state', () => {
  const { world, player, enemy, pipeline, defs } = makeRuntime();
  const result = requestAutoCast(world, defs, pipeline, player.id, 'slash');
  assert.equal(result.accepted, true);
  assert.equal(enemy.hp, 90);
  const state = player.components.heroAbilities?.lastActivation;
  assert.equal(state?.abilityId, 'slash');
  assert.equal(state?.slot, 'basic');
  assert.equal(state?.color, 0x123456);
  assert.equal(currentHeroAbilityFeedback(player.components.heroAbilities, world.timeMs + 100)?.progress, 0.5);
  assert.equal(currentHeroAbilityFeedback(player.components.heroAbilities, world.timeMs + 200), undefined);

  const startedAtMs = state?.startedAtMs;
  world.timeMs += 100;
  assert.equal(requestAutoCast(world, defs, pipeline, player.id, 'slash').accepted, false);
  assert.equal(player.components.heroAbilities?.lastActivation?.startedAtMs, startedAtMs);
  assert.equal(enemy.hp, 90, 'rejected activation must not deal another hit');
});

test('hero bindings are actor-definition scoped and survive world serialization', () => {
  const { defs, world, player, enemy, pipeline } = makeRuntime();
  assert.equal(requestAutoCast(world, defs, pipeline, enemy.id, 'slash').accepted, true);
  assert.equal(enemy.components.heroAbilities, undefined);

  // Use the hero for the persistence check after the enemy's independent cast.
  world.timeMs += 1000;
  assert.equal(requestAutoCast(world, defs, pipeline, player.id, 'slash').accepted, true);
  const restored = deserializeWorld(serializeWorld(world));
  const restoredPlayer = restored.actors.get(player.id);
  assert.equal(restoredPlayer?.components.heroAbilities?.lastActivation?.abilityId, 'slash');
  assert.equal(currentHeroAbilityFeedback(restoredPlayer?.components.heroAbilities, restored.timeMs + 50)?.remainingMs, 150);
});

test('view adapter exposes only a transient ring and pulse', () => {
  const { world, player, pipeline, defs } = makeRuntime();
  assert.equal(requestAutoCast(world, defs, pipeline, player.id, 'slash').accepted, true);
  const view: ViewActor = {
    id: player.id,
    kind: 'player',
    x: player.pos.x,
    y: player.pos.y,
    half: player.radius,
    color: 0x3b82f6,
    alive: true,
  };
  applyHeroAbilityFeedback(view, player, world.timeMs + 50);
  assert.deepEqual(view.heroFeedback, { color: 0x123456, progress: 0.25 });
  assert.ok((view.pulse ?? 0) > 0);
  applyHeroAbilityFeedback(view, player, world.timeMs + 200);
  assert.equal(view.heroFeedback, undefined, 'expired feedback is removed from a reused view');
});
