import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createActor } from '../../engine/sim/actor.js';
import { createCombatPipeline } from '../../engine/core/combat.js';
import { addActor, createWorld } from '../../engine/sim/world.js';
import { activeSummonCount, spawnSummons } from '../../engine/sim/summons.js';
import { createMapSession } from '../../game/map-session.js';
import { deserializeWorldState, serializeWorldState } from '../../game/map-persistence.js';
import { validateAbilityDef, type AbilityDef, type ActorDef, type BossPatternDef } from '../../engine/core/definitions.js';
import { requestAutoCast, tickAbilityCasts } from '../../engine/sim/abilities.js';
import { tickEnemyAbilityAI } from '../../engine/sim/enemy-abilities.js';
import { tickEnemyEncounterAI } from '../../engine/sim/encounter.js';
import { tickBoss } from '../../engine/sim/boss.js';
import { createField } from '../../game/field.js';
import { BOSS_COURT } from '../../game/content/field.js';

function fixture(seed = 1) {
  const session = createMapSession(undefined, seed);
  const world = createWorld({ seed });
  const pipe = createCombatPipeline({ definitions: session.defs });
  const owner = createActor({
    id: 'ordinary_summoner',
    def: session.defs.actors.get('unlock_dem_gate_mob'),
    pos: { x: 0, y: 0 },
  });
  addActor(world, owner);
  return { session, world, pipe, owner };
}

const spec = { defId: 'unlock_dem_gate_succubus', count: 2, radius: 0, jitter: 0 };

test('summon caps are per owner and per ability, with unlimited defaults', () => {
  const { session, world, pipe, owner } = fixture();
  const first = spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'summon_one', summonCap: 1,
  });
  assert.equal(first.length, 1);
  assert.equal(spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'summon_one', summonCap: 1,
  }).length, 0);
  assert.equal(activeSummonCount(world, owner.id, 'summon_one'), 1);
  assert.equal(spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'summon_two', summonCap: 1,
  }).length, 1, 'another ability has an independent budget');

  const unlimited = spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec]);
  assert.equal(unlimited.length, 2, 'ordinary enemies have no implicit per-ability cap');
  assert.equal(spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec]).length, 2);
});

test('zero disables a summoning ability and death releases an active slot', () => {
  const { session, world, pipe, owner } = fixture(2);
  const defs = session.defs;
  assert.equal(spawnSummons(world, defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'disabled', summonCap: 0,
  }).length, 0);
  const [id] = spawnSummons(world, defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'limited', summonCap: 1,
  });
  assert.ok(id);
  const summoned = world.actors.get(id)!;
  summoned.alive = false;
  summoned.hp = 0;
  assert.equal(spawnSummons(world, defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'limited', summonCap: 1,
  }).length, 1);
});

test('summon identity and cap state survive world save round trips', () => {
  const { session, world, pipe, owner } = fixture(3);
  spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'persistent', summonCap: 1,
  });
  const restored = deserializeWorldState(serializeWorldState(world));
  assert.equal(activeSummonCount(restored, owner.id, 'persistent'), 1);
  const restoredPipe = createCombatPipeline({ definitions: session.defs });
  assert.equal(spawnSummons(restored, session.defs, restoredPipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'persistent', summonCap: 1,
  }).length, 0);
});

test('global encounter budget remains independent from ability caps', () => {
  const { session, world, pipe, owner } = fixture(4);
  world.enemySpawnLimit = 1;
  world.enemySpawned = 0;
  assert.equal(spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec], 0, {
    abilityId: 'uncapped', // no per-ability cap
  }).length, 1);
  assert.equal(world.enemySpawned, 1);
  assert.equal(spawnSummons(world, session.defs, pipe, owner.pos, owner.id, [spec]).length, 0);
});

test('the shared ability cast path enforces an authored cap and leaves other abilities unlimited', () => {
  const { session, world, pipe, owner } = fixture(5);
  const ability: AbilityDef = {
    id: 'authored_summon_cap',
    damageType: 'physical',
    baseAmount: 0,
    attackType: 'instant',
    targeting: 'self',
    autoCast: true,
    summon: [spec],
    summonCap: 1,
  };
  const unlimited: AbilityDef = { ...ability, id: 'authored_summon_unlimited', summonCap: undefined };
  session.defs.abilities.register(ability);
  session.defs.abilities.register(unlimited);
  const casterDef: ActorDef = {
    ...session.defs.actors.get(owner.defId),
    id: 'authored_cap_owner',
    abilityIds: [ability.id, unlimited.id],
  };
  session.defs.actors.register(casterDef);
  const caster = createActor({ id: casterDef.id, def: casterDef, pos: { x: 0, y: 0 } });
  addActor(world, caster);
  world.actors.delete(owner.id);
  const cast = (abilityId: string): void => {
    const result = requestAutoCast(world, session.defs, pipe, caster.id, abilityId);
    assert.equal(result.accepted, true, result.reason);
    tickAbilityCasts(world, session.defs, pipe);
  };
  cast(ability.id);
  cast(ability.id);
  assert.equal(activeSummonCount(world, caster.id, ability.id), 1);
  cast(unlimited.id);
  cast(unlimited.id);
  assert.equal(activeSummonCount(world, caster.id, unlimited.id), 4);
});

test('a summoned minion can use its own ability limit without consuming its parent limit', () => {
  const { session, world, pipe } = fixture(6);
  const childAbility: AbilityDef = {
    id: 'child_summon_ability',
    damageType: 'physical',
    baseAmount: 0,
    attackType: 'instant',
    targeting: 'self',
    autoCast: true,
    summon: [{ defId: 'unlock_dem_gate_succubus', count: 1, radius: 0, jitter: 0 }],
    summonCap: 1,
  };
  const minionDef: ActorDef = {
    id: 'summoned_minion_with_ai',
    kind: 'minion',
    team: 'enemy',
    maxHp: 20,
    radius: 0.5,
    speed: 0,
    ai: { profile: 'abilities' },
    abilityIds: [childAbility.id],
  };
  session.defs.abilities.register(childAbility);
  session.defs.actors.register(minionDef);
  const parent = createActor({
    id: 'parent_without_ai',
    def: session.defs.actors.get('unlock_dem_gate_mob'),
    pos: { x: 0, y: 0 },
  });
  addActor(world, parent);
  const [minionId] = spawnSummons(world, session.defs, pipe, parent.pos, parent.id, [{
    defId: minionDef.id, count: 1, radius: 0, jitter: 0,
  }], 0, { abilityId: 'parent_summon', summonCap: 1 });
  assert.ok(minionId);
  // Remove the parent so the only AI actor is the summoned minion itself.
  world.actors.delete(parent.id);
  const accepted = tickEnemyAbilityAI(world, session.defs, pipe);
  assert.deepEqual(accepted.map((result) => result.abilityId), [childAbility.id]);
  tickAbilityCasts(world, session.defs, pipe);
  assert.equal(activeSummonCount(world, minionId, childAbility.id), 1);
  assert.equal(activeSummonCount(world, parent.id, 'parent_summon'), 1,
    'the child has a distinct owner and does not consume another parent slot');
});

test('explicit boss HP-wave caps retain pending waves and release slots on death', () => {
  const { session, world, pipe } = fixture(7);
  const requirementBoss = session.defs.actors.get('unlock_war_berserk_boss');
  const bossDef: ActorDef = {
    ...requirementBoss,
    id: 'capped_threshold_boss',
    enemyKit: {
      ...requirementBoss.enemyKit!,
      bossSummons: {
        ...requirementBoss.enemyKit!.bossSummons!,
        summonCap: 1,
      },
    },
  };
  session.defs.actors.register(bossDef);
  const boss = createActor({ id: bossDef.id, def: bossDef, pos: { x: 0, y: 0 } });
  addActor(world, boss);
  boss.hp = boss.maxHp * 0.8;
  const first = tickEnemyEncounterAI(world, session.defs, pipe);
  assert.equal(first.length, 1);
  assert.equal(boss.components.enemyAI?.pendingSummonDefIds.length, 1);
  assert.equal(tickEnemyEncounterAI(world, session.defs, pipe).length, 0,
    'a full active cap leaves the remaining wave pending');
  first[0].alive = false;
  first[0].hp = 0;
  const second = tickEnemyEncounterAI(world, session.defs, pipe);
  assert.equal(second.length, 1);
  assert.equal(boss.components.enemyAI?.summonWavesTriggered, 1);
});

test('boss pattern summons default to unlimited and honor only an explicit pattern cap', () => {
  const run = (summonCap?: number): number => {
    const field = createField();
    const base = field.defs.bossPatterns.get('cleave');
    const id = summonCap === undefined ? 'unlimited_boss_summons' : 'capped_boss_summons';
    const pattern: BossPatternDef = {
      ...base,
      id,
      summon: [{ defId: 'spike_trap', count: 1, radius: 0, jitter: 0 }],
      ...(summonCap === undefined ? {} : { summonCap }),
    };
    field.defs.bossPatterns.register(pattern);
    field.ctl.patternIds = [id];
    field.ctl.forceNextPattern = id;
    field.player.pos = { x: BOSS_COURT.center.x - 9, y: BOSS_COURT.center.y };
    for (let step = 0; step < 1000; step += 1) {
      field.player.hp = field.player.maxHp;
      field.player.alive = true;
      if (!field.ctl.attack && !field.ctl.backgroundAttack) field.ctl.forceNextPattern = id;
      tickBoss(field.world, field.ctl, 50, field.pipe);
      const attack = field.ctl.attack;
      if (field.ctl.mainCastCount >= 2 && attack?.patternId === id
        && attack.stage === 'telegraph' && attack.stageElapsedMs > 0) break;
    }
    assert.equal(field.ctl.mainCastCount >= 2, true, 'the pattern should cast twice');
    return field.world.summons?.byId.size ?? 0;
  };
  assert.equal(run(1), 1);
  assert.ok(run(undefined) >= 2, 'bosses do not acquire a default per-owner cap');
});

test('ability and spec cap validation rejects negative and fractional values', () => {
  const base = { id: 'summon_test', damageType: 'physical' as const, baseAmount: 0 };
  assert.ok(validateAbilityDef({ ...base, summonCap: -1 }).some((error) => error.includes('summonCap')));
  assert.ok(validateAbilityDef({ ...base, summon: [{ defId: 'x', count: 1, summonCap: 0.5 }] })
    .some((error) => error.includes('summonCap')));
  assert.deepEqual(validateAbilityDef({ ...base, summonCap: 0 }), []);
});
