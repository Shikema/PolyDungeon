// Owned-skill progression: passive persistence, automatic conditions, capped
// reacquisition, authored bounded synergies and session/scene integration.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createDefinitionSet } from '../../engine/core/definitions.js';
import { statusApplyEvent } from '../../engine/core/events.js';
import { resolveSkillAbilityDef, validateSkillProgressionDef } from '../../engine/core/skillset.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { damageDealtMultiplier } from '../../engine/core/status.js';
import { createActor } from '../../engine/sim/actor.js';
import { addActor, createWorld } from '../../engine/sim/world.js';
import { createSimulation, stepFixed } from '../../engine/sim/simulation.js';
import { acquireSkill, combineOwnedSkills, skillsetView, tickSkillset } from '../../engine/sim/skillset.js';
import { setAbilityCooldown } from '../../engine/sim/abilities.js';
import { createMapSession, stepMapSession, teleportMapSession } from '../../game/map-session.js';
import { summonMapDebugActor } from '../../game/map-debug.js';
import { mapSessionFromJSON, mapSessionToJSON } from '../../game/map-persistence.js';

const idle = [{ actorId: 'player', moveX: 0, moveY: 0 }];

function manualSession() {
  const session = createMapSession();
  teleportMapSession(session, { x: -5, y: 5 });
  session.player.hp = 100_000;
  session.player.maxHp = 100_000;
  session.attackCooldownMs = 1_000_000_000;
  // Isolate owned skills from the automatic slash/arc fallback.
  setAbilityCooldown(session.player, 'arc_bolt', Number.MAX_SAFE_INTEGER);
  return session;
}

function summonDummy(session: ReturnType<typeof manualSession>, hp = 1000) {
  const result = summonMapDebugActor(session, 'training_dummy');
  assert.equal(result.ok, true);
  const dummy = session.world.actors.get(result.id!)!;
  dummy.pos = { x: 5, y: 5, z: 0 } as typeof dummy.pos;
  dummy.speed = 0;
  dummy.hp = hp;
  dummy.maxHp = hp;
  return dummy;
}

test('skill acquisition: passive levels are data-driven and reacquisition stops at cap', () => {
  const session = manualSession();
  const player = session.player;
  assert.equal(acquireSkill(player, session.defs, 'ember_ward').level, 1);
  assert.ok(Math.abs(damageDealtMultiplier(player) - 1.1) < 1e-9);
  assert.equal(acquireSkill(player, session.defs, 'ember_ward').level, 2);
  assert.ok(Math.abs(damageDealtMultiplier(player) - 1.2) < 1e-9);
  assert.equal(acquireSkill(player, session.defs, 'ember_ward').level, 3);
  assert.ok(Math.abs(damageDealtMultiplier(player) - 1.35) < 1e-9);
  const capped = acquireSkill(player, session.defs, 'ember_ward');
  assert.equal(capped.ok, false);
  assert.equal(capped.capped, true);
  assert.equal(capped.level, 3);
  assert.equal(player.components.skillset?.skills.ember_ward.level, 3);
  assert.ok(Math.abs(damageDealtMultiplier(player) - 1.35) < 1e-9, 'capped acquisition cannot stack forever');
});

test('skill acquisition: automatic frost projectile needs no input and resolves a real hit', () => {
  const session = manualSession();
  const dummy = summonDummy(session);
  assert.equal(acquireSkill(session.player, session.defs, 'frost_bolt').ok, true);
  stepMapSession(session, idle);
  assert.ok(session.world.projectiles?.some((projectile) => projectile.abilityId === 'frost_bolt'),
    'the owned trigger creates a projectile without an input action');
  const before = dummy.hp;
  for (let i = 0; i < 45; i++) stepMapSession(session, idle);
  assert.ok(dummy.hp < before, 'the automatic projectile damages through the combat pipeline');
  assert.ok(dummy.components.statuses?.some((status) => status.statusId === 'chilled'),
    'the authored frost hit applies its explicit status');
});

test('skill synergies: authored level costs gate recursive recipes without consuming inputs', () => {
  const session = manualSession();
  const player = session.player;
  assert.equal(acquireSkill(player, session.defs, 'ember_ward').ok, true);
  assert.deepEqual(acquireSkill(player, session.defs, 'frost_bolt').synergies, [],
    'level 1 ember ward is not enough for arc_surge');
  assert.deepEqual(acquireSkill(player, session.defs, 'ember_ward').synergies, ['arc_surge'],
    'ember ward level 2 unlocks only the first recipe');
  assert.deepEqual(acquireSkill(player, session.defs, 'frost_bolt').synergies, ['tempest_surge'],
    'frost bolt level 2 unlocks the recursive recipe');
  const skills = player.components.skillset!.skills;
  assert.equal(skills.ember_ward.level, 2);
  assert.equal(skills.frost_bolt.level, 2, 'recipe inputs remain owned and upgradeable');
  assert.equal(skills.arc_surge.origin, 'synergy');
  assert.equal(skills.arc_surge.depth, 1);
  assert.equal(skills.tempest_surge.depth, 2);
  assert.equal(player.components.skillset!.synergyCrafts, 2);
  assert.equal(acquireSkill(player, session.defs, 'arc_surge').ok, false, 'synergy results cannot be granted directly');
  assert.deepEqual(combineOwnedSkills(player, session.defs).crafted, [], 'a crafted recipe cannot be repeated forever');
  assert.deepEqual(skillsetView(player).map((skill) => skill.id), ['arc_surge', 'ember_ward', 'frost_bolt', 'tempest_surge']);
});

test('skill synergies: automatic status follow-up and recursive projectile skills run in scene loop', () => {
  const session = manualSession();
  const dummy = summonDummy(session);
  acquireSkill(session.player, session.defs, 'ember_ward');
  acquireSkill(session.player, session.defs, 'ember_ward');
  acquireSkill(session.player, session.defs, 'frost_bolt');
  acquireSkill(session.player, session.defs, 'frost_bolt');
  const seen = new Set<string>();
  for (let i = 0; i < 100; i++) {
    stepMapSession(session, idle);
    for (const projectile of session.world.projectiles ?? []) seen.add(projectile.abilityId);
  }
  assert.ok(seen.has('frost_bolt'));
  assert.ok(seen.has('arc_surge'), 'statusActive condition starts the authored follow-up');
  assert.ok(seen.has('tempest_surge'), 'the second authored recipe is usable as an owned skill');
  assert.ok(dummy.hp < dummy.maxHp);
});

test('skill triggers: hpBelow condition and trigger cooldown are enforced', () => {
  const defs = createDefinitionSet();
  defs.abilities.register({ id: 'low_hp_hit', damageType: 'physical', baseAmount: 3, cooldownMs: 100, targeting: 'nearestEnemy' });
  defs.skills.register({
    id: 'low_hp_skill', abilityId: 'low_hp_hit', maxLevel: 1,
    levels: [{ level: 1, trigger: { when: 'hpBelow', threshold: 0.5, cooldownMs: 500 } }],
  });
  defs.actors.register({ id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 0 });
  defs.actors.register({ id: 'enemy', kind: 'enemy', team: 'enemy', maxHp: 100, radius: 0.5, speed: 0 });
  const world = createWorld({ seed: 7 });
  const player = createActor({ id: 'player', def: defs.actors.get('hero'), pos: { x: 0, y: 0 } });
  const enemy = createActor({ id: 'enemy', def: defs.actors.get('enemy'), pos: { x: 2, y: 0 } });
  addActor(world, player);
  addActor(world, enemy);
  const sim = createSimulation(world, createCombatPipeline({ definitions: defs }));
  assert.equal(acquireSkill(player, defs, 'low_hp_skill').ok, true);
  stepFixed(sim, 20);
  assert.equal(enemy.hp, 100, 'full-HP player does not trigger hpBelow skill');
  player.hp = 40;
  stepFixed(sim, 20);
  assert.equal(enemy.hp, 97, 'low HP automatically activates the owned ability');
  stepFixed(sim, 20);
  assert.equal(enemy.hp, 97, 'ability and trigger cooldowns prevent a same-tick burst');
  assert.equal(tickSkillset(world, defs, sim.pipeline).length, 0, 'direct scheduler call also respects cooldown');
});

test('skill triggers: statusActive checks the selected primary target rather than the caster', () => {
  const defs = createDefinitionSet();
  defs.statuses.register({ id: 'marked', kind: 'buff', durationMs: 1000 });
  defs.abilities.register({
    id: 'marked_hit', damageType: 'physical', baseAmount: 3, cooldownMs: 100,
    range: 10, targeting: 'nearestEnemy',
  });
  defs.skills.register({
    id: 'marked_skill', abilityId: 'marked_hit', maxLevel: 1,
    levels: [{ level: 1, trigger: { when: 'statusActive', statusId: 'marked', cooldownMs: 500 } }],
  });
  defs.actors.register({ id: 'hero', kind: 'player', team: 'player', maxHp: 100, radius: 0.5, speed: 0 });
  defs.actors.register({ id: 'enemy', kind: 'enemy', team: 'enemy', maxHp: 100, radius: 0.5, speed: 0 });
  const world = createWorld({ seed: 7 });
  const player = createActor({ id: 'player', def: defs.actors.get('hero'), pos: { x: 0, y: 0 } });
  const near = createActor({ id: 'near', def: defs.actors.get('enemy'), pos: { x: 2, y: 0 } });
  const far = createActor({ id: 'far', def: defs.actors.get('enemy'), pos: { x: 4, y: 0 } });
  addActor(world, player);
  addActor(world, near);
  addActor(world, far);
  const pipeline = createCombatPipeline({ definitions: defs });
  pipeline.resolveEvent(world, statusApplyEvent({ sourceId: player.id, targetId: near.id, statusId: 'marked' }));
  assert.equal(acquireSkill(player, defs, 'marked_skill').ok, true);

  assert.deepEqual(tickSkillset(world, defs, pipeline), [
    { actorId: 'player', skillId: 'marked_skill', abilityId: 'marked_hit' },
  ]);
  assert.equal(near.hp, 97, 'the marked primary target receives the automatic hit');
  assert.equal(far.hp, 100, 'the farther unmarked target is not hit');
});

test('map skill pads acquire on entry, re-entry upgrades, and survive JSON restore', () => {
  const session = createMapSession();
  teleportMapSession(session, { x: -22, y: -20 });
  stepMapSession(session, idle);
  assert.equal(session.player.components.skillset?.skills.ember_ward.level, 1);
  stepMapSession(session, idle);
  for (let i = 0; i < 120; i++) stepMapSession(session, idle);
  assert.equal(session.player.components.skillset?.skills.ember_ward.level, 1, 'standing still does not repeatedly grant levels');

  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  stepMapSession(restored, idle);
  assert.equal(restored.player.components.skillset?.skills.ember_ward.level, 1, 'loading while standing still is not reacquisition');
  teleportMapSession(restored, { x: -5, y: 5 });
  stepMapSession(restored, idle);
  teleportMapSession(restored, { x: -22, y: -20 });
  stepMapSession(restored, idle);
  assert.equal(restored.player.components.skillset?.skills.ember_ward.level, 2, 'leaving and re-entering is explicit reacquisition');
});

test('skill upgrades change folded ability data and unrelated pairs do not craft', () => {
  const session = manualSession();
  acquireSkill(session.player, session.defs, 'frost_bolt');
  acquireSkill(session.player, session.defs, 'frost_bolt');
  const upgraded = resolveSkillAbilityDef(session.defs, session.player, 'frost_bolt');
  assert.equal(upgraded?.baseAmount, 10);
  assert.equal(upgraded?.cooldownMs, 750);
  session.defs.skills.register({ id: 'unused', maxLevel: 1, levels: [{ level: 1, passive: { speedMult: 1.01 } }] });
  assert.equal(acquireSkill(session.player, session.defs, 'unused').ok, true);
  assert.equal(session.player.components.skillset?.synergyCrafts, 0, 'an unrelated owned pair has no authored recipe');
  assert.equal(session.player.components.skillset?.skills.arc_surge, undefined);
});

test('skill definition validation rejects malformed levels and cyclic authored graphs', () => {
  assert.ok(validateSkillProgressionDef({ id: 'bad', maxLevel: 2, levels: [{ level: 1 }] }).length > 0);
  assert.ok(validateSkillProgressionDef({ id: 'bad', maxLevel: 1, levels: [{ level: 1, trigger: { when: 'hpBelow' } }] }).some((error) => error.includes('threshold')));
  const defs = createDefinitionSet();
  defs.abilities.register({ id: 'hit', damageType: 'physical', baseAmount: 1 });
  const level = [{ level: 1 as const, ability: { baseAmount: 1 } }];
  for (const id of ['a', 'b', 'c']) {
    defs.skills.register({ id, abilityId: 'hit', maxLevel: 1, synergyOnly: id !== 'c', levels: level });
  }
  defs.synergies.register({ id: 'a', inputs: ['b', 'c'], resultAbilityId: 'hit' });
  defs.synergies.register({ id: 'b', inputs: ['a', 'c'], resultAbilityId: 'hit' });
  assert.ok(defs.validateReferences().some((error) => error.includes('cyclic')));
});

test('skill progression and synergy state survive full session JSON restore', () => {
  const session = manualSession();
  acquireSkill(session.player, session.defs, 'ember_ward');
  acquireSkill(session.player, session.defs, 'ember_ward');
  acquireSkill(session.player, session.defs, 'frost_bolt');
  acquireSkill(session.player, session.defs, 'frost_bolt');
  const before = skillsetView(session.player);
  const multiplier = damageDealtMultiplier(session.player);
  const restored = mapSessionFromJSON(mapSessionToJSON(session));
  assert.deepEqual(skillsetView(restored.player), before);
  assert.equal(restored.player.components.skillset?.synergyCrafts, 2);
  assert.ok(Math.abs(damageDealtMultiplier(restored.player) - multiplier) < 1e-9);
  assert.equal(restored.player.components.skillset?.skills.frost_bolt.level, 2);
});
